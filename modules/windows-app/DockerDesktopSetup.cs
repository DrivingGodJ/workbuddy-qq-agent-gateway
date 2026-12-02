using System.ComponentModel;
using System.Diagnostics;

namespace WorkBuddyQQGateway;

internal static class DockerDesktopSetup
{
    internal static bool IsRunning()
    {
        var processes = Process.GetProcessesByName("Docker Desktop");
        try { return processes.Length > 0; }
        finally { foreach (var process in processes) process.Dispose(); }
    }

    internal static async Task StopAsync()
    {
        if (!IsRunning()) return;
        var cli = GatewayRuntime.Docker ?? throw new InvalidOperationException("Docker Desktop 正在运行，但未找到 Docker CLI。");
        await GatewayRuntime.RunAsync(cli, ["desktop", "stop", "--timeout", "25"], timeout: TimeSpan.FromSeconds(30));
    }

    internal static async Task UninstallAsync()
    {
        if (GatewayRuntime.DockerDesktop is not { } desktop) return;
        var installer = Path.Combine(Path.GetDirectoryName(desktop)!, "Docker Desktop Installer.exe");
        if (!File.Exists(installer))
            throw new FileNotFoundException("未找到 Docker Desktop 官方卸载程序。请检查 Windows「已安装的应用」中的 Docker Desktop。");

        var start = new ProcessStartInfo(installer) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(installer)! };
        start.ArgumentList.Add("uninstall");
        try
        {
            using var process = Process.Start(start) ?? throw new IOException("无法打开 Docker Desktop 卸载程序。");
            await process.WaitForExitAsync();
            if (process.ExitCode is 3010 or 1641) throw new IOException("Docker Desktop 卸载需要重启 Windows。重启后可继续卸载网关。");
            if (process.ExitCode != 0 || GatewayRuntime.DockerDesktop is not null)
                throw new IOException($"Docker Desktop 官方卸载未完成（{process.ExitCode}）。请查看卸载窗口的提示。");
        }
        catch (Win32Exception error) when (error.NativeErrorCode == 1223)
        {
            throw new IOException("已取消 Docker Desktop 卸载。", error);
        }
    }

    public static async Task<string> InstallAsync(Action<SetupProgress> progress)
    {
        if (GatewayRuntime.DockerDesktop is not null) return "Docker Desktop 已安装。启动后可检测 Linux 引擎。";
        var log = Path.Combine(GatewayRuntime.LogsDirectory, "docker-setup.log");
        var winGet = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Microsoft", "WindowsApps", "winget.exe");
        using var staging = new InstallerStaging(GatewayRuntime.RuntimeDirectory, log);
        string installer;
        try
        {
            if (!File.Exists(winGet)) throw new IOException("未找到 Windows 程序包管理器。");
            const string download = "正在下载 Docker Desktop 官方安装包";
            progress(new(download + "…"));
            var output = await GatewayRuntime.RunAsync(winGet,
                ["download", "--id", "Docker.DockerDesktop", "--exact", "--source", "winget", "--architecture", "x64",
                    "--download-directory", staging.DirectoryPath, "--skip-dependencies", "--disable-interactivity"], 10,
                onOutputLine: SetupProgressOutput.ForWinGet(download, progress));
            WindowsDependencySetup.Log(log, output);
            var installers = Directory.GetFiles(staging.DirectoryPath, "*.exe");
            if (installers.Length != 1) throw new IOException("WinGet 未返回有效的 Docker Desktop 安装包。");
            installer = installers[0];
        }
        catch (Exception error) when (error is IOException or Win32Exception)
        {
            WindowsDependencySetup.Log(log, error.Message);
            return OpenStore();
        }

        progress(new("请在 Docker Desktop 安装窗口中继续。"));
        try
        {
            using var setup = Process.Start(new ProcessStartInfo(installer) { UseShellExecute = true })
                ?? throw new IOException("无法打开 Docker Desktop 安装程序。");
            await setup.WaitForExitAsync();
            WindowsDependencySetup.Log(log, "Docker Desktop installer exit code " + setup.ExitCode);
            if (setup.ExitCode == 1602) return "已取消 Docker Desktop 安装。可在此重新开始。";
            if (setup.ExitCode is 3010 or 1641) return "Docker Desktop 安装完成。请重启 Windows，再回来检测引擎。";
            if (GatewayRuntime.DockerDesktop is not null) return "已检测到 Docker Desktop。请打开 Docker Desktop，完成首次设置并检测 Linux 引擎。";
            if (setup.ExitCode == 0) return "安装命令已完成。请点击「检测 Linux 引擎」检查状态。";
            return $"Docker Desktop 安装未完成（0x{setup.ExitCode:X8}）。请查看安装窗口中的提示。";
        }
        catch (Win32Exception error) when (error.NativeErrorCode == 1223)
        {
            return "已取消 Docker Desktop 安装。可在此重新开始。";
        }
    }

    private static string OpenStore()
    {
        const string storeId = "XP8CBJ40XLBWKX";
        try { Process.Start(new ProcessStartInfo($"ms-windows-store://pdp/?ProductId={storeId}") { UseShellExecute = true }); }
        catch (Win32Exception)
        {
            Process.Start(new ProcessStartInfo($"https://apps.microsoft.com/detail/{storeId}") { UseShellExecute = true });
        }
        return "无法取得官方安装包，已打开 Docker Desktop 的微软商店页面。安装并启动后，可在此检测 Linux 引擎。";
    }

    public static string Launch()
    {
        var desktop = GatewayRuntime.DockerDesktop ?? throw new FileNotFoundException("请先安装 Docker Desktop。");
        Process.Start(new ProcessStartInfo(desktop) { UseShellExecute = true });
        return "已打开 Docker Desktop。等到 Linux 引擎启动后，点击「检测 Linux 引擎」。";
    }

    public static async Task<string> DetectAsync()
    {
        if (GatewayRuntime.Docker is not { } docker) return "未找到 Docker CLI。请完成安装和首次启动。";
        try
        {
            var engine = await GatewayRuntime.DockerAsync(docker, ["info", "--format", "{{.OSType}}"]);
            return engine.Trim().Equals("linux", StringComparison.OrdinalIgnoreCase)
                ? "Docker Desktop 的 Linux 引擎已就绪。" : "当前使用 Windows 容器。请切换到 Linux 容器后重试。";
        }
        catch (IOException)
        {
            return "尚未连通 Linux 引擎。请打开 Docker Desktop，完成 WSL 2 设置或按提示重启后重试。";
        }
    }
}
