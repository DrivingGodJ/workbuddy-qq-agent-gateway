using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

internal sealed class UninstallWindow : Window
{
    private readonly CheckBox removeData = new() { Content = "运行数据与缓存" };
    private readonly CheckBox removeCredentials = new() { Content = "桌面设置与加密凭据" };
    private readonly CheckBox removeSdk = new() { Content = "网关专用 WorkBuddy SDK、CLI 和 Python" };
    private readonly CheckBox removeDocker = new() { Content = "卸载 Docker Desktop" };
    private readonly CheckBox removeImage = new() { Content = "删除 SnowLuma 镜像" };
    private readonly CheckBox removeContainer = new() { Content = "删除 SnowLuma 容器", IsChecked = true };
    private readonly CheckBox removeVolumes = new() { Content = "删除 SnowLuma 专用数据卷" };
    private readonly TextBlock appSize = Text("正在扫描…"), dataSize = Text(""), credentialsSize = Text(""), sdkSize = Text("");
    private readonly TextBlock total = Text("正在扫描本地空间…"), scanStatus = Text("");
    private readonly Button next = new() { Content = "继续卸载", IsEnabled = false, MinWidth = 105 };
    private readonly Button scan = new() { Content = "重新扫描" };
    private long appBytes, dataBytes, credentialsBytes, sdkBytes;
    private bool scanning;

