using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private StackPanel BuildDockerSetupControls(Func<Func<Task>, Task> runStepAsync, Func<Func<Task>, Task> runSetupAsync,
        Action<SetupProgress> progress, TextBlock message)
    {
        var panel = new StackPanel { Spacing = 6 };
        panel.Children.Add(Heading("Docker Desktop"));
        var state = Body(GatewayRuntime.DockerDesktop is not null
            ? "已找到 Docker Desktop。请检测 Linux 引擎。"
            : "可在此安装 Docker Desktop，并在安装窗口完成 WSL 2 设置。");
        panel.Children.Add(state);
        panel.Children.Add(InlineActions(
            Button("安装 Docker Desktop", () => runSetupAsync(async () =>
            {
                state.Text = await DockerDesktopSetup.InstallAsync(progress);
                message.Text = "";
            })),
            Button("打开 Docker Desktop", () => runStepAsync(() =>
            {
                state.Text = DockerDesktopSetup.Launch();
                return Task.CompletedTask;
            })),
            Button("检测 Linux 引擎", () => runStepAsync(async () => state.Text = await DockerDesktopSetup.DetectAsync())),
            Button("官方安装说明", () => runStepAsync(() => LaunchUrlAsync("https://docs.docker.com/desktop/setup/install/windows-install/")))));
        return panel;
    }
}
