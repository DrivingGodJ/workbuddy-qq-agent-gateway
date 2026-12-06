using System.Text;
using System.Text.Json.Nodes;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private WorkBuddyLoginSite lastWorkBuddyLoginSite = WorkBuddyLoginSite.Chinese;
    private WorkBuddyAuthStatus? lastWorkBuddyAuthStatus;

    private sealed class WorkBuddyAuthSection : IDisposable
    {
        private readonly Action startAutoProbe;
        private readonly Action disposeAction;

        public WorkBuddyAuthSection(UIElement root, Action startAutoProbe, Action disposeAction)
        {
            Root = root;
            this.startAutoProbe = startAutoProbe;
            this.disposeAction = disposeAction;
        }

        public UIElement Root { get; }

        public void StartAutoProbe() => startAutoProbe();

        public void Dispose() => disposeAction();
    }

    private WorkBuddyAuthSection CreateWorkBuddyAuthSection(bool showHeading, Action<bool>? onBlockingChanged = null,
        Action<bool>? onLoginStateChanged = null)
    {
        var container = new StackPanel { Spacing = 10 };
        if (showHeading) container.Children.Add(Heading("WorkBuddy / CodeBuddy 账号"));

        var statusBadgeIcon = new FontIcon
        {
            Glyph = "\uE73E",
            FontSize = 12,
            Foreground = WindowPalette.StatusGreen.Brush,
            Visibility = Visibility.Collapsed,
            VerticalAlignment = VerticalAlignment.Center
        };
        var statusBadgeText = new TextBlock
        {
            Text = "待探测",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            VerticalAlignment = VerticalAlignment.Center
        };
        var statusBadgeContent = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5 };
        statusBadgeContent.Children.Add(statusBadgeIcon);
        statusBadgeContent.Children.Add(statusBadgeText);
        var statusBadge = new Border
        {
            Child = statusBadgeContent,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(9, 3, 9, 3),
            BorderThickness = new Thickness(1),
            VerticalAlignment = VerticalAlignment.Center
        };
        var cliVersionText = Muted("CLI 版本：—");
        cliVersionText.VerticalAlignment = VerticalAlignment.Center;
        var modelCountText = Muted("");
        modelCountText.VerticalAlignment = VerticalAlignment.Center;

        var headerRow = InlineActions(statusBadge, cliVersionText, modelCountText);
        var cliPathText = new TextBlock
        {
            FontFamily = new FontFamily("Consolas"),
            FontSize = 11,
            Foreground = WindowPalette.Muted.Brush,
            TextWrapping = TextWrapping.Wrap,
            IsTextSelectionEnabled = true,
            Visibility = Visibility.Collapsed
        };
        var stageText = Body("进入后将自动检测 WorkBuddy 登录状态。");
        var progressBar = new ProgressBar { Visibility = Visibility.Collapsed };
        AutomationProperties.SetName(progressBar, "WorkBuddy 账号操作进度");

        var statusCardContent = new StackPanel { Spacing = 6 };
        statusCardContent.Children.Add(headerRow);
        statusCardContent.Children.Add(cliPathText);
        statusCardContent.Children.Add(stageText);
        statusCardContent.Children.Add(progressBar);
        container.Children.Add(Card(statusCardContent));

        Choice[] siteChoices =
        [
            new(nameof(WorkBuddyLoginSite.Chinese), WorkBuddyAuthHelper.GetDisplayLabel(WorkBuddyLoginSite.Chinese)),
            new(nameof(WorkBuddyLoginSite.International), WorkBuddyAuthHelper.GetDisplayLabel(WorkBuddyLoginSite.International))
        ];
        var sitePicker = Picker("账号区域", siteChoices, lastWorkBuddyLoginSite.ToString());
        sitePicker.SelectionChanged += (_, _) =>
        {
            lastWorkBuddyLoginSite = Selected(sitePicker) == nameof(WorkBuddyLoginSite.International)
                ? WorkBuddyLoginSite.International
                : WorkBuddyLoginSite.Chinese;
        };
        container.Children.Add(sitePicker);

        var loginButton = new Button { Content = "一键浏览器扫码登录" };
        var inspectButton = new Button { Content = "刷新探测" };
        var logoutButton = new Button { Content = "退出登录", Visibility = Visibility.Collapsed };
        var terminalButton = new Button { Content = "终端手动登录" };
        container.Children.Add(Row(loginButton, inspectButton, logoutButton, terminalButton));

        var cancelLoginButton = new Button { Content = "取消登录", Visibility = Visibility.Collapsed };
        var reopenBrowserButton = new Button { Content = "重新打开网页", Visibility = Visibility.Collapsed };
        var copyLinkButton = new Button { Content = "复制链接", Visibility = Visibility.Collapsed };
        var activeLoginRow = Row(cancelLoginButton, reopenBrowserButton, copyLinkButton);
        activeLoginRow.Visibility = Visibility.Collapsed;
        container.Children.Add(activeLoginRow);

        var urlPreviewText = new TextBlock
        {
            FontFamily = new FontFamily("Consolas"),
            FontSize = 11,
            Foreground = WindowPalette.Muted.Brush,
            TextWrapping = TextWrapping.Wrap,
            IsTextSelectionEnabled = true,
            Visibility = Visibility.Collapsed
        };
        container.Children.Add(urlPreviewText);

        var logText = new TextBlock
        {
            FontFamily = new FontFamily("Consolas"),
            FontSize = 11,
            TextWrapping = TextWrapping.Wrap,
            IsTextSelectionEnabled = true
        };
        var logScroll = new ScrollViewer
        {
            Content = logText,
            Height = 84,
            HorizontalScrollMode = ScrollMode.Disabled,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto
        };
        var logBorder = new Border
        {
            Child = logScroll,
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(8, 6, 8, 6),
            Background = WindowPalette.Surface.Brush,
            BorderBrush = WindowPalette.SurfaceStroke.Brush,
            BorderThickness = new Thickness(1),
            Visibility = Visibility.Collapsed
        };
        container.Children.Add(logBorder);

        var accentStyle = Application.Current.Resources["AccentButtonStyle"] as Style;
        var logBuilder = new StringBuilder();
        WorkBuddyAuthStatus? currentStatus = lastWorkBuddyAuthStatus;
        Uri? capturedUrl = null;
        string? activeTask = null;
        CancellationTokenSource? activeCts = null;
        long nextRunId = 0;
        long currentRunId = 0;
        bool disposed = false;
        bool autoProbed = false;
        bool lastBlocking = false;
        bool? lastNotifiedLoggedIn = null;

        WorkBuddyLoginSite SelectedSite() =>
            Selected(sitePicker) == nameof(WorkBuddyLoginSite.International)
                ? WorkBuddyLoginSite.International
                : WorkBuddyLoginSite.Chinese;

        void RunOnUi(Action action)
        {
            if (disposed) return;
            DispatcherQueue.TryEnqueue(() =>
            {
                if (!disposed) action();
            });
        }

        void AppendLog(string chunk)
        {
            if (string.IsNullOrWhiteSpace(chunk)) return;
            if (logBuilder.Length > 0) logBuilder.AppendLine();
            logBuilder.Append(chunk.Trim());
            const int maxLogChars = 6000;
            if (logBuilder.Length > maxLogChars)
            {
                logBuilder.Remove(0, logBuilder.Length - maxLogChars);
            }
            logText.Text = logBuilder.ToString();
            logBorder.Visibility = Visibility.Visible;
            DispatcherQueue.TryEnqueue(DispatcherQueuePriority.Low, () =>
            {
                if (disposed) return;
                logScroll.UpdateLayout();
                logScroll.ChangeView(null, logScroll.ScrollableHeight, null, disableAnimation: true);
            });
        }

        void ApplyStatus(WorkBuddyAuthStatus? status)
        {
            currentStatus = status;
            if (status is not null) lastWorkBuddyAuthStatus = status;

            if (status is null)
            {
                statusBadgeIcon.Visibility = Visibility.Collapsed;
                statusBadgeText.Text = activeTask == "probe" ? "检测中…" : "待探测";
                statusBadgeText.Foreground = WindowPalette.Muted.Brush;
                statusBadge.Background = WindowPalette.Surface.Brush;
                statusBadge.BorderBrush = WindowPalette.SurfaceStroke.Brush;
                cliVersionText.Text = "CLI 版本：—";
                modelCountText.Text = "";
                cliPathText.Visibility = Visibility.Collapsed;
            }
            else if (status.LoggedIn)
            {
                statusBadgeIcon.Visibility = Visibility.Visible;
                statusBadgeText.Text = status.ModelCount > 0 ? $"已登录（{status.ModelCount} 个可用模型）" : "已登录";
                statusBadgeText.Foreground = WindowPalette.PositiveText.Brush;
                statusBadge.Background = WindowPalette.Positive.Brush;
                statusBadge.BorderBrush = WindowPalette.StatusGreen.Brush;
                cliVersionText.Text = string.IsNullOrWhiteSpace(status.Version) ? "CLI 已安装" : $"CLI v{status.Version}";
                modelCountText.Text = status.ModelCount > 0 ? $"· {status.ModelCount} 个模型" : "";
            }
            else if (string.IsNullOrWhiteSpace(status.CliPath))
            {
                statusBadgeIcon.Visibility = Visibility.Collapsed;
                statusBadgeText.Text = "未安装 CLI";
                statusBadgeText.Foreground = WindowPalette.StatusRed.Brush;
                statusBadge.Background = WindowPalette.Surface.Brush;
                statusBadge.BorderBrush = WindowPalette.StatusRed.Brush;
                cliVersionText.Text = "CLI 版本：—";
                modelCountText.Text = "";
            }
            else
            {
                statusBadgeIcon.Visibility = Visibility.Collapsed;
                statusBadgeText.Text = "尚未登录";
                statusBadgeText.Foreground = WindowPalette.StatusRed.Brush;
                statusBadge.Background = WindowPalette.Surface.Brush;
                statusBadge.BorderBrush = WindowPalette.StatusRed.Brush;
                cliVersionText.Text = string.IsNullOrWhiteSpace(status.Version) ? "CLI 已安装" : $"CLI v{status.Version}";
                modelCountText.Text = "";
            }

            if (!string.IsNullOrWhiteSpace(status?.CliPath))
            {
                cliPathText.Text = $"CLI 路径：{status.CliPath}";
                cliPathText.Visibility = Visibility.Visible;
            }
            else
            {
                cliPathText.Visibility = Visibility.Collapsed;
            }
        }

        void SyncUi()
        {
            bool busy = activeTask is not null;
            bool loggingIn = activeTask == "login";
            bool blocking = activeTask is "login" or "logout" or "terminal";
            bool loggedIn = currentStatus?.LoggedIn == true;

            ApplyStatus(currentStatus);

            sitePicker.IsEnabled = !busy;
            loginButton.IsEnabled = !busy;
            loginButton.Content = loggedIn ? "重新登录 / 切换账号" : "一键浏览器扫码登录";
            loginButton.Style = accentStyle;

            inspectButton.IsEnabled = !busy;
            inspectButton.Content = activeTask == "probe" ? "探测中…" : "刷新探测";

            logoutButton.IsEnabled = !busy;
            logoutButton.Content = activeTask == "logout" ? "退出中…" : "退出登录";
            logoutButton.Visibility = loggedIn ? Visibility.Visible : Visibility.Collapsed;

            terminalButton.IsEnabled = !busy;

            bool hasUrl = capturedUrl is not null;
            cancelLoginButton.Visibility = loggingIn ? Visibility.Visible : Visibility.Collapsed;
            cancelLoginButton.IsEnabled = loggingIn;
            reopenBrowserButton.Visibility = hasUrl ? Visibility.Visible : Visibility.Collapsed;
            copyLinkButton.Visibility = hasUrl ? Visibility.Visible : Visibility.Collapsed;
            activeLoginRow.Visibility = loggingIn || hasUrl ? Visibility.Visible : Visibility.Collapsed;

            if (capturedUrl is not null)
            {
                urlPreviewText.Text = $"最近授权链接：{capturedUrl.AbsoluteUri}";
                urlPreviewText.Visibility = Visibility.Visible;
            }
            else
            {
                urlPreviewText.Visibility = Visibility.Collapsed;
            }

            if (!busy)
            {
                progressBar.Visibility = Visibility.Collapsed;
                progressBar.IsIndeterminate = false;
                progressBar.Value = 0;
            }

            if (blocking != lastBlocking)
            {
                lastBlocking = blocking;
                onBlockingChanged?.Invoke(blocking);
            }

            if (lastNotifiedLoggedIn != loggedIn)
            {
                lastNotifiedLoggedIn = loggedIn;
                onLoginStateChanged?.Invoke(loggedIn);
            }
        }

        void UpdateProgress(SetupProgress progress)
        {
            progressBar.Visibility = Visibility.Visible;
            if (progress.Percent is { } rawPercent)
            {
                progressBar.IsIndeterminate = false;
                progressBar.Value = Math.Clamp(rawPercent, 0, 100);
            }
            else
            {
                progressBar.IsIndeterminate = true;
            }
            if (!string.IsNullOrWhiteSpace(progress.Message))
            {
                stageText.Text = progress.Percent is { } p
                    ? $"{progress.Message} · {Math.Clamp(Math.Round(p), 0, 100):0}%"
                    : progress.Message;
            }
        }

        async Task RunTaskAsync(string taskKind, string initialMessage, Func<long, CancellationToken, Task> work)
        {
            if (disposed || activeTask is not null) return;
            var runId = ++nextRunId;
            currentRunId = runId;
            activeTask = taskKind;

            using var cts = new CancellationTokenSource();
            activeCts = cts;

            progressBar.IsIndeterminate = true;
            progressBar.Value = 0;
            progressBar.Visibility = Visibility.Visible;
            stageText.Text = initialMessage;
            SyncUi();

            try
            {
                await work(runId, cts.Token);
            }
            catch (OperationCanceledException)
            {
                if (!disposed && runId == currentRunId)
                {
                    stageText.Text = taskKind == "login" ? "已取消 WorkBuddy 登录。" : "已取消当前检测。";
                }
            }
            catch (Exception error)
            {
                if (!disposed && runId == currentRunId)
                {
                    stageText.Text = error.Message;
                }
            }
            finally
            {
                if (ReferenceEquals(activeCts, cts)) activeCts = null;
                if (runId == currentRunId) activeTask = null;
                if (!disposed) SyncUi();
            }
        }

        async Task InspectCoreAsync(long runId, CancellationToken token)
        {
            var status = await WorkBuddyAuthHelper.Shared.InspectAsync(token);
            if (disposed || runId != currentRunId || token.IsCancellationRequested) return;
            currentStatus = status;
            stageText.Text = status.Detail;
            if (runtime.Running)
            {
                stageText.Text = $"{status.Detail} · 正在同步网关模型目录…";
                await RefreshGatewayModelCatalogAsync(token);
                if (!disposed && runId == currentRunId && !token.IsCancellationRequested)
                    stageText.Text = status.Detail;
            }
        }

        async Task BrowserLoginCoreAsync(long runId, CancellationToken token, bool switchAccount)
        {
            var site = SelectedSite();
            var siteLabel = WorkBuddyAuthHelper.GetDisplayLabel(site);
            capturedUrl = null;
            logBuilder.Clear();
            logText.Text = "";
            logBorder.Visibility = Visibility.Collapsed;
            SyncUi();

            var urlOpened = false;
            var status = await WorkBuddyAuthHelper.Shared.StartBrowserLoginAsync(
                site: site,
                switchAccount: switchAccount,
                wasAlreadyLoggedIn: currentStatus?.LoggedIn ?? false,
                onProgress: progress => RunOnUi(() =>
                {
                    if (runId != currentRunId || token.IsCancellationRequested) return;
                    UpdateProgress(progress);
                }),
                onStage: stage => RunOnUi(() =>
                {
                    if (runId != currentRunId || token.IsCancellationRequested) return;
                    if (!string.IsNullOrWhiteSpace(stage)) stageText.Text = stage;
                }),
                onAuthUrl: uri => RunOnUi(() =>
                {
                    if (runId != currentRunId || token.IsCancellationRequested) return;
                    capturedUrl = uri;
                    if (!urlOpened)
                    {
                        urlOpened = true;
                        try
                        {
                            OpenExternal(uri);
                            stageText.Text = $"已在浏览器打开 {siteLabel} 登录页面，请扫码完成授权（可随时点「取消登录」）。";
                        }
                        catch (Exception error)
                        {
                            stageText.Text = $"已获取授权链接，但无法自动拉起浏览器：{error.Message}，请点击「重新打开网页」或「复制链接」。";
                        }
                    }
                    SyncUi();
                }),
                onLog: chunk => RunOnUi(() =>
                {
                    if (runId != currentRunId || token.IsCancellationRequested) return;
                    AppendLog(chunk);
                }),
                cancellation: token);

            if (disposed || runId != currentRunId || token.IsCancellationRequested) return;
            currentStatus = status;
            if (runtime.Running) await RefreshGatewayModelCatalogAsync(token);
            if (!disposed && runId == currentRunId && !token.IsCancellationRequested)
            {
                stageText.Text = status.LoggedIn
                    ? (switchAccount ? $"账号已切换 · {status.Detail}" : $"WorkBuddy 登录成功 · {status.Detail}")
                    : $"流程结束，但尚未检测到登录态：{status.Detail}";
            }
        }

        async Task LogoutCoreAsync(long runId, CancellationToken token)
        {
            capturedUrl = null;
            var status = await WorkBuddyAuthHelper.Shared.LogoutAsync(
                onProgress: progress => RunOnUi(() =>
                {
                    if (runId != currentRunId || token.IsCancellationRequested) return;
                    UpdateProgress(progress);
                }),
                onStage: stage => RunOnUi(() =>
                {
                    if (runId != currentRunId || token.IsCancellationRequested) return;
                    if (!string.IsNullOrWhiteSpace(stage)) stageText.Text = stage;
                }),
                cancellation: token);

            if (disposed || runId != currentRunId || token.IsCancellationRequested) return;
            currentStatus = status;
            if (runtime.Running) await RefreshGatewayModelCatalogAsync(token);
            if (!disposed && runId == currentRunId && !token.IsCancellationRequested)
            {
                stageText.Text = status.LoggedIn
                    ? $"退出登录未完全生效：{status.Detail}"
                    : "已退出 WorkBuddy 账号。";
            }
        }

        inspectButton.Click += async (_, _) =>
            await RunTaskAsync("probe", "正在检测 WorkBuddy CLI 与登录状态…", InspectCoreAsync);

        loginButton.Click += async (_, _) =>
        {
            bool switchAccount = currentStatus?.LoggedIn == true;
            await RunTaskAsync("login",
                switchAccount
                    ? $"正在准备切换至{WorkBuddyAuthHelper.GetDisplayLabel(SelectedSite())}账号…"
                    : $"正在准备{WorkBuddyAuthHelper.GetDisplayLabel(SelectedSite())}浏览器登录…",
                (runId, token) => BrowserLoginCoreAsync(runId, token, switchAccount));
        };

        logoutButton.Click += async (_, _) =>
            await RunTaskAsync("logout", "正在后台退出当前 WorkBuddy 账号…", LogoutCoreAsync);

        cancelLoginButton.Click += (_, _) =>
        {
            if (disposed || activeTask != "login") return;
            stageText.Text = "正在取消登录…";
            cancelLoginButton.IsEnabled = false;
            try { activeCts?.Cancel(); } catch { }
            WorkBuddyAuthHelper.Shared.CancelActiveLogin();
        };

        reopenBrowserButton.Click += (_, _) =>
        {
            if (capturedUrl is null) return;
            try
            {
                OpenExternal(capturedUrl);
                stageText.Text = "已重新打开授权网页。";
            }
            catch (Exception error)
            {
                stageText.Text = $"打开浏览器失败：{error.Message}";
            }
        };

        copyLinkButton.Click += (_, _) =>
        {
            if (capturedUrl is null) return;
            try
            {
                Copy(capturedUrl.AbsoluteUri);
                stageText.Text = "已复制登录链接到剪贴板。";
            }
            catch (Exception error)
            {
                stageText.Text = $"复制失败：{error.Message}";
            }
        };

        terminalButton.Click += async (_, _) =>
        {
            await RunTaskAsync("terminal", "正在准备终端手动登录…", async (runId, token) =>
            {
                var summary = await OpenWorkBuddyLoginAsync(progress => RunOnUi(() =>
                {
                    if (runId != currentRunId || token.IsCancellationRequested) return;
                    UpdateProgress(progress);
                }));
                if (!disposed && runId == currentRunId)
                {
                    stageText.Text = summary;
                }
            });
        };

        SyncUi();

        void StartAutoProbe()
        {
            if (disposed || autoProbed || activeTask is not null) return;
            autoProbed = true;
            _ = RunTaskAsync("probe", "正在自动检测 WorkBuddy 登录状态…", InspectCoreAsync);
        }

        void DisposeSection()
        {
            if (disposed) return;
            disposed = true;
            var wasActiveCli = activeTask is "login" or "logout";
            try { activeCts?.Cancel(); } catch { }
            if (wasActiveCli) WorkBuddyAuthHelper.Shared.CancelActiveLogin();
            if (lastBlocking)
            {
                lastBlocking = false;
                onBlockingChanged?.Invoke(false);
            }
        }

        return new WorkBuddyAuthSection(container, StartAutoProbe, DisposeSection);
    }

    private async Task RefreshGatewayModelCatalogAsync(CancellationToken cancellation = default)
    {
        if (!runtime.Running) return;
        try
        {
            var value = await runtime.ApiAsync("/api/state?refreshModels=1", cancellation: cancellation);
            gatewayState = JsonNode.Parse(value.GetRawText()) as JsonObject;
            QueueRender();
        }
        catch
        {
            // Gateway refresh is best-effort while auth UI updates.
        }
    }
}
