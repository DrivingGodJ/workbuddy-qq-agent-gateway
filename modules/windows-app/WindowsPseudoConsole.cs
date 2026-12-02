using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace WorkBuddyQQGateway;

internal sealed class WindowsPseudoConsole : IDisposable
{
    private const uint StartfUseShowWindow = 0x00000001;
    private const uint StartfUseStdHandles = 0x00000100;
    private const uint CreateSuspended = 0x00000004;
    private const uint CreateUnicodeEnvironment = 0x00000400;
    private const uint ExtendedStartupInfoPresent = 0x00080000;
    private const uint JobObjectLimitKillOnJobClose = 0x00002000;
    private const int JobObjectExtendedLimitInformationClass = 9;
    private static readonly nuint PseudoConsoleAttribute = 0x00020016;

    private readonly FileStream input;
    private readonly FileStream output;
    private readonly SafeFileHandle job;
    private readonly SafeWaitHandle process;
    private readonly nint console;
    private readonly Task drain;
    private readonly StringBuilder received = new();
    private readonly object sendLock = new();
    private long totalAppended;
    private int disposed;

    public WindowsPseudoConsole(string executable, string directory, IReadOnlyDictionary<string, string> environment,
        short columns = 300, short rows = 40)
    {
        Directory.CreateDirectory(directory);
        if (!CreatePipe(out var inputRead, out var inputWrite, 0, 0)) throw new Win32Exception();
        using var read = inputRead;
        try
        {
            if (!CreatePipe(out var outputRead, out var outputWrite, 0, 0)) throw new Win32Exception();
            using var write = outputWrite;
            input = new FileStream(inputWrite, FileAccess.Write);
            try
            {
                output = new FileStream(outputRead, FileAccess.Read);
                try
                {
                    Marshal.ThrowExceptionForHR(CreatePseudoConsole(new(columns, rows), read, write, 0, out console));
                    drain = Task.Run(Drain);
                    try
                    {
                        (job, process) = Start(executable, directory, environment, console);
                    }
                    catch
                    {
                        write.Dispose();
                        ClosePseudoConsole(console);
                        drain.Wait(TimeSpan.FromSeconds(2));
                        throw;
                    }
                }
                catch { outputRead.Dispose(); throw; }
            }
            catch { outputWrite.Dispose(); throw; }
        }
        catch { inputWrite.Dispose(); throw; }
    }

    public bool HasExited
    {
        get
        {
            if (Volatile.Read(ref disposed) != 0) return true;
            try { return WaitForSingleObject(process, 0) == 0; }
            catch (ObjectDisposedException) { return true; }
        }
    }

    public void Send(string text)
    {
        if (Volatile.Read(ref disposed) != 0) return;
        lock (sendLock)
        {
            if (Volatile.Read(ref disposed) != 0) return;
            try
            {
                input.Write(Encoding.UTF8.GetBytes(text));
                input.Flush();
            }
            catch (Exception error) when (error is ObjectDisposedException or IOException) { }
        }
    }

    public string Read()
    {
        lock (received) return received.ToString();
    }

    public string ReadDelta(ref long cursor)
    {
        lock (received)
        {
            if (totalAppended <= cursor) return string.Empty;
            var available = totalAppended - cursor;
            var take = (int)Math.Min(available, received.Length);
            cursor = totalAppended;
            return take == 0 ? string.Empty : received.ToString(received.Length - take, take);
        }
    }

    public void Clear()
    {
        lock (received) received.Clear();
    }

    public void Terminate()
    {
        if (Volatile.Read(ref disposed) != 0) return;
        TerminateCore();
    }

    private void TerminateCore()
    {
        try
        {
            if (!job.IsClosed && !job.IsInvalid) TerminateJobObject(job, 1);
        }
        catch (ObjectDisposedException) { }
        try
        {
            if (!process.IsClosed && !process.IsInvalid && WaitForSingleObject(process, 0) != 0)
                TerminateProcess(process, 1);
        }
        catch (ObjectDisposedException) { }
    }

    private void Drain()
    {
        using var reader = new StreamReader(output, Encoding.UTF8);
        var buffer = new char[4096];
        try
        {
            int length;
            while ((length = reader.Read(buffer, 0, buffer.Length)) > 0)
            {
                lock (received)
                {
                    received.Append(buffer, 0, length);
                    totalAppended += length;
                    if (received.Length > 131072) received.Remove(0, received.Length - 131072);
                }
            }
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException) { }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        TerminateCore();
        try { job.Dispose(); } catch (ObjectDisposedException) { }
        lock (sendLock)
        {
            try { input.Dispose(); } catch (Exception error) when (error is ObjectDisposedException or IOException) { }
        }
        ClosePseudoConsole(console);
        if (!drain.Wait(TimeSpan.FromSeconds(2)))
        {
            try { output.Dispose(); } catch (Exception error) when (error is ObjectDisposedException or IOException) { }
        }
        try { process.Dispose(); } catch (ObjectDisposedException) { }
    }

