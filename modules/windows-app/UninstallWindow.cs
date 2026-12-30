using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

internal sealed class UninstallWindow : Window
{
    private readonly CheckBox removeData = new() { Content = "会话、工作区、扩展和缓存" };
    private readonly CheckBox removeCredentials = new() { Content = "桌面设置与加密凭据" };
    private readonly CheckBox removeSdk = new() { Content = "网关专用CodeBuddy SDK、图像组件和 Python" };
    private readonly CheckBox removeContainer = new() { Content = "WB 版 QQ 容器" };
    private readonly CheckBox removeVolumes = new() { Content = "WB 版 QQ 数据卷" };
    private readonly CheckBox removeImages = new() { Content = "本实例的 SnowLuma 镜像" };
    private readonly CheckBox removeWslEngine = new() { Content = "整个 WorkBuddySnowLuma 实例和 Docker" };
    private readonly CheckBox removeWindowsWsl = new() { Content = "同时卸载系统 WSL" };
    private readonly CheckBox removeDumps = new() { Content = "QQ 的 WSL 崩溃转储" };
    private readonly TextBlock appSize = Text("正在扫描…"), dataSize = Text(""), credentialsSize = Text(""),
        sdkSize = Text(""), wslEngineSize = Text(""), dumpSize = Text("");
    private readonly TextBlock total = MutedText("正在扫描本地空间…"), scanStatus = MutedText(""), advice = MutedText("");
    private readonly Button next = new() { Content = "继续卸载", IsEnabled = false, MinWidth = 105 };
    private readonly Button scan = new() { Content = "重新扫描" };
    private readonly Button recommended = new() { Content = "采用建议" };
    private readonly Button keep = new() { Content = "只卸载程序" };
    private long appBytes, dataBytes, credentialsBytes, sdkBytes, wslEngineBytes, dumpBytes;
    private bool scanning, hasEngine, hasSystem, hasDumps;
    private DockerInventory? docker;
    private string impact = "";
    private UninstallComponents requested, suggestion;
    private readonly Dictionary<UninstallComponents, CheckBox> choices;

