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
    private TrayIcon? tray;
    private bool workspaceReady, dialogOpen, starting, checking, stopping, quitting, manuallyStopped;
    private bool qqBannerDismissed;
    private bool updatingDispatchSwitch, savingDispatch;
    private bool pauseSnowLuma;
    private Process? codeBuddyTerminal;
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
        LoginBanner.Closed += (_, e) =>
        {
            if (e.Reason == InfoBarCloseReason.CloseButton) qqBannerDismissed = true;
        };
    }

    private async void InitializeDesktop(object sender, RoutedEventArgs e)
    {
        Root.Loaded -= InitializeDesktop;
        try { tray = new TrayIcon(this, Activate, () => _ = OpenSettingsAsync(0), Quit); }
        catch (Exception error) { ShowStatus("系统托盘不可用", error.Message, InfoBarSeverity.Warning); }
        if (!settings.Configured) ShowSetup();
        _ = StartRuntimeDependenciesAsync();
        if (settings.Configured) await ConnectAsync();
        if (quitting) return;
        monitor.Start();
        if (settings.Configured && settings.CheckUpdates) _ = CheckUpdatesAsync(false);
        if (Environment.GetCommandLineArgs().Contains("--background") && tray is not null) AppWindow.Hide();
    }

    private async Task StartRuntimeDependenciesAsync()
    {
        try
        {
            await runtime.ResumeSnowLumaAsync(startDockerDesktop: true);
            if (!quitting) await ProbeQqAsync();
        }
        catch (Exception error)
        {
            if (quitting) return;
            WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "docker-lifecycle.log"), error.Message);
            ShowStatus("SnowLuma 自动启动失败", error.Message, InfoBarSeverity.Warning);
        }
    }

    private void ShowSetup()
    {
        ServiceButton.Label = "未配置";
        SetupBanner.IsOpen = true;
        Welcome.Visibility = Visibility.Visible;
        WelcomeTitle.Text = "连接你的 QQ 和 WorkBuddy";
        WelcomeCopy.Text = "按安装向导准备服务。启动后在左侧切换群聊、私聊和通知源，在右侧调整当前会话。";
        WelcomeAction.Visibility = Visibility.Visible;
    }

    private async Task ConnectAsync()
    {
        if (starting || quitting || stopping) return;
        starting = true;
        try
        {
            ServiceButton.Label = "正在连接";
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
            InspectorButton.IsEnabled = activeTab == "conversationsTabButton";
            SetupBanner.IsOpen = false;
            StatusBanner.IsOpen = false;
            ServiceButton.Label = "已连接";
            await ProbeQqAsync();
        }
        catch (Exception error)
        {
            if (quitting) return;
            ServiceButton.Label = "离线";
            ShowStatus("连接网关失败", error.Message, InfoBarSeverity.Error);
            if (!workspaceReady)
            {
                ShowSetup();
                ServiceButton.Label = "离线";
            }
        }
        finally { starting = false; }
    }

    private void NavigationClicked(object sender, RoutedEventArgs e)
    {
        activeTab = ((ToggleButton)sender).Tag.ToString()!;
        ConversationTab.IsChecked = activeTab == "conversationsTabButton";
        QzoneTab.IsChecked = activeTab == "qzoneButton";
        StickersTab.IsChecked = activeTab == "stickerGalleryButton";
        InspectorButton.IsEnabled = ConversationTab.IsChecked == true;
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
    private void InspectorClicked(object sender, RoutedEventArgs e) => ToggleInspector();

    private async void RefreshClicked(object sender, RoutedEventArgs e)
    {
        if (runtime.Running) await RefreshWorkspaceAsync(true);
        else if (settings.Configured) { manuallyStopped = false; await ConnectAsync(); }
    }

    private async void ServiceClicked(object sender, RoutedEventArgs e) => await OpenSettingsAsync(0);
    private async void PreferencesClicked(object sender, RoutedEventArgs e) => await OpenSettingsAsync(0);
    private async void OnboardingClicked(object sender, RoutedEventArgs e) => await OpenOnboardingAsync();
    private async void OpenLoginClicked(object sender, RoutedEventArgs e) => await ShowLocalWebAsync(GatewayRuntime.VncUri, "QQ 登录桌面");
    private async void ProbeLoginClicked(object sender, RoutedEventArgs e) => await ProbeQqAsync(true);

    private async Task MonitorAsync()
    {
        if (checking || starting || stopping || quitting || manuallyStopped || !settings.Configured) return;
        checking = true;
        try
        {
            if (!await runtime.OwnHealthAsync())
            {
                if (File.Exists(GatewayRuntime.CodeBuddy)) await ConnectAsync();
                return;
            }
            if (++monitorTicks % 5 == 1 && !pauseSnowLuma) await runtime.ResumeSnowLumaAsync();
            await ProbeQqAsync();
        }
        catch (Exception error)
        {
            if (!quitting) ShowStatus("服务检测失败", error.Message, InfoBarSeverity.Warning);
        }
        finally { checking = false; }
    }

    private async Task ProbeQqAsync(bool manual = false)
    {
        if (!settings.Configured || !runtime.Running) return;
        try
        {
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            var login = await runtime.ApiAsync("/api/qq/login-status", cancellation: deadline.Token);
            var online = login.TryGetProperty("ok", out var flag) && flag.ValueKind == JsonValueKind.True;
            qqOnline = online;
            QueueRender();
            if (manual) qqBannerDismissed = false;
            LoginBanner.IsOpen = !online && !qqBannerDismissed && !string.IsNullOrWhiteSpace(settings.Image);
            if (online) qqBannerDismissed = false;
            if (manual && online) ShowStatus("QQ 已上线", "OneBot 已连通。", InfoBarSeverity.Success);
        }
        catch (Exception error)
        {
            if (manual) ShowStatus("QQ 状态检测失败", error.Message, InfoBarSeverity.Warning);
        }
    }

    private void ShowStatus(string title, string message, InfoBarSeverity severity)
    {
        StatusBanner.Title = title;
        StatusBanner.Message = message;
        StatusBanner.Severity = severity;
        StatusBanner.IsOpen = true;
    }

    private async Task StopGatewayAsync()
    {
        manuallyStopped = stopping = true;
        liveEvents?.Cancel();
        try { await runtime.StopAsync(); }
        finally { stopping = false; }
        UpdateDispatchSwitch();
        ApplyPowerMode();
        ServiceButton.Label = "已停止";
        LoginBanner.IsOpen = false;
    }

    private bool desktopDisposed;

    internal void ExitForMaintenance() => _ = QuitAsync(stopDockerDesktop: false);

    private async Task QuitAsync(bool stopDockerDesktop)
    {
        if (quitting) return;
        quitting = true;
        monitor.Stop();
        liveEvents?.Cancel();
        await Task.Yield();
        try
        {
            if (AppWindow.IsVisible)
                ShowStatus("正在退出", stopDockerDesktop ? "正在停止 SnowLuma 和 Docker Desktop…" : "正在停止 SnowLuma 容器…",
                    InfoBarSeverity.Informational);
            await runtime.ShutdownAsync(stopDockerDesktop);
        }
        catch (Exception error)
        {
            WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "docker-lifecycle.log"), error.Message);
        }
        finally
        {
            DisposeDesktop();
            Application.Current.Exit();
        }
    }

    private void OnClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        args.Cancel = true;
        if (!quitting && tray is not null && settings.RunInTray)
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
        liveEvents?.Cancel();
        tray?.Dispose();
        runtime.Dispose();
    }

    private void Quit() => _ = QuitAsync(stopDockerDesktop: !settings.KeepDockerDesktopRunningAfterExit);

    internal static void OpenExternal(Uri uri) => Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    internal static void OpenFolder(string path)
    {
        Directory.CreateDirectory(path);
        Process.Start(new ProcessStartInfo("explorer.exe", "\"" + path + "\"") { UseShellExecute = true });
    }
}
