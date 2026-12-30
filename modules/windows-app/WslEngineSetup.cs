using System.ComponentModel;
using System.Diagnostics;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace WorkBuddyQQGateway;

internal static partial class WslEngineSetup
{
    internal sealed record WslStatus(
        bool Installed,
        bool IsModernWsl,
        string? WslVersion,
        string? KernelVersion,
        bool DistroInstalled,
        bool EngineReady,
        string Summary);

    private const string AlpineBranch = "v3.21";
    private const string AlpineArchive = "alpine-minirootfs-3.21.10-x86_64.tar.gz";
    private const string AlpineSha256 = "d225c786541b5ae5ba006ef541701d9ecc7e732bd16317c08adfb93212345efa";
    private const string WslLxssKey = @"Software\Microsoft\Windows\CurrentVersion\Lxss";
    private const string DockerdStartScriptPath = "/usr/local/bin/workbuddy-dockerd-start.sh";

    private static readonly SemaphoreSlim EngineGate = new(1);
    private static readonly object KeepAliveLock = new();
    private static Process? keepAliveProcess;
    private static bool engineConfigSynced;

    private static readonly InstallerSource[] AlpineSources =
    [
        new("南京大学 Alpine 镜像", $"https://mirrors.nju.edu.cn/alpine/{AlpineBranch}/releases/x86_64/{AlpineArchive}"),
        new("清华大学 Alpine 镜像", $"https://mirrors.tuna.tsinghua.edu.cn/alpine/{AlpineBranch}/releases/x86_64/{AlpineArchive}"),
        new("Alpine 官方源", $"https://dl-cdn.alpinelinux.org/alpine/{AlpineBranch}/releases/x86_64/{AlpineArchive}")
    ];

    private static readonly (string Name, string BaseUrl)[] ApkMirrors =
    [
        ("南京大学 Alpine 软件源", $"https://mirrors.nju.edu.cn/alpine/{AlpineBranch}"),
        ("清华大学 Alpine 软件源", $"https://mirrors.tuna.tsinghua.edu.cn/alpine/{AlpineBranch}"),
        ("Alpine 官方软件源", $"https://dl-cdn.alpinelinux.org/alpine/{AlpineBranch}")
    ];

    private const string WslConfContent = """
        [automount]
        enabled=true
        root=/mnt/
        [interop]
        enabled=false
        appendWindowsPath=false
        """;

    private const string DaemonJsonContent = """
        {
          "storage-driver": "overlay2",
          "log-driver": "json-file",
          "log-opts": {
            "max-size": "20m",
            "max-file": "3"
          },
          "default-ulimits": {
            "core": {
              "Name": "core",
              "Hard": 0,
              "Soft": 0
            }
          }
        }
        """;

    private const string DockerdStartScript = """
        #!/bin/sh
        set -eu

        # Keep limits local to the daemon and its containers. Do not change
        # the kernel-wide crash handler used by other distributions.
        ulimit -c 0

        configure_host_bridge() {
          docker0_ip="$(ip -4 addr show docker0 2>/dev/null | awk '/inet / {print $2; exit}' | cut -d/ -f1 || true)"
          if [ -z "$docker0_ip" ]; then
            return 0
          fi
          mode="$(wslinfo --networking-mode 2>/dev/null || echo nat)"
          if [ "$mode" = "mirrored" ]; then
            target="127.0.0.1"
            sysctl -w net.ipv4.conf.docker0.route_localnet=1 >/dev/null 2>&1 || true
          else
            target="$(ip route show default 2>/dev/null | awk '/default/ {print $3; exit}' || true)"
          fi
          if [ -z "$target" ]; then
            return 0
          fi
          iptables -t nat -D PREROUTING -i docker0 -d "$docker0_ip" -p tcp --dport 3791 -j DNAT --to-destination "${target}:3791" 2>/dev/null || true
          iptables -t nat -A PREROUTING -i docker0 -d "$docker0_ip" -p tcp --dport 3791 -j DNAT --to-destination "${target}:3791" 2>/dev/null || true
        }

        if docker info --format '{{.OSType}}' 2>/dev/null | grep -qi '^linux$'; then
          configure_host_bridge
          exit 0
        fi

        mkdir -p /var/log /var/run
        if [ -f /var/run/docker.pid ] && ! kill -0 "$(cat /var/run/docker.pid 2>/dev/null)" 2>/dev/null; then
          rm -f /var/run/docker.pid /var/run/docker.sock
        fi
        if ! pidof dockerd >/dev/null 2>&1; then
          setsid /usr/bin/dockerd >/var/log/workbuddy-dockerd.log 2>&1 </dev/null &
        fi

        i=0
        while [ "$i" -lt 50 ]; do
          if docker info --format '{{.OSType}}' 2>/dev/null | grep -qi '^linux$'; then
            configure_host_bridge
            exit 0
          fi
          i=$((i + 1))
          sleep 0.5
        done

        tail -n 40 /var/log/workbuddy-dockerd.log >&2 2>/dev/null || true
        exit 1
        """;

