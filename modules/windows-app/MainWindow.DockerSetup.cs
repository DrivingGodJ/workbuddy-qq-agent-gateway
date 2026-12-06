using Microsoft.UI.Xaml;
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
        Action<SetupProgress> progress, TextBlock message, Action<bool>? onVerified = null)
    {
        var panel = new StackPanel { Spacing = 6 };
        var badge = new VerificationBadgeControl(SubstepVerificationState.Pending);
        var header = new Grid { ColumnSpacing = 8 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var title = new TextBlock
        {
            Text = "WSL 2（必须先安装最新版）",
            FontSize = 15,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(title, 0);
        Grid.SetColumn(badge.Root, 1);
        header.Children.Add(title);
        header.Children.Add(badge.Root);
        panel.Children.Add(header);

        var state = Body("正在检测 WSL 2 版本…");
        var statusGeneration = 0;
        panel.Children.Add(state);

        void ApplyWslStatus(WslEngineSetup.WslStatus status, string? overrideText, bool treatUninstalledAsPending)
        {
            state.Text = overrideText ?? FormatWslStatus(status);
            if (status.IsModernWsl)
                badge.Set(SubstepVerificationState.Passed);
            else if (treatUninstalledAsPending && !status.Installed)
                badge.Set(SubstepVerificationState.Pending);
            else
                badge.Set(SubstepVerificationState.Failed);
            onVerified?.Invoke(status.IsModernWsl);
        }

        panel.Children.Add(InlineActions(
            Button("安装 / 更新最新 WSL", () => runSetupAsync(async () =>
            {
                var gen = ++statusGeneration;
                try
                {
                    var result = await WslEngineSetup.InstallOrUpdateWslAsync(progress);
                    var status = await WslEngineSetup.InspectWslAsync();
                    if (gen == statusGeneration)
                    {
                        var text = status.IsModernWsl ? $"{result}（{FormatWslStatus(status)}）" : result;
                        ApplyWslStatus(status, text, treatUninstalledAsPending: false);
                    }
                    message.Text = "";
                }
                catch
                {
                    if (gen == statusGeneration)
                    {
                        badge.Set(SubstepVerificationState.Failed);
                        onVerified?.Invoke(false);
                    }
                    throw;
                }
            })),
            Button("检测 WSL", () => runStepAsync(async () =>
            {
                var gen = ++statusGeneration;
                try
                {
                    var status = await WslEngineSetup.InspectWslAsync();
                    if (gen == statusGeneration)
                        ApplyWslStatus(status, null, treatUninstalledAsPending: false);
                    message.Text = "";
                }
                catch
                {
                    if (gen == statusGeneration)
                    {
                        badge.Set(SubstepVerificationState.Failed);
                        onVerified?.Invoke(false);
                    }
                    throw;
                }
            }))));
        panel.Loaded += async (_, _) =>
        {
            var gen = statusGeneration;
            try
            {
                var status = await WslEngineSetup.InspectWslAsync();
                if (gen == statusGeneration)
                    ApplyWslStatus(status, null, treatUninstalledAsPending: true);
            }
            catch (Exception error)
            {
                if (gen == statusGeneration)
                {
                    state.Text = "WSL 检测失败 · " + error.Message;
                    badge.Set(SubstepVerificationState.Failed);
                    onVerified?.Invoke(false);
                }
            }
        };
        return panel;
    }

    private StackPanel BuildWslEngineSetupControls(Func<Func<Task>, Task> runSetupAsync,
        Action<SetupProgress> progress, TextBlock message, Action<bool>? onVerified = null)
    {
        var panel = new StackPanel { Spacing = 6 };
        var badge = new VerificationBadgeControl(SubstepVerificationState.Pending);
        var header = new Grid { ColumnSpacing = 8 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var title = new TextBlock
        {
            Text = $"WSL 轻量容器引擎（{DesktopSettings.WslDistro}）",
            FontSize = 15,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(title, 0);
        Grid.SetColumn(badge.Root, 1);
        header.Children.Add(title);
        header.Children.Add(badge.Root);
        panel.Children.Add(header);
        panel.Children.Add(Muted($"免 Docker Desktop，仅创建独立的极简 WSL 2 容器引擎 {DesktopSettings.WslDistro}（低内存、无常驻界面、独立隔离、自动启停）。"));

        var state = Body(WslEngineSetup.IsDistroRegistered()
            ? $"正在检测 {DesktopSettings.WslDistro} 轻量引擎运行状态…"
            : $"尚未创建 {DesktopSettings.WslDistro} 轻量引擎。请先确保上方 WSL 2 已为最新版，再点击下方按钮一键安装。");
        var probeGeneration = 0;
        panel.Children.Add(state);

        async Task VerifyEngineAsync(int gen, bool treatStoppedAsPending)
        {
            bool registered = WslEngineSetup.IsDistroRegistered();
            var detectText = await WslEngineSetup.DetectAsync();
            if (gen != probeGeneration) return;
            bool ok = registered && detectText.Contains("已就绪", StringComparison.Ordinal);
            state.Text = detectText;
            if (ok)
                badge.Set(SubstepVerificationState.Passed);
            else if (treatStoppedAsPending)
                badge.Set(SubstepVerificationState.Pending);
            else
                badge.Set(SubstepVerificationState.Failed);
            onVerified?.Invoke(ok);
        }

        panel.Children.Add(InlineActions(
            Button("一键安装轻量引擎", () => runSetupAsync(async () =>
            {
                var gen = ++probeGeneration;
                try
                {
                    var result = await WslEngineSetup.InstallEngineAsync(progress);
                    await VerifyEngineAsync(gen, treatStoppedAsPending: false);
                    if (gen == probeGeneration && !string.IsNullOrWhiteSpace(result))
                        state.Text = result;
                    message.Text = "";
                }
                catch
                {
                    if (gen == probeGeneration)
                    {
                        badge.Set(SubstepVerificationState.Failed);
                        onVerified?.Invoke(false);
                    }
                    throw;
                }
            })),
            Button("启动并检测引擎", () => runSetupAsync(async () =>
            {
                var gen = ++probeGeneration;
                try
                {
                    await WslEngineSetup.EnsureRunningAsync(progress);
                    await VerifyEngineAsync(gen, treatStoppedAsPending: false);
                    message.Text = "";
                }
                catch
                {
                    if (gen == probeGeneration)
                    {
                        badge.Set(SubstepVerificationState.Failed);
                        onVerified?.Invoke(false);
                    }
                    throw;
                }
            }))));

        panel.Loaded += async (_, _) =>
        {
            var gen = probeGeneration;
            if (!WslEngineSetup.IsDistroRegistered())
            {
                badge.Set(SubstepVerificationState.Pending);
                onVerified?.Invoke(false);
                return;
            }
            try
            {
                await VerifyEngineAsync(gen, treatStoppedAsPending: true);
            }
            catch (Exception error)
            {
                if (gen == probeGeneration)
                {
                    state.Text = "轻量引擎检测失败 · " + error.Message;
                    badge.Set(SubstepVerificationState.Failed);
                    onVerified?.Invoke(false);
                }
            }
        };
        return panel;
    }
}
