using System.Text.Json;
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
        ["环境检测", "运行依赖", "CodeBuddy 登录", "虚拟机与容器", "QQ 与 OneBot", "权限与启动"];

    internal enum SubstepVerificationState
    {
        Pending,
        Passed,
        Failed
    }

    internal sealed class VerificationBadgeControl
    {
        private readonly FontIcon icon;
        private readonly TextBlock label;
        public Border Root { get; }

        public VerificationBadgeControl(SubstepVerificationState initialState = SubstepVerificationState.Pending, string? initialText = null)
        {
            icon = new FontIcon
            {
                Glyph = "\uE73E",
                FontSize = 11,
                VerticalAlignment = VerticalAlignment.Center
            };
            label = new TextBlock
            {
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                VerticalAlignment = VerticalAlignment.Center
            };
            var content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5 };
            content.Children.Add(icon);
            content.Children.Add(label);
            Root = new Border
            {
                Child = content,
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(9, 3, 9, 3),
                BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Center
            };
            Set(initialState, initialText);
        }

        public void Set(SubstepVerificationState state, string? customText = null)
        {
            switch (state)
            {
                case SubstepVerificationState.Passed:
                    icon.Glyph = "\uE73E";
                    icon.Foreground = WindowPalette.StatusGreen.Brush;
                    icon.Visibility = Visibility.Visible;
                    label.Text = customText ?? "已通过";
                    label.Foreground = WindowPalette.PositiveText.Brush;
                    Root.Background = WindowPalette.Positive.Brush;
                    Root.BorderBrush = WindowPalette.StatusGreen.Brush;
                    break;
                case SubstepVerificationState.Failed:
                    icon.Glyph = "\uE711";
                    icon.Foreground = WindowPalette.StatusRed.Brush;
                    icon.Visibility = Visibility.Visible;
                    label.Text = customText ?? "未通过";
                    label.Foreground = WindowPalette.StatusRed.Brush;
                    Root.Background = WindowPalette.Surface.Brush;
                    Root.BorderBrush = WindowPalette.StatusRed.Brush;
                    break;
                default:
                    icon.Visibility = Visibility.Collapsed;
                    label.Text = customText ?? "待完成";
                    label.Foreground = WindowPalette.WarningText.Brush;
                    Root.Background = WindowPalette.Warning.Brush;
                    Root.BorderBrush = WindowPalette.WarningText.Brush;
                    break;
            }
        }
    }

    private static bool IsValidSnowLumaImageInput(string? image)
    {
        var trimmed = (image ?? "").Trim();
        return !trimmed.StartsWith('-') && !trimmed.Any(char.IsWhiteSpace);
    }

    private async Task OpenOnboardingAsync()
    {
        if (dialogOpen || quitting || Root.XamlRoot is null) return;
        bool mandatory = settings.NeedsOnboarding;
        bool completedThisSession = false;
        int initialStep = mandatory ? Math.Clamp(settings.OnboardingStep, 0, Steps.Length - 1) : 0;
        if (mandatory && settings.OnboardingCompleted != false)
        {
            settings.OnboardingCompleted = false;
            try { settings.Save(); } catch { }
        }
        var stepIndex = initialStep;
        var busy = false;
        var workBuddyBlocking = false;
        var closed = false;
        WorkBuddyAuthSection? workBuddyAuth = null;

        bool[] stepVerified = new bool[Steps.Length];
        bool step1Detected = initialStep > 0;
        bool depNodeOk = false;
        bool depWslOk = false;
        bool depEngineOk = false;
        bool depSdkOk = false;
        bool workBuddyLoggedIn = lastWorkBuddyAuthStatus?.LoggedIn == true;
        bool step4ImageValid = IsValidSnowLumaImageInput(settings.Image);
        bool step4ContainerReady = false;
        bool step5OneBotSynced = settings.Configured;
        bool step5QqOnline = false;
        Action? syncCurrentStepControls = null;
        Func<Task>? step5PollProbeAsync = null;

        void RecomputeStepVerification()
        {
            stepVerified[0] = step1Detected;
            stepVerified[1] = depNodeOk && depWslOk && depEngineOk && depSdkOk;
            stepVerified[2] = workBuddyLoggedIn;
            stepVerified[3] = step4ImageValid && step4ContainerReady;
            stepVerified[4] = step5OneBotSynced && step5QqOnline;
            stepVerified[5] = true;
        }

        int MaxUnlockedStep()
        {
            int max = 0;
            while (max < Steps.Length - 1 && stepVerified[max])
                max++;
            return max;
        }

        bool CanAdvanceFrom(int index)
        {
            int limit = Math.Min(index, Steps.Length - 2);
            for (int i = 0; i <= limit; i++)
            {
                if (!stepVerified[i]) return false;
            }
            return true;
        }

        string? GetStepVerificationHint()
        {
            for (int i = 0; i < stepIndex && i < Steps.Length - 1; i++)
            {
                if (!stepVerified[i])
                    return $"前置步骤「{Steps[i]}」尚未通过校验，请稍候完成自动检测或返回该步完成。";
            }
            return stepIndex switch
            {
                0 when !stepVerified[0] => "正在检测当前配置状态，请稍候…",
                1 when !stepVerified[1] => $"请先完成并验证全部依赖（{(depNodeOk ? 1 : 0) + (depWslOk ? 1 : 0) + (depEngineOk ? 1 : 0) + (depSdkOk ? 1 : 0)}/4 已通过）",
                2 when !stepVerified[2] => "请先完成 WorkBuddy / CodeBuddy 账号登录",
                3 when !stepVerified[3] => !step4ImageValid
                    ? "请输入有效的 SnowLuma 镜像地址（不能包含空格或以 - 开头）"
                    : "请先完成 SnowLuma 容器准备并确认容器处于运行状态",
                4 when !stepVerified[4] => !step5OneBotSynced
                    ? "请先在本页保存两个 QQ 号并同步 OneBot"
                    : "请先扫码登录机器人 QQ 小号并确认检测为已上线",
                _ => null
            };
        }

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
        var stepBadgeIcons = new FontIcon[Steps.Length];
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

        var footer = new Grid { Padding = new Thickness(0, 12, 0, 0), ColumnSpacing = 12 };
        footer.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        footer.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        footer.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var previous = new Button { Content = "上一步", Visibility = Visibility.Collapsed };
        var openLogs = Button("打开日志目录", () => { TryOpenFolder(GatewayRuntime.LogsDirectory, message); return Task.CompletedTask; });
        var footerLeft = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        if (mandatory)
        {
            footerLeft.Children.Add(Button("退出应用", () =>
            {
                Quit();
                return Task.CompletedTask;
            }));
        }
        footerLeft.Children.Add(openLogs);
        var footerHintText = new TextBlock
        {
            FontSize = 12,
            Foreground = WindowPalette.WarningText.Brush,
            VerticalAlignment = VerticalAlignment.Center,
            HorizontalAlignment = HorizontalAlignment.Right,
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed
        };
        var next = new Button { Content = "下一步", Style = accentStyle };
        Grid.SetColumn(footerLeft, 0);
        Grid.SetColumn(footerHintText, 1);
        var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        actions.Children.Add(previous);
        actions.Children.Add(next);
        Grid.SetColumn(actions, 2);
        footer.Children.Add(footerLeft);
        footer.Children.Add(footerHintText);
        footer.Children.Add(actions);
        At(shell, footer, 4);

        var dialog = CreateDialog("安装向导", shell);
        dialog.Title = null;
        if (mandatory) dialog.CloseButtonText = "";

        void UpdateHeaderPills()
        {
            stepCounterText.Text = $"第 {stepIndex + 1} / {Steps.Length} 步";
            for (int i = 0; i < Steps.Length; i++)
            {
                bool active = i == stepIndex;
                bool completed = stepVerified[i] && i < Steps.Length - 1;
                stepButtons[i].Background = active ? WindowPalette.Selected.Brush : transparentBrush;
                stepButtons[i].BorderBrush = active ? WindowPalette.SelectedStroke.Brush : WindowPalette.SurfaceStroke.Brush;
                if (completed)
                {
                    stepBadges[i].Background = WindowPalette.StatusGreen.Brush;
                    stepBadgeIcons[i].Visibility = Visibility.Visible;
                    stepBadgeTexts[i].Visibility = Visibility.Collapsed;
                }
                else
                {
                    stepBadgeIcons[i].Visibility = Visibility.Collapsed;
                    stepBadgeTexts[i].Visibility = Visibility.Visible;
                    stepBadges[i].Background = active ? accentBrush : WindowPalette.SurfaceStroke.Brush;
                    if (active) stepBadgeTexts[i].Foreground = whiteBrush;
                    else stepBadgeTexts[i].ClearValue(TextBlock.ForegroundProperty);
                }
                stepLabelTexts[i].FontWeight = active ? FontWeights.SemiBold : FontWeights.Normal;
            }
        }

        void UpdateActionStates()
        {
            RecomputeStepVerification();
            bool canInteract = !busy && !workBuddyBlocking;
            int maxAllowed = MaxUnlockedStep();
            for (int i = 0; i < Steps.Length; i++)
                stepButtons[i].IsEnabled = canInteract && i <= maxAllowed;
            previous.Visibility = stepIndex > 0 ? Visibility.Visible : Visibility.Collapsed;
            previous.IsEnabled = canInteract && stepIndex > 0;
            bool canAdvance = stepIndex == Steps.Length - 1
                ? (settings.Configured && CanAdvanceFrom(Steps.Length - 2))
                : CanAdvanceFrom(stepIndex);
            next.IsEnabled = canInteract && canAdvance;
            previous.Content = stepIndex > maxAllowed + 1 ? "返回待检查步骤" : "上一步";
            next.Content = stepIndex < Steps.Length - 1 ? "下一步" : "启动网关并进入主界面";
            var hint = GetStepVerificationHint();
            footerHintText.Text = hint ?? "";
            footerHintText.Visibility = string.IsNullOrEmpty(hint) ? Visibility.Collapsed : Visibility.Visible;
            syncCurrentStepControls?.Invoke();
        }

        void RefreshWizardState()
        {
            if (closed) return;
            RecomputeStepVerification();
            UpdateHeaderPills();
            UpdateActionStates();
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
            RefreshWizardState();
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
                RefreshWizardState();
            }
        }

        void Navigate(int target)
        {
            RecomputeStepVerification();
            if (busy || workBuddyBlocking || target < 0 || target >= Steps.Length) return;
            if (target > MaxUnlockedStep() && target >= stepIndex) return;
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
            var badgeIcon = new FontIcon
            {
                Glyph = "\uE73E",
                FontSize = 10,
                Foreground = whiteBrush,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
                Visibility = Visibility.Collapsed
            };
            var badgeText = new TextBlock
            {
                Text = $"{index + 1}",
                FontSize = 11,
                FontWeight = FontWeights.Bold,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };
            var badgeContent = new Grid();
            badgeContent.Children.Add(badgeIcon);
            badgeContent.Children.Add(badgeText);
            var badge = new Border
            {
                Width = 18,
                Height = 18,
                CornerRadius = new CornerRadius(9),
                Child = badgeContent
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
            stepBadgeIcons[index] = badgeIcon;
            stepBadgeTexts[index] = badgeText;
            stepLabelTexts[index] = labelText;
            stepBar.Children.Add(stepButton);
        }

        previous.Click += (_, _) => Navigate(Math.Min(stepIndex - 1, MaxUnlockedStep()));
        next.Click += async (_, _) =>
        {
            RecomputeStepVerification();
            if (stepIndex < Steps.Length - 1)
            {
                if (CanAdvanceFrom(stepIndex)) Navigate(stepIndex + 1);
                return;
            }
            if (!CanAdvanceFrom(Steps.Length - 2) || !settings.Configured)
            {
                Navigate(Math.Min(4, MaxUnlockedStep()));
                message.Text = "请检查未通过的步骤，再启动网关。";
                return;
            }
            manuallyStopped = false;
            await RunStepAsync(async () =>
            {
                await ConnectAsync();
                if (!runtime.Running) throw new InvalidOperationException(lastConnectError ?? "网关启动失败，请检查运行依赖。");
                settings.OnboardingCompleted = true;
                settings.OnboardingStep = 0;
                settings.Save();
                completedThisSession = true;
                dialog.Hide();
            });
        };

        dialog.Closing += (_, args) =>
        {
            if (mandatory && !completedThisSession && !quitting)
            {
                args.Cancel = true;
                message.Text = "首次安装向导尚未完成，不能跳过；如需重启电脑，直接重启或点击「退出应用」，下次打开会自动从当前步骤继续。";
                return;
            }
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
                if (step5PollProbeAsync is not null)
                    await step5PollProbeAsync();
            }
            catch { }
            finally { polling = false; }
        };

        void Render(int target)
        {
            syncCurrentStepControls = null;
            step5PollProbeAsync = null;
            var page = new StackPanel { Spacing = 12, Padding = new Thickness(0, 0, 2, 4) };
            switch (target)
            {
                case 0:
                    page.Children.Add(OnboardingHeading("Step 1 · 环境检测与模式选择", "自动识别本机是否已有网关配置，或按向导逐项完成安装与登录。"));
                    var step1Badge = new VerificationBadgeControl(
                        step1Detected ? SubstepVerificationState.Passed : SubstepVerificationState.Pending,
                        step1Detected ? (settings.Configured ? "已就绪" : "全新安装已确认") : "检测中…");
                    if (settings.Configured)
                    {
                        var reviewButton = Button("按向导逐项复查环境", () =>
                        {
                            Navigate(1);
                            return Task.CompletedTask;
                        });
                        var guidance = mandatory
                            ? $"检测到本机已有部分网关配置（管理员 QQ {settings.OwnerQq} · 机器人 {settings.BotQq}），但首次安装向导尚未完成，请点击下方按钮继续逐项校验。"
                            : $"检测到本机已有网关配置（管理员 QQ {settings.OwnerQq} · 机器人 {settings.BotQq}）。可点击下方按钮逐项复查环境，或直接关闭向导进入主界面。";
                        page.Children.Add(OnboardingCardWithBadge("1", "已检测到现有网关配置",
                            $"管理员 QQ {settings.OwnerQq} · 机器人 {settings.BotQq}",
                            step1Badge.Root,
                            Body(guidance),
                            Row(reviewButton)));
                    }
                    else
                    {
                        var startButton = Button("开始全新图形化安装 →", () =>
                        {
                            Navigate(1);
                            return Task.CompletedTask;
                        });
                        startButton.Style = accentStyle;
                        startButton.HorizontalAlignment = HorizontalAlignment.Right;
                        page.Children.Add(OnboardingCardWithBadge("1", "即将为您完成的配置流程", "全程图形化引导，预计 3–5 分钟",
                            step1Badge.Root,
                            Body("• 准备本地运行环境（Node.js、WSL 2 与轻量容器引擎、WorkBuddy SDK 与 CLI）"),
                            Body("• 登录 WorkBuddy / CodeBuddy 账号"),
                            Body("• 初始化 WSL 轻量容器并准备 SnowLuma QQ 容器"),
                            Body("• 同步 OneBot 配置，扫码登录机器人 QQ 小号"),
                            Body("• 配置登录自启与 iCloud 日历并启动网关")));
                        page.Children.Add(startButton);
                        syncCurrentStepControls = () => startButton.IsEnabled = !busy && step1Detected;
                    }
                    page.Loaded += (_, _) =>
                    {
                        if (closed || stepIndex != 0) return;
                        _ = Directory.Exists(DesktopSettings.DataDirectory);
                        step1Detected = true;
                        step1Badge.Set(SubstepVerificationState.Passed, settings.Configured ? "已就绪" : "全新安装已确认");
                        RefreshWizardState();
                    };
                    break;
                case 1:
                    page.Children.Add(OnboardingHeading("Step 2 · 运行环境体检与一键准备", "按顺序准备 Node.js、WSL 2、轻量容器引擎与 WorkBuddy SDK（全部通过后才可继续）。"));
                    page.Children.Add(Card(BuildNodeSetupControls(RunStepAsync, RunSetupAsync, ReportProgress, message, ok =>
                    {
                        if (closed) return;
                        depNodeOk = ok;
                        RefreshWizardState();
                    })));
                    page.Children.Add(Card(BuildWslSetupControls(RunStepAsync, RunSetupAsync, ReportProgress, message, ok =>
                    {
                        if (closed) return;
                        depWslOk = ok;
                        RefreshWizardState();
                    })));
                    page.Children.Add(Card(BuildWslEngineSetupControls(RunSetupAsync, ReportProgress, message, ok =>
                    {
                        if (closed) return;
                        depEngineOk = ok;
                        RefreshWizardState();
                    })));

                    var sdkPanel = new StackPanel { Spacing = 6 };
                    var sdkBadge = new VerificationBadgeControl(depSdkOk ? SubstepVerificationState.Passed : SubstepVerificationState.Pending);
                    var sdkHeader = new Grid { ColumnSpacing = 8 };
                    sdkHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    sdkHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                    var sdkTitle = new TextBlock
                    {
                        Text = "WorkBuddy SDK 与 CLI",
                        FontSize = 15,
                        FontWeight = FontWeights.SemiBold,
                        VerticalAlignment = VerticalAlignment.Center
                    };
                    Grid.SetColumn(sdkTitle, 0);
                    Grid.SetColumn(sdkBadge.Root, 1);
                    sdkHeader.Children.Add(sdkTitle);
                    sdkHeader.Children.Add(sdkBadge.Root);
                    sdkPanel.Children.Add(sdkHeader);

                    var sdkStatus = Body("正在检测 Python、WorkBuddy SDK 与 Headless CLI…");
                    sdkPanel.Children.Add(sdkStatus);
                    var sdkGeneration = 0;

                    async Task ProbeSdkAsync(int gen, bool treatMissingAsPending)
                    {
                        bool pythonExists = File.Exists(GatewayRuntime.Python);
                        bool cliExists = File.Exists(GatewayRuntime.CodeBuddy);
                        bool ok = false;
                        string? probeOut = null;
                        if (pythonExists && cliExists)
                        {
                            try
                            {
                                probeOut = await GatewayRuntime.RunAsync(GatewayRuntime.Python,
                                    ["-I", "-c", "import sys, codebuddy_agent_sdk, PIL; print(sys.version.split()[0], codebuddy_agent_sdk.__version__, PIL.__version__)"]);
                                ok = !string.IsNullOrWhiteSpace(probeOut);
                            }
                            catch
                            {
                                ok = false;
                            }
                        }
                        if (gen != sdkGeneration || closed) return;
                        depSdkOk = ok;
                        if (ok)
                        {
                            sdkStatus.Text = $"WorkBuddy SDK 与 CLI 已就绪（{probeOut!.Trim()}）。";
                            sdkBadge.Set(SubstepVerificationState.Passed);
                        }
                        else if (treatMissingAsPending && !pythonExists && !cliExists)
                        {
                            sdkStatus.Text = "尚未安装 Python、WorkBuddy SDK 与图像处理组件，请点击下方按钮一键安装。";
                            sdkBadge.Set(SubstepVerificationState.Pending);
                        }
                        else
                        {
                            sdkStatus.Text = !pythonExists || !cliExists
                                ? "WorkBuddy SDK 或 CodeBuddy CLI 缺失，请重新点击安装。"
                                : "WorkBuddy SDK 校验未通过，请点击安装以修复依赖。";
                            sdkBadge.Set(SubstepVerificationState.Failed);
                        }
                        RefreshWizardState();
                    }

                    sdkPanel.Children.Add(InlineActions(
                        Button("安装 WorkBuddy SDK 与 CLI", () => RunSetupAsync(async () =>
                        {
                            var gen = ++sdkGeneration;
                            try
                            {
                                await GatewayRuntime.PreparePythonAsync(ReportProgress);
                                await ProbeSdkAsync(gen, treatMissingAsPending: false);
                                message.Text = depSdkOk ? "WorkBuddy SDK 与 CLI 已就绪。" : "WorkBuddy SDK 安装后未通过验证。";
                            }
                            catch
                            {
                                if (gen == sdkGeneration)
                                {
                                    depSdkOk = false;
                                    sdkBadge.Set(SubstepVerificationState.Failed);
                                    RefreshWizardState();
                                }
                                throw;
                            }
                        })),
                        Button("检测 SDK", () => RunStepAsync(async () =>
                        {
                            var gen = ++sdkGeneration;
                            await ProbeSdkAsync(gen, treatMissingAsPending: false);
                            message.Text = "";
                        }))));
                    sdkPanel.Loaded += async (_, _) =>
                    {
                        var gen = sdkGeneration;
                        await ProbeSdkAsync(gen, treatMissingAsPending: true);
                    };
                    page.Children.Add(Card(sdkPanel));
                    break;
                case 2:
                    page.Children.Add(OnboardingHeading("Step 3 · WorkBuddy / CodeBuddy 账号登录", "进入本页会自动探测当前登录状态，登录成功后才可进入下一步。"));
                    workBuddyAuth?.Dispose();
                    workBuddyBlocking = false;
                    var auth = CreateWorkBuddyAuthSection(
                        showHeading: false,
                        onBlockingChanged: blocking =>
                        {
                            if (closed || stepIndex != 2) return;
                            workBuddyBlocking = blocking;
                            RefreshWizardState();
                        },
                        onLoginStateChanged: loggedIn =>
                        {
                            if (closed || stepIndex != 2) return;
                            workBuddyLoggedIn = loggedIn;
                            RefreshWizardState();
                        });
                    workBuddyAuth = auth;
                    page.Children.Add(auth.Root);
                    page.Loaded += (_, _) => auth.StartAutoProbe();
                    break;
                case 3:
                    page.Children.Add(OnboardingHeading("Step 4 · 初始化虚拟机与 SnowLuma 容器", $"SnowLuma 将在独立的 WSL 轻量容器引擎（{DesktopSettings.WslDistro}）中运行。"));
                    var mirror = Field("镜像来源", settings.Image, "留空时优先使用 ghcr.1ms.run / ghcr.chenby.cn 国内镜像，失败后自动回退 ghcr.io 官方源");
                    step4ImageValid = IsValidSnowLumaImageInput(mirror.Text);
                    var step4Sub1Badge = new VerificationBadgeControl(
                        step4ImageValid ? SubstepVerificationState.Passed : SubstepVerificationState.Failed);
                    mirror.TextChanged += (_, _) =>
                    {
                        step4ImageValid = IsValidSnowLumaImageInput(mirror.Text);
                        step4Sub1Badge.Set(step4ImageValid ? SubstepVerificationState.Passed : SubstepVerificationState.Failed);
                        RefreshWizardState();
                    };
                    page.Children.Add(OnboardingCardWithBadge("1", "选择 SnowLuma 镜像来源", "支持在线镜像源或自定义镜像地址",
                        step4Sub1Badge.Root, mirror));

                    var step4Sub2Badge = new VerificationBadgeControl(
                        step4ContainerReady ? SubstepVerificationState.Passed : SubstepVerificationState.Pending);
                    var step4Sub2Status = Body("正在检测 WSL 轻量引擎与 SnowLuma 容器状态…");
                    var step4Generation = 0;

                    async Task ProbeStep4Async(int gen, bool treatMissingAsPending)
                    {
                        try
                        {
                            var (engineReady, containerRunning, containerImage) = await GatewayRuntime.ProbeSnowLumaStateAsync();
                            if (gen != step4Generation || closed) return;
                            bool ok = engineReady && containerRunning;
                            step4ContainerReady = ok;
                            if (ok)
                            {
                                var imageLabel = string.IsNullOrWhiteSpace(containerImage) ? settings.Image : containerImage;
                                step4Sub2Status.Text = string.IsNullOrWhiteSpace(imageLabel)
                                    ? $"轻量引擎运行中 · 容器 {DesktopSettings.Container} 已就绪。"
                                    : $"轻量引擎运行中 · 容器 {DesktopSettings.Container} 已就绪（{imageLabel}）。";
                                step4Sub2Badge.Set(SubstepVerificationState.Passed);
                            }
                            else
                            {
                                step4Sub2Status.Text = engineReady
                                    ? $"WSL 轻量引擎运行中，容器 {DesktopSettings.Container} 尚未准备或未启动。"
                                    : "WSL 轻量引擎或 SnowLuma 容器尚未运行，请点击「准备 SnowLuma」。";
                                step4Sub2Badge.Set(treatMissingAsPending ? SubstepVerificationState.Pending : SubstepVerificationState.Failed);
                            }
                            RefreshWizardState();
                        }
                        catch (Exception error)
                        {
                            if (gen != step4Generation || closed) return;
                            step4ContainerReady = false;
                            step4Sub2Status.Text = "容器状态检测失败 · " + error.Message;
                            step4Sub2Badge.Set(SubstepVerificationState.Failed);
                            RefreshWizardState();
                        }
                    }

                    var prepareButton = Button("准备 SnowLuma", () => RunSetupAsync(async () =>
                    {
                        var gen = ++step4Generation;
                        try
                        {
                            settings.Image = await runtime.PrepareSnowLumaAsync(mirror.Text, ReportProgress);
                            settings.Save();
                            mirror.Text = settings.Image;
                            step4ImageValid = IsValidSnowLumaImageInput(mirror.Text);
                            step4Sub1Badge.Set(step4ImageValid ? SubstepVerificationState.Passed : SubstepVerificationState.Failed);
                            await ProbeStep4Async(gen, treatMissingAsPending: false);
                            message.Text = step4ContainerReady ? "SnowLuma 容器已准备并运行。" : "SnowLuma 容器未处于运行状态。";
                        }
                        catch
                        {
                            if (gen == step4Generation)
                            {
                                step4ContainerReady = false;
                                step4Sub2Badge.Set(SubstepVerificationState.Failed);
                                RefreshWizardState();
                            }
                            throw;
                        }
                    }));
                    prepareButton.Style = accentStyle;
                    var startEngineButton = Button("启动轻量引擎", () => RunSetupAsync(async () =>
                    {
                        var gen = ++step4Generation;
                        await WslEngineSetup.EnsureRunningAsync(ReportProgress);
                        var engineMsg = await WslEngineSetup.DetectAsync();
                        await ProbeStep4Async(gen, treatMissingAsPending: true);
                        message.Text = engineMsg;
                    }));
                    var probeContainerButton = Button("检测容器状态", () => RunStepAsync(async () =>
                    {
                        var gen = ++step4Generation;
                        await ProbeStep4Async(gen, treatMissingAsPending: false);
                        message.Text = "";
                    }));
                    page.Children.Add(OnboardingCardWithBadge("2", "准备并启动容器", "准备 SnowLuma 镜像并确认轻量引擎与容器处于运行状态",
                        step4Sub2Badge.Root,
                        step4Sub2Status,
                        Row(prepareButton, startEngineButton, probeContainerButton)));
                    page.Loaded += async (_, _) =>
                    {
                        var gen = step4Generation;
                        await ProbeStep4Async(gen, treatMissingAsPending: true);
                    };
                    break;
                case 4:
                    page.Children.Add(OnboardingHeading("Step 5 · QQ 小号扫码登录与 OneBot 对接", "先同步 OneBot，再打开扫码桌面登录机器人 QQ 小号。"));
                    var owner = Field("管理员 QQ 号", settings.OwnerQq);
                    var bot = Field("机器人小号 QQ 号", settings.BotQq);
                    owner.IsReadOnly = bot.IsReadOnly = settings.Configured;

                    var step5Sub1Badge = new VerificationBadgeControl(
                        step5OneBotSynced ? SubstepVerificationState.Passed : SubstepVerificationState.Pending);
                    var step5Sub2Badge = new VerificationBadgeControl(
                        step5QqOnline ? SubstepVerificationState.Passed : SubstepVerificationState.Pending);
                    var step5Sub2Status = Body(step5OneBotSynced
                        ? "OneBot 配置已同步，正在检测机器人 QQ 在线状态…"
                        : "请先完成上方第 1 步，再打开扫码桌面登录机器人 QQ。");

                    var openVncButton = Button("打开 QQ 扫码桌面 (noVNC)", () => ShowLocalWebAsync(GatewayRuntime.VncUri, "QQ 登录桌面"));
                    openVncButton.Style = accentStyle;
                    Button? recheckButton = null;
                    Border? step5Sub2Card = null;
                    var step5Generation = 0;

                    void ApplyStep5CardHighlight()
                    {
                        openVncButton.IsEnabled = !busy && step5OneBotSynced;
                        if (recheckButton is not null) recheckButton.IsEnabled = !busy && step5OneBotSynced;
                        if (step5Sub2Card is not null)
                        {
                            bool highlight = step5OneBotSynced && !step5QqOnline;
                            step5Sub2Card.Background = highlight ? WindowPalette.Selected.Brush : WindowPalette.Surface.Brush;
                            step5Sub2Card.BorderBrush = highlight ? WindowPalette.SelectedStroke.Brush : WindowPalette.SurfaceStroke.Brush;
                        }
                    }

                    async Task<string> ProbeStep5QqAsync(int gen, bool treatOfflineAsPending)
                    {
                        if (!step5OneBotSynced || !runtime.Running)
                        {
                            if (gen == step5Generation && !closed)
                            {
                                step5QqOnline = false;
                                step5Sub2Badge.Set(SubstepVerificationState.Pending);
                                step5Sub2Status.Text = "请先完成第 1 步并同步 OneBot 配置。";
                                RefreshWizardState();
                            }
                            return "请先在第 1 步保存并同步 OneBot 配置。";
                        }

                        var login = await runtime.ApiAsync("/api/qq/login-status");
                        bool online = login.TryGetProperty("ok", out var okProp) && okProp.ValueKind == JsonValueKind.True;
                        string statusText;
                        if (online)
                        {
                            var data = login.GetProperty("login");
                            var nickname = data.TryGetProperty("nickname", out var name) && name.ValueKind == JsonValueKind.String
                                ? name.GetString() : null;
                            statusText = "QQ 已上线 · " + (!string.IsNullOrWhiteSpace(nickname) ? nickname : settings.BotQq);
                        }
                        else
                        {
                            statusText = login.TryGetProperty("error", out var errProp) && errProp.ValueKind == JsonValueKind.String
                                ? errProp.GetString()!
                                : "QQ 小号尚未上线。";
                        }

                        if (gen == step5Generation && !closed)
                        {
                            step5QqOnline = online;
                            step5Sub2Status.Text = statusText;
                            if (online)
                                step5Sub2Badge.Set(SubstepVerificationState.Passed);
                            else
                                step5Sub2Badge.Set(treatOfflineAsPending ? SubstepVerificationState.Pending : SubstepVerificationState.Failed);
                            RefreshWizardState();
                        }
                        return statusText;
                    }

                    recheckButton = Button("重新检测", () => RunStepAsync(async () =>
                    {
                        var gen = ++step5Generation;
                        try
                        {
                            message.Text = await ProbeStep5QqAsync(gen, treatOfflineAsPending: false);
                        }
                        catch
                        {
                            if (gen == step5Generation)
                            {
                                step5QqOnline = false;
                                step5Sub2Badge.Set(SubstepVerificationState.Failed);
                                RefreshWizardState();
                            }
                            throw;
                        }
                    }));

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
                            step5OneBotSynced = true;
                            step5Sub1Badge.Set(SubstepVerificationState.Passed);
                            var gen = ++step5Generation;
                            var statusText = await ProbeStep5QqAsync(gen, treatOfflineAsPending: true);
                            message.Text = step5QqOnline
                                ? statusText
                                : "OneBot 配置已同步。请打开扫码桌面登录 QQ 小号。";
                        }
                        catch
                        {
                            if (!wasConfigured)
                            {
                                // Do not keep a Node gateway running with IDs that were rolled back.
                                try { await runtime.StopAsync(); }
                                catch (Exception stopError) { WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "onboarding.log"), stopError.Message); }
                                settings.OwnerQq = previousOwner;
                                settings.BotQq = previousBot;
                                step5OneBotSynced = false;
                            }
                            step5Sub1Badge.Set(SubstepVerificationState.Failed);
                            RefreshWizardState();
                            throw;
                        }
                    }));
                    saveAndSyncButton.Style = accentStyle;
                    page.Children.Add(OnboardingCardWithBadge("1", "填写 QQ 号并同步 OneBot 配置", "请输入管理员 QQ 与机器人小号 QQ",
                        step5Sub1Badge.Root, owner, bot, saveAndSyncButton));

                    step5Sub2Card = OnboardingCardWithBadge("2", "扫码登录机器人 QQ 并检测状态",
                        "首次扫码登录时 Linux QQ 不会显示「自动登录」选项；下次重启快速登录时请勾选「自动登录」再点「登录」。",
                        step5Sub2Badge.Root,
                        step5Sub2Status,
                        Row(openVncButton, recheckButton));
                    page.Children.Add(step5Sub2Card);

                    syncCurrentStepControls = ApplyStep5CardHighlight;
                    step5PollProbeAsync = async () =>
                    {
                        var gen = step5Generation;
                        var statusText = await ProbeStep5QqAsync(gen, treatOfflineAsPending: true);
                        if (stepIndex == 4 && !busy && !closed) message.Text = statusText;
                    };
                    ApplyStep5CardHighlight();
                    page.Loaded += async (_, _) =>
                    {
                        if (step5OneBotSynced && runtime.Running)
                        {
                            var gen = step5Generation;
                            try { await ProbeStep5QqAsync(gen, treatOfflineAsPending: true); }
                            catch { }
                        }
                    };
                    break;
                case 5:
                    page.Children.Add(OnboardingHeading("Step 6 · 权限与启动", "配置自启与 iCloud 日历，完成后点击右下角「启动网关并进入主界面」。"));
                    var start = SettingToggle("登录 Windows 后自启", settings.StartAtLogin);
                    var startBadge = new VerificationBadgeControl(
                        settings.StartAtLogin ? SubstepVerificationState.Passed : SubstepVerificationState.Pending,
                        settings.StartAtLogin ? "已开启" : "未开启（可选）");
                    start.Toggled += (_, _) =>
                    {
                        try
                        {
                            SetStartAtLogin(start.IsOn);
                            startBadge.Set(
                                settings.StartAtLogin ? SubstepVerificationState.Passed : SubstepVerificationState.Pending,
                                settings.StartAtLogin ? "已开启" : "未开启（可选）");
                        }
                        catch (Exception error)
                        {
                            startBadge.Set(SubstepVerificationState.Failed);
                            message.Text = error.Message;
                        }
                    };
                    page.Children.Add(OnboardingCardWithBadge("1", "登录自启", "推荐开启，以便登录 Windows 后自动启动后台网关",
                        startBadge.Root, start));

                    var calendarPanel = new StackPanel { Spacing = 8 };
                    AddCalendarSettings(calendarPanel);
                    var calendarBadge = new VerificationBadgeControl(
                        !string.IsNullOrEmpty(settings.ApplePassword) ? SubstepVerificationState.Passed : SubstepVerificationState.Pending,
                        !string.IsNullOrEmpty(settings.ApplePassword) ? "已连接" : "未连接（可选）");
                    if (calendarPanel.Children.LastOrDefault() is TextBlock calendarStateLabel)
                    {
                        calendarStateLabel.RegisterPropertyChangedCallback(TextBlock.TextProperty, (_, _) =>
                        {
                            bool connected = !string.IsNullOrEmpty(settings.ApplePassword);
                            calendarBadge.Set(
                                connected ? SubstepVerificationState.Passed : SubstepVerificationState.Pending,
                                connected ? "已连接" : "未连接（可选）");
                        });
                    }
                    page.Children.Add(OnboardingCardWithBadge("2", "iCloud 日历（可选）", "连接后可通过 QQ 帮你读取、创建或删除 iCloud 日历日程",
                        calendarBadge.Root, calendarPanel));
                    break;
            }
            content.Content = page;
            stepIndex = target;
            if (mandatory && settings.OnboardingStep != target)
            {
                settings.OnboardingStep = target;
                try { settings.Save(); } catch { }
            }
            RefreshWizardState();
            message.Text = "";
            scroll.ChangeView(null, 0, null, disableAnimation: true);
        }

        async Task ProbePriorStepsAsync(int resumeStep)
        {
            step1Detected = true;
            RefreshWizardState();
            if (resumeStep > 1)
            {
                try
                {
                    var nodeText = await NodeSetup.DetectAsync();
                    if (!closed) depNodeOk = nodeText.Contains("已就绪", StringComparison.Ordinal);
                }
                catch { }
                try
                {
                    var wslStatus = await WslEngineSetup.InspectWslAsync();
                    if (!closed) depWslOk = wslStatus.IsModernWsl;
                }
                catch { }
                try
                {
                    if (WslEngineSetup.IsDistroRegistered())
                    {
                        var engineText = await WslEngineSetup.DetectAsync();
                        if (!closed) depEngineOk = engineText.Contains("已就绪", StringComparison.Ordinal);
                        if (!depEngineOk && resumeStep >= 3)
                        {
                            if (await WslEngineSetup.EnsureRunningAsync(ReportProgress) && !closed)
                                depEngineOk = (await WslEngineSetup.DetectAsync()).Contains("已就绪", StringComparison.Ordinal);
                        }
                    }
                }
                catch { }
                try
                {
                    if (File.Exists(GatewayRuntime.Python) && File.Exists(GatewayRuntime.CodeBuddy))
                    {
                        var sdkOut = await GatewayRuntime.RunAsync(GatewayRuntime.Python,
                            ["-I", "-c", "import codebuddy_agent_sdk, PIL; print('ok')"]);
                        if (!closed) depSdkOk = !string.IsNullOrWhiteSpace(sdkOut);
                    }
                }
                catch { }
                if (!closed) RefreshWizardState();
            }
            if (resumeStep > 2 && !closed)
            {
                try
                {
                    var authStatus = await WorkBuddyAuthHelper.Shared.InspectAsync();
                    if (!closed)
                    {
                        lastWorkBuddyAuthStatus = authStatus;
                        workBuddyLoggedIn = authStatus.LoggedIn;
                    }
                }
                catch { }
                if (!closed) RefreshWizardState();
            }
            if (resumeStep > 3 && !closed)
            {
                try
                {
                    if (!string.IsNullOrWhiteSpace(settings.Image))
                        await runtime.ResumeSnowLumaAsync(startEngine: true);
                    var (engOk, contOk, _) = await GatewayRuntime.ProbeSnowLumaStateAsync();
                    if (!closed) step4ContainerReady = engOk && contOk;
                }
                catch { }
                if (!closed) RefreshWizardState();
            }
            if (resumeStep >= 4 && settings.Configured && !closed)
            {
                step5OneBotSynced = true;
                try
                {
                    if (!runtime.Running && depNodeOk && depSdkOk && step4ContainerReady)
                        await runtime.StartAsync();
                    if (runtime.Running && !closed)
                    {
                        var login = await runtime.ApiAsync("/api/qq/login-status");
                        if (!closed && login.TryGetProperty("ok", out var okProp) && okProp.ValueKind == JsonValueKind.True)
                            step5QqOnline = true;
                    }
                }
                catch { }
                if (!closed) RefreshWizardState();
            }
        }

        async Task RestoreAsync()
        {
            await ProbePriorStepsAsync(initialStep);
            if (closed || busy || stepIndex != initialStep) return;
            RecomputeStepVerification();
            int required = MaxUnlockedStep();
            if (required < initialStep)
            {
                Navigate(required);
                message.Text = $"已保留原配置，请重新检查「{Steps[required]}」。";
            }
        }

        Render(initialStep);
        if (initialStep > 0) _ = RestoreAsync();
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

    private Border OnboardingCard(string number, string title, string subtitle, params UIElement[] items) =>
        OnboardingCardWithBadge(number, title, subtitle, null, items);

    private Border OnboardingCardWithBadge(string number, string title, string subtitle, UIElement? badge, params UIElement[] items)
    {
        var stack = new StackPanel { Spacing = 10 };
        var header = new Grid { ColumnSpacing = 10 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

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
        Grid.SetColumn(circle, 0);
        Grid.SetColumn(titleGroup, 1);
        header.Children.Add(circle);
        header.Children.Add(titleGroup);
        if (badge is FrameworkElement badgeElement)
        {
            badgeElement.VerticalAlignment = VerticalAlignment.Top;
            Grid.SetColumn(badgeElement, 2);
            header.Children.Add(badgeElement);
        }
        else if (badge is not null)
        {
            header.Children.Add(badge);
        }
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