    internal static string WslExecutable => Path.Combine(Environment.SystemDirectory, "wsl.exe");
    internal static string EngineDirectory => Path.Combine(DesktopSettings.DataDirectory, "wsl");
    private static string LogFile => Path.Combine(GatewayRuntime.LogsDirectory, "wsl-engine.log");

    internal static bool HasSystemWsl() => File.Exists(WslExecutable);

    internal static string[] OtherWslUsers()
    {
        var names = new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using var root = Registry.CurrentUser.OpenSubKey(WslLxssKey);
            foreach (var id in root?.GetSubKeyNames() ?? Array.Empty<string>())
            {
                using var distro = root!.OpenSubKey(id);
                if (distro?.GetValue("DistributionName") is string name && name != DesktopSettings.WslDistro)
                    names.Add(name);
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            names.Add("无法读取其他发行版清单");
        }
        var programs = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs");
        foreach (var location in new[] { programs, local })
        {
            if (File.Exists(Path.Combine(location, "Docker", "Docker", "Docker Desktop.exe"))) names.Add("Docker Desktop");
            if (Directory.Exists(Path.Combine(location, "Rancher Desktop"))) names.Add("Rancher Desktop");
            if (Directory.Exists(Path.Combine(location, "Podman Desktop"))) names.Add("Podman Desktop");
            if (Directory.Exists(Path.Combine(location, "Doubao QQ Gateway"))) names.Add("豆包网关");
        }
        return names.ToArray();
    }

    internal static bool IsDistroRegistered()
    {
        try
        {
            using var root = Registry.CurrentUser.OpenSubKey(WslLxssKey);
            if (root is null) return false;
            foreach (var subKeyName in root.GetSubKeyNames())
            {
                using var distroKey = root.OpenSubKey(subKeyName);
                var name = distroKey?.GetValue("DistributionName") as string;
                if (string.Equals(name, DesktopSettings.WslDistro, StringComparison.Ordinal))
                    return true;
            }
            return false;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            return false;
        }
    }

    internal static async Task<WslStatus> InspectWslAsync(CancellationToken cancellation = default)
    {
        if (!File.Exists(WslExecutable))
        {
            return new WslStatus(
                Installed: false,
                IsModernWsl: false,
                WslVersion: null,
                KernelVersion: null,
                DistroInstalled: false,
                EngineReady: false,
                Summary: "未找到 wsl.exe（需要 Windows 10 2004 及以上版本）。");
        }

        bool installed = false;
        bool isModern = false;
        string? wslVersion = null;
        string? kernelVersion = null;

        try
        {
            var versionOutput = await RunWslAsync(["--version"], TimeSpan.FromSeconds(5), cancellation);
            (wslVersion, kernelVersion) = ParseWslVersionOutput(versionOutput);
            if (!string.IsNullOrEmpty(wslVersion))
            {
                installed = true;
                isModern = true;
            }
        }
        catch (IOException)
        {
            // Older in-box WSL does not support --version; fall back to --status.
        }

        if (!isModern)
        {
            try
            {
                var statusOutput = await RunWslAsync(["--status"], TimeSpan.FromSeconds(5), cancellation);
                installed = !string.IsNullOrWhiteSpace(statusOutput);
                (_, kernelVersion) = ParseWslVersionOutput(statusOutput);
            }
            catch (IOException)
            {
                installed = false;
            }
        }

        bool distroInstalled = installed && await HasDistroAsync(cancellation);
        bool engineReady = false;
        if (distroInstalled && HasOwnedEngineDirectory() && await IsDistroRunningAsync(cancellation))
        {
            engineReady = await ProbeDockerInfoAsync(TimeSpan.FromSeconds(4), cancellation);
        }

        string summary;
        if (!installed)
        {
            summary = "未安装 WSL 2（请先点击「安装 / 更新最新 WSL」）";
        }
        else if (!isModern)
        {
            summary = "检测到旧版 WSL（需先点击「安装 / 更新最新 WSL」升级到新版 WSL 2）";
        }
        else
        {
            var verPart = $"WSL {wslVersion}";
            if (!string.IsNullOrEmpty(kernelVersion)) verPart += $" · 内核 {kernelVersion}";
            var statePart = engineReady
                ? "轻量引擎运行中"
                : distroInstalled
                    ? "轻量引擎已安装（未启动）"
                    : "尚未安装轻量引擎";
            summary = $"{verPart} · {statePart}";
        }

        return new WslStatus(installed, isModern, wslVersion, kernelVersion, distroInstalled, engineReady, summary);
    }

