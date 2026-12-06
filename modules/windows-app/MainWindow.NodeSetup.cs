using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private StackPanel BuildNodeSetupControls(Func<Func<Task>, Task> runStepAsync, Func<Func<Task>, Task> runSetupAsync,
        Action<SetupProgress> progress, TextBlock message, Action<bool>? onVerified = null)
    {
        var panel = new StackPanel { Spacing = 6 };
        var badge = new VerificationBadgeControl(SubstepVerificationState.Pending);
        var header = new Grid { ColumnSpacing = 8 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var title = new TextBlock
        {
            Text = "Node.js (>= 22)",
            FontSize = 15,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(title, 0);
        Grid.SetColumn(badge.Root, 1);
        header.Children.Add(title);
        header.Children.Add(badge.Root);
        panel.Children.Add(header);

        var state = Body("正在检测 Node.js 版本…");
        var probeGeneration = 0;
        panel.Children.Add(state);

        void ApplyDetection(string detectResult, bool treatMissingAsPending)
        {
            state.Text = detectResult;
            bool ok = detectResult.Contains("已就绪", StringComparison.Ordinal);
            if (ok)
                badge.Set(SubstepVerificationState.Passed);
            else if (treatMissingAsPending && GatewayRuntime.Node is null)
                badge.Set(SubstepVerificationState.Pending);
            else
                badge.Set(SubstepVerificationState.Failed);
            onVerified?.Invoke(ok);
        }

        panel.Children.Add(InlineActions(
            Button("安装 Node.js LTS", () => runSetupAsync(async () =>
            {
                var gen = ++probeGeneration;
                try
                {
                    var installResult = await NodeSetup.InstallAsync(progress);
                    var detectResult = await NodeSetup.DetectAsync();
                    if (gen != probeGeneration) return;
                    bool ok = installResult.Contains("已就绪", StringComparison.Ordinal)
                        && detectResult.Contains("已就绪", StringComparison.Ordinal);
                    state.Text = ok ? detectResult : installResult;
                    badge.Set(ok ? SubstepVerificationState.Passed : SubstepVerificationState.Failed);
                    onVerified?.Invoke(ok);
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
            Button("检测 Node.js", () => runStepAsync(async () =>
            {
                var gen = ++probeGeneration;
                try
                {
                    var detectResult = await NodeSetup.DetectAsync();
                    if (gen == probeGeneration)
                        ApplyDetection(detectResult, treatMissingAsPending: false);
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
            try
            {
                var detectResult = await NodeSetup.DetectAsync();
                if (gen == probeGeneration)
                    ApplyDetection(detectResult, treatMissingAsPending: true);
            }
            catch (Exception error)
            {
                if (gen == probeGeneration)
                {
                    state.Text = "Node.js 检测失败 · " + error.Message;
                    badge.Set(SubstepVerificationState.Failed);
                    onVerified?.Invoke(false);
                }
            }
        };
        return panel;
    }
}
