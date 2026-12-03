using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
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
    private const string GitHubRepository = "DrivingGodJ/workbuddy-qq-agent-gateway";
    private static readonly Uri GitHubReleasesUri = new($"https://github.com/{GitHubRepository}/releases");
    private static readonly Uri GitHubLatestReleaseUri = new($"https://github.com/{GitHubRepository}/releases/latest");
    private static readonly Uri GitHubReleasesApiUri = new($"https://api.github.com/repos/{GitHubRepository}/releases?per_page=15");
    private static readonly string[] SettingsPages =
        ["服务与启动", "账号与登录", "人格与模型", "局域网面板", "智能家居与权限", "存储、日志与卸载"];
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

    private async Task OpenSettingsAsync(int selected)
    {
        if (dialogOpen || quitting || Root.XamlRoot is null) return;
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
                _ => NativeMaintenancePage()
            };
        };
        pages.SelectedItem = pages.MenuItems[selected];
        try { await ShowDialogSafelyAsync(dialog); }
        finally { activeAuthSection?.Dispose(); }
    }

    private StackPanel GeneralPage(ContentDialog dialog)
    {
        var page = Page("服务与启动");
        var line = Body(runtime.Running ? "网关正在运行" : "网关未启动");
        page.Children.Add(line);
        page.Children.Add(Row(
            ActionButton("启动", line, async () => { manuallyStopped = false; await ConnectAsync(); return runtime.Running ? "网关已启动" : (lastConnectError ?? "网关启动失败，请查看主窗口提示。"); }),
            ActionButton("停止", line, async () => { await StopGatewayAsync(); return "网关已停止。"; }),
            ActionButton("重启", line, async () => { await StopGatewayAsync(); manuallyStopped = false; await ConnectAsync(); return runtime.Running ? "网关已重新启动" : (lastConnectError ?? "网关启动失败。"); }),
            Button("安装向导", async () => { dialog.Hide(); await NextDialogAsync(OpenOnboardingAsync); })));
        var options = new[]
        {
            SettingToggle("登录 Windows 后自启", settings.StartAtLogin),
            SettingToggle("关闭主窗口时继续在托盘运行", settings.RunInTray),
            SettingToggle("启动时检查更新", settings.CheckUpdates),
            SettingToggle("防止系统空闲休眠", settings.KeepAwake),
            SettingToggle("退出后保留 WSL 轻量引擎运行", settings.KeepWslEngineRunningAfterExit)
        };
        foreach (var item in options) page.Children.Add(item);
        page.Children.Add(Muted($"退出网关时总会停止 SnowLuma。关闭引擎时仅停止本应用专用的 {DesktopSettings.WslDistro} 实例，不会影响你的其他 WSL 发行版。"));
        page.Children.Add(ActionButton("保存启动设置", line, () =>
        {
            settings.RunInTray = options[1].IsOn;
            settings.CheckUpdates = options[2].IsOn;
            settings.KeepAwake = options[3].IsOn;
            settings.KeepWslEngineRunningAfterExit = options[4].IsOn;
            SetStartAtLogin(options[0].IsOn);
            ApplyPowerMode();
            return Task.FromResult("已保存启动设置。");
        }));
        page.Children.Add(Heading("软件更新"));
        page.Children.Add(Muted($"当前版本 v{CurrentVersionText}"));
        var updateStatus = Body("");
        Uri? latestReleaseUri = null;
        var downloadButton = new Button
        {
            Content = "前往下载",
            Style = Application.Current.Resources["AccentButtonStyle"] as Style,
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
        page.Children.Add(Row(checkUpdatesButton, downloadButton));
        page.Children.Add(updateStatus);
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

    private StackPanel AccountsPage(out WorkBuddyAuthSection authSection)
    {
        var page = Page("账号与登录");
        authSection = CreateWorkBuddyAuthSection(showHeading: true);
        page.Children.Add(authSection.Root);
        var section = authSection;
        page.Loaded += (_, _) => section.StartAutoProbe();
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
        Button? save = null;
        void Show(JsonElement info)
        {
            enabled.IsOn = info.GetProperty("enabled").GetBoolean();
            port.Text = info.GetProperty("port").ToString();
            var lastError = info.TryGetProperty("lastError", out var errProp) && errProp.ValueKind == JsonValueKind.String
                ? errProp.GetString() : null;
            state.Text = info.GetProperty("running").GetBoolean()
                ? $"局域网面板运行中 · {info.GetProperty("activeSessions")} 个设备已登录"
                : (enabled.IsOn && !string.IsNullOrWhiteSpace(lastError) ? "局域网面板启动失败 · " + lastError : "局域网面板未启用");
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
                address.Children.Add(Row(Button(uri.AbsoluteUri, () => { TryOpenExternal(uri, state); return Task.CompletedTask; }),
                    Button("复制", () => { TryCopy(uri.AbsoluteUri, state, "已复制面板地址。"); return Task.CompletedTask; })));
            }
            if (save is not null) save.IsEnabled = true;
        }
        page.Children.Add(enabled);
        page.Children.Add(port);
        page.Children.Add(password);
        save = ActionButton("保存并应用", state, async () =>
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
                if (password.Password.Length > 0) TryCopy(password.Password, state, "已复制输入框中的密码。");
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
            try { Show(await runtime.ApiAsync("/api/lan-panel/status")); }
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