    internal static async Task<string> InstallOrUpdateWslAsync(Action<SetupProgress> progress, CancellationToken cancellation = default)
    {
        if (!File.Exists(WslExecutable))
            throw new InvalidOperationException("当前系统未找到 wsl.exe，无法自动安装 WSL 2。请升级到 Windows 10 2004 或 Windows 11。");

        progress(new("正在检测当前 WSL 状态…"));
        var status = await InspectWslAsync(cancellation);

        int exitCode;
        if (!status.Installed || !status.IsModernWsl)
        {
            progress(new("请在管理员授权弹窗中确认安装最新版 WSL 2…"));
            exitCode = await RunElevatedWslAsync(["--install", "--no-distribution", "--web-download"], cancellation);
            if (exitCode is not (0 or 3010 or 1641))
            {
                WindowsDependencySetup.Log(LogFile, $"wsl --install --web-download exited with 0x{exitCode:X8}, retrying without --web-download");
                progress(new("正在尝试通过系统组件安装 WSL 2…"));
                exitCode = await RunElevatedWslAsync(["--install", "--no-distribution"], cancellation);
            }
        }
        else
        {
            progress(new("请在管理员授权弹窗中确认更新 WSL 2 到最新版…"));
            exitCode = await RunElevatedWslAsync(["--update", "--web-download"], cancellation);
            if (exitCode is not (0 or 3010 or 1641))
            {
                WindowsDependencySetup.Log(LogFile, $"wsl --update --web-download exited with 0x{exitCode:X8}, retrying without --web-download");
                progress(new("正在尝试默认通道更新 WSL 2…"));
                exitCode = await RunElevatedWslAsync(["--update"], cancellation);
            }
        }

        if (exitCode is 3010 or 1641)
            return "WSL 2 安装/更新已完成，需要重启 Windows 后生效。请重启电脑后再回来继续。";

        if (exitCode != 0)
            throw new IOException($"WSL 安装或更新未完成（退出码 0x{exitCode:X8}）。请确认已开启虚拟化支持并重试。");

        progress(new("正在将默认 WSL 版本设为 WSL 2…"));
        try
        {
            await RunWslAsync(["--set-default-version", "2"], TimeSpan.FromSeconds(15), cancellation);
        }
        catch (IOException error)
        {
            WindowsDependencySetup.Log(LogFile, "wsl --set-default-version 2: " + error.Message);
        }

        var updated = await InspectWslAsync(cancellation);
        return updated.IsModernWsl
            ? $"最新 WSL 2 已就绪（{updated.Summary}）。"
            : "WSL 安装/更新命令已完成。如果刚启用虚拟化组件，请重启 Windows 后再点击「检测 WSL」。";
    }

