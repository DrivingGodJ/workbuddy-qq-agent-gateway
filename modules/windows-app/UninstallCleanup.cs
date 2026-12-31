namespace WorkBuddyQQGateway;

internal static class UninstallCleanup
{
    internal const string OwnerLabel = "org.workbuddy.qq-gateway";
    internal const string OwnerValue = "windows";
    internal static readonly (string Name, string Destination)[] Volumes =
    [
        ("workbuddy-qq-snowluma-data", "/app/data"),
        ("workbuddy-qq-snowluma-config", "/app/.config"),
        ("workbuddy-qq-snowluma-home", "/app/.local/share")
    ];

    internal static readonly string RuntimeData = "runtime";
    internal static readonly string Python = "python";
    internal static readonly string Credentials = "desktop.dpapi";

    public static async Task ApplyAsync(UninstallComponents selected)
    {
        if (!UninstallPlan.IsValid(selected)) throw new ArgumentException("卸载项目无效。");
        await InstallerIntegration.StopInstalledAppAsync();
        using var instanceLock = selected != UninstallComponents.None ? BlockInstance(App.InstanceName) : null;

        var choices = new List<(string Name, bool Directory)>();
        if (selected.HasFlag(UninstallComponents.RuntimeData))
        {
            choices.Add((RuntimeData, true));
            choices.Add(("extensions", true));
        }
        if (selected.HasFlag(UninstallComponents.PrivateSdk)) choices.Add((Python, true));
        if (selected.HasFlag(UninstallComponents.DesktopCredentials))
        {
            choices.Add((Credentials, false));
            choices.Add((Credentials + ".new", false));
        }
        string root = DesktopSettings.DataDirectory;
        // Validate every local selection before deleting any selected resource.
        var files = choices.Select(item => (Target: ValidateDataChild(root, item.Name, item.Directory), item.Directory)).ToArray();

        if (selected.HasFlag(UninstallComponents.WindowsWsl))
            await WslEngineSetup.UninstallSystemWslAsync();
        else if (selected.HasFlag(UninstallComponents.WslEngine))
            await WslEngineSetup.UninstallAsync();
        else if (selected.HasFlag(UninstallComponents.Container))
            await UninstallDocker.ApplyAsync(selected);

        if (!selected.HasFlag(UninstallComponents.WslEngine))
        {
            // Maintenance keeps the engine alive during upgrades. On removal,
            // release an idle instance unless its owner asked to keep it.
            try
            {
                if (await GatewayRuntime.OtherRunningContainersAsync(afterStop: true) is { Length: 0 } &&
                    !DesktopSettings.Load().KeepWslEngineRunningAfterExit)
                    await WslEngineSetup.StopAsync();
            }
            catch (Exception error)
            {
                System.Diagnostics.Debug.WriteLine("Could not verify or stop the idle engine: " + error.Message);
            }
        }
        if (selected.HasFlag(UninstallComponents.CrashDumps)) WslEngineSetup.CleanupQqCrashDumps();

        foreach (var (target, directory) in files)
        {
            if (target is null) continue;
            if (directory) DeleteDirectoryClearingReadOnly(target);
            else File.Delete(target);
        }
        InstallerIntegration.RemoveAutoStart();
    }

    private static Mutex BlockInstance(string name)
    {
        var instance = new Mutex(false, name, out bool created);
        if (created) return instance;
        instance.Dispose();
        throw new InvalidOperationException("另一份 WorkBuddy QQ Gateway 正在运行。请退出后再清理共享数据。");
    }

    internal static string? ValidateDataChild(string root, string component, bool directory)
    {
        string fullRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
        string target = Path.GetFullPath(Path.Combine(fullRoot, component));
        if (!string.Equals(Path.GetDirectoryName(target), fullRoot, StringComparison.OrdinalIgnoreCase))
            throw new IOException("清理目标超出了网关数据目录。");
        var rootAttributes = Attributes(fullRoot);
        if (rootAttributes is null) return null;
        if ((rootAttributes.Value & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
            throw new IOException("网关数据目录为链接或无效目录，已跳过自动清理。");
        var attributes = Attributes(target);
        if (attributes is null) return null;
        if (attributes.Value.HasFlag(FileAttributes.ReparsePoint)
            || attributes.Value.HasFlag(FileAttributes.Directory) != directory)
            throw new IOException($"清理目标「{component}」为链接或类型不符，已跳过。");
        if (directory)
        {
            var remaining = new Stack<DirectoryInfo>();
            remaining.Push(new DirectoryInfo(target));
            while (remaining.TryPop(out var folder))
            {
                foreach (var item in folder.EnumerateFileSystemInfos())
                {
                    if (item.Attributes.HasFlag(FileAttributes.ReparsePoint))
                        throw new IOException($"「{component}」中包含链接「{item.Name}」。请先保留该项目或手动移走链接。");
                    if (item is DirectoryInfo child) remaining.Push(child);
                }
            }
        }
        return target;
    }

    private static FileAttributes? Attributes(string path)
    {
        try { return File.GetAttributes(path); }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    internal static long Size(string path)
    {
        if (Attributes(path) is not { } attributes || attributes.HasFlag(FileAttributes.ReparsePoint)) return 0;
        if (!attributes.HasFlag(FileAttributes.Directory)) return new FileInfo(path).Length;
        var options = new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true,
            AttributesToSkip = FileAttributes.ReparsePoint };
        return new DirectoryInfo(path).EnumerateFiles("*", options).Sum(file =>
        {
            try { return file.Length; }
            catch (IOException) { return 0; }
            catch (UnauthorizedAccessException) { return 0; }
        });
    }

    private static void DeleteDirectoryClearingReadOnly(string target)
    {
        var remaining = new Stack<DirectoryInfo>();
        remaining.Push(new DirectoryInfo(target));
        while (remaining.TryPop(out var dir))
        {
            foreach (var item in dir.EnumerateFileSystemInfos())
            {
                if ((item.Attributes & FileAttributes.ReadOnly) != 0)
                    item.Attributes &= ~FileAttributes.ReadOnly;
                if (item is DirectoryInfo child) remaining.Push(child);
            }
        }
        var rootInfo = new DirectoryInfo(target);
        if ((rootInfo.Attributes & FileAttributes.ReadOnly) != 0)
            rootInfo.Attributes &= ~FileAttributes.ReadOnly;
        Directory.Delete(target, recursive: true);
    }
}
