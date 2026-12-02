using System.Text.Json;

namespace WorkBuddyQQGateway;

[Flags]
internal enum UninstallComponents
{
    None = 0,
    RuntimeData = 1,
    DesktopCredentials = 2,
    PrivateSdk = 4,
    SnowLumaContainer = 8,
    SnowLumaVolumes = 16,
    SnowLumaImage = 32,
    DockerDesktop = 64
}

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
    private const UninstallComponents SnowLumaComponents = UninstallComponents.SnowLumaContainer |
        UninstallComponents.SnowLumaVolumes | UninstallComponents.SnowLumaImage;

    internal static UninstallComponents IncludeDependencies(UninstallComponents selection)
    {
        if (selection.HasFlag(UninstallComponents.DockerDesktop)) return selection | SnowLumaComponents;
        if ((selection & (UninstallComponents.SnowLumaImage | UninstallComponents.SnowLumaVolumes)) != 0)
            return selection | UninstallComponents.SnowLumaContainer;
        return selection;
    }

    public static bool IsValid(UninstallComponents selection) =>
        (int)selection is >= 0 and <= 127 && IncludeDependencies(selection) == selection;

    public static async Task ApplyAsync(UninstallComponents selected)
    {
        if (!IsValid(selected)) throw new ArgumentException("卸载项目无效。");
        await InstallerIntegration.StopInstalledAppAsync();
        using var instanceLock = selected != UninstallComponents.None ? BlockInstance(App.InstanceName) : null;

        var choices = new List<(string Name, bool Directory)>();
        if (selected.HasFlag(UninstallComponents.RuntimeData)) choices.Add((RuntimeData, true));
        if (selected.HasFlag(UninstallComponents.PrivateSdk)) choices.Add((Python, true));
        if (selected.HasFlag(UninstallComponents.DesktopCredentials))
        {
            choices.Add((Credentials, false));
            choices.Add((Credentials + ".new", false));
        }
        string root = DesktopSettings.DataDirectory;
        // Validate every local selection before deleting any selected resource.
        var files = choices.Select(item => (Target: ValidateDataChild(root, item.Name, item.Directory), item.Directory)).ToArray();
        if (selected.HasFlag(UninstallComponents.DockerDesktop))
            await DockerDesktopSetup.UninstallAsync();
        else if ((selected & SnowLumaComponents) != UninstallComponents.None)
            await RemoveSnowLumaAsync(selected.HasFlag(UninstallComponents.SnowLumaContainer),
                selected.HasFlag(UninstallComponents.SnowLumaVolumes), selected.HasFlag(UninstallComponents.SnowLumaImage));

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

    private static async Task RemoveSnowLumaAsync(bool deleteContainer, bool deleteVolumes, bool deleteImage)
    {
        var docker = GatewayRuntime.Docker;
        bool hasSetupRecord = HasSnowLumaSetupRecord();
        bool onlyDefaultCleanup = !deleteVolumes && !deleteImage;
        if (docker is null)
        {
            if (onlyDefaultCleanup && !hasSetupRecord) return;
            throw new InvalidOperationException("请启动 Docker Desktop，或在卸载向导中选择保留 SnowLuma。");
        }
        bool launched;
        try { launched = await GatewayRuntime.WaitForLinuxEngineAsync(docker); }
        catch (Exception error) when (error is IOException or InvalidOperationException)
        {
            if (onlyDefaultCleanup && !hasSetupRecord && GatewayRuntime.DockerDesktop is null) return;
            throw new IOException("无法连接 Docker。请启动 Docker Desktop 后重试，或在向导中保留 SnowLuma。", error);
        }
        try { await RemoveOwnedSnowLumaAsync(docker, deleteContainer, deleteVolumes, deleteImage); }
        finally
        {
            if (launched)
            {
                try { await DockerDesktopSetup.StopAsync(); }
                catch (IOException error)
                {
                    WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "docker-lifecycle.log"), error.Message);
                }
            }
        }
    }

    private static async Task RemoveOwnedSnowLumaAsync(string docker, bool deleteContainer, bool deleteVolumes, bool deleteImage)
    {
        Task<string> Run(params string[] arguments) => GatewayRuntime.DockerAsync(docker, arguments, minutes: 2);
        // Listing distinguishes a missing container from an inaccessible Docker engine.
        var containers = await Run("container", "ls", "--all", "--filter", "name=" + DesktopSettings.Container, "--format", "{{.Names}}");
        bool exists = Lines(containers).Contains(DesktopSettings.Container, StringComparer.Ordinal);
        string? containerId = null, containerImageId = null, imageReference = null;
        var attachedVolumes = new HashSet<string>(StringComparer.Ordinal);
        if (exists)
        {
            using var document = JsonDocument.Parse(await Run("container", "inspect", DesktopSettings.Container));
            var container = document.RootElement[0];
            var labels = container.GetProperty("Config").GetProperty("Labels");
            if (!Owned(labels)) throw new InvalidOperationException("同名容器不是此网关创建的 SnowLuma，已保留该容器和卷。");
            containerId = container.GetProperty("Id").GetString();
            if (deleteImage)
            {
                containerImageId = container.GetProperty("Image").GetString();
                imageReference = container.GetProperty("Config").GetProperty("Image").GetString();
            }
            foreach (var mount in container.GetProperty("Mounts").EnumerateArray())
            {
                if (mount.GetProperty("Type").GetString() != "volume") continue;
                string name = mount.GetProperty("Name").GetString() ?? "";
                string destination = mount.GetProperty("Destination").GetString() ?? "";
                if (Volumes.Contains((name, destination))) attachedVolumes.Add(name);
            }
        }
        var ownedVolumes = new List<string>();
        if (deleteVolumes)
        {
            var available = Lines(await Run("volume", "ls", "--format", "{{.Name}}")).ToHashSet(StringComparer.Ordinal);
            foreach (var (name, _) in Volumes)
            {
                if (!available.Contains(name)) continue;
                using var document = JsonDocument.Parse(await Run("volume", "inspect", name));
                if (!Owned(document.RootElement[0].GetProperty("Labels")) && !attachedVolumes.Contains(name))
                    throw new InvalidOperationException($"暂时无法验证 Docker 卷「{name}」归属。请在向导中选择保留卷。");
                var users = await Run("container", "ls", "--all", "--no-trunc", "--filter", "volume=" + name, "--format", "{{.ID}}");
                if (Lines(users).Any(id => !deleteContainer || id != containerId))
                    throw new InvalidOperationException($"数据卷「{name}」仍被容器使用。请同时选中要删除的 SnowLuma 容器，或保留该卷。");
                ownedVolumes.Add(name);
            }
        }
        string? imageId = null;
        if (deleteImage)
        {
            imageReference ??= TryLoadSavedImage();
            imageId = await InspectImageAsync(Run, imageReference);
            if (imageId is not null)
            {
                if (containerImageId is not null && imageId != containerImageId)
                    throw new InvalidOperationException("SnowLuma 镜像标签已指向另一个镜像。请取消勾选删除镜像。");
                await EnsureImageIsUnusedAsync(Run, imageId, deleteContainer ? containerId : null);
            }
        }
        if (deleteContainer && !string.IsNullOrEmpty(containerId)) await Run("container", "rm", "--force", containerId);
        foreach (var volume in ownedVolumes) await Run("volume", "rm", volume);
        if (imageId is not null && imageReference is not null && await InspectImageAsync(Run, imageReference) is { } currentImageId)
        {
            if (currentImageId != imageId) throw new InvalidOperationException("SnowLuma 镜像标签已变化，已保留镜像。");
            await EnsureImageIsUnusedAsync(Run, imageId, null);
            await Run("image", "rm", "--no-prune", "--", imageReference);
        }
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

    private static string? TryLoadSavedImage()
    {
        try { return DesktopSettings.Load().Image; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException
            or System.Security.Cryptography.CryptographicException or JsonException)
        {
            return null;
        }
    }

    private static bool HasSnowLumaSetupRecord()
    {
        try { return !string.IsNullOrWhiteSpace(DesktopSettings.Load().Image); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException
            or System.Security.Cryptography.CryptographicException or JsonException)
        {
            // An unreadable settings file cannot establish that SnowLuma was never configured.
            return true;
        }
    }

    private static async Task<string?> InspectImageAsync(Func<string[], Task<string>> run, string? reference)
    {
        if (string.IsNullOrWhiteSpace(reference)) return null;
        try
        {
            using var data = JsonDocument.Parse(await run(["image", "inspect", "--", reference]));
            return data.RootElement[0].GetProperty("Id").GetString();
        }
        catch (IOException error) when (error.Message.Contains("No such image", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }
    }

    private static async Task EnsureImageIsUnusedAsync(Func<string[], Task<string>> run, string image, string? allowedContainer)
    {
        var users = await run(["container", "ls", "--all", "--no-trunc", "--filter", "ancestor=" + image, "--format", "{{.ID}}"]);
        if (Lines(users).Any(id => id != allowedContainer))
            throw new InvalidOperationException("SnowLuma 镜像仍被容器使用。请同时选中要删除的 SnowLuma 容器，或保留镜像。");
    }

    private static bool Owned(JsonElement labels) => labels.ValueKind == JsonValueKind.Object
        && labels.TryGetProperty(OwnerLabel, out var entry) && entry.GetString() == OwnerValue;

    private static string[] Lines(string text) => text.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}