    internal static async Task<string> InstallEngineAsync(Action<SetupProgress> progress, CancellationToken cancellation = default)
    {
        await EngineGate.WaitAsync(cancellation);
        try
        {
            progress(new("正在检查最新版 WSL 2…"));
            var status = await InspectWslAsync(cancellation);
            if (!status.Installed || !status.IsModernWsl)
                throw new InvalidOperationException("请先点击「安装 / 更新最新 WSL」安装或升级到最新版 WSL 2，再安装轻量容器引擎。");

            if (await HasDistroAsync(cancellation) || IsDistroRegistered())
            {
                progress(new("复用已有的 WorkBuddySnowLuma，保留容器与 QQ 数据卷。"));
                if (!HasOwnedEngineDirectory())
                    throw new IOException("同名 WSL 实例的目录与本应用不符，已停止配置。");
                // A previous import can have succeeded just before apk lost its connection.
                // Repair in place without replacing the virtual disk or reconfiguring a healthy distro.
                var ready = await RunWslInDistroAsync(["sh", "-c",
                    "if command -v dockerd >/dev/null && command -v docker >/dev/null; then echo ready; else echo incomplete; fi"],
                    TimeSpan.FromSeconds(20), cancellation);
                if (ready.Trim() == "incomplete")
                {
                    progress(new("正在继续上次中断的 Docker 安装…"));
                    await WriteLinuxFileAsync("/etc/wsl.conf", WslConfContent, executable: false, cancellation);
                    await InstallDockerPackagesAsync(progress, cancellation);
                    engineConfigSynced = false;
                }
                await EnsureRunningCoreAsync(progress, cancellation);
                return "已有的 WorkBuddySnowLuma 已就绪。";
            }
            if (Directory.Exists(DesktopSettings.DataDirectory) &&
                File.GetAttributes(DesktopSettings.DataDirectory).HasFlag(FileAttributes.ReparsePoint))
                throw new IOException("网关目录是链接，已停止配置。");
            if (Directory.Exists(EngineDirectory) && (File.GetAttributes(EngineDirectory).HasFlag(FileAttributes.ReparsePoint)
                || Directory.EnumerateFileSystemEntries(EngineDirectory).Any()))
                throw new IOException("检测到已有的轻量引擎文件或链接，请先核对 WSL 注册状态和虚拟磁盘。");

            Directory.CreateDirectory(GatewayRuntime.RuntimeDirectory);
            using var staging = new InstallerStaging(GatewayRuntime.RuntimeDirectory, LogFile);
            var archivePath = Path.Combine(staging.DirectoryPath, AlpineArchive);
            await InstallerSources.DownloadAsync(archivePath, AlpineSha256, AlpineSources, progress, LogFile,
                TimeSpan.FromMinutes(3), cancellation);

            StopKeepAlive();
            engineConfigSynced = false;
            Directory.CreateDirectory(EngineDirectory);
            if (IsDistroRegistered() || File.GetAttributes(EngineDirectory).HasFlag(FileAttributes.ReparsePoint)
                || Directory.EnumerateFileSystemEntries(EngineDirectory).Any())
                throw new IOException("下载期间轻量引擎目录或注册状态发生变化，已停止导入。");

            progress(new("正在创建极简 Alpine WSL 2 容器引擎…"));
            try
            {
                await RunWslAsync(["--import", DesktopSettings.WslDistro, EngineDirectory, archivePath, "--version", "2"],
                    TimeSpan.FromMinutes(2), cancellation);
            }
            catch (IOException error)
            {
                throw new IOException($"创建 WSL 2 轻量引擎失败。请确认已启用「虚拟机平台」并在 BIOS 开启硬件虚拟化。\n{error.Message}", error);
            }

            if (!HasOwnedEngineDirectory()) throw new IOException("无法核对新实例的安装目录，已停止配置。");
            progress(new("正在配置 WSL 引擎环境…"));
            await WriteLinuxFileAsync("/etc/wsl.conf", WslConfContent, executable: false, cancellation);

            progress(new("正在安装轻量 Docker 引擎组件（约需 20–60 秒）…"));
            await InstallDockerPackagesAsync(progress, cancellation);

            progress(new("正在写入 Docker 引擎与自启脚本…"));
            await WriteLinuxFileAsync("/etc/docker/daemon.json", DaemonJsonContent, executable: false, cancellation);
            await WriteLinuxFileAsync(DockerdStartScriptPath, DockerdStartScript, executable: true, cancellation);
            engineConfigSynced = true;

            progress(new("正在应用 WSL 配置并首次启动轻量引擎…"));
            await RunWslAsync(["--terminate", DesktopSettings.WslDistro], TimeSpan.FromSeconds(15), cancellation);
            await EnsureRunningCoreAsync(progress, cancellation);

            if (!await ProbeDockerInfoAsync(TimeSpan.FromSeconds(5), cancellation))
                throw new IOException("轻量容器引擎已导入，但 Docker 守护进程未通过连通性校验。请查看 wsl-engine.log。");

            return "WSL 轻量容器引擎（WorkBuddySnowLuma）已安装并启动就绪。";
        }
        finally
        {
            EngineGate.Release();
        }
    }

    internal static async Task<bool> EnsureRunningAsync(Action<SetupProgress>? progress = null, CancellationToken cancellation = default, bool cleanDumps = true)
    {
        await EngineGate.WaitAsync(cancellation);
        try
        {
            if (cleanDumps) _ = Task.Run(() => CleanupQqCrashDumps());
            return await EnsureRunningCoreAsync(progress, cancellation);
        }
        finally
        {
            EngineGate.Release();
        }
    }

