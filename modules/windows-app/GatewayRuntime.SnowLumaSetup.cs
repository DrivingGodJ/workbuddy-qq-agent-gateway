using System.Text.Json;

namespace WorkBuddyQQGateway;

internal sealed partial class GatewayRuntime
{
    private const string PrimaryMirrorSnowLumaImage = "ghcr.1ms.run/zhx57/snowluma:latest";
    private const string BackupMirrorSnowLumaImage = "ghcr.chenby.cn/zhx57/snowluma:latest";
    private const string OfficialSnowLumaImage = "ghcr.io/zhx57/snowluma:latest";
    private const string LegacyMirrorSnowLumaImage = "ghcr.nju.edu.cn/zhx57/snowluma:latest";

    internal static bool IsCommunitySnowLumaImage(string? image)
    {
        var trimmed = image?.Trim();
        if (string.IsNullOrEmpty(trimmed)) return false;
        return trimmed is OfficialSnowLumaImage or PrimaryMirrorSnowLumaImage or BackupMirrorSnowLumaImage or LegacyMirrorSnowLumaImage
            || trimmed.Contains("/zhx57/snowluma", StringComparison.OrdinalIgnoreCase);
    }
    private const string AffectedSnowLumaImageId = "sha256:0da99e4b5e1cf9649c187ea03857779259e2e3b4f75ab47f22a023a359cc9d3b";
    private const string PrepareQqDirectories = """
        if ! id snowluma >/dev/null 2>&1; then exit 0; fi
        home="$(getent passwd snowluma | cut -d: -f6)"
        if [ "$home" != /app ] || [ ! -d "$home/.local/share" ]; then exit 0; fi
        uid="$(id -u snowluma)"
        gid="$(id -g snowluma)"
        storage="$home/.local/share/qq-files"
        for folder in Documents Downloads; do
            path="$home/$folder"
            if [ -e "$path" ] || [ -L "$path" ]; then continue; fi
            if [ -L "$storage" ]; then exit 0; fi
            if [ ! -d "$storage" ]; then install -d -m 700 -o "$uid" -g "$gid" "$storage"; fi
            target="$storage/$folder"
            if [ -L "$target" ]; then continue; fi
            if [ ! -d "$target" ]; then install -d -m 700 -o "$uid" -g "$gid" "$target"; fi
            ln -s "$target" "$path"
        done
        user_dirs="$home/.config/user-dirs.dirs"
        if [ -d "$home/.config" ] && [ ! -e "$user_dirs" ] && [ ! -L "$user_dirs" ]; then
            if (umask 077; set -C; printf '%s\n' 'XDG_DOCUMENTS_DIR="$HOME/Documents"' 'XDG_DOWNLOAD_DIR="$HOME/Downloads"' > "$user_dirs"); then
                chown "$uid:$gid" "$user_dirs"
            fi
        fi
        """;

    private Task<string> CreateSnowLumaContainerAsync(string docker, string image, CancellationToken cancellation)
    {
        // This image runs Xvfb and assigns ptrace to its Node executable.
        // Its base image already uses UID and GID 1000 for the node account.
        string[] compatibility = IsCommunitySnowLumaImage(image)
            ? ["--cap-add=SYS_PTRACE", "--shm-size=1g", "-e", "SNOWLUMA_UID=10001", "-e", "SNOWLUMA_GID=10001",
               "-e", "SNOWLUMA_SCREEN=0 1920x1080x24"]
            : [];
        return ChangeContainerStateAsync(docker, ["run", "-d", "--name", DesktopSettings.Container,
            "--label", UninstallCleanup.OwnerLabel + "=" + UninstallCleanup.OwnerValue,
            "--security-opt", "seccomp=unconfined", "--ulimit", "core=0:0", "--add-host=host.docker.internal:host-gateway",
            ..compatibility, "-e", "VNC_PASSWD",
            ..UninstallCleanup.Volumes.SelectMany(volume => new[] { "-v", volume.Name + ":" + volume.Destination }),
            "-p", "127.0.0.1:3000:3000", "-p", "127.0.0.1:3001:3001", "-p", "127.0.0.1:5099:5099",
            "-p", "127.0.0.1:6081:6081", image],
            cancellation, environment: new() { ["VNC_PASSWD"] = settings.VncPassword });
    }

    private async Task<string> EnsureSnowLumaRunningAsync(string docker, (string Id, string State) owned,
        CancellationToken cancellation, Action<SetupProgress>? progress = null)
    {
        if (owned.State == "paused")
            await ChangeContainerStateAsync(docker, ["unpause", owned.Id], cancellation);
        if (owned.State is "created" or "exited")
        {
            var affectedImage = await GetRepairableImageAsync(docker, owned.Id, cancellation);
            if (affectedImage is not null)
                return await RepairSnowLumaContainerAsync(docker, owned.Id, affectedImage, cancellation, progress);
            await ChangeContainerStateAsync(docker, ["start", owned.Id], cancellation);
        }
        await WaitForSnowLumaAsync(docker, owned.Id, cancellation);
        return owned.Id;
    }

