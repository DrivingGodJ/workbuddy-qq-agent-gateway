using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private static string FormatWslStatus(WslEngineSetup.WslStatus status)
    {
        if (status.IsModernWsl)
        {
            var wsl = string.IsNullOrWhiteSpace(status.WslVersion) ? "已就绪" : status.WslVersion;
            return string.IsNullOrWhiteSpace(status.KernelVersion)
                ? $"WSL {wsl}"
                : $"WSL {wsl} · 内核 {status.KernelVersion}";
        }
        return status.Installed && !string.IsNullOrWhiteSpace(status.Summary)
            ? $"未安装新版 WSL · {status.Summary}"
            : "未安装新版 WSL";
    }

    private StackPanel BuildWslSetupControls(Func<Func<Task>, Task> runStepAsync, Func<Func<Task>, Task> runSetupAsync,
        Action<SetupProgress> progress, TextBlock message)
    {
        var panel = new StackPanel { Spacing = 6 };
        panel.Children.Add(new TextBlock
        {
            Text = "WSL 2（必须先安装最新版）",
            FontSize = 15,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold
        });
        var state = Body("正在检测 WSL 2 版本…");
        var statusGeneration = 0;
        panel.Children.Add(state);
        panel.Children.Add(InlineActions(
            Button("安装 / 更新最新 WSL", () => runSetupAsync(async () =>
            {
                var gen = ++statusGeneration;
                var result = await WslEngineSetup.InstallOrUpdateWslAsync(progress);
                var status = await WslEngineSetup.InspectWslAsync();
                if (gen == statusGeneration)
                    state.Text = status.IsModernWsl ? $"{result}（{FormatWslStatus(status)}）" : result;
                message.Text = "";
            })),
            Button("检测 WSL", () => runStepAsync(async () =>
            {
                var gen = ++statusGeneration;
                var status = await WslEngineSetup.InspectWslAsync();
                if (gen == statusGeneration)
                    state.Text = FormatWslStatus(status);
                message.Text = "";
            }))));
        panel.Loaded += async (_, _) =>
        {
            var gen = statusGeneration;
            try
            {
                var status = await WslEngineSetup.InspectWslAsync();
                if (gen == statusGeneration)
                    state.Text = FormatWslStatus(status);
            }
            catch (Exception error)
            {
                if (gen == statusGeneration)
                    state.Text = "WSL 检测失败 · " + error.Message;
            }
        };
        return panel;
    }

    private StackPanel BuildWslEngineSetupControls(Func<Func<Task>, Task> runSetupAsync,
        Action<SetupProgress> progress, TextBlock message)
    {
        var panel = new StackPanel { Spacing = 6 };
        panel.Children.Add(new TextBlock
        {
            Text = $"WSL 轻量容器引擎（{DesktopSettings.WslDistro}）",
            FontSize = 15,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold
        });
        panel.Children.Add(Muted($"免 Docker Desktop，仅创建独立的极简 WSL 2 容器引擎 {DesktopSettings.WslDistro}（低内存、无常驻界面、独立隔离、自动启停）。"));

        var state = Body(WslEngineSetup.IsDistroRegistered()
            ? $"已检测到 {DesktopSettings.WslDistro} 轻量引擎，可启动并检测运行状态。"
            : $"尚未创建 {DesktopSettings.WslDistro} 轻量引擎。请先确保上方 WSL 2 已为最新版，再点击下方按钮一键安装。");
        panel.Children.Add(state);
        panel.Children.Add(InlineActions(
            Button("一键安装轻量引擎", () => runSetupAsync(async () =>
            {
                state.Text = await WslEngineSetup.InstallEngineAsync(progress);
                message.Text = "";
            })),
            Button("启动并检测引擎", () => runSetupAsync(async () =>
            {
                await WslEngineSetup.EnsureRunningAsync(progress);
                state.Text = await WslEngineSetup.DetectAsync();
                message.Text = "";
            }))));
        return panel;
    }
}