    private static (SafeFileHandle Job, SafeWaitHandle Process) Start(
        string executable,
        string directory,
        IReadOnlyDictionary<string, string> environment,
        nint console)
    {
        var jobHandle = CreateJobObject(0, null);
        if (jobHandle.IsInvalid) throw new Win32Exception();
        var limits = new JobObjectExtendedLimitInformation
        {
            BasicLimitInformation = new JobObjectBasicLimitInformation
            {
                LimitFlags = JobObjectLimitKillOnJobClose
            }
        };
        if (!SetInformationJobObject(jobHandle, JobObjectExtendedLimitInformationClass, ref limits,
                (uint)Marshal.SizeOf<JobObjectExtendedLimitInformation>()))
        {
            var err = Marshal.GetLastWin32Error();
            jobHandle.Dispose();
            throw new Win32Exception(err);
        }

        nuint size = 0;
        InitializeProcThreadAttributeList(0, 1, 0, ref size);
        var attributes = Marshal.AllocHGlobal((nint)size);
        var block = BuildEnvironmentBlock(environment);
        try
        {
            if (!InitializeProcThreadAttributeList(attributes, 1, 0, ref size)) throw new Win32Exception();
            try
            {
                if (!UpdateProcThreadAttribute(attributes, 0, PseudoConsoleAttribute, console, (nuint)nint.Size, 0, 0))
                    throw new Win32Exception();
                // STARTF_USESTDHANDLES with null handles ensures GUI/redirected parents don't leak pipe stdin,
                // allowing ConPTY to bind CONIN$/CONOUT$ so the child sees a real TTY without any visible window.
                var startup = new StartupInfoEx
                {
                    Size = Marshal.SizeOf<StartupInfoEx>(),
                    Flags = StartfUseStdHandles | StartfUseShowWindow,
                    ShowWindow = 0,
                    Attributes = attributes
                };
                var commandLine = new StringBuilder($"\"{executable}\"");
                const uint flags = ExtendedStartupInfoPresent | CreateUnicodeEnvironment | CreateSuspended;
                if (!CreateProcess(executable, commandLine, 0, 0, false, flags, block, directory, ref startup, out var child))
                    throw new Win32Exception();

                var processHandle = new SafeWaitHandle(child.Process, ownsHandle: true);
                using var threadHandle = new SafeWaitHandle(child.Thread, ownsHandle: true);
                try
                {
                    if (!AssignProcessToJobObject(jobHandle, child.Process)) throw new Win32Exception();
                    if (ResumeThread(child.Thread) == uint.MaxValue) throw new Win32Exception();
                    return (jobHandle, processHandle);
                }
                catch
                {
                    TerminateProcess(processHandle, 1);
                    processHandle.Dispose();
                    throw;
                }
            }
            finally { DeleteProcThreadAttributeList(attributes); }
        }
        catch
        {
            jobHandle.Dispose();
            throw;
        }
        finally
        {
            Marshal.FreeHGlobal(attributes);
            Marshal.FreeHGlobal(block);
        }
    }

    private static nint BuildEnvironmentBlock(IReadOnlyDictionary<string, string> environment)
    {
        var merged = new Dictionary<string, string>(environment, StringComparer.OrdinalIgnoreCase);
        merged.Remove("ELECTRON_RUN_AS_NODE");
        merged.TryAdd("TERM", "xterm-256color");
        var serialized = merged.Count == 0
            ? "\0\0"
            : string.Join('\0', merged.OrderBy(x => x.Key, StringComparer.OrdinalIgnoreCase)
                .Select(entry => $"{entry.Key}={entry.Value}")) + "\0\0";
        return Marshal.StringToHGlobalUni(serialized);
    }

    [StructLayout(LayoutKind.Sequential)]
    private readonly record struct Coord(short Columns, short Rows);

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx
    {
        public int Size;
        public nint Reserved, Desktop, Title;
        public uint X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public ushort ShowWindow, ReservedSize;
        public nint ReservedData, Input, Output, Error, Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public nint Process, Thread;
        public uint ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectBasicLimitInformation
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public nuint MinimumWorkingSetSize;
        public nuint MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public nint Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectExtendedLimitInformation
    {
        public JobObjectBasicLimitInformation BasicLimitInformation;
        public IoCounters IoInfo;
        public nuint ProcessMemoryLimit;
        public nuint JobMemoryLimit;
        public nuint PeakProcessMemoryUsed;
        public nuint PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, nint security, uint size);

    [DllImport("kernel32.dll")]
    private static extern int CreatePseudoConsole(Coord size, SafeFileHandle input, SafeFileHandle output, uint flags, out nint console);

    [DllImport("kernel32.dll")]
    private static extern void ClosePseudoConsole(nint console);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(nint list, int count, uint flags, ref nuint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(nint list, uint flags, nuint attribute, nint value, nuint size, nint previous, nint returned);

    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(nint list);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateProcessW")]
    private static extern bool CreateProcess(string executable, StringBuilder arguments, nint processSecurity, nint threadSecurity,
        bool inheritHandles, uint flags, nint environment, string directory, ref StartupInfoEx startup, out ProcessInfo process);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateJobObjectW")]
    private static extern SafeFileHandle CreateJobObject(nint attributes, string? name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int infoClass, ref JobObjectExtendedLimitInformation info, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, nint process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(SafeFileHandle job, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(nint thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(SafeWaitHandle process, uint code);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeWaitHandle handle, uint milliseconds);
}
