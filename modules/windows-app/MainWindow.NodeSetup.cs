using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private static StackPanel BuildNodeSetupControls(Func<Func<Task>, Task> runStepAsync, Func<Func<Task>, Task> runSetupAsync,
        Action<SetupProgress> progress, TextBlock message)
    {
        var panel = new StackPanel { Spacing = 6 };
        panel.Children.Add(Heading("Node.js"));
        var state = Body(GatewayRuntime.Node is null
            ? "未找到 Node.js。网关需要 22 或以上版本。"
            : "已找到 Node.js，可检测当前版本。");
        panel.Children.Add(state);
        panel.Children.Add(InlineActions(
            Button("安装 Node.js LTS", () => runSetupAsync(async () =>
            {
                state.Text = await NodeSetup.InstallAsync(progress);
                message.Text = "";
            })),
            Button("检测 Node.js", () => runStepAsync(async () =>
            {
                state.Text = await NodeSetup.DetectAsync();
                message.Text = "";
            }))));
        return panel;
    }
}