    public UninstallWindow()
    {
        Title = "彻底卸载与空间回收";
        Environment.ExitCode = InstallerIntegration.Canceled;
        choices = new()
        {
            [UninstallComponents.Container] = removeContainer, [UninstallComponents.Volumes] = removeVolumes,
            [UninstallComponents.Images] = removeImages, [UninstallComponents.WslEngine] = removeWslEngine,
            [UninstallComponents.WindowsWsl] = removeWindowsWsl, [UninstallComponents.CrashDumps] = removeDumps,
            [UninstallComponents.RuntimeData] = removeData, [UninstallComponents.DesktopCredentials] = removeCredentials,
            [UninstallComponents.PrivateSdk] = removeSdk
        };

        var page = new Grid { Padding = new Thickness(24, 18, 24, 18), RowSpacing = 14 };
        page.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        page.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        page.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var headings = new StackPanel { Spacing = 4 };
        headings.Children.Add(new TextBlock
        {
            Text = "彻底卸载与空间回收",
            FontSize = 22,
            FontWeight = FontWeights.SemiBold
        });
        headings.Children.Add(total);
        page.Children.Add(headings);

        var options = new StackPanel { Spacing = 14, Padding = new Thickness(0, 0, 4, 4) };

        var presets = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
        presets.Children.Add(recommended);
        presets.Children.Add(keep);
        options.Children.Add(SectionHeading("影响范围与清理建议"));
        options.Children.Add(SectionCard(advice, presets));
        options.Children.Add(SectionHeading("QQ 与容器环境"));
        options.Children.Add(SectionCard(
            SectionRow(removeContainer, "仅移除本版容器。保留卷时，重装可继续使用原来的 QQ 数据。"),
            SectionRow(removeVolumes, "一并删除容器、登录状态和本版专用卷内的文件。"),
            SectionRow(removeImages, "一并删除容器。其他容器仍在使用的镜像会受保护。"),
            SectionRow(removeWslEngine, "注销 WB实例并永久删除虚拟磁盘，包含该实例内所有容器、镜像、卷和文件。保留系统 WSL。", wslEngineSize),
            SectionRow(removeWindowsWsl, "还将移除系统 WSL 组件，可能使豆包版、其他 Linux 发行版和 Docker Desktop 无法启动。需要管理员授权。"),
            SectionRow(removeDumps, "仅匹配临时目录中 QQ 的 .dmp 文件。文件名不区分 WB 和豆包实例。", dumpSize)));

        // Section 2: 其他要移除的项目
        options.Children.Add(SectionHeading("其他要移除的项目"));
        var app = new CheckBox { Content = "程序、快捷方式和已注册的登录自启项", IsChecked = true, IsEnabled = false };
        options.Children.Add(SectionCard(
            SectionRow(app, "Windows 安装的应用文件。", appSize),
            SectionRow(removeData, "包括本版工作区文件、表情、人格、会话索引、Skills 和 MCP 配置。", dataSize),
            SectionRow(removeCredentials, "所有桌面选项、QQ / OneBot 配置、iCloud 与 Home Assistant 登录凭据。", credentialsSize),
            SectionRow(removeSdk, "保留系统 Node.js、WB桌面版和个人安装的 CLI。", sdkSize)));

        // Section 3: 安全提示
        options.Children.Add(SectionHeading("安全提示"));
        var safetyBottom = new Grid { ColumnSpacing = 12 };
        safetyBottom.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        safetyBottom.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        scanStatus.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(scanStatus, 0);
        Grid.SetColumn(scan, 1);
        safetyBottom.Children.Add(scanStatus);
        safetyBottom.Children.Add(scan);
        options.Children.Add(SectionCard(
            MutedText("要备份人格，可取消卸载，再到「设置 → 人格与模型」导出。卸载不会删除你主动导出的 .laodai-persona.json 人格备份。"),
            safetyBottom));

        var scroller = new ScrollViewer { Content = options, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        Grid.SetRow(scroller, 1);
        page.Children.Add(scroller);

        var bottomBar = new Grid();
        bottomBar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        bottomBar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        bottomBar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var cancel = new Button { Content = "取消", MinWidth = 76 };
        cancel.Click += (_, _) => Close();
        scan.Click += async (_, _) => await ScanAsync();
        next.Style = Application.Current.Resources["AccentButtonStyle"] as Style;
        recommended.Click += (_, _) => Render(suggestion);
        keep.Click += (_, _) => Render(UninstallComponents.None);
        next.Click += async (_, _) =>
        {
            var selected = UninstallPlan.IncludeDependencies(requested);
            if (selected.HasFlag(UninstallComponents.Volumes) || selected.HasFlag(UninstallComponents.RuntimeData))
            {
                var warning = new List<string>();
                if (selected.HasFlag(UninstallComponents.WindowsWsl))
                    warning.Add("系统 WSL 将被卸载。其他发行版不会逐个注销，但它们可能无法再运行。请先备份并关闭所有相关应用。");
                if (selected.HasFlag(UninstallComponents.WslEngine))
                    warning.Add("整个 WorkBuddySnowLuma 虚拟磁盘将被删除，包括其他软件存放在其中的数据。");
                else if (selected.HasFlag(UninstallComponents.Volumes))
                    warning.Add("WB 版 QQ 登录状态和卷内文件将被删除。");
                if (selected.HasFlag(UninstallComponents.RuntimeData))
                    warning.Add("工作区内的文件、人格和扩展将被删除。");
                if (selected.HasFlag(UninstallComponents.WslEngine)) warning.Add(impact);
                var dialog = new ContentDialog
                {
                    XamlRoot = page.XamlRoot, Title = "确认永久删除所选数据？",
                    Content = string.Join("\n\n", warning), PrimaryButtonText = "确认删除", CloseButtonText = "返回检查",
                    DefaultButton = ContentDialogButton.Close
                };
                if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;
            }
            Environment.ExitCode = InstallerIntegration.SelectedCode + (int)selected;
            Close();
        };
        Grid.SetColumn(cancel, 0);
        Grid.SetColumn(next, 2);
        bottomBar.Children.Add(cancel);
        bottomBar.Children.Add(next);
        Grid.SetRow(bottomBar, 2);
        page.Children.Add(bottomBar);

        foreach (var (flag, box) in choices)
            box.Click += (_, _) => Render(box.IsChecked == true ? requested | flag : requested & ~flag);
        page.Loaded += async (_, _) => await ScanAsync();
        DesktopPageChrome.SetContent(this, page, 700, 800);
    }

    private async Task ScanAsync()
    {
        if (scanning) return;
        scanning = true;
        next.IsEnabled = scan.IsEnabled = recommended.IsEnabled = keep.IsEnabled = false;
        foreach (var box in choices.Values) box.IsEnabled = false;
        scanStatus.Text = "";
        advice.Text = "正在检查 WSL 和 Docker，不会主动启动已关闭的实例。";
        total.Text = "正在扫描本地空间…";
        docker = null;
        hasEngine = hasDumps = hasSystem = false;
        suggestion = UninstallComponents.None;
        var notes = new List<string>();
        try
        {
            var users = WslEngineSetup.OtherWslUsers();
            hasSystem = users.Length == 0 && WslEngineSetup.HasSystemWsl();
            hasEngine = WslEngineSetup.HasOwnedEngineDirectory();
            if (!hasEngine && (WslEngineSetup.IsDistroRegistered() || Directory.Exists(WslEngineSetup.EngineDirectory)))
            {
                hasSystem = false;
                notes.Add("有同名实例或未注册的磁盘，归属未确认。已禁用虚拟环境清理。");
            }
            notes.Add(users.Length > 0 ? "检测到可能依赖 WSL 的项目：" + string.Join("、", users) + "。已禁用系统 WSL 卸载。"
                : "当前用户下未发现其他 WSL 使用者。建议保留系统 WSL，扫描不覆盖其他账户。");
            (var count, dumpBytes) = await Task.Run(() => WslEngineSetup.CleanupQqCrashDumps(preview: true));
            hasDumps = count > 0;
            dumpSize.Text = $"{count} 个 · {FormatBytes(dumpBytes)}";
            if (hasDumps) suggestion |= UninstallComponents.CrashDumps;
            if (hasEngine)
            {
                try { docker = await UninstallDocker.ScanAsync(); }
                catch (Exception error) { scanStatus.Text = "容器清单读取失败，清理时会重新核验。" + error.Message; }
                if (docker is null)
                    notes.Add("Docker 已停止或不可读。默认保留实例。若勾选单项清理，将临时启动本版引擎并核验归属。");
                else if (docker.Conflict.Length > 0) notes.Add(docker.Conflict);
                else
                {
                    notes.Add($"本版 QQ 卷 {docker.VolumeCount} 个。建议保留登录数据。");
                    if (docker.HasContainer) suggestion |= UninstallComponents.Container;
                    if (docker.HasOtherData)
                        notes.Add($"实例中另有 {docker.OtherVolumes} 个卷和 {docker.OtherImages} 个镜像。建议保留实例。" +
                            (docker.Others.Length == 0 ? "" : "其他容器：" + string.Join("、", docker.Others) + "。"));
                    if (docker.SharedVolumes) notes.Add("其他容器挂载了 QQ 卷，已禁用单独删卷。");
                    if (docker.ImageShared) notes.Add("镜像仍有其他容器引用，已禁用单独删除镜像。");
                    else if (docker.HasContainer && docker.ImageEligible && !docker.HasOtherData) suggestion |= UninstallComponents.Images;
                }
            }
            (appBytes, dataBytes, credentialsBytes, sdkBytes, wslEngineBytes) = await Task.Run(() =>
            {
                var root = DesktopSettings.DataDirectory;
                return (UninstallCleanup.Size(AppContext.BaseDirectory),
                    UninstallCleanup.Size(Path.Combine(root, UninstallCleanup.RuntimeData)) +
                        UninstallCleanup.Size(Path.Combine(root, "extensions")),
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
        catch (Exception error)
        {
            notes.Add("扫描不完整，默认只卸载程序。");
            suggestion = UninstallComponents.None;
            scanStatus.Text = error.Message;
        }
        finally
        {
            impact = string.Join("\n", notes);
            advice.Text = impact;
            scanning = false;
            next.IsEnabled = scan.IsEnabled = recommended.IsEnabled = keep.IsEnabled = true;
            // Recommendations are opt-in, especially when data is shared.
            Render(UninstallComponents.None);
        }
    }

    private void Render(UninstallComponents selection)
    {
        requested = selection;
        var selected = UninstallPlan.IncludeDependencies(selection);
        foreach (var (flag, box) in choices)
        {
            box.IsEnabled = true;
            box.IsChecked = selected.HasFlag(flag);
        }
        bool whole = selected.HasFlag(UninstallComponents.WslEngine);
        bool scoped = hasEngine && !whole && string.IsNullOrEmpty(docker?.Conflict);
        removeContainer.IsEnabled = scoped && (docker?.HasContainer ?? true) &&
            (selected & (UninstallComponents.Volumes | UninstallComponents.Images)) == 0;
        removeVolumes.IsEnabled = scoped && (docker is null || (docker.VolumeCount > 0 && !docker.SharedVolumes));
        removeImages.IsEnabled = scoped && (docker?.ImageEligible ?? true);
        removeWindowsWsl.IsEnabled = hasSystem;
        removeWslEngine.IsEnabled = hasEngine && !selected.HasFlag(UninstallComponents.WindowsWsl);
        removeDumps.IsEnabled = hasDumps;
        long bytes = appBytes;
        if (removeData.IsChecked == true) bytes += dataBytes;
        if (removeCredentials.IsChecked == true) bytes += credentialsBytes;
        if (removeSdk.IsChecked == true) bytes += sdkBytes;
        if (whole) bytes += wslEngineBytes;
        if (hasDumps && removeDumps.IsChecked == true) bytes += dumpBytes;
        total.Text = $"已选项目约 {FormatBytes(bytes)}。单独删除容器、卷或镜像不会立即缩小虚拟磁盘，未计入估算。";
    }

    private static TextBlock SectionHeading(string title) => new()
    {
        Text = title,
        FontSize = 14,
        FontWeight = FontWeights.SemiBold
    };

    private static Border SectionCard(params UIElement[] rows)
    {
        var stack = new StackPanel { Spacing = 10 };
        for (int i = 0; i < rows.Length; i++)
        {
            if (i > 0 && rows[i] is not InfoBar)
                stack.Children.Add(new Border { Height = 1, Background = WindowPalette.SurfaceStroke.Brush });
            stack.Children.Add(rows[i]);
        }
        return new Border
        {
            Child = stack,
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(14, 12, 14, 12),
            Background = WindowPalette.Surface.Brush,
            BorderBrush = WindowPalette.SurfaceStroke.Brush,
            BorderThickness = new Thickness(1)
        };
    }

    private static Grid SectionRow(CheckBox choice, string detail, TextBlock? size = null)
    {
        var row = new Grid { ColumnSpacing = 12 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var left = new StackPanel { Spacing = 2 };
        left.Children.Add(choice);
        var description = MutedText(detail);
        description.Margin = new Thickness(28, 0, 0, 0);
        left.Children.Add(description);
        Grid.SetColumn(left, 0);
        row.Children.Add(left);

        if (size is not null)
        {
            size.FontSize = 12;
            size.Foreground = WindowPalette.Muted.Brush;
            size.VerticalAlignment = VerticalAlignment.Top;
            size.HorizontalAlignment = HorizontalAlignment.Right;
            size.Margin = new Thickness(0, 6, 0, 0);
            Grid.SetColumn(size, 1);
            row.Children.Add(size);
        }
        return row;
    }

    private static TextBlock Text(string message) => new() { Text = message, TextWrapping = TextWrapping.Wrap };
    private static TextBlock MutedText(string message) => new()
    {
        Text = message,
        FontSize = 12,
        Foreground = WindowPalette.Muted.Brush,
        TextWrapping = TextWrapping.Wrap
    };
    private static string FormatBytes(long bytes) => bytes switch
    {
        >= 1_073_741_824 => $"{bytes / 1_073_741_824.0:F1} GB",
        >= 1_048_576 => $"{bytes / 1_048_576.0:F1} MB",
        >= 1024 => $"{bytes / 1024.0:F1} KB",
        _ => $"{bytes} B"
    };
}
