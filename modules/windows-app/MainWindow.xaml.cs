using System.Diagnostics;
using System.Text.Json;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using System.Text.Json.Nodes;
using Windows.Graphics;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow : Window
{
    private readonly DesktopSettings settings;
    private readonly GatewayRuntime runtime;
    private readonly DispatcherTimer monitor = new() { Interval = TimeSpan.FromSeconds(12) };
    private readonly DispatcherTimer qqStartupTimer = new() { Interval = TimeSpan.FromSeconds(1) };
    private readonly DispatcherTimer qqFastProbeTimer = new() { Interval = TimeSpan.FromSeconds(2) };
    private TrayIcon? tray;
    private bool workspaceReady, dialogOpen, starting, checking, quitting, manuallyStopped;
    private string? lastConnectError;
    private bool qqBannerDismissed;
    private DateTimeOffset qqWarningAfter = DateTimeOffset.MaxValue;
    private int missedQqChecks;
    private bool probingQq, hasSeenQqOnline, refreshing;
    private Task? activeQqProbe;
    private bool updatingDispatchSwitch, savingDispatch;
    private int monitorTicks;
    private string activeTab = "conversationsTabButton";

    internal const string WindowTitle = "WorkBuddy QQ Gateway";

    internal MainWindow()
    {
        InitializeComponent();
        Title = WindowTitle;
        ConfigureWindowChrome();
        DesktopSettings loaded;
        try { loaded = DesktopSettings.Load(); }
        catch (Exception e)
        {
            loaded = new();
            ShowStatus("无法读取桌面配置", e.Message, InfoBarSeverity.Error);
        }
        settings = loaded;
        settings.StartAtLogin = InstallerIntegration.HasAutoStartForThisInstallation();
        runtime = new GatewayRuntime(settings);
        Root.Loaded += InitializeDesktop;
        AppWindow.Closing += OnClosing;
        monitor.Tick += async (_, _) => await MonitorAsync();
        qqStartupTimer.Tick += (_, _) => UpdateQqStartupBanner();
        qqFastProbeTimer.Tick += async (_, _) => await ProbeQqAsync();
        LoginBanner.Closed += (_, e) =>
        {
            if (e.Reason == InfoBarCloseReason.CloseButton) qqBannerDismissed = true;
        };
    }

    private async void InitializeDesktop(object sender, RoutedEventArgs e)
    {
        Root.Loaded -= InitializeDesktop;
        UpdateConnectionPill();
        try
        {
            bool startInBackground = Environment.GetCommandLineArgs()
                .Any(arg => string.Equals(arg, "--background", StringComparison.OrdinalIgnoreCase));
            try { tray = new TrayIcon(this, RestoreAndActivate, () => _ = RunUiActionAsync(() => OpenSettingsAsync(0)), Quit); }
            catch (Exception error) { ShowStatus("系统托盘不可用", error.Message, InfoBarSeverity.Warning); }
            if (settings.NeedsOnboarding)
            {
                ShowSetup();
                if (startInBackground) RestoreAndActivate();
                await OpenOnboardingAsync();
                if (quitting) return;
                if (!settings.NeedsOnboarding)
                {
                    if (!runtime.Running) await ConnectAsync();
                    if (quitting) return;
                    monitor.Start();
                    if (settings.Configured && settings.CheckUpdates) _ = CheckUpdatesAsync(false);
                }
                return;
            }
            if (startInBackground && tray is not null) AppWindow.Hide();
            if (!settings.Configured) ShowSetup();
            _ = StartRuntimeDependenciesAsync();
            if (settings.Configured) await ConnectAsync();
            if (quitting) return;
            monitor.Start();
            if (settings.Configured && settings.CheckUpdates) _ = CheckUpdatesAsync(false);
        }
        catch (Exception error)
        {
            if (!quitting) ShowStatus("初始化失败", error.Message, InfoBarSeverity.Error);
        }
    }

    private void RestoreAndActivate()
    {
        if (quitting) return;
        if (AppWindow.Presenter is OverlappedPresenter overlapped && overlapped.State == OverlappedPresenterState.Minimized)
            overlapped.Restore();
        AppWindow.Show();
        Activate();
    }

    private async Task StartRuntimeDependenciesAsync()
    {
        UpdateQqStartupBanner();
        try
        {
            await runtime.ResumeSnowLumaAsync(startEngine: true);
            if (!hasSeenQqOnline && qqWarningAfter == DateTimeOffset.MaxValue)
                qqWarningAfter = DateTimeOffset.UtcNow.AddSeconds(18);
            UpdateQqStartupBanner();
            if (QqStartupBanner.IsOpen) qqStartupTimer.Start();
            UpdateQqFastProbeTimer();
            if (!quitting) await ProbeQqAsync();
        }
        catch (Exception error)
        {
            if (quitting) return;
            if (qqWarningAfter > DateTimeOffset.UtcNow) qqWarningAfter = DateTimeOffset.UtcNow;
            UpdateQqStartupBanner();
            UpdateQqFastProbeTimer();
            WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "docker-lifecycle.log"), error.Message);
            ShowStatus("SnowLuma 自动启动失败", error.Message, InfoBarSeverity.Warning);
        }
    }

    private void UpdateQqStartupBanner()
    {
        bool startingEngine = qqWarningAfter == DateTimeOffset.MaxValue;
        var seconds = startingEngine ? 0 : Math.Max(0, (int)Math.Ceiling((qqWarningAfter - DateTimeOffset.UtcNow).TotalSeconds));
        QqStartupBanner.IsOpen = !quitting && !manuallyStopped && !qqOnline && settings.Configured
            && !string.IsNullOrWhiteSpace(settings.Image) && (startingEngine || seconds > 0);
        QqStartupBanner.Message = startingEngine ? "正在启动容器…" : $"正在等待 QQ 自动登录（剩余约 {seconds} 秒）";
        if (!QqStartupBanner.IsOpen) qqStartupTimer.Stop();
        if (!startingEngine && seconds == 0 && !quitting && !qqOnline && !probingQq)
            _ = ProbeQqAsync();
    }

    private void UpdateQqFastProbeTimer()
    {
        bool shouldRun = !qqOnline && settings.Configured && runtime.Running && !quitting && !manuallyStopped;
        if (shouldRun)
        {
            if (!qqFastProbeTimer.IsEnabled) qqFastProbeTimer.Start();
        }
        else if (qqFastProbeTimer.IsEnabled)
        {
            qqFastProbeTimer.Stop();
        }
    }

    private void ShowSetup()
    {
        SetupBanner.IsOpen = true;
        Welcome.Visibility = Visibility.Visible;
        WelcomeTitle.Text = "连接你的 QQ 和 WorkBuddy";
        WelcomeCopy.Text = "";
        WelcomeAction.Visibility = Visibility.Visible;
    }

    private static async Task<string> OpenWorkBuddyLoginAsync(Action<SetupProgress> progress)
    {
        await WorkBuddyAuthHelper.Shared.OpenTerminalFallbackAsync(progress);
        return "已在系统终端打开 WorkBuddy CLI；完成登录后可点击上方「检测登录状态」。";
    }

    private async Task ConnectAsync()
    {
        if (starting || quitting) return;
        starting = true;
        lastConnectError = null;
        UpdateConnectionPill();
        try
        {
            await runtime.StartAsync();
            if (quitting) return;
            ApplyPowerMode();
            if (!workspaceReady) InitializeWorkspace();
            await RefreshWorkspaceAsync();
            StartLiveEvents();
            Workspace.Visibility = Visibility.Visible;
            Welcome.Visibility = Visibility.Collapsed;
            ConversationTab.IsEnabled = QzoneTab.IsEnabled = StickersTab.IsEnabled = true;
            UpdateDispatchSwitch();
            bool onConversations = activeTab == "conversationsTabButton";
            InspectorButton.Visibility = onConversations ? Visibility.Visible : Visibility.Collapsed;
            InspectorButton.IsEnabled = onConversations;
            SetupBanner.IsOpen = false;
            StatusBanner.IsOpen = false;
            _ = RefreshIntegrationAvailabilityAsync();
            UpdateQqFastProbeTimer();
            await ProbeQqAsync();
        }
        catch (Exception error)
        {
            if (quitting) return;
            lastConnectError = error.Message;
            ShowStatus("连接网关失败", error.Message, InfoBarSeverity.Error);
            if (!workspaceReady)
            {
                ShowSetup();
            }
        }
        finally
        {
            starting = false;
            UpdateConnectionPill();
        }
    }

    private void NavigationClicked(object sender, RoutedEventArgs e)
    {
        activeTab = ((ToggleButton)sender).Tag.ToString()!;
        ConversationTab.IsChecked = activeTab == "conversationsTabButton";
        QzoneTab.IsChecked = activeTab == "qzoneButton";
        StickersTab.IsChecked = activeTab == "stickerGalleryButton";
        bool onConversations = ConversationTab.IsChecked == true;
        InspectorButton.Visibility = onConversations ? Visibility.Visible : Visibility.Collapsed;
        InspectorButton.IsEnabled = onConversations && workspaceReady;
        ShowWorkspacePage();
    }

    private async void DispatchToggled(object sender, RoutedEventArgs e)
    {
        if (updatingDispatchSwitch || savingDispatch || gatewayState is null || !runtime.Running) return;
        savingDispatch = true;
        DispatchSwitch.IsEnabled = false;
        try { await RunWorkspaceActionAsync("/api/qq/agent-dispatch", new { enabled = DispatchSwitch.IsOn }); }
        finally
        {
            savingDispatch = false;
            UpdateDispatchSwitch();
        }
    }

    private void UpdateDispatchSwitch()
    {
        if (savingDispatch) return;
        updatingDispatchSwitch = true;
        try
        {
            DispatchSwitch.IsOn = gatewayState.Get("agentDispatch").On("enabled", true);
            DispatchSwitch.IsEnabled = runtime.Running && gatewayState is not null;
        }
        finally { updatingDispatchSwitch = false; }
    }
    private void UpdateConnectionPill()
    {
        if (ConnectionPillButton is null || ConnectionPillDot is null || ConnectionPillText is null) return;
        bool connected = runtime.Running;
        ConnectionPillText.Text = connected ? "实时已连接" : "离线";
        ConnectionPillButton.Background = connected ? WindowPalette.Positive.Brush : WindowPalette.Warning.Brush;
        ConnectionPillButton.BorderBrush = connected ? WindowPalette.PositiveText.Brush : WindowPalette.WarningText.Brush;
        ConnectionPillText.Foreground = connected ? WindowPalette.PositiveText.Brush : WindowPalette.WarningText.Brush;
        ConnectionPillDot.Fill = connected ? WindowPalette.StatusGreen.Brush : WindowPalette.StatusOrange.Brush;
    }

    private void InspectorClicked(object sender, RoutedEventArgs e) => ToggleInspector();

    private async void ConnectionPillClicked(object sender, RoutedEventArgs e) => await RunUiActionAsync(() => OpenSettingsAsync(0));

    private async void RefreshClicked(object sender, RoutedEventArgs e)
    {
        if (refreshing || quitting) return;
        refreshing = true;
        RefreshButton.IsEnabled = false;
        RefreshButton.Label = "刷新中";
        try
        {
            if (runtime.Running)
            {
                await RefreshWorkspaceAsync(true);
                _ = RefreshIntegrationAvailabilityAsync();
                await ProbeQqAsync(manual: true);
            }
            else if (settings.Configured)
            {
                manuallyStopped = false;
                await ConnectAsync();
                if (runtime.Running && !quitting) await ProbeQqAsync(manual: true);
            }
        }
        finally
        {
            refreshing = false;
            RefreshButton.IsEnabled = true;
            RefreshButton.Label = "刷新";
        }
    }

    private async void PreferencesClicked(object sender, RoutedEventArgs e) => await RunUiActionAsync(() => OpenSettingsAsync(0));
    private async void OnboardingClicked(object sender, RoutedEventArgs e) => await RunUiActionAsync(OpenOnboardingAsync);
    private void DismissSetupBannerClicked(object sender, RoutedEventArgs e) => SetupBanner.IsOpen = false;
    private async void OpenLoginClicked(object sender, RoutedEventArgs e) => await RunUiActionAsync(async () =>
    {
        await ShowLocalWebAsync(GatewayRuntime.VncUri, "QQ 登录桌面");
        if (!quitting) await ProbeQqAsync(manual: false, bypassGrace: false);
    });
    private async void ProbeLoginClicked(object sender, RoutedEventArgs e) => await ProbeQqAsync(true);
    private void DismissLoginBannerClicked(object sender, RoutedEventArgs e)
    {
        qqBannerDismissed = true;
        LoginBanner.IsOpen = false;
    }

    private async Task MonitorAsync()
    {
        if (checking || starting || quitting || manuallyStopped || !settings.Configured) return;
        checking = true;
        try
        {
            if (!await runtime.OwnHealthAsync())
            {
                if (File.Exists(GatewayRuntime.CodeBuddy)) await ConnectAsync();
                return;
            }
            if (++monitorTicks % 5 == 1) await runtime.ResumeSnowLumaAsync();
            _ = RefreshIntegrationAvailabilityAsync();
            await ProbeQqAsync();
        }
        catch (Exception error)
        {
            if (!quitting) ShowStatus("服务检测失败", error.Message, InfoBarSeverity.Warning);
        }
        finally
        {
            checking = false;
            UpdateConnectionPill();
            UpdateQqFastProbeTimer();
            UpdateServiceStatusBar();
        }
    }

    private Task ProbeQqAsync(bool manual = false, bool bypassGrace = false)
    {
        if (!settings.Configured || !runtime.Running || quitting) return Task.CompletedTask;
        if (activeQqProbe is { IsCompleted: false } current)
        {
            if (!manual && !bypassGrace) return Task.CompletedTask;
            return RunAfterActiveProbeAsync(current, manual, bypassGrace);
        }
        var task = ProbeQqCoreAsync(manual, bypassGrace);
        activeQqProbe = task;
        return task;
    }

    private async Task RunAfterActiveProbeAsync(Task previous, bool manual, bool bypassGrace)
    {
        try { await previous; } catch { }
        if (quitting || !settings.Configured || !runtime.Running) return;
        if (activeQqProbe is { IsCompleted: false } current)
        {
            try { await current; } catch { }
            if (quitting || !settings.Configured || !runtime.Running) return;
        }
        var task = ProbeQqCoreAsync(manual, bypassGrace);
        activeQqProbe = task;
        await task;
    }

    private async Task ProbeQqCoreAsync(bool manual, bool bypassGrace)
    {
        probingQq = true;
        try
        {
            if (manual || bypassGrace)
            {
                if (qqWarningAfter > DateTimeOffset.UtcNow) qqWarningAfter = DateTimeOffset.UtcNow;
                qqBannerDismissed = false;
                UpdateQqStartupBanner();
            }

            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            var login = await runtime.ApiAsync("/api/qq/login-status", cancellation: deadline.Token);
            var online = login.TryGetProperty("ok", out var flag) && flag.ValueKind == JsonValueKind.True;
            qqOnline = online;

            if (online)
            {
                hasSeenQqOnline = true;
                missedQqChecks = 0;
                qqBannerDismissed = false;
                if (qqWarningAfter > DateTimeOffset.UtcNow) qqWarningAfter = DateTimeOffset.UtcNow;
                LoginBanner.IsOpen = false;
                UpdateQqStartupBanner();
                UpdateQqFastProbeTimer();
                UpdateServiceStatusBar();
                QueueRender();
                if (manual) ShowStatus("已刷新，QQ 已上线", "OneBot 已连通。", InfoBarSeverity.Success);
                return;
            }

            UpdateQqStartupBanner();
            UpdateQqFastProbeTimer();
            UpdateServiceStatusBar();
            QueueRender();

            bool pastGracePeriod = bypassGrace || DateTimeOffset.UtcNow >= qqWarningAfter;
            if (!pastGracePeriod)
                missedQqChecks = 0;
            else if (missedQqChecks < 3)
                missedQqChecks++;

            bool startupTimedOut = !hasSeenQqOnline && pastGracePeriod && missedQqChecks >= 2;
            bool midSessionDisconnected = hasSeenQqOnline && missedQqChecks >= 3;
            LoginBanner.IsOpen = !qqBannerDismissed && !string.IsNullOrWhiteSpace(settings.Image) &&
                (manual || startupTimedOut || midSessionDisconnected);

            if (manual)
                ShowStatus("已刷新，QQ 尚未登录", "检测到 QQ 尚未上线，请打开 QQ 登录桌面确认。", InfoBarSeverity.Warning);
        }
        catch (Exception error)
        {
            if (manual) ShowStatus("QQ 状态检测失败", error.Message, InfoBarSeverity.Warning);
        }
        finally
        {
            probingQq = false;
            UpdateQqFastProbeTimer();
            UpdateServiceStatusBar();
        }
    }

    private void ShowStatus(string title, string message, InfoBarSeverity severity, Button? actionButton = null)
    {
        StatusBanner.Title = title;
        StatusBanner.Message = message;
        StatusBanner.Severity = severity;
        StatusBanner.ActionButton = actionButton;
        StatusBanner.IsOpen = true;
    }

    private bool desktopDisposed;

    internal void ExitForMaintenance() => _ = QuitAsync(stopEngine: false, showProgress: false);

    private async Task QuitAsync(bool stopEngine, bool showProgress = true)
    {
        if (quitting) return;
        quitting = true;
        monitor.Stop();
        qqStartupTimer.Stop();
        qqFastProbeTimer.Stop();
        liveEvents?.Cancel();
        await Task.Yield();
        Window? exitWindow = null;
        TextBlock? progressText = null;
        if (showProgress)
        {
            try
            {
                exitWindow = new Window { Title = "正在退出 WorkBuddy QQ Gateway" };
                var content = new StackPanel { Padding = new Thickness(20), Spacing = 14 };
                content.Children.Add(Heading("正在退出"));
                progressText = Body("正在停止本版网关和 QQ 容器…");
                content.Children.Add(progressText);
                content.Children.Add(new ProgressBar { IsIndeterminate = true });
                DesktopPageChrome.SetContent(exitWindow, content, 385, 178);
                exitWindow.Activate();
            }
            catch (Exception error)
            {
                WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "docker-lifecycle.log"), error.Message);
            }
        }
        try
        {
            var shutdownTask = runtime.ShutdownAsync(stopEngine, stage =>
            {
                if (progressText is not null) progressText.Text = stage;
            }, names => showProgress && requestedSharedStop && ConfirmSharedStop(names));
            if (!showProgress)
                await Task.WhenAny(shutdownTask, Task.Delay(TimeSpan.FromSeconds(12)));
            else
                await shutdownTask;
        }
        catch (Exception error)
        {
            WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "docker-lifecycle.log"), error.Message);
        }
        finally
        {
            try { DisposeDesktop(); }
            catch (Exception error)
            {
                WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "docker-lifecycle.log"), error.Message);
            }
            (Application.Current as App)?.ReleaseSingleInstance();
            Application.Current.Exit();
            Environment.Exit(0);
        }
    }

    private void OnClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        args.Cancel = true;
        if (!quitting && !settings.NeedsOnboarding && tray is not null && settings.RunInTray)
        {
            sender.Hide();
            return;
        }
        Quit();
    }

    private void DisposeDesktop()
    {
        if (desktopDisposed) return;
        desktopDisposed = true;
        monitor.Stop();
        qqStartupTimer.Stop();
        qqFastProbeTimer.Stop();
        liveEvents?.Cancel();
        tray?.Dispose();
        runtime.Dispose();
    }

    private void Quit() => _ = QuitAsync(stopEngine: !settings.KeepWslEngineRunningAfterExit);

    private async Task RunUiActionAsync(Func<Task> action)
    {
        try { await action(); }
        catch (Exception error)
        {
            if (!quitting) ShowStatus("操作失败", error.Message, InfoBarSeverity.Error);
        }
    }

    internal static void OpenExternal(Uri uri) => Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    internal void TryOpenExternal(Uri uri, TextBlock? status = null)
    {
        try { OpenExternal(uri); }
        catch (Exception error)
        {
            if (status is not null) status.Text = "打开链接失败 · " + error.Message;
            else ShowStatus("打开链接失败", error.Message, InfoBarSeverity.Warning);
        }
    }
    internal static void OpenFolder(string path)
    {
        Directory.CreateDirectory(path);
        Process.Start(new ProcessStartInfo("explorer.exe", "\"" + path + "\"") { UseShellExecute = true });
    }
    internal void TryOpenFolder(string path, TextBlock? status = null)
    {
        try { OpenFolder(path); }
        catch (Exception error)
        {
            if (status is not null) status.Text = "打开目录失败 · " + error.Message;
            else ShowStatus("打开目录失败", error.Message, InfoBarSeverity.Warning);
        }
    }
}
