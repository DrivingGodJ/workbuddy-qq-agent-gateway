using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Net.Http.Json;
using System.Text.Json;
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
    private static readonly string[] SettingsPages =
        ["服务与启动", "账号与登录", "人格与模型", "局域网面板", "智能家居与权限", "存储、日志与卸载"];

    private ContentDialog CreateDialog(string title, FrameworkElement content)
    {
        var dialog = new ContentDialog
        {
            XamlRoot = Root.XamlRoot, Title = title, Content = content, CloseButtonText = "关闭"
        };
        dialog.Resources["ContentDialogMaxWidth"] = 940.0;
        return dialog;
    }

    private async Task OpenSettingsAsync(int selected)
    {
        if (dialogOpen) return;
        dialogOpen = true;
        try
        {
            var panel = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch };
            var scroller = Scroll(panel);
            scroller.Padding = new Thickness(18, 8, 10, 0);
            var pages = NavigationPanel(190, scroller);
            pages.Width = Math.Clamp(Root.ActualWidth - 90, 440, 790);
            pages.Height = Math.Clamp(Root.ActualHeight - 180, 340, 510);
            string[] icons = ["\uE713", "\uE77B", "\uE8D4", "\uE774", "\uE72E", "\uEDA2"];
            for (int index = 0; index < SettingsPages.Length; index++)
                pages.MenuItems.Add(NavigationItem(SettingsPages[index], index, icons[index]));
            var dialog = CreateDialog("设置", pages);
            pages.SelectionChanged += (_, args) =>
            {
                if (args.SelectedItem is not NavigationViewItem { Tag: int index }) return;
                scroller.ChangeView(null, 0, null, disableAnimation: true);
                panel.Content = index switch
                {
                    0 => GeneralPage(dialog),
                    1 => AccountsPage(),
                    2 => NativePersonaPage(),
                    3 => LanPage(),
                    4 => PermissionsPage(),
                    _ => NativeMaintenancePage()
                };
            };
            pages.SelectedItem = pages.MenuItems[selected];
            await dialog.ShowAsync();
        }
        finally { dialogOpen = false; }
    }

    private StackPanel GeneralPage(ContentDialog dialog)
    {
        var page = Page("服务与启动");
        var line = Body(runtime.Running ? "网关正在运行" : "网关未启动");
        page.Children.Add(line);
        page.Children.Add(Row(
            ActionButton("启动", line, async () => { manuallyStopped = false; await ConnectAsync(); return runtime.Running ? "网关已启动" : "网关启动失败，请查看主窗口提示。"; }),
            ActionButton("停止", line, async () => { await StopGatewayAsync(); return "网关已停止。"; }),
            ActionButton("重启", line, async () => { await StopGatewayAsync(); manuallyStopped = false; await ConnectAsync(); return runtime.Running ? "网关已重新启动" : "网关启动失败。"; }),
            Button("安装向导", async () => { dialog.Hide(); await NextDialogAsync(OpenOnboardingAsync); })));
        var options = new[]
        {
            SettingToggle("登录 Windows 后自启", settings.StartAtLogin),
            SettingToggle("关闭主窗口时继续在托盘运行", settings.RunInTray),
            SettingToggle("启动时检查更新", settings.CheckUpdates),
            SettingToggle("防止系统空闲休眠", settings.KeepAwake),
            SettingToggle("退出后保留 Docker Desktop 运行", settings.KeepDockerDesktopRunningAfterExit)
        };
        foreach (var item in options) page.Children.Add(item);
        page.Children.Add(Muted("退出网关时总会停止 SnowLuma。关闭 Docker Desktop 也会停止其中运行的其他容器。"));
        page.Children.Add(ActionButton("保存启动设置", line, () =>
        {
            settings.RunInTray = options[1].IsOn;
            settings.CheckUpdates = options[2].IsOn;
            settings.KeepAwake = options[3].IsOn;
            settings.KeepDockerDesktopRunningAfterExit = options[4].IsOn;
            SetStartAtLogin(options[0].IsOn);
            ApplyPowerMode();
            return Task.FromResult("已保存启动设置。");
        }));
        page.Children.Add(Button("检查更新", async () => { await CheckUpdatesAsync(true, line); }));
        page.Children.Add(Heading("SnowLuma 容器"));
        var containerStatus = Muted("");
        page.Children.Add(InlineActions(
            ActionButton("启动 / 恢复", containerStatus, async () =>
            {
                pauseSnowLuma = false;
                await runtime.ManageSnowLumaAsync("start");
                return "SnowLuma 已启动。";
            }),
            ActionButton("重启容器", containerStatus, async () =>
            {
                pauseSnowLuma = false;
                await runtime.ManageSnowLumaAsync("restart");
                return "SnowLuma 已重启。";
            }),
            ActionButton("停止容器", containerStatus, async () =>
            {
                pauseSnowLuma = true;
                try { await runtime.ManageSnowLumaAsync("stop"); }
                catch { pauseSnowLuma = false; throw; }
                return "SnowLuma 已停止。";
            })));
        page.Children.Add(containerStatus);
        return page;
    }

    private StackPanel AccountsPage()
    {
        var page = Page("账号与登录");
        var state = Body("");
        var progress = new ProgressBar { Visibility = Visibility.Collapsed };
        page.Children.Add(Heading("WorkBuddy 账号"));
        page.Children.Add(Row(
            ActionButton("打开 WorkBuddy 登录终端", state, async () =>
            {
                try
                {
                    return await OpenWorkBuddyLoginAsync(update =>
                    {
                        state.Text = update.Message;
                        progress.IsIndeterminate = !update.Percent.HasValue;
                        progress.Value = update.Percent ?? 0;
                        progress.Visibility = Visibility.Visible;
                    });
                }
                finally { progress.Visibility = Visibility.Collapsed; }
            }),
            ActionButton("检查登录", state, WorkBuddyStatusAsync)));
        page.Children.Add(state);
        page.Children.Add(progress);
        page.Children.Add(Heading("QQ 小号与 SnowLuma"));
        var qq = Body(settings.Configured ? $"管理员 {settings.OwnerQq} · 机器人 {settings.BotQq}" : "请先完成安装向导。");
        page.Children.Add(qq);
        page.Children.Add(Row(
            Button("打开 QQ 扫码桌面 (noVNC)", () => ShowLocalWebAsync(GatewayRuntime.VncUri, "QQ 登录桌面")),
            Button("打开 SnowLuma 管理页", () => ShowLocalWebAsync(GatewayRuntime.AdminUri, "SnowLuma 管理页"))));
        page.Children.Add(ActionButton("重新检测 QQ", qq, QqStatusAsync));
        return page;
    }

    private StackPanel LanPage()
    {
        var page = Page("局域网面板");
        var enabled = SettingToggle("启用局域网面板", false);
        var port = Field("端口", "3790");
        var password = new PasswordBox { Header = "面板密码", PlaceholderText = "6–128 位，留空保留已保存的密码" };
        var state = Body("");
        var address = new StackPanel { Spacing = 4 };
        void Show(JsonElement info)
        {
            enabled.IsOn = info.GetProperty("enabled").GetBoolean();
            port.Text = info.GetProperty("port").ToString();
            state.Text = info.GetProperty("running").GetBoolean()
                ? $"局域网面板运行中 · {info.GetProperty("activeSessions")} 个设备已登录" : "局域网面板未启用";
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
                address.Children.Add(Row(Button(uri.AbsoluteUri, () => { OpenExternal(uri); return Task.CompletedTask; }),
                    Button("复制", () => { Copy(uri.AbsoluteUri); return Task.CompletedTask; })));
            }
        }
        page.Children.Add(enabled);
        page.Children.Add(port);
        page.Children.Add(password);
        var save = ActionButton("保存并应用", state, async () =>
            {
                if (!int.TryParse(port.Text, out int number) || number is < 1024 or > 65535 || number == GatewayRuntime.CallbackPort)
                    throw new ArgumentException("请填写 1024–65535 的可用端口。");
                Show(await runtime.ApiAsync("/api/lan-panel/config", new { enabled = enabled.IsOn, port = number, password = password.Password }));
                password.Password = "";
                return state.Text;
            });
        page.Children.Add(InlineActions(save,
            ActionButton("读取当前设置", state, async () => { Show(await runtime.ApiAsync("/api/lan-panel/status")); return state.Text; }),
            Button("生成强密码", () =>
            {
                password.Password = Convert.ToHexString(RandomNumberGenerator.GetBytes(10)).ToLowerInvariant();
                return Task.CompletedTask;
            }),
            Button("复制密码", () =>
            {
                if (password.Password.Length > 0) { Copy(password.Password); state.Text = "已复制输入框中的密码。"; }
                return Task.CompletedTask;
            }),
            ActionButton("踢出已登录设备", state, async () =>
            {
                Show(await runtime.ApiAsync("/api/lan-panel/config", new { revokeSessions = true }));
                return state.Text;
            })));
        page.Children.Add(state);
        page.Children.Add(address);
        save.IsEnabled = false;
        page.Loaded += async (_, _) =>
        {
            try { Show(await runtime.ApiAsync("/api/lan-panel/status")); save.IsEnabled = true; }
            catch (Exception error) { state.Text = error.Message; }
        };
        return page;
    }

    private StackPanel PermissionsPage()
    {
        var page = Page("智能家居与权限");
        AddCalendarSettings(page);
        page.Children.Add(Heading("Home Assistant 与小爱音箱"));
        var ha = Field("Home Assistant 地址", settings.HomeAssistantUrl, "http://192.168.x.x:8123");
        var username = Field("Home Assistant 账号", settings.HomeAssistantUsername);
        var password = new PasswordBox { Header = "Home Assistant 密码" };
        var code = new PasswordBox { Header = "二步验证码", Visibility = Visibility.Collapsed };
        var speaker = Picker("小爱音箱", [], "");
        speaker.IsEnabled = false;
        var weather = Field("问候天气地点", settings.SpeakerLocation);
        var state = Body(homeAssistantAvailable ? "已连接 Home Assistant。" : "尚未连接或正在检查。");
        var deviceState = Muted("");
        string? mfaFlow = null;
        bool applying = false;
        Button? disconnect = null;
        foreach (var control in new Control[] { ha, username, password, code }) page.Children.Add(control);
        void SetSpeakerOptions(IEnumerable<Choice> devices, string selected)
        {
            var choices = new List<Choice> { new("", "自动选择") };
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
                deviceState.Text = devices.Length == 0 ? "未找到小爱音箱。" : "";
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
        var connect = ActionButton("登录并保存", state, async () =>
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
                    return "请输入二步验证码，再点「登录并保存」。";
                }

                var token = login.Token ?? throw new IOException("Home Assistant 未返回登录凭证。");
                var speakerId = baseUrl == settings.HomeAssistantUrl ? Selected(speaker) : "";
                await SaveSpeakerSettingsAsync(baseUrl, token, speakerId, weather.Text.Trim());
                settings.HomeAssistantUsername = account;
                settings.Save();
                ResetMfa();
                SetSpeakerOptions([], speakerId);
                await LoadSpeakersAsync();
                return "已连接 Home Assistant。";
            }
            finally { applying = false; }
        });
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
        page.Children.Add(Row(connect, disconnect));
        page.Children.Add(state);
        page.Children.Add(speaker);
        page.Children.Add(weather);
        page.Children.Add(ActionButton("保存小爱设置", deviceState, async () =>
        {
            if (applying || !speaker.IsEnabled) return "请先连接 Home Assistant。";
            applying = true;
            try
            {
                await SaveSpeakerSettingsAsync(settings.HomeAssistantUrl, settings.HomeAssistantToken, Selected(speaker), weather.Text.Trim());
                settings.Save();
                return "已保存。";
            }
            finally { applying = false; }
        }));
        page.Children.Add(deviceState);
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
            Button("管理应用专用密码", () => { OpenExternal(new Uri("https://account.apple.com/")); return Task.CompletedTask; })));
        page.Children.Add(state);
    }

    private async Task NextDialogAsync(Func<Task> action)
    {
        // The old ContentDialog must finish dismissing before another dialog opens.
        while (dialogOpen) await Task.Delay(30);
        await action();
    }

    private async Task<string> WorkBuddyStatusAsync()
    {
        if (!File.Exists(GatewayRuntime.CodeBuddy)) return "尚未安装 WorkBuddy SDK。";
        string version = (await GatewayRuntime.RunAsync(GatewayRuntime.CodeBuddy, ["--version"])).Trim();
        if (!runtime.Running) return $"CLI {version} · 启动网关后可探测模型与登录状态。";
        await runtime.ApiAsync("/api/state?refreshModels=1");
        var result = await runtime.ApiAsync("/api/maintenance");
        var engine = result.GetProperty("engine");
        if (!engine.TryGetProperty("account", out var account) || account.ValueKind != JsonValueKind.Object)
            return $"CLI {version} · 正在探测账号。";
        var logged = account.TryGetProperty("loggedIn", out var flag) && flag.ValueKind == JsonValueKind.True;
        return logged ? $"CLI {version} · 已登录 · {account.GetProperty("modelCount")} 个模型" : $"CLI {version} · 尚未检测到登录";
    }

    private async Task<string> QqStatusAsync()
    {
        var login = await runtime.ApiAsync("/api/qq/login-status");
        if (!login.TryGetProperty("ok", out var ok) || ok.ValueKind != JsonValueKind.True)
            return login.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.String
                ? error.GetString()! : "QQ 小号尚未上线。";
        var data = login.GetProperty("login");
        return "QQ 已上线 · " + (data.TryGetProperty("nickname", out var name) ? name.ToString() : settings.BotQq);
    }

    private async Task CheckUpdatesAsync(bool manual, TextBlock? label = null)
    {
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(8) };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("WorkBuddy-QQ-Gateway-Windows");
            var releases = await client.GetFromJsonAsync<JsonElement>(
                "https://api.github.com/repos/DrivingGodJ/workbuddy-qq-agent-gateway/releases?per_page=25");
            var available = releases.EnumerateArray()
                .Where(release => release.GetProperty("assets").EnumerateArray().Any(asset =>
                    asset.GetProperty("name").GetString()?.EndsWith("-win-x64-setup.exe", StringComparison.OrdinalIgnoreCase) == true))
                .Select(release => release.GetProperty("tag_name").ToString())
                .Select(tag => (Tag: tag, Version: ParseWindowsRelease(tag)))
                .OrderByDescending(release => release.Version)
                .FirstOrDefault();
            var current = typeof(MainWindow).Assembly.GetName().Version;
            bool newer = available.Version is { } version && current is not null && version > current;
            if (newer) ShowStatus("有新的 Windows 版本", available.Tag + " 已发布，可在 GitHub Releases 下载。", InfoBarSeverity.Informational);
            if (manual && label is not null) label.Text = newer ? "发现 Windows 更新 " + available.Tag : "当前没有可用的 Windows 更新。";
        }
        catch (Exception error) { if (manual && label is not null) label.Text = "更新检查失败 · " + error.Message; }
    }

    private static Version? ParseWindowsRelease(string tag)
    {
        var parts = tag.TrimStart('v').Split("-windows.", StringSplitOptions.None);
        if (!Version.TryParse(parts[0], out var version) || version.Build < 0) return null;
        if (parts.Length == 1) return new Version(version.Major, version.Minor, version.Build, 0);
        return parts.Length == 2 && int.TryParse(parts[1], out int revision) && revision >= 0
            ? new Version(version.Major, version.Minor, version.Build, revision) : null;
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
        var toolbar = InlineActions(Button("浏览器打开", () => { OpenExternal(uri); return Task.CompletedTask; }));
        if (uri == GatewayRuntime.VncUri)
            toolbar.Children.Add(Button("复制 VNC 密码", () => { Copy(settings.VncPassword); status.Text = "已复制 VNC 密码。"; return Task.CompletedTask; }));
        toolbar.Children.Add(Button("完成", () => { window.Close(); return Task.CompletedTask; }));
        content.Children.Add(toolbar);
        content.Children.Add(status);
        DesktopPageChrome.SetContent(window, content, 550, 320);
        window.Activate();
        return Task.CompletedTask;
    }

    private static void Copy(string value)
    {
        var data = new DataPackage();
        data.SetText(value);
        Clipboard.SetContent(data);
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

    private static Button Button(string text, Func<Task> run)
    {
        var button = new Button { Content = text };
        button.Click += async (_, _) =>
        {
            button.IsEnabled = false;
            try { await run(); }
            finally { button.IsEnabled = true; }
        };
        return button;
    }

    private static Button ActionButton(string text, TextBlock status, Func<Task<string>> run) => Button(text, async () =>
    {
        try { status.Text = "正在处理…"; status.Text = await run(); }
        catch (Exception error) { status.Text = error.Message; }
    });
}
