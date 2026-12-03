using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

internal sealed class UninstallWindow : Window
{
    private readonly CheckBox removeData = new() { Content = "运行数据与缓存" };
    private readonly CheckBox removeCredentials = new() { Content = "桌面设置与加密凭据" };
    private readonly CheckBox removeSdk = new() { Content = "网关专用 WorkBuddy SDK、CLI 和 Python" };
    private readonly CheckBox removeWslEngine = new() { Content = $"删除本应用专用虚拟系统（{DesktopSettings.WslDistro}）" };
    private readonly CheckBox removeWindowsWsl = new() { Content = "卸载 Windows 的 WSL 组件本身" };
    private readonly TextBlock appSize = Text("正在扫描…"), dataSize = Text(""), credentialsSize = Text(""), sdkSize = Text(""), wslEngineSize = Text("");
    private readonly TextBlock total = Text("正在扫描本地空间…"), scanStatus = Text("");
    private readonly Button next = new() { Content = "继续卸载", IsEnabled = false, MinWidth = 105 };
    private readonly Button scan = new() { Content = "重新扫描" };
    private readonly bool hasWslEngine;
    private long appBytes, dataBytes, credentialsBytes, sdkBytes, wslEngineBytes;
    private bool scanning;

    public UninstallWindow()
    {
        Title = "卸载 WorkBuddy QQ Gateway";
        Environment.ExitCode = InstallerIntegration.Canceled;
        hasWslEngine = WslEngineSetup.IsDistroRegistered() || Directory.Exists(WslEngineSetup.EngineDirectory);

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

        options.Children.Add(new TextBlock { Text = "WSL 轻量虚拟系统与 Windows WSL", FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
        removeWslEngine.IsEnabled = hasWslEngine;
        removeWslEngine.IsChecked = hasWslEngine;
        options.Children.Add(Section(removeWslEngine,
            $"一次性注销 {DesktopSettings.WslDistro} 并删除其虚拟磁盘、镜像、容器与 QQ 登录数据，不影响你的其他 WSL 发行版。若只是重装并想保留 QQ 登录状态，取消勾选即可。",
            wslEngineSize));

        removeWindowsWsl.IsEnabled = WslEngineSetup.HasSystemWsl();
        options.Children.Add(Section(removeWindowsWsl, "卸载系统级「适用于 Linux 的 Windows 子系统（WSL）」组件。"));
        var windowsWslWarning = new InfoBar
        {
            Severity = InfoBarSeverity.Warning, IsClosable = false,
            Title = "将卸载整个 Windows 系统的 WSL 组件",
            Message = "如果本机还有其他 WSL 发行版（如 Ubuntu）或开发工具依赖 WSL，请勿勾选此项。"
        };
        options.Children.Add(windowsWslWarning);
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
        ConfigureWslChoices(windowsWslWarning);
        page.Loaded += async (_, _) => await ScanAsync();
        DesktopPageChrome.SetContent(this, page, 650, 760);
    }

    private void ConfigureWslChoices(InfoBar windowsWslWarning)
    {
        bool manualWslEngine = hasWslEngine;
        bool syncing = false;

        void SyncChoices()
        {
            syncing = true;
            try
            {
                bool systemWslSelected = removeWindowsWsl.IsChecked == true;
                windowsWslWarning.IsOpen = systemWslSelected;
                if (hasWslEngine)
                {
                    removeWslEngine.IsEnabled = !systemWslSelected;
                    removeWslEngine.IsChecked = systemWslSelected || manualWslEngine;
                }
            }
            finally { syncing = false; }
            UpdateTotal();
        }

        removeWslEngine.Checked += (_, _) =>
        {
            if (!syncing && removeWslEngine.IsEnabled) { manualWslEngine = true; UpdateTotal(); }
        };
        removeWslEngine.Unchecked += (_, _) =>
        {
            if (!syncing && removeWslEngine.IsEnabled) { manualWslEngine = false; UpdateTotal(); }
        };
        removeWindowsWsl.Checked += (_, _) => { if (!syncing) SyncChoices(); };
        removeWindowsWsl.Unchecked += (_, _) => { if (!syncing) SyncChoices(); };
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
            (appBytes, dataBytes, credentialsBytes, sdkBytes, wslEngineBytes) = await Task.Run(() =>
            {
                var root = DesktopSettings.DataDirectory;
                return (UninstallCleanup.Size(AppContext.BaseDirectory),
                    UninstallCleanup.Size(Path.Combine(root, UninstallCleanup.RuntimeData)),
                    UninstallCleanup.Size(Path.Combine(root, UninstallCleanup.Credentials)),
                    UninstallCleanup.Size(Path.Combine(root, UninstallCleanup.Python)),
                    UninstallCleanup.Size(WslEngineSetup.EngineDirectory));
            });
            appSize.Text = FormatBytes(appBytes);
            dataSize.Text = FormatBytes(dataBytes);
            credentialsSize.Text = FormatBytes(credentialsBytes);
            sdkSize.Text = FormatBytes(sdkBytes);
            wslEngineSize.Text = FormatBytes(wslEngineBytes);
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
        if (removeWslEngine.IsChecked == true) selection |= UninstallComponents.WslEngine;
        if (removeWindowsWsl.IsChecked == true) selection |= UninstallComponents.WindowsWsl;
        return UninstallCleanup.IncludeDependencies(selection);
    }

    private void UpdateTotal()
    {
        if (scanning) return;
        long selected = appBytes;
        if (removeData.IsChecked == true) selected += dataBytes;
        if (removeCredentials.IsChecked == true) selected += credentialsBytes;
        if (removeSdk.IsChecked == true) selected += sdkBytes;
        if (removeWslEngine.IsChecked == true) selected += wslEngineBytes;
        total.Text = "预计释放本地空间 " + FormatBytes(selected);
    }

    private static StackPanel Section(UIElement choice, string detail, TextBlock? size = null)
    {
        var content = new StackPanel { Spacing = 2 };
        content.Children.Add(choice);
        var margin = new Thickness(26, 0, 0, 0);
        var description = Text(detail);
        description.Margin = margin;
        content.Children.Add(description);
        if (size is not null)
        {
            size.Margin = margin;
            content.Children.Add(size);
        }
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
