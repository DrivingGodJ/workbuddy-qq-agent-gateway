using System.Text.RegularExpressions;
using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private static readonly string[] Steps =
        ["检测模式", "运行依赖", "WorkBuddy 登录", "虚拟机与容器", "QQ 扫码与 OneBot", "权限与启动"];

    private async Task OpenOnboardingAsync()
    {
        if (dialogOpen || quitting || Root.XamlRoot is null) return;
        var stepIndex = 0;
        var busy = false;
        var workBuddyBlocking = false;
        var closed = false;
        WorkBuddyAuthSection? workBuddyAuth = null;

        var accentStyle = Application.Current.Resources["AccentButtonStyle"] as Style;
        var accentBrush = Application.Current.Resources.TryGetValue("AccentFillColorDefaultBrush", out var accentResource) && accentResource is Brush ab
            ? ab
            : ConversationPalette.AccentText.Brush;
        var whiteBrush = new SolidColorBrush(Colors.White);
        var transparentBrush = new SolidColorBrush(Colors.Transparent);

        var shell = new Grid
        {
            Width = Math.Clamp(Root.ActualWidth - 110, 540, 800),
            Height = Math.Clamp(Root.ActualHeight - 190, 400, 540)
        };
        shell.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        shell.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        shell.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        shell.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        shell.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var stepCounterText = new TextBlock
        {
            Text = $"第 1 / {Steps.Length} 步",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = ConversationPalette.AccentText.Brush,
            VerticalAlignment = VerticalAlignment.Center
        };
        var stepCounterContent = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5 };
        stepCounterContent.Children.Add(new FontIcon
        {
            Glyph = "\uE734",
            FontSize = 12,
            Foreground = ConversationPalette.AccentText.Brush
        });
        stepCounterContent.Children.Add(stepCounterText);
        var stepCounterPill = new Border
        {
            Child = stepCounterContent,
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(10, 4, 10, 4),
            Background = WindowPalette.Selected.Brush,
            BorderBrush = WindowPalette.SelectedStroke.Brush,
            BorderThickness = new Thickness(1),
            VerticalAlignment = VerticalAlignment.Center
        };

        var headerTitleRow = new Grid { ColumnSpacing = 12 };
        headerTitleRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        headerTitleRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var titleBlock = new TextBlock
        {
            Text = "WorkBuddy QQ Gateway 安装与登录向导",
            FontSize = 18,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center,
            TextWrapping = TextWrapping.Wrap
        };
        Grid.SetColumn(titleBlock, 0);
        Grid.SetColumn(stepCounterPill, 1);
        headerTitleRow.Children.Add(titleBlock);
        headerTitleRow.Children.Add(stepCounterPill);

        var stepButtons = new Button[Steps.Length];
        var stepBadges = new Border[Steps.Length];
        var stepBadgeTexts = new TextBlock[Steps.Length];
        var stepLabelTexts = new TextBlock[Steps.Length];
        var stepBar = new FlowPanel { Spacing = 8 };

        var headerStack = new StackPanel { Spacing = 10, Padding = new Thickness(0, 0, 0, 12) };
        headerStack.Children.Add(headerTitleRow);
        headerStack.Children.Add(stepBar);
        At(shell, headerStack, 0);
        At(shell, new Border { Height = 1, Background = WindowPalette.SurfaceStroke.Brush }, 1);

        var content = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch };
        var message = Body("");
        var progressBar = new ProgressBar { Visibility = Visibility.Collapsed };
        AutomationProperties.SetName(progressBar, "安装和下载进度");
        var statusStack = new StackPanel { Spacing = 8 };
        statusStack.Children.Add(message);
        statusStack.Children.Add(progressBar);
        var statusBox = new Border
        {
            Child = statusStack,
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 10, 12, 10),
            Background = WindowPalette.Selected.Brush,
            BorderBrush = WindowPalette.SelectedStroke.Brush,
            BorderThickness = new Thickness(1),
            Visibility = Visibility.Collapsed
        };

        void SyncStatusBoxVisibility()
        {
            statusBox.Visibility = progressBar.Visibility == Visibility.Visible || !string.IsNullOrWhiteSpace(message.Text)
                ? Visibility.Visible
                : Visibility.Collapsed;
        }
        message.RegisterPropertyChangedCallback(TextBlock.TextProperty, (_, _) => SyncStatusBoxVisibility());
        progressBar.RegisterPropertyChangedCallback(UIElement.VisibilityProperty, (_, _) => SyncStatusBoxVisibility());

        var bodyPanel = new StackPanel { Spacing = 14 };
        bodyPanel.Children.Add(content);
        bodyPanel.Children.Add(statusBox);
        var scroll = Scroll(bodyPanel);
        scroll.Padding = new Thickness(2, 14, 10, 14);
        At(shell, scroll, 2);

        At(shell, new Border { Height = 1, Background = WindowPalette.SurfaceStroke.Brush }, 3);

        var footer = new Grid { Padding = new Thickness(0, 12, 0, 0) };
        footer.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        footer.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        footer.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var previous = new Button { Content = "上一步", Visibility = Visibility.Collapsed };
        var next = new Button { Content = "下一步", Style = accentStyle };
        Grid.SetColumn(previous, 0);
        Grid.SetColumn(next, 2);
        footer.Children.Add(previous);
        footer.Children.Add(next);
        At(shell, footer, 4);

        var dialog = CreateDialog("安装向导", shell);
        dialog.Title = null;

        void UpdateHeaderPills()
        {
            stepCounterText.Text = $"第 {stepIndex + 1} / {Steps.Length} 步";
            for (int i = 0; i < Steps.Length; i++)
            {
                bool active = i == stepIndex;
                stepButtons[i].Background = active ? WindowPalette.Selected.Brush : transparentBrush;
                stepButtons[i].BorderBrush = active ? WindowPalette.SelectedStroke.Brush : WindowPalette.SurfaceStroke.Brush;
                stepBadges[i].Background = active ? accentBrush : WindowPalette.SurfaceStroke.Brush;
                if (active) stepBadgeTexts[i].Foreground = whiteBrush;
                else stepBadgeTexts[i].ClearValue(TextBlock.ForegroundProperty);
                stepLabelTexts[i].FontWeight = active ? FontWeights.SemiBold : FontWeights.Normal;
            }
        }

        void UpdateActionStates()
        {
            bool canInteract = !busy && !workBuddyBlocking;
            foreach (var stepButton in stepButtons) stepButton.IsEnabled = canInteract;
            previous.Visibility = stepIndex > 0 ? Visibility.Visible : Visibility.Collapsed;
            previous.IsEnabled = canInteract && stepIndex > 0;
            next.IsEnabled = canInteract;
            next.Content = stepIndex < Steps.Length - 1 ? "下一步" : "启动网关并进入主界面";
        }

        Task RunStepAsync(Func<Task> operation) => RunStepWithProgressAsync(operation, showProgress: false);
        Task RunSetupAsync(Func<Task> operation) => RunStepWithProgressAsync(operation, showProgress: true);

        void ReportProgress(SetupProgress progress)
        {
            var percent = progress.Percent is { } value ? (int?)Math.Clamp(Math.Round(value), 0, 100) : null;
            var current = percent.HasValue ? $"{progress.Message} · {percent}%" : progress.Message;
            if (message.Text != current) message.Text = current;
            progressBar.IsIndeterminate = !percent.HasValue;
            if (percent.HasValue) progressBar.Value = percent.Value;
        }

        async Task RunStepWithProgressAsync(Func<Task> operation, bool showProgress)
        {
            if (busy) return;
            busy = true;
            UpdateActionStates();
            if (showProgress)
            {
                ReportProgress(new("正在检查运行环境…"));
                progressBar.Visibility = Visibility.Visible;
            }
            try { await operation(); }
            catch (Exception error) { message.Text = error.Message; }
            finally
            {
                progressBar.Visibility = Visibility.Collapsed;
                progressBar.IsIndeterminate = false;
                busy = false;
                UpdateActionStates();
            }
        }

        void Navigate(int target)
        {
            if (busy || workBuddyBlocking || target < 0 || target >= Steps.Length) return;
            if (stepIndex == 2 && target != 2)
            {
                workBuddyAuth?.Dispose();
                workBuddyAuth = null;
                workBuddyBlocking = false;
            }
            try { Render(target); }
            catch (Exception error)
            {
                WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "onboarding.log"), error.ToString());
                message.Text = $"无法打开「{Steps[target]}」。{error.Message}";
            }
        }

        for (int index = 0; index < Steps.Length; index++)
        {
            var badgeText = new TextBlock
            {
                Text = $"{index + 1}",
                FontSize = 11,
                FontWeight = FontWeights.Bold,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };
            var badge = new Border
            {
                Width = 18,
                Height = 18,
                CornerRadius = new CornerRadius(9),
                Child = badgeText
            };
            var labelText = new TextBlock
            {
                Text = Steps[index],
                FontSize = 12,
                VerticalAlignment = VerticalAlignment.Center
            };
            var pillBody = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
            pillBody.Children.Add(badge);
            pillBody.Children.Add(labelText);
            var stepButton = new Button
            {
                Content = pillBody,
                Padding = new Thickness(8, 4, 10, 4),
                CornerRadius = new CornerRadius(14),
                BorderThickness = new Thickness(1)
            };
            var targetIndex = index;
            stepButton.Click += (_, _) => Navigate(targetIndex);
            stepButtons[index] = stepButton;
            stepBadges[index] = badge;
            stepBadgeTexts[index] = badgeText;
            stepLabelTexts[index] = labelText;
            stepBar.Children.Add(stepButton);
        }

        previous.Click += (_, _) => Navigate(stepIndex - 1);
        next.Click += async (_, _) =>
        {
            if (stepIndex < Steps.Length - 1) { Navigate(stepIndex + 1); return; }
            if (!settings.Configured) { message.Text = "请返回上一步，先保存 QQ 配置。"; return; }
            manuallyStopped = false;
            await RunStepAsync(async () =>
            {
                await ConnectAsync();
                if (!runtime.Running) throw new InvalidOperationException(lastConnectError ?? "网关启动失败，请检查运行依赖。");
                dialog.Hide();
            });
        };

        dialog.Closing += (_, args) =>
        {
            if (busy && stepIndex != Steps.Length - 1)
            {
                args.Cancel = true;
                return;
            }
            workBuddyAuth?.Dispose();
        };

        var poll = new DispatcherTimer { Interval = TimeSpan.FromSeconds(4) };
        var polling = false;
        poll.Tick += async (_, _) =>
        {
            if (polling || busy || closed || stepIndex != 4 || !runtime.Running) return;
            polling = true;
            try
            {
                var status = await QqStatusAsync();
                if (stepIndex == 4 && !busy) message.Text = status;
            }
            catch { }
            finally { polling = false; }
        };

        void Render(int target)
        {
            var page = new StackPanel { Spacing = 12, Padding = new Thickness(0, 0, 2, 4) };
            switch (target)
            {
                case 0:
                    page.Children.Add(OnboardingHeading("Step 1 · 环境检测与模式选择", "自动识别本机是否已有网关配置，或按向导逐项完成安装与登录。"));
                    if (settings.Configured)
                    {
                        var summary = new StackPanel { Spacing = 10 };
                        summary.Children.Add(Body($"检测到本机已有网关配置（管理员 QQ {settings.OwnerQq} · 机器人 {settings.BotQq}）。可点击下方按钮逐项复查环境，或直接关闭向导进入主界面。"));
                        summary.Children.Add(Row(Button("按向导逐项复查环境", () =>
                        {
                            Navigate(1);
                            return Task.CompletedTask;
                        })));
                        page.Children.Add(Card(summary));
                    }
                    else
                    {
                        page.Children.Add(OnboardingCard("1", "即将为您完成的配置流程", "全程图形化引导，预计 3–5 分钟",
                            Body("• 准备本地运行环境（Node.js、WSL 2 与轻量容器引擎、WorkBuddy SDK 与 CLI）"),
                            Body("• 登录 WorkBuddy / CodeBuddy 账号"),
                            Body("• 初始化 WSL 轻量容器并准备 SnowLuma QQ 容器"),
                            Body("• 同步 OneBot 配置，扫码登录机器人 QQ 小号"),
                            Body("• 配置登录自启与 iCloud 日历并启动网关")));
                        var startButton = Button("开始全新图形化安装 →", () =>
                        {
                            Navigate(1);
                            return Task.CompletedTask;
                        });
                        startButton.Style = accentStyle;
                        startButton.HorizontalAlignment = HorizontalAlignment.Right;
                        page.Children.Add(startButton);
                    }
                    break;
                case 1:
                    page.Children.Add(OnboardingHeading("Step 2 · 运行环境体检与一键准备", "按顺序准备 Node.js、WSL 2、轻量容器引擎与 WorkBuddy SDK。"));
                    page.Children.Add(Card(BuildNodeSetupControls(RunStepAsync, RunSetupAsync, ReportProgress, message)));
                    page.Children.Add(Card(BuildWslSetupControls(RunStepAsync, RunSetupAsync, ReportProgress, message)));
                    page.Children.Add(Card(BuildWslEngineSetupControls(RunSetupAsync, ReportProgress, message)));
                    var sdkPanel = new StackPanel { Spacing = 6 };
                    sdkPanel.Children.Add(new TextBlock
                    {
                        Text = "WorkBuddy SDK 与 CLI",
                        FontSize = 15,
                        FontWeight = FontWeights.SemiBold
                    });
                    sdkPanel.Children.Add(Body("为当前用户准备 Python、WorkBuddy SDK 与图像处理组件。"));
                    sdkPanel.Children.Add(Button("安装 WorkBuddy SDK 与 CLI", () => RunSetupAsync(async () =>
                    {
                        await GatewayRuntime.PreparePythonAsync(ReportProgress);
                        message.Text = "WorkBuddy SDK 与 CLI 已就绪。";
                    })));
                    page.Children.Add(Card(sdkPanel));
                    break;
                case 2:
                    page.Children.Add(OnboardingHeading("Step 3 · WorkBuddy / CodeBuddy 账号登录", "进入本页会自动探测当前登录状态，也可手动刷新或扫码登录。"));
                    workBuddyAuth?.Dispose();
                    workBuddyBlocking = false;
                    var auth = CreateWorkBuddyAuthSection(
                        showHeading: false,
                        onBlockingChanged: blocking =>
                        {
                            if (closed || stepIndex != 2) return;
                            workBuddyBlocking = blocking;
                            UpdateActionStates();
                        });
                    workBuddyAuth = auth;
                    page.Children.Add(auth.Root);
                    page.Loaded += (_, _) => auth.StartAutoProbe();
                    break;
                case 3:
                    page.Children.Add(OnboardingHeading("Step 4 · 初始化虚拟机与 SnowLuma 容器", $"SnowLuma 将在独立的 WSL 轻量容器引擎（{DesktopSettings.WslDistro}）中运行。"));
                    var mirror = Field("镜像来源", settings.Image, "留空时先用官方源，失败后切换南京大学镜像");
                    page.Children.Add(OnboardingCard("1", "选择 SnowLuma 镜像来源", "支持在线镜像源或自定义镜像地址", mirror));
                    var prepareButton = Button("准备 SnowLuma", () => RunSetupAsync(async () =>
                    {
                        settings.Image = await runtime.PrepareSnowLumaAsync(mirror.Text, ReportProgress);
                        settings.Save();
                        mirror.Text = settings.Image;
                        message.Text = "SnowLuma 容器已准备。";
                    }));
                    prepareButton.Style = accentStyle;
                    var startEngineButton = Button("启动轻量引擎", () => RunSetupAsync(async () =>
                    {
                        await WslEngineSetup.EnsureRunningAsync(ReportProgress);
                        message.Text = await WslEngineSetup.DetectAsync();
                    }));
                    page.Children.Add(OnboardingCard("2", "准备并启动容器", "准备 SnowLuma 镜像并确认轻量引擎处于运行状态",
                        Row(prepareButton, startEngineButton)));
                    break;
                case 4:
                    page.Children.Add(OnboardingHeading("Step 5 · QQ 小号扫码登录与 OneBot 对接", "先同步 OneBot，再打开扫码桌面登录机器人 QQ 小号。"));
                    var owner = Field("管理员 QQ 号", settings.OwnerQq);
                    var bot = Field("机器人小号 QQ 号", settings.BotQq);
                    owner.IsReadOnly = bot.IsReadOnly = settings.Configured;
                    var saveAndSyncButton = Button("保存并同步 OneBot 配置", () => RunSetupAsync(async () =>
                    {
                        var adminId = owner.Text.Trim();
                        var botId = bot.Text.Trim();
                        if (!Regex.IsMatch(adminId, "^[1-9][0-9]{4,11}$") || !Regex.IsMatch(botId, "^[1-9][0-9]{4,11}$") || adminId == botId)
                            throw new ArgumentException("请填写两个不同的 5–12 位有效 QQ 号（不能以 0 开头）。");
                        if (string.IsNullOrEmpty(settings.Image)) throw new InvalidOperationException("请返回上一步准备 SnowLuma 容器。");
                        bool wasConfigured = settings.Configured;
                        var previousOwner = settings.OwnerQq;
                        var previousBot = settings.BotQq;
                        settings.OwnerQq = adminId;
                        settings.BotQq = botId;
                        manuallyStopped = false;
                        try
                        {
                            await runtime.StartAsync();
                            await runtime.ConfigureSnowLumaAsync(ReportProgress);
                            settings.Save();
                            owner.IsReadOnly = bot.IsReadOnly = true;
                            message.Text = "OneBot 配置已同步。请打开扫码桌面登录 QQ 小号。";
                        }
                        catch
                        {
                            if (!wasConfigured)
                            {
                                settings.OwnerQq = previousOwner;
                                settings.BotQq = previousBot;
                            }
                            throw;
                        }
                    }));
                    saveAndSyncButton.Style = accentStyle;
                    page.Children.Add(OnboardingCard("1", "填写 QQ 号并同步 OneBot 配置", "请输入管理员 QQ 与机器人小号 QQ",
                        owner, bot, saveAndSyncButton));

                    var openVncButton = Button("打开 QQ 扫码桌面 (noVNC)", () => ShowLocalWebAsync(GatewayRuntime.VncUri, "QQ 登录桌面"));
                    openVncButton.Style = accentStyle;
                    var recheckButton = Button("重新检测", () => RunStepAsync(async () => { message.Text = await QqStatusAsync(); }));
                    page.Children.Add(OnboardingCard("2", "扫码登录机器人 QQ 并检测状态",
                        "首次扫码登录时 Linux QQ 不会显示「自动登录」选项；下次重启快速登录时请勾选「自动登录」再点「登录」。",
                        Row(openVncButton, recheckButton)));
                    break;
                case 5:
                    page.Children.Add(OnboardingHeading("Step 6 · 权限与启动", "配置自启与 iCloud 日历，完成后点击右下角「启动网关并进入主界面」。"));
                    var start = SettingToggle("登录 Windows 后自启", settings.StartAtLogin);
                    start.Toggled += (_, _) =>
                    {
                        try { SetStartAtLogin(start.IsOn); }
                        catch (Exception error) { message.Text = error.Message; }
                    };
                    page.Children.Add(OnboardingCard("1", "登录自启", "推荐开启，以便登录 Windows 后自动启动后台网关", start));
                    var calendarPanel = new StackPanel { Spacing = 8 };
                    AddCalendarSettings(calendarPanel);
                    page.Children.Add(Card(calendarPanel));
                    break;
            }
            content.Content = page;
            stepIndex = target;
            UpdateHeaderPills();
            UpdateActionStates();
            message.Text = "";
            scroll.ChangeView(null, 0, null, disableAnimation: true);
        }

        Render(0);
        poll.Start();
        try { await ShowDialogSafelyAsync(dialog); }
        finally { closed = true; poll.Stop(); workBuddyAuth?.Dispose(); }
    }

    private static StackPanel OnboardingHeading(string title, string subtitle)
    {
        var panel = new StackPanel { Spacing = 4 };
        panel.Children.Add(new TextBlock { Text = title, FontSize = 16, FontWeight = FontWeights.SemiBold });
        panel.Children.Add(Muted(subtitle));
        return panel;
    }

    private Border OnboardingCard(string number, string title, string subtitle, params UIElement[] items)
    {
        var stack = new StackPanel { Spacing = 10 };
        var header = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
        var circleText = new TextBlock
        {
            Text = number,
            FontSize = 11,
            FontWeight = FontWeights.Bold,
            Foreground = ConversationPalette.AccentText.Brush,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center
        };
        var circle = new Border
        {
            Width = 22,
            Height = 22,
            CornerRadius = new CornerRadius(11),
            Background = WindowPalette.Selected.Brush,
            BorderBrush = WindowPalette.SelectedStroke.Brush,
            BorderThickness = new Thickness(1),
            VerticalAlignment = VerticalAlignment.Top,
            Child = circleText
        };
        var titleGroup = new StackPanel { Spacing = 2 };
        titleGroup.Children.Add(new TextBlock { Text = title, FontSize = 14, FontWeight = FontWeights.SemiBold });
        titleGroup.Children.Add(Muted(subtitle));
        header.Children.Add(circle);
        header.Children.Add(titleGroup);
        stack.Children.Add(header);
        foreach (var item in items) stack.Children.Add(item);
        return Card(stack);
    }

    private void SetStartAtLogin(bool enabled)
    {
        using var key = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
        const string name = "WorkBuddyQQGateway";
        if (enabled) key.SetValue(name, "\"" + Environment.ProcessPath + "\" --background");
        else key.DeleteValue(name, throwOnMissingValue: false);
        settings.StartAtLogin = enabled;
        settings.Save();
    }
}
