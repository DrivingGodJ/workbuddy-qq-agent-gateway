using System.ComponentModel;
using System.Diagnostics;

namespace WorkBuddyQQGateway;

internal static class NodeSetup
{
    private const string Release = "v26.14.0";
    private const string Installer = "node-" + Release + "-x64.msi";
    // nodejs.org/dist/v26.14.0/SHASUMS256.txt
    private const string Sha256 = "15733229f9d24a1f152926ec7fe0ecde91060df53f260eef24ddcb24767237c5";

    private static async Task<Version?> VersionAsync()
    {
        if (GatewayRuntime.Node is not { } executable) return null;
        try
        {
            var output = await GatewayRuntime.RunAsync(executable, ["--version"]);
            return Version.TryParse(output.Trim().TrimStart('v'), out var version) ? version : null;
        }
        catch (Exception error) when (error is IOException or Win32Exception) { return null; }
    }

    public static async Task<string> DetectAsync() => (await VersionAsync()) switch
    {
        { Major: >= 22 } version => $"Node.js v{version} 已就绪。",
        { } version => $"检测到 Node.js v{version}，需升级到 22 或以上版本。",
        _ => "未检测到可用的 Node.js。"
    };

    public static async Task<string> InstallAsync(Action<SetupProgress> progress)
    {
        if (await VersionAsync() is { Major: >= 22 } version) return $"Node.js v{version} 已就绪。";
        var log = Path.Combine(GatewayRuntime.LogsDirectory, "node-setup.log");
        using var staging = new InstallerStaging(GatewayRuntime.RuntimeDirectory, log);
        var path = Path.Combine(staging.DirectoryPath, Installer);
        await InstallerSources.DownloadAsync(path, Sha256,
        [
            new("Node.js 官方源", $"https://nodejs.org/dist/{Release}/{Installer}"),
            new("npmmirror 国内镜像", $"https://cdn.npmmirror.com/binaries/node/{Release}/{Installer}")
        ], progress, log, TimeSpan.FromMinutes(4));

        progress(new("请在 Node.js 安装窗口完成安装。"));
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "msiexec.exe")) { UseShellExecute = true };
        start.ArgumentList.Add("/i");
        start.ArgumentList.Add(path);
        try
        {
            using var setup = Process.Start(start) ?? throw new IOException("无法打开 Node.js 安装程序。");
            await setup.WaitForExitAsync();
            WindowsDependencySetup.Log(log, "Node.js MSI exit code " + setup.ExitCode);
            return setup.ExitCode switch
            {
                0 => await DetectAsync(),
                3010 or 1641 => "Node.js 已安装。请按系统提示重启 Windows，再回来检测。",
                1602 => "已取消 Node.js 安装。可在此重新开始。",
                _ => $"Node.js 安装未完成（{setup.ExitCode}）。请查看安装窗口中的提示。"
            };
        }
        catch (Win32Exception error) when (error.NativeErrorCode == 1223)
        {
            return "已取消 Node.js 安装。可在此重新开始。";
        }
    }
}