    private static async Task<string?> GetRepairableImageAsync(string docker, string id, CancellationToken cancellation)
    {
        var detail = await DockerAsync(docker, ["inspect", "--format",
            "{{.State.ExitCode}} {{.Image}} {{.Config.Image}}", id], cancellation: cancellation);
        var properties = detail.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (properties is not ["4", AffectedSnowLumaImageId, var configImage] || !IsCommunitySnowLumaImage(configImage)) return null;

        return await HasWorkBuddyMountsAsync(docker, id, cancellation) ? properties[2] : null;
    }

    private static async Task<bool> HasWorkBuddyMountsAsync(string docker, string id, CancellationToken cancellation)
    {
        var mountsJson = await DockerAsync(docker, ["inspect", "--format", "{{json .Mounts}}", id],
            cancellation: cancellation);
        using var mounts = JsonDocument.Parse(mountsJson);
        var bound = mounts.RootElement.EnumerateArray().ToArray();
        var expected = UninstallCleanup.Volumes.All(volume => bound.Any(mount =>
            mount.GetProperty("Type").GetString() == "volume" &&
            mount.GetProperty("Name").GetString() == volume.Name &&
            mount.GetProperty("Destination").GetString() == volume.Destination));
        return expected && bound.Length == UninstallCleanup.Volumes.Length;
    }

    private async Task<string> RepairSnowLumaContainerAsync(string docker, string oldId, string image,
        CancellationToken cancellation, Action<SetupProgress>? progress)
    {
        progress?.Invoke(new("正在修复 SnowLuma 启动设置，并复用原有数据卷…"));
        var backup = DesktopSettings.Container + "-before-uid-fix-" + oldId[..12];
        await ChangeContainerStateAsync(docker, ["rename", oldId, backup], cancellation);
        string newId;
        try
        {
            newId = (await CreateSnowLumaContainerAsync(docker, image, cancellation)).Trim();
            await WaitForSnowLumaAsync(docker, newId, cancellation);
        }
        catch
        {
            var replacement = await FindOwnedSnowLumaAsync(docker, CancellationToken.None);
            if (replacement is { } failed && failed.Id != oldId)
                await ChangeContainerStateAsync(docker, ["rm", "--force", failed.Id], CancellationToken.None);
            await ChangeContainerStateAsync(docker, ["rename", oldId, DesktopSettings.Container], CancellationToken.None);
            throw;
        }

        // Docker keeps named volumes when removing a stopped container without -v.
        try { await ChangeContainerStateAsync(docker, ["rm", oldId], CancellationToken.None); }
        catch (IOException error)
        {
            WindowsDependencySetup.Log(Path.Combine(LogsDirectory, "docker-lifecycle.log"),
                $"原容器已保留为 {backup}。{error.Message}");
        }
        return newId;
    }

    private static async Task WaitForSnowLumaAsync(string docker, string id, CancellationToken cancellation)
    {
        // docker start/run returns before the entrypoint finishes its initial setup.
        for (int attempt = 0; attempt < 3; attempt++)
        {
            await Task.Delay(350, cancellation);
            var state = (await DockerAsync(docker, ["inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", id],
                cancellation: cancellation, timeout: EngineProbeTimeout)).Trim().Split(' ');
            if (state is ["running", _]) continue;
            var reason = state is [_, "4"]
                ? "当前镜像的用户组可能冲突。请在「虚拟机与容器」重新准备 SnowLuma。"
                : "请在安装向导检测 WSL 轻量引擎（WorkBuddySnowLuma）状态，或重新准备 SnowLuma。";
            throw new IOException($"SnowLuma 启动后退出（{string.Join(" ", state)}）。{reason}");
        }
        await EnsureQqStorageAsync(docker, id, cancellation);
    }

    private static async Task EnsureQqStorageAsync(string docker, string id, CancellationToken cancellation)
    {
        var image = await DockerAsync(docker, ["inspect", "--format", "{{.Config.Image}}", id],
            cancellation: cancellation);
        if (!IsCommunitySnowLumaImage(image)) return;
        var script = PrepareQqDirectories.Replace("\r\n", "\n") + "\n";
        await DockerAsync(docker, ["exec", "-i", "--user", "0", id, "sh", "-eu", "-s"],
            stdin: script, cancellation: cancellation);
    }

    internal static async Task<(bool EngineReady, bool ContainerRunning, string? ContainerImage)> ProbeSnowLumaStateAsync(
        CancellationToken cancellation = default)
    {
        if (ResolveDockerCommand() is not { } docker || !WslEngineSetup.IsDistroRegistered())
            return (false, false, null);
        var wslStatus = await WslEngineSetup.InspectWslAsync(cancellation);
        if (!wslStatus.IsModernWsl || !wslStatus.DistroInstalled || !wslStatus.EngineReady)
            return (false, false, null);
        var owned = await FindOwnedSnowLumaAsync(docker, cancellation);
        if (owned is not { State: "running" } running)
            return (true, false, null);
        var image = await TryDockerAsync(docker, ["inspect", "--format", "{{.Config.Image}}", running.Id],
            cancellation: cancellation, timeout: EngineProbeTimeout);
        return (true, true, string.IsNullOrWhiteSpace(image) ? null : image.Trim());
    }
}