    internal static async Task StopAsync()
    {
        await EngineGate.WaitAsync();
        try
        {
            if (!HasOwnedEngineDirectory()) return;
            if (await HasDistroAsync(CancellationToken.None) && await IsDistroRunningAsync(CancellationToken.None))
            {
                try
                {
                    await RunWslInDistroAsync(["sh", "-c",
                        "pid=$(pidof dockerd 2>/dev/null || true); if [ -n \"$pid\" ]; then kill -TERM $pid 2>/dev/null || true; i=0; while [ $i -lt 10 ] && kill -0 $pid 2>/dev/null; do i=$((i+1)); sleep 0.5; done; fi"],
                        TimeSpan.FromSeconds(8), CancellationToken.None);
                }
                catch (IOException error)
                {
                    WindowsDependencySetup.Log(LogFile, "Graceful dockerd stop skipped: " + error.Message);
                }
            }

            StopKeepAlive();

            if (await HasDistroAsync(CancellationToken.None) || IsDistroRegistered())
            {
                try
                {
                    await RunWslAsync(["--terminate", DesktopSettings.WslDistro], TimeSpan.FromSeconds(15), CancellationToken.None);
                }
                catch (IOException error)
                {
                    WindowsDependencySetup.Log(LogFile, "wsl --terminate failed: " + error.Message);
                }
            }
        }
        finally
        {
            EngineGate.Release();
        }
    }

    internal static async Task<string> DetectAsync(CancellationToken cancellation = default)
    {
        var status = await InspectWslAsync(cancellation);
        if (!status.Installed || !status.IsModernWsl)
            return "尚未安装最新版 WSL 2。请先点击「安装 / 更新最新 WSL」。";
        if (!status.DistroInstalled)
            return "WSL 2 已就绪，但尚未安装轻量容器引擎。请点击「一键安装 WSL 轻量引擎」。";
        if (!HasOwnedEngineDirectory()) return "同名实例的安装目录与网关不符，已停止配置。";
        if (!status.EngineReady)
            return "已安装 WorkBuddySnowLuma，但轻量引擎尚未启动。请点击「启动并检测轻量引擎」。";
        return $"WSL 轻量容器引擎（{DesktopSettings.WslDistro}）已就绪。";
    }

    // A distro can be imported by the user under the same name. Only unregister
    // a distro whose registry entry points at this wizard's own data directory.
    internal static bool HasOwnedEngineDirectory()
    {
        using var root = Registry.CurrentUser.OpenSubKey(WslLxssKey);
        if (root is null || !Directory.Exists(EngineDirectory)
            || File.GetAttributes(DesktopSettings.DataDirectory).HasFlag(FileAttributes.ReparsePoint)
            || File.GetAttributes(EngineDirectory).HasFlag(FileAttributes.ReparsePoint)) return false;
        foreach (var key in root.GetSubKeyNames())
        {
            using var distro = root.OpenSubKey(key);
            if (distro?.GetValue("DistributionName") as string != DesktopSettings.WslDistro) continue;
            if (distro.GetValue("BasePath") is not string path) return false;
            if (path.StartsWith(@"\\?\", StringComparison.Ordinal)) path = path[4..];
            return string.Equals(Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)),
                Path.GetFullPath(EngineDirectory), StringComparison.OrdinalIgnoreCase);
        }
        return false;
    }

    internal static async Task UninstallAsync(CancellationToken cancellation = default)
    {
        await EngineGate.WaitAsync(cancellation);
        try
        {
            StopKeepAlive();
            engineConfigSynced = false;
            // An unregistered disk may belong to a different installation. Preserve it.
            if (!await HasDistroAsync(cancellation) && !IsDistroRegistered())
            {
                if (Directory.Exists(EngineDirectory) && Directory.EnumerateFileSystemEntries(EngineDirectory).Any())
                    throw new IOException("发现未注册的虚拟磁盘，无法核对归属，已保留。");
                return;
            }
            if (!HasOwnedEngineDirectory()) throw new IOException("无法核对 WSL 实例的安装目录，已拒绝注销。");
            try { await RunWslAsync(["--terminate", DesktopSettings.WslDistro], TimeSpan.FromSeconds(15), cancellation); }
            catch (IOException) { }
            await RunWslAsync(["--unregister", DesktopSettings.WslDistro], TimeSpan.FromSeconds(30), cancellation);
            await CleanEngineDirectoryAsync(cancellation);
        }
        finally
        {
            EngineGate.Release();
        }
    }

