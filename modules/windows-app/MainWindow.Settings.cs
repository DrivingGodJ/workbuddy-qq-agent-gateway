using System.Diagnostics;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.Win32;
using Windows.ApplicationModel.DataTransfer;
using Windows.Graphics;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private const string GitHubRepository = "DrivingGodJ/workbuddy-qq-agent-gateway";
    private static readonly Uri GitHubReleasesUri = new($"https://github.com/{GitHubRepository}/releases");
    private static readonly Uri GitHubLatestReleaseUri = new($"https://github.com/{GitHubRepository}/releases/latest");
    private static readonly Uri GitHubReleasesApiUri = new($"https://api.github.com/repos/{GitHubRepository}/releases?per_page=15");
    private bool checkingUpdates;
    private Task<ReleaseCandidate?>? activeUpdateCheck;

    private ContentDialog CreateDialog(string title, FrameworkElement content)
    {
        var dialog = new ContentDialog
        {
            XamlRoot = Root.XamlRoot, Title = title, Content = content, CloseButtonText = "关闭"
        };
        dialog.Resources["ContentDialogMaxWidth"] = 940.0;
        return dialog;
    }

    private async Task<ContentDialogResult?> ShowDialogSafelyAsync(ContentDialog dialog)
    {
        if (dialogOpen || quitting || Root.XamlRoot is null) return null;
        dialogOpen = true;
        try
        {
            dialog.XamlRoot ??= Root.XamlRoot;
            return await dialog.ShowAsync();
        }
        catch (Exception error)
        {
            if (!quitting) ShowStatus("无法打开弹窗", error.Message, InfoBarSeverity.Error);
            return null;
        }
        finally { dialogOpen = false; }
    }

    private async Task OpenSettingsAsync(int selected, string? extensionTarget = null)
    {
        if (dialogOpen || quitting || Root.XamlRoot is null) return;
        var panel = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch };
        var scroller = Scroll(panel);
        scroller.Padding = new Thickness(18, 8, 10, 0);
        var pages = NavigationPanel(195, scroller);
        pages.Width = Math.Clamp(Root.ActualWidth - 90, 460, 820);
        pages.Height = Math.Clamp(Root.ActualHeight - 180, 360, 540);
        pages.MenuItems.Add(new NavigationViewItemHeader { Content = "基础运行" });
        pages.MenuItems.Add(NavigationItem("服务与启动", 0, "\uE713"));
        pages.MenuItems.Add(NavigationItem("账号与登录", 1, "\uE77B"));
        pages.MenuItems.Add(new NavigationViewItemHeader { Content = "智能与联动" });
        pages.MenuItems.Add(NavigationItem("人格与模型", 2, "\uE8D4"));
        pages.MenuItems.Add(NavigationItem("扩展管理", 6, "\uEA86"));
        pages.MenuItems.Add(NavigationItem("局域网面板", 3, "\uE774"));
        pages.MenuItems.Add(NavigationItem("智能家居与权限", 4, "\uE72E"));
        pages.MenuItems.Add(new NavigationViewItemHeader { Content = "存储与维护" });
        pages.MenuItems.Add(NavigationItem("存储、日志与卸载", 5, "\uEDA2"));
        var dialog = CreateDialog("设置", pages);
        WorkBuddyAuthSection? activeAuthSection = null;
        pages.SelectionChanged += (_, args) =>
        {
            if (args.SelectedItem is not NavigationViewItem { Tag: int index }) return;
            activeAuthSection?.Dispose();
            activeAuthSection = null;
            scroller.ChangeView(null, 0, null, disableAnimation: true);
            panel.Content = index switch
            {
                0 => GeneralPage(dialog),
                1 => AccountsPage(out activeAuthSection),
                2 => NativePersonaPage(),
                3 => LanPage(),
                4 => PermissionsPage(),
                6 => ExtensionsPage(extensionTarget),
                _ => NativeMaintenancePage()
            };
        };
        pages.SelectedItem = pages.MenuItems.OfType<NavigationViewItem>()
            .FirstOrDefault(item => item.Tag is int idx && idx == selected);
        try { await ShowDialogSafelyAsync(dialog); }
        finally { activeAuthSection?.Dispose(); }
    }

    private bool requestedSharedStop;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int MessageBoxW(nint owner, string text, string caption, uint flags);

    private bool ConfirmSharedStop(string[] names)
    {
        // Use a native prompt: the settings ContentDialog may still own XamlRoot.
        return MessageBoxW(WinRT.Interop.WindowNative.GetWindowHandle(this),
            "关闭本版 WSL 引擎将中断 " + string.Join("、", names) +
            "。\n仍然关闭引擎吗？选择“否”只退出本版网关和 QQ 容器。",
            "退出并关闭共享引擎？", 0x00000134) == 6; // Yes/No, warning, default No
    }

    private StackPanel GeneralPage(ContentDialog dialog)
    {
        var page = Page("服务与启动");
        var accentStyle = Application.Current.Resources["AccentButtonStyle"] as Style;

        page.Children.Add(Heading("启动与常驻"));
        var startAtLoginToggle = SettingToggle("登录 Windows 后自启", settings.StartAtLogin);
        var runInTrayToggle = SettingToggle("关闭主窗口时继续在托盘运行", settings.RunInTray);
        var checkUpdatesToggle = SettingToggle("启动时检查更新", settings.CheckUpdates);
        var keepAwakeToggle = SettingToggle("防止系统空闲休眠", settings.KeepAwake);
        var keepWslToggle = SettingToggle("退出后保留 WSL 轻量引擎运行", settings.KeepWslEngineRunningAfterExit);
        var generalStatus = Muted("");
        bool updatingToggles = false;

        startAtLoginToggle.Toggled += (_, _) =>
        {
            if (updatingToggles) return;
            try
            {
                SetStartAtLogin(startAtLoginToggle.IsOn);
                generalStatus.Text = startAtLoginToggle.IsOn ? "已开启登录 Windows 后自启。" : "已关闭登录 Windows 后自启。";
            }
            catch (Exception error)
            {
                updatingToggles = true;
                try { startAtLoginToggle.IsOn = !startAtLoginToggle.IsOn; }
                finally { updatingToggles = false; }
                generalStatus.Text = error.Message;
            }
        };
        runInTrayToggle.Toggled += (_, _) =>
        {
            if (updatingToggles) return;
            settings.RunInTray = runInTrayToggle.IsOn;
            settings.Save();
        };
        checkUpdatesToggle.Toggled += (_, _) =>
        {
            if (updatingToggles) return;
            settings.CheckUpdates = checkUpdatesToggle.IsOn;
            settings.Save();
        };
        keepAwakeToggle.Toggled += (_, _) =>
        {
            if (updatingToggles) return;
            settings.KeepAwake = keepAwakeToggle.IsOn;
            settings.Save();
            ApplyPowerMode();
        };
        var engineHint = Muted("");
        bool shared = false, probing = false;
        async Task RefreshEngineToggleAsync()
        {
            if (probing || quitting || !keepWslToggle.IsLoaded) return;
            probing = true;
            try
            {
                var names = await GatewayRuntime.OtherRunningContainersAsync();
                if (!keepWslToggle.IsLoaded || quitting) return;
                if (names == null)
                {
                    engineHint.Text = "暂时无法核实引擎状态，退出时将重新检查。";
                    return;
                }
                shared = names.Length > 0;
                if (!shared) requestedSharedStop = false;
                updatingToggles = true;
                keepWslToggle.IsOn = settings.KeepWslEngineRunningAfterExit || (shared && !requestedSharedStop);
                engineHint.Text = shared
                    ? (keepWslToggle.IsOn ? "已自动开启保留。正在运行：" : "退出前将询问是否同时关闭：") + string.Join("、", names!)
                    : "退出时停止本版网关和 QQ 容器，默认关闭空闲引擎。两版使用独立 WSL 实例，互不关闭。";
            }
            catch (Exception error) { engineHint.Text = error.Message; }
            finally { probing = updatingToggles = false; }
        }
        var engineTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(15) };
        engineTimer.Tick += async (_, _) => await RefreshEngineToggleAsync();
        keepWslToggle.Loaded += async (_, _) => { engineTimer.Start(); await RefreshEngineToggleAsync(); };
        keepWslToggle.Unloaded += (_, _) => engineTimer.Stop();
        keepWslToggle.Toggled += (_, _) =>
        {
            if (updatingToggles) return;
            requestedSharedStop = shared && !keepWslToggle.IsOn;
            settings.KeepWslEngineRunningAfterExit = keepWslToggle.IsOn;
            _ = RefreshEngineToggleAsync();
            settings.Save();
        };

        foreach (var item in new[] { startAtLoginToggle, runInTrayToggle, checkUpdatesToggle, keepAwakeToggle, keepWslToggle })
            page.Children.Add(item);
        page.Children.Add(engineHint);
        page.Children.Add(generalStatus);

        page.Children.Add(Heading("软件更新"));
        var versionLabel = Body($"当前版本 v{CurrentVersionText}");
        versionLabel.VerticalAlignment = VerticalAlignment.Center;
        var updateStatus = Body("");
        Uri? latestReleaseUri = null;
        var downloadButton = new Button
        {
            Content = "前往下载",
            Style = accentStyle,
            Visibility = Visibility.Collapsed
        };
        downloadButton.Click += (_, _) =>
        {
            if (latestReleaseUri is not null) TryOpenExternal(latestReleaseUri, updateStatus);
        };
        var checkUpdatesButton = new Button { Content = "检查更新" };
        checkUpdatesButton.Click += async (_, _) =>
        {
            await CheckUpdatesAsync(
                manual: true,
                statusLabel: updateStatus,
                checkButton: checkUpdatesButton,
                downloadButton: downloadButton,
                onReleaseFound: uri => latestReleaseUri = uri);
        };
        var updateButtons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        updateButtons.Children.Add(checkUpdatesButton);
        updateButtons.Children.Add(downloadButton);
        var updateRow = new Grid { ColumnSpacing = 12 };
        updateRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        updateRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(versionLabel, 0);
        Grid.SetColumn(updateButtons, 1);
        updateRow.Children.Add(versionLabel);
        updateRow.Children.Add(updateButtons);
        page.Children.Add(updateRow);
        page.Children.Add(updateStatus);

        page.Children.Add(Heading("安装与引导"));
        var onboardingHint = Muted("如需重新体检环境、调整账号或初始化新机器配置，可随时打开安装向导。");
        onboardingHint.VerticalAlignment = VerticalAlignment.Center;
        var reopenOnboardingButton = Button("重新打开安装向导", async () =>
        {
            dialog.Hide();
            await NextDialogAsync(OpenOnboardingAsync);
        });
        reopenOnboardingButton.VerticalAlignment = VerticalAlignment.Center;
        var onboardingRow = new Grid { ColumnSpacing = 12 };
        onboardingRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        onboardingRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(onboardingHint, 0);
        Grid.SetColumn(reopenOnboardingButton, 1);
        onboardingRow.Children.Add(onboardingHint);
        onboardingRow.Children.Add(reopenOnboardingButton);
        page.Children.Add(onboardingRow);
        return page;
    }

    private StackPanel AccountsPage(out WorkBuddyAuthSection authSection)
    {
        var page = Page("账号与登录");
        authSection = CreateWorkBuddyAuthSection(showHeading: true);
        page.Children.Add(authSection.Root);
        var section = authSection;
        page.Loaded += (_, _) => section.StartAutoProbe();
        page.Children.Add(Heading("WorkBuddy Agent SDK"));
        var sdkStatus = Muted("更新前会验证新版本。请在空闲时重启网关使更改生效，原有登录与会话会保留。");
        var sdkControls = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        async Task ManageSdk(string action)
        {
            sdkControls.IsHitTestVisible = false;
            sdkStatus.Text = action == "install" ? "正在下载并验证 SDK…" : "正在检查 SDK…";
            try { sdkStatus.Text = await WindowsDependencySetup.ManageSdkAsync(action); }
            catch (Exception error) { sdkStatus.Text = error.Message; }
            finally { sdkControls.IsHitTestVisible = true; }
        }
        sdkControls.Children.Add(Button("检查更新", () => ManageSdk("check")));
        sdkControls.Children.Add(Button("立即更新", () => ManageSdk("install")));
        sdkControls.Children.Add(Button("恢复初始版本", () => ManageSdk("restore")));
        page.Children.Add(sdkControls);
        page.Children.Add(sdkStatus);
        page.Children.Add(Heading("QQ 小号 & SnowLuma 容器"));
        var qq = Body(settings.Configured
            ? $"OneBot {(qqOnline ? "已连通" : "未连接")} · 管理员 {settings.OwnerQq} · 机器人 {settings.BotQq}"
            : "请先完成安装向导。");
        page.Children.Add(qq);
        page.Children.Add(Row(
            Button("打开 QQ 扫码桌面 (noVNC)", () => ShowLocalWebAsync(GatewayRuntime.VncUri, "QQ 登录桌面")),
            Button("打开 SnowLuma 管理页", () => ShowLocalWebAsync(GatewayRuntime.AdminUri, "SnowLuma 管理页")),
            ActionButton("重新检测 QQ", qq, QqStatusAsync)));
        return page;
    }

    private StackPanel LanPage()
    {
        var page = Page("局域网面板");
        var accentStyle = Application.Current.Resources["AccentButtonStyle"] as Style;
        var state = Body("");
        var enabled = SettingToggle("向同一 Wi-Fi / 局域网设备开放网页面板", false);
        var port = Field("监听端口", "3790");

        page.Children.Add(Heading("局域网广播控制面板"));
        page.Children.Add(enabled);
        page.Children.Add(port);
        page.Children.Add(Muted("支持在手机、平板或其他电脑浏览器中输入独立密码登录，调整模型、人格、开关与查看今日空间；OneBot 回调和本页开关仅限本机操作。"));

        page.Children.Add(Heading("访问密码"));
        var password = new PasswordBox
        {
            Header = "访问密码（留空则沿用已保存密码）",
            PlaceholderText = "输入 6–128 位局域网访问密码"
        };
        var generatedRow = new Grid { ColumnSpacing = 8, Visibility = Visibility.Collapsed };
        generatedRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        generatedRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var generatedLabel = new TextBlock
        {
            FontFamily = new Microsoft.UI.Xaml.Media.FontFamily("Consolas"),
            FontSize = 12,
            IsTextSelectionEnabled = true,
            VerticalAlignment = VerticalAlignment.Center
        };
        var copyGeneratedButton = Button("复制密码", () =>
        {
            if (password.Password.Length > 0) TryCopy(password.Password, state, "已复制新密码到剪贴板。");
            return Task.CompletedTask;
        });
        Grid.SetColumn(generatedLabel, 0);
        Grid.SetColumn(copyGeneratedButton, 1);
        generatedRow.Children.Add(generatedLabel);
        generatedRow.Children.Add(copyGeneratedButton);

        var generatePasswordButton = Button("一键生成强密码", () =>
        {
            const string alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
            var chars = new char[12];
            for (int i = 0; i < chars.Length; i++)
                chars[i] = alphabet[RandomNumberGenerator.GetInt32(alphabet.Length)];
            var generated = new string(chars);
            password.Password = generated;
            generatedLabel.Text = $"新生成密码：{generated}";
            generatedRow.Visibility = Visibility.Visible;
            return Task.CompletedTask;
        });
        generatePasswordButton.VerticalAlignment = VerticalAlignment.Bottom;
        var passwordRow = new Grid { ColumnSpacing = 8 };
        passwordRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        passwordRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(password, 0);
        Grid.SetColumn(generatePasswordButton, 1);
        passwordRow.Children.Add(password);
        passwordRow.Children.Add(generatePasswordButton);
        page.Children.Add(passwordRow);
        page.Children.Add(generatedRow);

        var addressHeading = Heading("可访问的局域网网址");
        addressHeading.Visibility = Visibility.Collapsed;
        var address = new StackPanel { Spacing = 6 };
        Button? save = null;
        Button? revokeButton = null;
        void Show(JsonElement info)
        {
            enabled.IsOn = info.GetProperty("enabled").GetBoolean();
            port.Text = info.GetProperty("port").ToString();
            int activeSessions = info.TryGetProperty("activeSessions", out var sessionsProp) && sessionsProp.TryGetInt32(out var s) ? s : 0;
            var lastError = info.TryGetProperty("lastError", out var errProp) && errProp.ValueKind == JsonValueKind.String
                ? errProp.GetString() : null;
            bool running = info.GetProperty("running").GetBoolean();
            state.Text = running
                ? $"广播运行中 · 当前已登录设备数：{activeSessions}"
                : (enabled.IsOn && !string.IsNullOrWhiteSpace(lastError) ? "局域网面板启动失败 · " + lastError : "已关闭");
            if (revokeButton is not null)
            {
                revokeButton.Content = $"踢出所有已登录设备 ({activeSessions})";
                revokeButton.Visibility = activeSessions > 0 ? Visibility.Visible : Visibility.Collapsed;
            }
            address.Children.Clear();
            foreach (var item in info.GetProperty("urls").EnumerateArray())
            {
                var url = item.ValueKind switch
                {
                    JsonValueKind.String => item.GetString(),
                    JsonValueKind.Object when item.TryGetProperty("url", out var value) && value.ValueKind == JsonValueKind.String => value.GetString(),
                    _ => null
                };
                if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")) continue;
                var urlText = new TextBlock
                {
                    Text = uri.AbsoluteUri,
                    FontFamily = new Microsoft.UI.Xaml.Media.FontFamily("Consolas"),
                    FontSize = 12,
                    IsTextSelectionEnabled = true,
                    VerticalAlignment = VerticalAlignment.Center
                };
                var copyBtn = Button("复制", () => { TryCopy(uri.AbsoluteUri, state, $"已复制地址：{uri.AbsoluteUri}"); return Task.CompletedTask; });
                var openBtn = Button("打开", () => { TryOpenExternal(uri, state); return Task.CompletedTask; });
                var urlRow = new Grid { ColumnSpacing = 8 };
                urlRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                urlRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                urlRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                Grid.SetColumn(urlText, 0);
                Grid.SetColumn(copyBtn, 1);
                Grid.SetColumn(openBtn, 2);
                urlRow.Children.Add(urlText);
                urlRow.Children.Add(copyBtn);
                urlRow.Children.Add(openBtn);
                address.Children.Add(urlRow);
            }
            addressHeading.Visibility = running || address.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            if (save is not null) save.IsEnabled = true;
        }

        var readButton = ActionButton("读取当前设置", state, async () =>
        {
            Show(await runtime.ApiAsync("/api/lan-panel/status"));
            return state.Text;
        });
        revokeButton = ActionButton("踢出所有已登录设备", state, async () =>
        {
            Show(await runtime.ApiAsync("/api/lan-panel/config", new { revokeSessions = true }));
            return state.Text;
        });
        revokeButton.Visibility = Visibility.Collapsed;
        save = ActionButton("保存并应用", state, async () =>
        {
            if (!int.TryParse(port.Text, out int number) || number is < 1024 or > 65535 || number == GatewayRuntime.CallbackPort)
                throw new ArgumentException("请填写 1024–65535 的可用端口。");
            Show(await runtime.ApiAsync("/api/lan-panel/config", new { enabled = enabled.IsOn, port = number, password = password.Password }));
            password.Password = "";
            generatedRow.Visibility = Visibility.Collapsed;
            return state.Text;
        });
        save.Style = accentStyle;
        save.IsEnabled = false;

        var leftLanActions = InlineActions(readButton, revokeButton);
        var lanActionRow = new Grid { ColumnSpacing = 8 };
        lanActionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        lanActionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(leftLanActions, 0);
        Grid.SetColumn(save, 1);
        lanActionRow.Children.Add(leftLanActions);
        lanActionRow.Children.Add(save);
        page.Children.Add(lanActionRow);
        page.Children.Add(state);
        page.Children.Add(addressHeading);
        page.Children.Add(address);
        page.Loaded += async (_, _) =>
        {
            try { Show(await runtime.ApiAsync("/api/lan-panel/status")); }
            catch (Exception error) { state.Text = error.Message; }
        };
        return page;
    }

    private StackPanel PermissionsPage()
    {
        var page = Page("智能家居与权限");
        var accentStyle = Application.Current.Resources["AccentButtonStyle"] as Style;
        AddCalendarSettings(page);

        page.Children.Add(Heading("Home Assistant"));
        page.Children.Add(Muted("绑定后，拥有家居权限的会话可以使用网关支持的设备，包括红外、按钮和小爱音箱。"));
        var ha = Field("HA 地址 / IP（例如 192.168.1.10:8123）", settings.HomeAssistantUrl, "http://192.168.x.x:8123");
        var username = Field("HA 账号", settings.HomeAssistantUsername);
        var password = new PasswordBox { Header = "HA 密码（仅用于向本机 HA 换取长效令牌，绝不落盘）" };
        var code = new PasswordBox { Header = "二步验证码（MFA / TOTP）", Visibility = Visibility.Collapsed };
        var speaker = Picker("定时播报音箱", [], "");
        speaker.IsEnabled = false;
        var weather = Field("天气城市", settings.SpeakerLocation, "手动输入城市名，例如江阴");
        var state = Body(homeAssistantAvailable
            ? (speakerAvailable ? "小爱可用 · Home Assistant 已连接。" : "Home Assistant 已连接。")
            : "尚未连接或正在检查。");
        var deviceState = Muted("");
        string? mfaFlow = null;
        bool applying = false;
        Button? disconnect = null;
        foreach (var control in new Control[] { ha, username, password, code }) page.Children.Add(control);

        void SetSpeakerOptions(IEnumerable<Choice> devices, string selected)
        {
            var choices = new List<Choice> { new("", "自动选择可用音箱") };
            choices.AddRange(devices);
            if (selected.Length != 0 && !choices.Any(device => device.Value == selected))
                choices.Add(new Choice(selected, selected + "（不可用）"));
            SetChoices(speaker, choices, selected);
        }
        SetSpeakerOptions([], settings.HomeAssistantSpeaker);

        async Task LoadSpeakersAsync()
        {
            speaker.IsEnabled = false;
            var token = settings.HomeAssistantToken;
            var url = settings.HomeAssistantUrl;
            if (!runtime.Running || token.Length == 0) return;
            try
            {
                var catalog = await runtime.ApiAsync("/api/desktop/home-assistant/speakers");
                var devices = catalog.GetProperty("devices").EnumerateArray()
                    .Select(item => new Choice(item.GetProperty("id").GetString() ?? "", item.GetProperty("name").GetString() ?? ""))
                    .Where(device => device.Value.Length != 0).ToArray();
                if (token != settings.HomeAssistantToken || url != settings.HomeAssistantUrl) return;
                SetSpeakerOptions(devices, Selected(speaker));
                speaker.IsEnabled = true;
                deviceState.Text = devices.Length == 0 ? "未找到小爱音箱。" : $"共发现 {devices.Length} 个可用的小爱音箱。";
            }
            catch (Exception)
            {
                if (token == settings.HomeAssistantToken && url == settings.HomeAssistantUrl)
                    deviceState.Text = "无法读取音箱列表。";
            }
        }

        async Task SaveSpeakerSettingsAsync(string baseUrl, string token, string speakerId, string location)
        {
            var status = await runtime.ApiAsync("/api/desktop/home-assistant", new { baseUrl, token, speaker = speakerId, weather = location });
            settings.HomeAssistantUrl = baseUrl;
            settings.HomeAssistantToken = token;
            settings.HomeAssistantSpeaker = speakerId;
            settings.SpeakerLocation = location;
            integrationRevision++;
            SetIntegrationAvailability(calendarAvailable, IsTrue(status, "ready"), IsTrue(status, "speakerReady"));
        }

        void ResetMfa()
        {
            mfaFlow = null;
            ha.IsEnabled = username.IsEnabled = password.IsEnabled = true;
            code.Visibility = Visibility.Collapsed;
            password.Password = code.Password = "";
            if (disconnect is not null) disconnect.Content = "断开";
        }

        var refreshDevicesButton = ActionButton("刷新设备列表", deviceState, async () =>
        {
            if (!runtime.Running) return "请先等待网关启动。";
            if (settings.HomeAssistantToken.Length == 0) return "请先登录 Home Assistant。";
            await LoadSpeakersAsync();
            return deviceState.Text.Length > 0 ? deviceState.Text : "设备列表已刷新。";
        });
        var connect = ActionButton("登录 HA 并获取设备", state, async () =>
        {
            if (applying) return "正在连接 Home Assistant。";
            if (!runtime.Running) throw new InvalidOperationException("请先启动网关。");
            applying = true;
            try
            {
                var uri = HomeAssistantLogin.BaseUri(ha.Text);
                var baseUrl = uri.AbsoluteUri.TrimEnd('/');
                var account = username.Text.Trim();
                var retained = mfaFlow is null && password.Password.Length == 0 && baseUrl == settings.HomeAssistantUrl
                    && account == settings.HomeAssistantUsername && settings.HomeAssistantToken.Length != 0;
                var login = retained ? new HomeAssistantLoginResult(settings.HomeAssistantToken, null)
                    : mfaFlow is not null ? await HomeAssistantLogin.VerifyAsync(uri, mfaFlow, code.Password.Trim())
                    : await HomeAssistantLogin.SignInAsync(uri, account, password.Password);
                mfaFlow = login.MfaFlow;
                ha.IsEnabled = username.IsEnabled = password.IsEnabled = mfaFlow is null;
                code.Visibility = mfaFlow is null ? Visibility.Collapsed : Visibility.Visible;
                if (mfaFlow is not null)
                {
                    password.Password = "";
                    if (disconnect is not null) disconnect.Content = "取消二步验证";
                    return "请输入二步验证码，再点「登录 HA 并获取设备」。";
                }

                var token = login.Token ?? throw new IOException("Home Assistant 未返回登录凭证。");
                var speakerId = baseUrl == settings.HomeAssistantUrl ? Selected(speaker) : "";
                await SaveSpeakerSettingsAsync(baseUrl, token, speakerId, weather.Text.Trim());
                settings.HomeAssistantUsername = account;
                settings.Save();
                ResetMfa();
                SetSpeakerOptions([], speakerId);
                await LoadSpeakersAsync();
                return "已连接 Home Assistant 并获取设备。";
            }
            finally { applying = false; }
        });
        connect.Style = accentStyle;

        disconnect = ActionButton("断开", state, async () =>
        {
            if (applying) return "正在连接 Home Assistant。";
            applying = true;
            try
            {
                if (mfaFlow is not null)
                {
                    ResetMfa();
                    return "已取消本次二步验证。";
                }
                if (runtime.Running) await runtime.ApiAsync("/api/desktop/home-assistant", new { disconnect = true });
                settings.HomeAssistantToken = "";
                settings.Save();
                ResetMfa();
                SetSpeakerOptions([], settings.HomeAssistantSpeaker);
                speaker.IsEnabled = false;
                deviceState.Text = "";
                integrationRevision++;
                SetIntegrationAvailability(calendarAvailable, false, false);
                return "已断开 Home Assistant。";
            }
            finally { applying = false; }
        });

        var rightHaActions = InlineActions(refreshDevicesButton, connect);
        var haActionRow = new Grid { ColumnSpacing = 8 };
        haActionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        haActionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(disconnect, 0);
        Grid.SetColumn(rightHaActions, 1);
        haActionRow.Children.Add(disconnect);
        haActionRow.Children.Add(rightHaActions);
        page.Children.Add(haActionRow);

        page.Children.Add(Heading("小爱定时播报"));
        page.Children.Add(speaker);
        page.Children.Add(Muted("这里仅设置定时播报用的音箱。聊天时可以指定任意受支持的小爱音箱。"));
        var testSpeakButton = ActionButton("试播", deviceState, async () =>
        {
            if (settings.HomeAssistantToken.Length == 0 || settings.HomeAssistantUrl.Length == 0)
                return "请先登录 Home Assistant。";
            var selectedId = Selected(speaker);
            if (string.IsNullOrWhiteSpace(selectedId))
            {
                var available = (speaker.ItemsSource as IEnumerable<Choice>)?
                    .FirstOrDefault(c => !string.IsNullOrWhiteSpace(c.Value));
                selectedId = available?.Value ?? "";
            }
            if (!Regex.IsMatch(selectedId, @"^notify\.xiaomi_[a-z0-9_]+_play_text_a_[0-9]+_[0-9]+$"))
                return "尚未发现可用的小米小爱播放文本实体。";
            var baseUri = HomeAssistantLogin.BaseUri(settings.HomeAssistantUrl);
            using var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false };
            using var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(10) };
            using var req = new HttpRequestMessage(HttpMethod.Post, new Uri(baseUri, "api/services/notify/send_message"));
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.HomeAssistantToken);
            req.Content = new StringContent(
                JsonSerializer.Serialize(new { entity_id = selectedId, message = $"你好，{AgentName}已成功连接小爱音箱" }),
                Encoding.UTF8,
                "application/json");
            using var resp = await http.SendAsync(req);
            if (!resp.IsSuccessStatusCode)
                return $"试播请求失败：HTTP {(int)resp.StatusCode}，请检查音箱实体是否在线。";
            return "已发送试播文本，请听音箱是否播报。";
        });
        page.Children.Add(testSpeakButton);
        page.Children.Add(deviceState);

        page.Children.Add(Heading("播报天气（可选）"));
        page.Children.Add(weather);
        page.Children.Add(Muted("请手动输入城市名。保存时匹配天气位置，留空则不播报天气。"));

        page.Children.Add(Heading("连接状态与保存"));
        page.Children.Add(state);
        var saveAllButton = ActionButton("保存并应用", state, async () =>
        {
            if (applying) return "正在保存…";
            if (!runtime.Running) throw new InvalidOperationException("请先启动网关。");
            if (settings.HomeAssistantToken.Length == 0) return "请先登录 Home Assistant。";
            applying = true;
            try
            {
                var uri = HomeAssistantLogin.BaseUri(ha.Text.Length > 0 ? ha.Text : settings.HomeAssistantUrl);
                var baseUrl = uri.AbsoluteUri.TrimEnd('/');
                await SaveSpeakerSettingsAsync(baseUrl, settings.HomeAssistantToken, Selected(speaker), weather.Text.Trim());
                settings.HomeAssistantUsername = username.Text.Trim();
                settings.Save();
                return speakerAvailable ? "已保存并应用。Home Assistant 与小爱播报可用。" : "已保存并应用。";
            }
            finally { applying = false; }
        });
        saveAllButton.Style = accentStyle;
        var saveRow = new Grid();
        saveRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        saveRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(saveAllButton, 1);
        saveRow.Children.Add(saveAllButton);
        page.Children.Add(saveRow);
        page.Loaded += async (_, _) => await LoadSpeakersAsync();
        return page;
    }

    private void AddCalendarSettings(StackPanel page)
    {
        page.Children.Add(Heading("iCloud 日历"));
        var appleId = Field("Apple ID", settings.AppleId, "Apple 账户电子邮件地址");
        var password = new PasswordBox { Header = "应用专用密码", PlaceholderText = "xxxx-xxxx-xxxx-xxxx" };
        var state = Body(string.IsNullOrEmpty(settings.ApplePassword) ? "尚未连接" : "已保存 iCloud 日历账号");
        page.Children.Add(appleId);
        page.Children.Add(password);
        page.Children.Add(Row(
            ActionButton("连接并保存", state, async () =>
            {
                if (!runtime.Running) throw new InvalidOperationException("请先启动网关。");
                var id = appleId.Text.Trim();
                var secret = password.Password.Trim();
                if (secret.Length == 0 && id == settings.AppleId) secret = settings.ApplePassword;
                var response = await runtime.ApiAsync("/api/desktop/icloud", new { appleId = id, password = secret });
                settings.AppleId = id;
                settings.ApplePassword = secret;
                settings.Save();
                CalendarAvailabilityChanged(true);
                password.Password = "";
                var names = response.GetProperty("calendars").EnumerateArray().Select(x => x.GetString());
                var calendars = string.Join("、", names);
                return string.IsNullOrEmpty(calendars) ? "已连接 iCloud 日历。" : "已连接。可用日历 " + calendars;
            }),
            ActionButton("断开", state, async () =>
            {
                if (runtime.Running) await runtime.ApiAsync("/api/desktop/icloud", new { disconnect = true });
                settings.AppleId = settings.ApplePassword = "";
                settings.Save();
                CalendarAvailabilityChanged(false);
                appleId.Text = password.Password = "";
                return "已断开 iCloud 日历。";
            }),
            Button("管理应用专用密码", () => { TryOpenExternal(new Uri("https://account.apple.com/"), state); return Task.CompletedTask; })));
        page.Children.Add(state);
    }

    private async Task NextDialogAsync(Func<Task> action)
    {
        // The old ContentDialog must finish dismissing before another dialog opens.
        while (dialogOpen && !quitting) await Task.Delay(30);
        if (!quitting) await action();
    }

    private async Task<string> QqStatusAsync()
    {
        var login = await runtime.ApiAsync("/api/qq/login-status");
        if (!login.TryGetProperty("ok", out var ok) || ok.ValueKind != JsonValueKind.True)
            return login.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.String
                ? error.GetString()! : "QQ 小号尚未上线。";
        var data = login.GetProperty("login");
        var nickname = data.TryGetProperty("nickname", out var name) && name.ValueKind == JsonValueKind.String
            ? name.GetString() : null;
        return "QQ 已上线 · " + (!string.IsNullOrWhiteSpace(nickname) ? nickname : settings.BotQq);
    }

    private sealed record ReleaseCandidate(string Tag, Version Version, Uri ReleaseUri);

    private static Version? CurrentAssemblyVersion
    {
        get
        {
            var version = typeof(MainWindow).Assembly.GetName().Version;
            if (version is null || version.Major < 0 || version.Minor < 0) return null;
            return new Version(version.Major, version.Minor, Math.Max(0, version.Build), Math.Max(0, version.Revision));
        }
    }

    private static string CurrentVersionText => CurrentAssemblyVersion is { } version
        ? (version.Revision > 0
            ? $"{version.Major}.{version.Minor}.{version.Build}.{version.Revision}"
            : $"{version.Major}.{version.Minor}.{version.Build}")
        : "0.0.0";

    private async Task CheckUpdatesAsync(
        bool manual,
        TextBlock? statusLabel = null,
        Button? checkButton = null,
        Button? downloadButton = null,
        Action<Uri?>? onReleaseFound = null)
    {
        if (checkingUpdates)
        {
            if (manual && activeUpdateCheck is not null)
                await RunManualUpdateUiAsync(activeUpdateCheck, statusLabel, checkButton, downloadButton, onReleaseFound);
            return;
        }

        checkingUpdates = true;
        var checkTask = FetchLatestWindowsReleaseAsync();
        activeUpdateCheck = checkTask;
        try
        {
            if (manual)
            {
                await RunManualUpdateUiAsync(checkTask, statusLabel, checkButton, downloadButton, onReleaseFound);
                return;
            }

            var latest = await checkTask;
            ApplyUpdateResult(latest, manual: false, statusLabel: null, downloadButton: null, onReleaseFound: null);
        }
        catch
        {
            // Background startup update checks must stay silent when offline or rate-limited.
        }
        finally
        {
            checkingUpdates = false;
            activeUpdateCheck = null;
        }
    }

    private async Task RunManualUpdateUiAsync(
        Task<ReleaseCandidate?> checkTask,
        TextBlock? statusLabel,
        Button? checkButton,
        Button? downloadButton,
        Action<Uri?>? onReleaseFound)
    {
        if (checkButton is not null)
        {
            checkButton.IsEnabled = false;
            checkButton.Content = "正在检查…";
        }
        if (statusLabel is not null) statusLabel.Text = "正在检查 GitHub 最新版本…";
        if (downloadButton is not null) downloadButton.Visibility = Visibility.Collapsed;
        try
        {
            var latest = await checkTask;
            ApplyUpdateResult(latest, manual: true, statusLabel, downloadButton, onReleaseFound);
        }
        catch (Exception error)
        {
            onReleaseFound?.Invoke(null);
            if (downloadButton is not null) downloadButton.Visibility = Visibility.Collapsed;
            if (statusLabel is not null) statusLabel.Text = "更新检查失败 · " + error.Message;
        }
        finally
        {
            if (checkButton is not null)
            {
                checkButton.Content = "检查更新";
                checkButton.IsEnabled = true;
            }
        }
    }

    private void ApplyUpdateResult(
        ReleaseCandidate? latest,
        bool manual,
        TextBlock? statusLabel,
        Button? downloadButton,
        Action<Uri?>? onReleaseFound)
    {
        var current = CurrentAssemblyVersion;
        var currentText = CurrentVersionText;
        bool newer = latest is not null && current is not null && latest.Version > current;
        if (newer && latest is not null)
        {
            onReleaseFound?.Invoke(latest.ReleaseUri);
            if (downloadButton is not null) downloadButton.Visibility = Visibility.Visible;

            var bannerButton = new Button
            {
                Content = "前往下载",
                Style = Application.Current.Resources["AccentButtonStyle"] as Style
            };
            bannerButton.Click += (_, _) => TryOpenExternal(latest.ReleaseUri);
            ShowStatus(
                "有新的 Windows 版本",
                $"{latest.Tag} 已发布（当前 v{currentText}），可点击「前往下载」打开 GitHub 发布页。",
                InfoBarSeverity.Informational,
                bannerButton);

            if (manual && statusLabel is not null)
                statusLabel.Text = $"发现新版本 {latest.Tag}（当前 v{currentText}），点击「前往下载」打开 GitHub 发布页。";
            return;
        }

        onReleaseFound?.Invoke(null);
        if (downloadButton is not null) downloadButton.Visibility = Visibility.Collapsed;
        if (manual && statusLabel is not null)
        {
            var latestTag = latest?.Tag ?? $"v{currentText}";
            statusLabel.Text = $"当前已是最新版本（{latestTag}）。";
        }
    }

    private static async Task<ReleaseCandidate?> FetchLatestWindowsReleaseAsync()
    {
        using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(12) };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("WorkBuddy-QQ-Gateway-Windows");

        Exception? primaryError = null;
        try
        {
            var redirectCandidate = await TryFetchLatestRedirectAsync(client);
            if (redirectCandidate is not null) return redirectCandidate;
        }
        catch (Exception error)
        {
            primaryError = error;
        }

        try
        {
            var apiCandidate = await TryFetchLatestFromApiAsync(client);
            if (apiCandidate is not null) return apiCandidate;
            if (primaryError is not null) throw primaryError;
            return null;
        }
        catch
        {
            if (primaryError is not null) throw primaryError;
            throw;
        }
    }

    private static async Task<ReleaseCandidate?> TryFetchLatestRedirectAsync(HttpClient client)
    {
        HttpResponseMessage? response = null;
        try
        {
            using var headRequest = new HttpRequestMessage(HttpMethod.Head, GitHubLatestReleaseUri);
            response = await client.SendAsync(headRequest, HttpCompletionOption.ResponseHeadersRead);
            if (!response.IsSuccessStatusCode)
            {
                response.Dispose();
                response = null;
            }
        }
        catch (HttpRequestException)
        {
            response?.Dispose();
            response = null;
        }

        if (response is null)
        {
            using var getRequest = new HttpRequestMessage(HttpMethod.Get, GitHubLatestReleaseUri);
            response = await client.SendAsync(getRequest, HttpCompletionOption.ResponseHeadersRead);
        }

        using (response)
        {
            if (!response.IsSuccessStatusCode) return null;
            return TryExtractReleaseFromRedirectUri(response.RequestMessage?.RequestUri, out var candidate)
                ? candidate
                : null;
        }
    }

    private static bool TryExtractReleaseFromRedirectUri(Uri? finalUri, out ReleaseCandidate? candidate)
    {
        candidate = null;
        if (finalUri is null ||
            !string.Equals(finalUri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(finalUri.Host, "github.com", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        const string prefix = $"/{GitHubRepository}/releases/tag/";
        var path = finalUri.AbsolutePath;
        if (!path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return false;

        var rawTag = path[prefix.Length..].Trim('/');
        if (string.IsNullOrWhiteSpace(rawTag) || rawTag.Contains('/')) return false;

        var tag = Uri.UnescapeDataString(rawTag);
        if (ParseWindowsRelease(tag) is not { } version) return false;

        candidate = new ReleaseCandidate(tag, version, BuildTagReleaseUri(tag));
        return true;
    }

    private static async Task<ReleaseCandidate?> TryFetchLatestFromApiAsync(HttpClient client)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, GitHubReleasesApiUri);
        request.Headers.Accept.ParseAdd("application/vnd.github+json");
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        response.EnsureSuccessStatusCode();
        await using var stream = await response.Content.ReadAsStreamAsync();
        using var document = await JsonDocument.ParseAsync(stream);
        if (document.RootElement.ValueKind != JsonValueKind.Array) return null;

        ReleaseCandidate? preferred = null;
        ReleaseCandidate? fallback = null;
        foreach (var release in document.RootElement.EnumerateArray())
        {
            if (release.TryGetProperty("draft", out var draft) && draft.ValueKind == JsonValueKind.True) continue;
            if (release.TryGetProperty("prerelease", out var prerelease) && prerelease.ValueKind == JsonValueKind.True) continue;
            if (!release.TryGetProperty("tag_name", out var tagElement) || tagElement.ValueKind != JsonValueKind.String) continue;

            var tag = tagElement.GetString();
            if (string.IsNullOrWhiteSpace(tag) || ParseWindowsRelease(tag) is not { } version) continue;

            var releaseUri = release.TryGetProperty("html_url", out var htmlUrlElement)
                && htmlUrlElement.ValueKind == JsonValueKind.String
                && Uri.TryCreate(htmlUrlElement.GetString(), UriKind.Absolute, out var parsedUri)
                && string.Equals(parsedUri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)
                ? parsedUri
                : BuildTagReleaseUri(tag);

            var candidate = new ReleaseCandidate(tag, version, releaseUri);
            bool hasWindowsSetup = release.TryGetProperty("assets", out var assets)
                && assets.ValueKind == JsonValueKind.Array
                && assets.EnumerateArray().Any(asset =>
                    asset.TryGetProperty("name", out var nameElement)
                    && nameElement.ValueKind == JsonValueKind.String
                    && nameElement.GetString()?.EndsWith("-win-x64-setup.exe", StringComparison.OrdinalIgnoreCase) == true);

            if (hasWindowsSetup)
            {
                if (preferred is null || candidate.Version > preferred.Version) preferred = candidate;
            }
            else if (fallback is null || candidate.Version > fallback.Version)
            {
                fallback = candidate;
            }
        }
        return preferred ?? fallback;
    }

    private static Uri BuildTagReleaseUri(string tag) =>
        new($"{GitHubReleasesUri.AbsoluteUri}/tag/{Uri.EscapeDataString(tag)}");

    private static Version? ParseWindowsRelease(string tag)
    {
        if (string.IsNullOrWhiteSpace(tag)) return null;
        var normalized = tag.Trim().TrimStart('v', 'V');
        var parts = normalized.Split("-windows.", StringSplitOptions.None);
        if (!Version.TryParse(parts[0], out var version) || version.Major < 0 || version.Minor < 0 || version.Build < 0)
            return null;
        if (parts.Length == 1)
            return new Version(version.Major, version.Minor, version.Build, Math.Max(0, version.Revision));
        return parts.Length == 2 && version.Revision < 0 && int.TryParse(parts[1], out int revision) && revision >= 0
            ? new Version(version.Major, version.Minor, version.Build, revision)
            : null;
    }

    private Task ShowLocalWebAsync(Uri uri, string title)
    {
        var window = new Window { Title = title };
        var content = Page(title);
        content.Padding = new Thickness(20);
        content.Children.Add(Body(uri == GatewayRuntime.VncUri
            ? "用浏览器连接 SnowLuma 远程桌面，使用机器人 QQ 扫码。首次登录后，第二次启动 Linux QQ 时可勾选「自动登录」。"
            : "在浏览器中打开 SnowLuma 的本机管理页。"));
        content.Children.Add(Muted(uri.AbsoluteUri));
        var status = Muted("");
        var toolbar = InlineActions(Button("浏览器打开", () => { TryOpenExternal(uri, status); return Task.CompletedTask; }));
        if (uri == GatewayRuntime.VncUri)
            toolbar.Children.Add(Button("复制 VNC 密码", () => { TryCopy(settings.VncPassword, status, "已复制 VNC 密码。"); return Task.CompletedTask; }));
        toolbar.Children.Add(Button("完成", () => { window.Close(); return Task.CompletedTask; }));
        content.Children.Add(toolbar);
        content.Children.Add(status);
        var closed = new TaskCompletionSource();
        window.Closed += (_, _) => closed.TrySetResult();
        DesktopPageChrome.SetContent(window, content, 550, 320);
        window.Activate();
        return closed.Task;
    }

    private static void Copy(string value)
    {
        var data = new DataPackage();
        data.SetText(value);
        Clipboard.SetContent(data);
    }

    private void TryCopy(string value, TextBlock? status = null, string? success = null)
    {
        try
        {
            Copy(value);
            if (status is not null && success is not null) status.Text = success;
        }
        catch (Exception error)
        {
            if (status is not null) status.Text = "复制失败 · " + error.Message;
            else ShowStatus("复制失败", error.Message, InfoBarSeverity.Warning);
        }
    }

    private void ApplyPowerMode()
    {
        SetThreadExecutionState(settings.KeepAwake && runtime.Running ? 0x80000001u : 0x80000000u);
    }

    [DllImport("kernel32.dll")]
    private static extern uint SetThreadExecutionState(uint flags);

    private static StackPanel Page(string heading)
    {
        var panel = new StackPanel { Spacing = 12, Padding = new Thickness(0, 0, 8, 8) };
        panel.Children.Add(new TextBlock { Text = heading, FontSize = 22, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold });
        return panel;
    }

    private static TextBlock Heading(string text) => new()
    {
        Text = text, FontSize = 16, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Margin = new Thickness(0, 5, 0, 0)
    };
    private static TextBlock Body(string text) => new() { Text = text, TextWrapping = TextWrapping.Wrap };
    private static TextBox Field(string label, string text = "", string placeholder = "") =>
        new() { Header = label, Text = text, PlaceholderText = placeholder };
    private static ToggleSwitch SettingToggle(string label, bool state) => new() { Header = label, IsOn = state };
    private static FlowPanel Row(params UIElement[] children) => InlineActions(children);

    private Button Button(string text, Func<Task> run)
    {
        var button = new Button { Content = text };
        button.Click += async (_, _) =>
        {
            button.IsEnabled = false;
            try { await run(); }
            catch (Exception error)
            {
                if (!quitting) ShowStatus("操作失败", error.Message, InfoBarSeverity.Error);
            }
            finally { button.IsEnabled = true; }
        };
        return button;
    }

    private Button ActionButton(string text, TextBlock status, Func<Task<string>> run) => Button(text, async () =>
    {
        try { status.Text = "正在处理…"; status.Text = await run(); }
        catch (Exception error) { status.Text = error.Message; }
    });
}