    public UninstallWindow()
    {
        Title = "卸载 WorkBuddy QQ Gateway";
        Environment.ExitCode = InstallerIntegration.Canceled;

        var page = new Grid { Padding = new Thickness(24, 20, 24, 16), RowSpacing = 12 };
        page.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        page.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        page.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var headings = new StackPanel { Spacing = 6 };
        headings.Children.Add(new TextBlock
        {
            Text = "选择要卸载的项目", FontSize = 25,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold
        });
        headings.Children.Add(total);
        page.Children.Add(headings);

        var options = new StackPanel { Spacing = 10 };
        var app = new CheckBox { Content = "程序、快捷方式和已注册的登录自启项", IsChecked = true, IsEnabled = false };
        options.Children.Add(Section(app, "Windows 安装的应用文件。", appSize));
        options.Children.Add(Section(removeData, "会话记录、表情库、导入的人格、日志与缓存。", dataSize));
        options.Children.Add(Section(removeCredentials, "所有桌面选项、QQ / OneBot 配置、iCloud 与 Home Assistant 登录凭据。", credentialsSize));
        options.Children.Add(Section(removeSdk, "一起移除内置的 CodeBuddy Headless CLI 和图像组件。", sdkSize));

        options.Children.Add(new TextBlock { Text = "Docker Desktop 与 SnowLuma", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
        removeDocker.IsEnabled = GatewayRuntime.DockerDesktop is not null;
        options.Children.Add(removeDocker);
        var dockerWarning = new InfoBar
        {
            Severity = InfoBarSeverity.Warning, IsClosable = false,
            Title = "Docker Desktop 的本地数据也会删除",
            Message = "官方卸载程序会清除本机 Docker Desktop 中的容器、镜像和数据卷，包括其他项目。"
        };
        options.Children.Add(dockerWarning);
        options.Children.Add(removeContainer);
        options.Children.Add(removeImage);
        options.Children.Add(removeVolumes);
        options.Children.Add(Text("删除 SnowLuma 镜像或数据卷时会同时删除容器。删除数据卷会清除 QQ 登录状态。"));
        options.Children.Add(Text("要备份人格，可取消卸载，再到「设置 → 人格与模型」导出。"));
        options.Children.Add(scanStatus);
        var scroller = new ScrollViewer { Content = options, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        Grid.SetRow(scroller, 1);
        page.Children.Add(scroller);

        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right };
        var cancel = new Button { Content = "取消", MinWidth = 76 };
        cancel.Click += (_, _) => Close();
        scan.Click += async (_, _) => await ScanAsync();
        next.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        next.Click += (_, _) =>
        {
            Environment.ExitCode = InstallerIntegration.SelectedCode + (int)Selection();
            Close();
        };
        buttons.Children.Add(scan);
        buttons.Children.Add(cancel);
        buttons.Children.Add(next);
        Grid.SetRow(buttons, 2);
        page.Children.Add(buttons);
        foreach (var item in new[] { removeData, removeCredentials, removeSdk })
        {
            item.Checked += (_, _) => UpdateTotal();
            item.Unchecked += (_, _) => UpdateTotal();
        }
        ConfigureDockerChoices(dockerWarning);
        page.Loaded += async (_, _) => await ScanAsync();
        DesktopPageChrome.SetContent(this, page, 650, 760);
    }

    private void ConfigureDockerChoices(InfoBar warning)
    {
        bool manualContainer = true;
        bool previousImage = false, previousVolumes = false;
        void UpdateContainer()
        {
            var required = removeImage.IsChecked == true || removeVolumes.IsChecked == true;
            removeContainer.IsEnabled = false;
            removeContainer.IsChecked = required || manualContainer;
            removeContainer.IsEnabled = !required;
        }
        removeContainer.Checked += (_, _) => { if (removeContainer.IsEnabled) manualContainer = true; };
        removeContainer.Unchecked += (_, _) => { if (removeContainer.IsEnabled) manualContainer = false; };
        foreach (var item in new[] { removeImage, removeVolumes })
        {
            item.Checked += (_, _) => UpdateContainer();
            item.Unchecked += (_, _) => UpdateContainer();
        }
        removeDocker.Checked += (_, _) =>
        {
            previousImage = removeImage.IsChecked == true;
            previousVolumes = removeVolumes.IsChecked == true;
            removeImage.IsEnabled = removeVolumes.IsEnabled = false;
            removeImage.IsChecked = removeVolumes.IsChecked = true;
            warning.IsOpen = true;
        };
        removeDocker.Unchecked += (_, _) =>
        {
            removeImage.IsChecked = previousImage;
            removeVolumes.IsChecked = previousVolumes;
            removeImage.IsEnabled = removeVolumes.IsEnabled = true;
            warning.IsOpen = false;
        };
    }

    private async Task ScanAsync()
    {
        if (scanning) return;
        scanning = true;
        next.IsEnabled = scan.IsEnabled = false;
        scanStatus.Text = "";
        total.Text = "正在扫描本地空间…";
        try
        {
            (appBytes, dataBytes, credentialsBytes, sdkBytes) = await Task.Run(() =>
            {
                var root = DesktopSettings.DataDirectory;
                return (UninstallCleanup.Size(AppContext.BaseDirectory),
                    UninstallCleanup.Size(Path.Combine(root, UninstallCleanup.RuntimeData)),
                    UninstallCleanup.Size(Path.Combine(root, UninstallCleanup.Credentials)),
                    UninstallCleanup.Size(Path.Combine(root, UninstallCleanup.Python)));
            });
            appSize.Text = FormatBytes(appBytes);
            dataSize.Text = FormatBytes(dataBytes);
            credentialsSize.Text = FormatBytes(credentialsBytes);
            sdkSize.Text = FormatBytes(sdkBytes);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            scanStatus.Text = "部分目录无法估算：" + e.Message;
        }
        finally
        {
            scanning = false;
            next.IsEnabled = scan.IsEnabled = true;
            UpdateTotal();
        }
    }

    private UninstallComponents Selection()
    {
        var selection = UninstallComponents.None;
        if (removeData.IsChecked == true) selection |= UninstallComponents.RuntimeData;
        if (removeCredentials.IsChecked == true) selection |= UninstallComponents.DesktopCredentials;
        if (removeSdk.IsChecked == true) selection |= UninstallComponents.PrivateSdk;
        if (removeContainer.IsChecked == true) selection |= UninstallComponents.SnowLumaContainer;
        if (removeVolumes.IsChecked == true) selection |= UninstallComponents.SnowLumaVolumes;
        if (removeImage.IsChecked == true) selection |= UninstallComponents.SnowLumaImage;
        if (removeDocker.IsChecked == true) selection |= UninstallComponents.DockerDesktop;
        return UninstallCleanup.IncludeDependencies(selection);
    }

    private void UpdateTotal()
    {
        if (scanning) return;
        long selected = appBytes;
        if (removeData.IsChecked == true) selected += dataBytes;
        if (removeCredentials.IsChecked == true) selected += credentialsBytes;
        if (removeSdk.IsChecked == true) selected += sdkBytes;
        total.Text = "预计释放本地空间 " + FormatBytes(selected) + "（Docker 占用单独计算）";
    }

    private static StackPanel Section(UIElement choice, string detail, TextBlock size)
    {
        var content = new StackPanel { Spacing = 2 };
        content.Children.Add(choice);
        size.Margin = new Thickness(26, 0, 0, 0);
        var description = Text(detail);
        description.Margin = size.Margin;
        content.Children.Add(description);
        content.Children.Add(size);
        return content;
    }

    private static TextBlock Text(string message) => new() { Text = message, TextWrapping = TextWrapping.Wrap };
    private static string FormatBytes(long bytes) => bytes switch
    {
        >= 1_073_741_824 => $"{bytes / 1_073_741_824.0:F1} GB",
        >= 1_048_576 => $"{bytes / 1_048_576.0:F1} MB",
        >= 1024 => $"{bytes / 1024.0:F1} KB",
        _ => $"{bytes} B"
    };
}