    internal static async Task UninstallSystemWslAsync(CancellationToken cancellation = default)
    {
        // Re-check just before destructive work, even for a stale installer selection.
        var users = OtherWslUsers();
        if (users.Length > 0) throw new IOException("以下项目仍可能依赖 WSL，请保留系统 WSL：" + string.Join("、", users));
        if (IsDistroRegistered() || Directory.Exists(EngineDirectory)) await UninstallAsync(cancellation);
        if (!HasSystemWsl()) return;

        int exitCode = await RunElevatedWslAsync(["--uninstall"], cancellation);
        if (exitCode is 3010 or 1641)
            throw new IOException("Windows WSL 组件卸载需要重启 Windows。重启后生效。");
        if (exitCode == 0) return;

        WindowsDependencySetup.Log(LogFile, $"wsl --uninstall exited with 0x{exitCode:X8}, trying winget fallback");
        var winGet = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Microsoft", "WindowsApps", "winget.exe");
        if (File.Exists(winGet))
        {
            var start = new ProcessStartInfo(winGet) { UseShellExecute = true };
            start.ArgumentList.Add("uninstall");
            start.ArgumentList.Add("--id");
            start.ArgumentList.Add("Microsoft.WSL");
            start.ArgumentList.Add("--exact");
            start.ArgumentList.Add("--disable-interactivity");
            try
            {
                using var process = Process.Start(start) ?? throw new IOException("无法启动 winget 卸载 Windows WSL。");
                await process.WaitForExitAsync(cancellation);
                if (process.ExitCode is 3010 or 1641)
                    throw new IOException("Windows WSL 组件卸载需要重启 Windows。重启后生效。");
                if (process.ExitCode == 0) return;
                exitCode = process.ExitCode;
            }
            catch (Win32Exception error) when (error.NativeErrorCode == 1223)
            {
                throw new IOException("已取消管理员授权，未卸载 Windows WSL 组件。", error);
            }
        }

        throw new IOException($"卸载 Windows WSL 组件未完成（退出码 0x{exitCode:X8}）。请在 Windows「设置 → 应用 → 已安装的应用」中手动卸载「适用于 Linux 的 Windows 子系统」。");
    }

    private static async Task<bool> EnsureRunningCoreAsync(Action<SetupProgress>? progress, CancellationToken cancellation)
    {
        if (!File.Exists(WslExecutable))
            throw new InvalidOperationException("未找到 wsl.exe。请先安装最新版 WSL 2。");
        if (!await HasDistroAsync(cancellation) && !IsDistroRegistered())
            throw new InvalidOperationException("尚未安装 WSL 轻量容器引擎（WorkBuddySnowLuma）。请在安装向导中点击「一键安装 WSL 轻量引擎」。");

        if (!HasOwnedEngineDirectory()) throw new IOException("WSL 实例目录与本版不符，已停止启动。");
        bool alreadyReady = await IsDistroRunningAsync(cancellation)
            && await ProbeDockerInfoAsync(TimeSpan.FromSeconds(4), cancellation);

        if (!alreadyReady)
            progress?.Invoke(new("正在启动 WSL 轻量容器引擎…"));

        EnsureKeepAliveProcess();
        if (!engineConfigSynced)
        {
            try
            {
                await WriteLinuxFileAsync("/etc/docker/daemon.json", DaemonJsonContent, executable: false, cancellation);
                await WriteLinuxFileAsync(DockerdStartScriptPath, DockerdStartScript, executable: true, cancellation);
            }
            catch (IOException error)
            {
                if (!alreadyReady) StopKeepAlive();
                throw new IOException("写入轻量引擎配置失败，已保留虚拟磁盘，请重试。", error);
            }
            engineConfigSynced = true;
        }
        try
        {
            await RunWslInDistroAsync([DockerdStartScriptPath], TimeSpan.FromSeconds(35), cancellation);
        }
        catch (IOException error)
        {
            if (!alreadyReady) StopKeepAlive();
            throw new IOException($"WSL 轻量容器引擎启动失败。\n{error.Message}", error);
        }

        if (!await ProbeDockerInfoAsync(TimeSpan.FromSeconds(5), cancellation))
        {
            if (!alreadyReady) StopKeepAlive();
            throw new IOException("WSL 轻量容器引擎启动后未响应 Docker Linux API。");
        }

        return !alreadyReady;
    }

