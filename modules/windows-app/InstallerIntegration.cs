using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace WorkBuddyQQGateway;

internal static class InstallerIntegration
{
    internal const string ChooseOptions = "--choose-uninstall-options";
    internal const string ApplyOptions = "--apply-uninstall-options";
    internal const string StopForMaintenance = "--stop-for-maintenance";
    internal const int SelectedCode = 32;
    internal const int Canceled = 10;
    internal const string AutoStartKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    internal const string AutoStartName = "WorkBuddyQQGateway";

    private static string Executable => Environment.ProcessPath ?? throw new InvalidOperationException("无法确定当前程序路径。");
    private static string StopEventName => @"Local\WorkBuddyQQGateway.Shutdown." +
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(Executable).ToUpperInvariant())))[..24];

    // Installer and app both use a fixed path relative to the installed executable.
    public static string? Uninstaller
    {
        get
        {
            var file = Path.Combine(AppContext.BaseDirectory, "uninstall", "unins000.exe");
            return File.Exists(file) ? file : null;
        }
    }

    public static EventWaitHandle CreateStopEvent() => new(false, EventResetMode.ManualReset, StopEventName);

    public static async Task StopInstalledAppAsync()
    {
        var processes = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Executable));
        try
        {
            var others = processes.Where(p => p.Id != Environment.ProcessId && IsThisInstallation(p)).ToArray();
            if (others.Length == 0) return;

            bool signaled = false;
            for (int attempt = 0; attempt < 12; attempt++)
            {
                if (EventWaitHandle.TryOpenExisting(StopEventName, out var signal))
                {
                    using (signal) signal.Set();
                    signaled = true;
                    break;
                }
                if (others.All(p => p.HasExited)) return;
                await Task.Delay(250);
            }
            if (!signaled && others.All(p => p.HasExited)) return;

            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            try { await Task.WhenAll(others.Select(p => p.WaitForExitAsync(deadline.Token))); }
            catch (OperationCanceledException)
            {
                throw new InvalidOperationException("请从系统托盘退出此安装位置的 WorkBuddy QQ Gateway，再重试。");
            }
        }
        finally
        {
            foreach (var p in processes) p.Dispose();
        }
    }

    private static bool IsThisInstallation(Process process)
    {
        try { return string.Equals(process.MainModule?.FileName, Executable, StringComparison.OrdinalIgnoreCase); }
        catch (InvalidOperationException) { return false; }
        catch (System.ComponentModel.Win32Exception) { return false; }
    }

    internal static bool HasAutoStartForThisInstallation()
    {
        using var key = Registry.CurrentUser.OpenSubKey(AutoStartKey);
        return IsThisCommand(key?.GetValue(AutoStartName) as string);
    }

    internal static void RemoveAutoStart()
    {
        using var key = Registry.CurrentUser.OpenSubKey(AutoStartKey, writable: true);
        if (IsThisCommand(key?.GetValue(AutoStartName) as string))
            key?.DeleteValue(AutoStartName, throwOnMissingValue: false);
    }

    private static bool IsThisCommand(string? command) =>
        command is not null && (string.Equals(command, "\"" + Executable + "\"", StringComparison.OrdinalIgnoreCase)
        || command.StartsWith("\"" + Executable + "\" ", StringComparison.OrdinalIgnoreCase));
}