    private static void EnsureKeepAliveProcess()
    {
        lock (KeepAliveLock)
        {
            if (keepAliveProcess is not null)
            {
                try
                {
                    if (!keepAliveProcess.HasExited) return;
                }
                catch (Exception error) when (error is InvalidOperationException or Win32Exception) { }
                keepAliveProcess.Dispose();
                keepAliveProcess = null;
            }

            var start = new ProcessStartInfo(WslExecutable)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true
            };
            start.Environment["WSL_UTF8"] = "1";
            start.ArgumentList.Add("-d");
            start.ArgumentList.Add(DesktopSettings.WslDistro);
            start.ArgumentList.Add("-u");
            start.ArgumentList.Add("root");
            start.ArgumentList.Add("--");
            start.ArgumentList.Add("cat");
            var process = Process.Start(start) ?? throw new IOException("无法启动 WSL 轻量引擎保活会话。");
            keepAliveProcess = process;
        }
    }

    internal static void StopKeepAlive()
    {
        Process? current;
        lock (KeepAliveLock)
        {
            current = keepAliveProcess;
            keepAliveProcess = null;
        }
        if (current is null) return;
        try { current.StandardInput.Close(); }
        catch (Exception error) when (error is IOException or InvalidOperationException or ObjectDisposedException) { }
        try
        {
            if (!current.WaitForExit(600)) current.Kill(entireProcessTree: true);
        }
        catch (Exception error) when (error is InvalidOperationException or Win32Exception or NotSupportedException) { }
        current.Dispose();
    }

    private static async Task InstallDockerPackagesAsync(Action<SetupProgress> progress, CancellationToken cancellation)
    {
        var failures = new List<string>();
        foreach (var (name, baseUrl) in ApkMirrors)
        {
            cancellation.ThrowIfCancellationRequested();
            var label = failures.Count == 0 ? $"正在从{name}安装 Docker 组件" : $"正在切换到{name}安装 Docker 组件";
            progress(new(label + "…"));
            try
            {
                await WriteLinuxFileAsync("/etc/apk/repositories", $"{baseUrl}/main\n{baseUrl}/community\n",
                    executable: false, cancellation);
                var output = await RunWslInDistroAsync(["sh", "-eu", "-c",
                    "apk update && apk add --no-cache docker-engine docker-cli containerd iptables iptables-legacy ca-certificates"],
                    TimeSpan.FromMinutes(3), cancellation);
                WindowsDependencySetup.Log(LogFile, $"{name} apk install succeeded:\n{output}");
                return;
            }
            catch (IOException error)
            {
                failures.Add($"{name}：{error.Message}");
                WindowsDependencySetup.Log(LogFile, $"{name} apk install failed: {error.Message}");
            }
        }
        throw new IOException("安装 Docker 引擎组件失败（请检查网络连接）：\n" + string.Join(Environment.NewLine, failures));
    }

    private static Task WriteLinuxFileAsync(string path, string content, bool executable, CancellationToken cancellation)
    {
        var normalized = content.Replace("\r\n", "\n").TrimEnd('\n') + "\n";
        var mode = executable ? "755" : "644";
        var script = $"mkdir -p \"$(dirname '{path}')\" && cat > '{path}' && chmod {mode} '{path}'\n";
        return GatewayRuntime.RunAsync(WslExecutable,
            ["-d", DesktopSettings.WslDistro, "-u", "root", "--", "sh", "-eu", "-c", script],
            stdin: normalized,
            environment: new() { ["WSL_UTF8"] = "1" },
            cancellation: cancellation,
            timeout: TimeSpan.FromSeconds(15));
    }

    private static async Task<bool> HasDistroAsync(CancellationToken cancellation)
    {
        try
        {
            var list = await RunWslAsync(["--list", "--quiet"], TimeSpan.FromSeconds(5), cancellation);
            return Lines(list).Contains(DesktopSettings.WslDistro, StringComparer.Ordinal);
        }
        catch (IOException)
        {
            return IsDistroRegistered();
        }
    }

    internal static async Task<bool> IsDistroRunningAsync(CancellationToken cancellation)
    {
        try
        {
            var list = await RunWslAsync(["--list", "--running", "--quiet"], TimeSpan.FromSeconds(5), cancellation);
            return Lines(list).Contains(DesktopSettings.WslDistro, StringComparer.Ordinal);
        }
        catch (IOException)
        {
            return false;
        }
    }

    private static async Task<bool> ProbeDockerInfoAsync(TimeSpan timeout, CancellationToken cancellation)
    {
        try
        {
            var output = await RunWslInDistroAsync(["docker", "info", "--format", "{{.OSType}}"], timeout, cancellation);
            return output.Trim().Equals("linux", StringComparison.OrdinalIgnoreCase);
        }
        catch (IOException)
        {
            return false;
        }
    }

    private static Task<string> RunWslAsync(string[] args, TimeSpan timeout, CancellationToken cancellation) =>
        GatewayRuntime.RunAsync(WslExecutable, args, environment: new() { ["WSL_UTF8"] = "1" },
            cancellation: cancellation, timeout: timeout);

    private static Task<string> RunWslInDistroAsync(string[] commandArgs, TimeSpan timeout, CancellationToken cancellation) =>
        RunWslAsync(["-d", DesktopSettings.WslDistro, "-u", "root", "--", ..commandArgs], timeout, cancellation);

    private static async Task<int> RunElevatedWslAsync(string[] args, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        var start = new ProcessStartInfo(WslExecutable)
        {
            UseShellExecute = true,
            Verb = "runas"
        };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        try
        {
            using var process = Process.Start(start) ?? throw new IOException("无法启动 wsl.exe 安装程序。");
            await process.WaitForExitAsync(cancellation);
            return process.ExitCode;
        }
        catch (Win32Exception error) when (error.NativeErrorCode == 1223)
        {
            throw new IOException("已取消管理员授权，未继续安装或更新 WSL。", error);
        }
    }

    private static async Task CleanEngineDirectoryAsync(CancellationToken cancellation)
    {
        if (!Directory.Exists(EngineDirectory)) return;
        if (File.GetAttributes(EngineDirectory).HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("引擎目录是链接，已拒绝清理。");
        for (int attempt = 0; attempt < 5; attempt++)
        {
            cancellation.ThrowIfCancellationRequested();
            try
            {
                ClearReadOnlyAttributes(EngineDirectory);
                Directory.Delete(EngineDirectory, recursive: true);
                return;
            }
            catch (IOException) when (attempt < 4)
            {
                await Task.Delay(350, cancellation);
            }
            catch (UnauthorizedAccessException) when (attempt < 4)
            {
                await Task.Delay(350, cancellation);
            }
        }
    }

    private static void ClearReadOnlyAttributes(string directory)
    {
        var stack = new Stack<DirectoryInfo>();
        stack.Push(new DirectoryInfo(directory));
        while (stack.TryPop(out var dir))
        {
            foreach (var entry in dir.EnumerateFileSystemInfos())
            {
                if (entry.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                if (entry.Attributes.HasFlag(FileAttributes.ReadOnly))
                    entry.Attributes &= ~FileAttributes.ReadOnly;
                if (entry is DirectoryInfo child) stack.Push(child);
            }
        }
        var root = new DirectoryInfo(directory);
        if (root.Attributes.HasFlag(FileAttributes.ReadOnly))
            root.Attributes &= ~FileAttributes.ReadOnly;
    }

    internal static (string? WslVersion, string? KernelVersion) ParseWslVersionOutput(string output)
    {
        string? wsl = null;
        string? kernel = null;
        foreach (var rawLine in Lines(output))
        {
            var line = rawLine.Trim();
            if (wsl is null && (line.StartsWith("WSL", StringComparison.OrdinalIgnoreCase) && !line.StartsWith("WSLg", StringComparison.OrdinalIgnoreCase)))
            {
                var match = VersionNumber().Match(line);
                if (match.Success) wsl = match.Value;
            }
            else if (kernel is null && (line.Contains("内核", StringComparison.Ordinal) || line.Contains("Kernel", StringComparison.OrdinalIgnoreCase)))
            {
                var match = VersionNumber().Match(line);
                if (match.Success) kernel = match.Value;
            }
        }
        return (wsl, kernel);
    }

    private static string[] Lines(string text) =>
        text.Replace("\0", "", StringComparison.Ordinal)
            .Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    internal static (int DeletedFiles, long FreedBytes) CleanupQqCrashDumps(bool preview = false)
    {
        var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var rawDir in new[]
        {
            Path.Combine(Path.GetTempPath(), "wsl-crashes"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Temp", "wsl-crashes")
        })
        {
            if (!string.IsNullOrWhiteSpace(rawDir))
            {
                try { dirs.Add(Path.GetFullPath(rawDir)); }
                catch (Exception error) when (error is ArgumentException or NotSupportedException or PathTooLongException) { }
            }
        }

        var (deletedFiles, freedBytes) = QqCrashDumps.Scan(dirs, preview);
        if (!preview && deletedFiles > 0)
            WindowsDependencySetup.Log(LogFile, $"Cleaned {deletedFiles} QQ WSL crash dump(s), freed {freedBytes} byte(s).");

        return (deletedFiles, freedBytes);
    }

    [GeneratedRegex(@"\d+(?:\.\d+){1,3}(?:-[A-Za-z0-9._-]+)?")]
    private static partial Regex VersionNumber();
}
