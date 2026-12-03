using System.Text.Json.Nodes;
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.UI;

namespace WorkBuddyQQGateway;

internal static class GatewayJson
{
    public static JsonNode? Get(this JsonNode? node, string key) => node is JsonObject value ? value[key] : null;
    public static string Text(this JsonNode? node, string key, string fallback = "") => node.Get(key)?.ToString() ?? fallback;
    public static IEnumerable<JsonNode> Items(this JsonNode? node) => node switch
    {
        JsonArray a => a.OfType<JsonNode>(),
        JsonObject o => o.Select(entry => entry.Value).OfType<JsonNode>(),
        _ => []
    };
    public static bool On(this JsonNode? node, string key, bool fallback = false) =>
        node.Get(key) is JsonValue v && v.TryGetValue<bool>(out var value) ? value : fallback;
    public static int Count(this JsonNode? node, string key) =>
        int.TryParse(node.Text(key), out var number) ? number : 0;
}

public sealed partial class MainWindow
{
    private JsonObject? gatewayState;
    private CancellationTokenSource? liveEvents;
    private readonly Dictionary<string, double> scrollPositions = [];
    private string selectedTarget = "";
    private string lastNavigation = "", lastTimeline = "", lastInspector = "";
    private string lastQzone = "", lastStickers = "", lastPanelTarget = "";
    private bool inspectorOpen = true, narrow, renderQueued, programmaticScroll;
    private string pane = "list";
    private int inspectorTab;
    private Grid conversationLayout = null!, sidebar = null!, center = null!, inspector = null!;
    private StackPanel navigation = null!, messages = null!;
    private FlowPanel headerActions = null!, inspectorTabs = null!;
    private StackPanel headerTitleRow = null!, activityRow = null!, centerHeaderContent = null!;
    private ProgressRing activitySpinner = null!;
    private FontIcon activityWarningIcon = null!;
    private Border contextLinkPill = null!, conversationErrorBanner = null!;
    private TextBlock contextLinkPillText = null!, conversationErrorText = null!;
    private Button conversationRetryButton = null!;
    private ScrollViewer messageScroll = null!;
    private TextBlock centerTitle = null!, centerSubtitle = null!, activity = null!, inspectorTitle = null!;
    private Microsoft.UI.Xaml.Shapes.Ellipse hubStatusDot = null!, qqStatusDot = null!, workBuddyStatusDot = null!;
    private Button hubStatusButton = null!, qqStatusButton = null!, workBuddyStatusButton = null!;
    private TextBox search = null!, composer = null!;
    private Button send = null!, jumpLatest = null!, showSidebar = null!;
    private ContentControl inspectorPanel = null!;
    private ContentControl inspectorFooter = null!;
    private string currentWorkspaceSection = "";
    private bool syncingComposer;

    private sealed record Target(string Kind, string Id, JsonNode Data)
    {
        public string Key => Kind + ":" + Id;
        public string Name => Kind switch
        {
            "private" => FirstText(Data.Text("displayName"), Data.Text("groupName"), "QQ " + Id),
            _ => FirstText(Data.Text("groupName"), "群 " + Id)
        };
        public string Route => "/api/qq/" + (Kind == "private" ? "private" : "groups") + "/" + Uri.EscapeDataString(Id);
        public bool Source => Kind == "source";
        public bool IsRunning => Data.On("busy") || Data.Get("activeReply").On("running");
        public bool Busy => Data.On("busy")
            || Data.Get("activeReply").On("running")
            || Data.Get("qzoneActivity") is not null
            || Data.Get("contextQueue").Get("active") is not null
            || Data.Get("contextQueue").Get("queued").Items().Any()
            || Data.Get("speakerGreetingActivity").Text("stage") is "queued" or "generating" or "speaking";
        public bool Linked => Data.Get("contextLink") is JsonObject;

        public JsonNode[] FailedSubscriptions => Data.Get("subscriptions").Items()
            .Where(x => x.On("enabled", true) && !string.IsNullOrWhiteSpace(x.Get("state").Text("lastError")))
            .ToArray();

        public bool HasSubscriptionErrors => FailedSubscriptions.Length > 0;

        public string? RawConversationError
        {
            get
            {
                foreach (var candidate in new[]
                {
                    Data.Text("lastError"),
                    Data.Text("resumeError"),
                    Data.Get("activeReply").Text("error")
                })
                {
                    var trimmed = candidate.Trim();
                    if (trimmed.Length > 0) return trimmed;
                }
                return null;
            }
        }

        public string? DeduplicatedConversationError
        {
            get
            {
                var candidate = RawConversationError;
                if (candidate is null) return null;
                bool duplicateInSubscription = FailedSubscriptions.Any(sub =>
                    sub.Get("state").Text("lastError").Trim() == candidate);
                return duplicateInSubscription ? null : candidate;
            }
        }

        public bool HasAnyConversationError =>
            HasSubscriptionErrors || RawConversationError is not null || Data.Get("failedDelivery") is not null;

        public string? PrimaryErrorSummary
        {
            get
            {
                var failed = FailedSubscriptions;
                if (failed.Length == 1)
                {
                    var sub = failed[0];
                    var err = sub.Get("state").Text("lastError").Trim();
                    if (err.Length > 0)
                        return $"消息订阅报错（来源群：{SubscriptionSourceName(sub)}）：{err}";
                }
                if (failed.Length > 1)
                {
                    var names = string.Join("、", failed.Take(2).Select(SubscriptionSourceName));
                    var suffix = failed.Length > 2 ? " 等" : "";
                    return $"{failed.Length} 个消息订阅执行失败（{names}{suffix}）";
                }
                if (DeduplicatedConversationError is { } extra)
                    return extra;
                if (Data.Get("failedDelivery") is not null)
                    return "消息发送未完成，点击立即重试以补发";
                return null;
            }
        }

        internal static string SubscriptionSourceName(JsonNode sub)
        {
            var name = sub.Text("sourceGroupName").Trim();
            return name.Length > 0 ? name : "群 " + sub.Text("sourceGroupId");
        }
    }

    private IEnumerable<Target> Targets()
    {
        foreach (var (key, type) in new[] { ("groups", "group"), ("privateChats", "private"), ("sourceGroups", "source") })
        {
            var list = new List<Target>();
            foreach (var data in gatewayState.Get("qq").Get(key).Items())
            {
                string id = FirstText(data.Text("targetId"), data.Text(type == "private" ? "userId" : "groupId"));
                if (id.Length > 0) list.Add(new Target(type, id, data));
            }
            list.Sort((lhs, rhs) =>
            {
                var lTime = lhs.Data.Text("lastActivityAt");
                var rTime = rhs.Data.Text("lastActivityAt");
                int byTime = string.Compare(rTime, lTime, StringComparison.Ordinal);
                return byTime != 0 ? byTime : string.Compare(lhs.Name, rhs.Name, StringComparison.Ordinal);
            });
            foreach (var item in list) yield return item;
        }
    }

    private Target? CurrentTarget => Targets().FirstOrDefault(x => x.Key == selectedTarget);
    private string AgentName => gatewayState.Get("persona").Text("name", "机器人");

    private void InitializeWorkspace()
    {
        conversationLayout = new Grid { ColumnSpacing = 10, Margin = new Thickness(12, 10, 12, 12) };
        conversationLayout.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(244) });
        conversationLayout.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        conversationLayout.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(350) });
        sidebar = BuildSidebar();
        center = BuildConversation();
        inspector = BuildInspector();
        conversationLayout.Children.Add(CardShell(sidebar, 0));
        conversationLayout.Children.Add(CardShell(center, 1));
        conversationLayout.Children.Add(CardShell(inspector, 2));
        Workspace.SizeChanged += (_, e) =>
        {
            bool compact = e.NewSize.Width < 1020;
            if (narrow != compact) { narrow = compact; ApplyPane(); }
        };
        workspaceReady = true;
        ShowWorkspacePage();
    }

    private void ShowWorkspacePage()
    {
        if (!workspaceReady) return;
        if (currentWorkspaceSection == activeTab) return;
        currentWorkspaceSection = activeTab;
        if (activeTab == "qzoneButton") { lastQzone = ""; Workspace.Content = BuildQzonePage(); RenderQzone(); }
        else if (activeTab == "stickerGalleryButton") { lastStickers = ""; Workspace.Content = BuildStickerPage(); RenderStickers(); }
        else { Workspace.Content = conversationLayout; RenderConversation(); ApplyPane(); }
    }

    private void ApplyPane()
    {
        if (!workspaceReady || activeTab != "conversationsTabButton") return;
        bool list = !narrow || pane == "list", chat = !narrow || pane == "chat";
        bool details = narrow ? pane == "details" : inspectorOpen;
        bool[] visible = [list, chat, details];
        for (int i = 0; i < 3; i++)
        {
            var shell = conversationLayout.Children[i];
            shell.Visibility = visible[i] ? Visibility.Visible : Visibility.Collapsed;
            conversationLayout.ColumnDefinitions[i].Width = !visible[i] ? new GridLength(0)
                : narrow || i == 1 ? new GridLength(1, GridUnitType.Star) : new GridLength(i == 0 ? 244 : 350);
        }
        showSidebar.Visibility = narrow ? Visibility.Visible : Visibility.Collapsed;
        InspectorButton.Visibility = Visibility.Visible;
        InspectorButton.Label = narrow ? "详情" : inspectorOpen ? "收起操作栏" : "展开操作栏";
        ToolTipService.SetToolTip(InspectorButton, inspectorOpen ? "隐藏右侧会话操作栏" : "固定显示右侧会话操作栏");
    }

    private void ToggleInspector()
    {
        if (!workspaceReady || activeTab != "conversationsTabButton") return;
        if (narrow) pane = pane == "details" ? "chat" : "details";
        else inspectorOpen = !inspectorOpen;
        ApplyPane();
    }

    private void StartLiveEvents()
    {
        if (liveEvents is { IsCancellationRequested: false }) return;
        var subscription = new CancellationTokenSource();
        liveEvents = subscription;
        _ = WatchEventsAsync(subscription);
    }

    private bool conversationThemeHooked;
    private Grid composerBar = null!;
    private Border headerDivider = null!, composerDivider = null!;

    private async Task WatchEventsAsync(CancellationTokenSource subscription)
    {
        try
        {
            while (!subscription.IsCancellationRequested)
            {
                try
                {
                    await foreach (var frame in runtime.EventsAsync(subscription.Token))
                    {
                        if (subscription.IsCancellationRequested) break;
                        if (frame.Get("state") is JsonObject state)
                        {
                            var cloned = (JsonObject)state.DeepClone();
                            RunOnUiThread(() =>
                            {
                                gatewayState = cloned;
                                QueueRender();
                            });
                        }
                        else if (frame.Text("type") == "target-update")
                        {
                            var targetsNode = frame.Get("targets") as JsonObject;
                            if (targetsNode is null) continue;
                            var clonedTargets = (JsonObject)targetsNode.DeepClone();
                            var activeTargets = frame.Get("activeTargets")?.DeepClone();
                            var activeGroups = frame.Get("activeGroups")?.DeepClone();
                            RunOnUiThread(() =>
                            {
                                if (gatewayState is null) return;
                                if (gatewayState["qq"] is not JsonObject qq)
                                {
                                    qq = new JsonObject();
                                    gatewayState["qq"] = qq;
                                }
                                if (qq["groups"] is not JsonObject groups)
                                {
                                    groups = new JsonObject();
                                    qq["groups"] = groups;
                                }
                                if (qq["privateChats"] is not JsonObject privates)
                                {
                                    privates = new JsonObject();
                                    qq["privateChats"] = privates;
                                }
                                foreach (var entry in clonedTargets)
                                {
                                    var parts = entry.Key.Split(':', 2);
                                    if (parts.Length != 2) continue;
                                    var targetId = entry.Value?.Text("targetId");
                                    if (string.IsNullOrEmpty(targetId)) targetId = parts[1];
                                    var dest = parts[0] == "private" ? privates : groups;
                                    dest[targetId] = entry.Value?.DeepClone();
                                }
                                if (activeTargets is not null) qq["activeTargets"] = activeTargets;
                                if (activeGroups is not null) qq["activeGroups"] = activeGroups;
                                QueueRender();
                            });
                        }
                        // Heartbeats and frames without state/target-update do not trigger full /api/state polls.
                    }
                }
                catch (OperationCanceledException) when (subscription.IsCancellationRequested) { break; }
                catch (Exception) { /* The stream reconnects below. */ }
                await Task.Delay(TimeSpan.FromSeconds(2), subscription.Token);
            }
        }
        catch (OperationCanceledException) when (subscription.IsCancellationRequested) { }
        finally
        {
            if (ReferenceEquals(liveEvents, subscription)) liveEvents = null;
            subscription.Dispose();
        }
    }

    private void RunOnUiThread(Action action)
    {
        if (DispatcherQueue.HasThreadAccess) action();
        else DispatcherQueue.TryEnqueue(() => action());
    }

    private async Task RefreshWorkspaceAsync(bool force = false)
    {
        try
        {
            var value = await runtime.ApiAsync(force ? "/api/state?refresh=1" : "/api/state");
            gatewayState = JsonNode.Parse(value.GetRawText()) as JsonObject;
            QueueRender();
        }
        catch (Exception error)
        {
            if (starting) throw;
            ShowStatus("刷新状态失败", error.Message, InfoBarSeverity.Error);
        }
    }

    private void QueueRender()
    {
        if (renderQueued) return;
        renderQueued = true;
        DispatcherQueue.TryEnqueue(() =>
        {
            renderQueued = false;
            UpdateConnectionPill();
            UpdateDispatchSwitch();
            NotifyModelCatalogChanged();
            var stickers = gatewayState.Get("qq").Get("stickers");
            var count = stickers.Get("items").Items().Count() + stickers.Get("candidates").Items().Count();
            StickersTab.Content = gatewayState is not null ? $"表情包 ({count})" : "表情包";
            UpdateServiceStatusBar();
            switch (activeTab)
            {
                case "qzoneButton": RenderQzone(); break;
                case "stickerGalleryButton": RenderStickers(); break;
                default: RenderConversation(); break;
            }
        });
    }

    private async Task<bool> RunWorkspaceActionAsync(string path, object body, TextBlock? inline = null, string success = "")
    {
        try
        {
            if (inline is not null) inline.Text = "正在处理…";
            await runtime.ApiAsync(path, body);
            if (inline is not null) inline.Text = success;
            await RefreshWorkspaceAsync();
            return true;
        }
        catch (Exception error)
        {
            if (inline is not null) inline.Text = error.Message;
            else ShowStatus("操作失败", error.Message, InfoBarSeverity.Error);
            return false;
        }
    }

    private Grid BuildSidebar()
    {
        var panel = Rows("auto", "auto", "*", "auto");
        panel.Padding = new Thickness(14);
        panel.RowSpacing = 10;
        var sidebarTitle = InlineActions(Heading("会话列表"));
        sidebarTitle.Children.Add(Button("返回聊天", () => { pane = "chat"; ApplyPane(); return Task.CompletedTask; }));
        At(panel, sidebarTitle, 0);
        search = Field("", "", "搜索名称或 QQ 号");
        search.TextChanged += (_, _) => RenderNavigation(Targets().ToArray());
        At(panel, search, 1);
        navigation = new StackPanel { Spacing = 4 };
        At(panel, Scroll(navigation), 2);
        At(panel, BuildBottomServiceBar(), 3);
        sidebarTitle.Children[1].Visibility = Visibility.Collapsed;
        panel.SizeChanged += (_, _) => sidebarTitle.Children[1].Visibility = narrow && CurrentTarget is not null ? Visibility.Visible : Visibility.Collapsed;
        return panel;
    }

    private Grid BuildBottomServiceBar()
    {
        var bar = new Grid { ColumnSpacing = 6 };
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        bar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        (Button Button, Microsoft.UI.Xaml.Shapes.Ellipse Dot) CreateIndicator(string title, int tabIndex)
        {
            var dot = new Microsoft.UI.Xaml.Shapes.Ellipse
            {
                Width = 7,
                Height = 7,
                Fill = WindowPalette.Muted.Brush,
                VerticalAlignment = VerticalAlignment.Center
            };
            var text = new TextBlock
            {
                Text = title,
                FontSize = 11.5,
                FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            var content = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                Spacing = 5,
                VerticalAlignment = VerticalAlignment.Center
            };
            content.Children.Add(dot);
            content.Children.Add(text);
            var button = new Button
            {
                Content = content,
                HorizontalAlignment = HorizontalAlignment.Stretch,
                HorizontalContentAlignment = HorizontalAlignment.Center,
                Padding = new Thickness(6, 5, 6, 5),
                CornerRadius = new CornerRadius(6),
                Background = WindowPalette.Surface.Brush,
                BorderBrush = WindowPalette.SurfaceStroke.Brush,
                BorderThickness = new Thickness(1)
            };
            button.Click += async (_, _) => await RunUiActionAsync(() => OpenSettingsAsync(tabIndex));
            return (button, dot);
        }

        (hubStatusButton, hubStatusDot) = CreateIndicator("Hub", 0);
        (qqStatusButton, qqStatusDot) = CreateIndicator("QQ", 1);
        (workBuddyStatusButton, workBuddyStatusDot) = CreateIndicator("WorkBuddy", 1);

        Grid.SetColumn(hubStatusButton, 0);
        Grid.SetColumn(qqStatusButton, 1);
        Grid.SetColumn(workBuddyStatusButton, 2);
        bar.Children.Add(hubStatusButton);
        bar.Children.Add(qqStatusButton);
        bar.Children.Add(workBuddyStatusButton);
        UpdateServiceStatusBar(0);
        return bar;
    }

    private void UpdateServiceStatusBar(int? activeWorkers = null)
    {
        if (hubStatusDot is null || qqStatusDot is null || workBuddyStatusDot is null) return;
        int workers = activeWorkers ?? Targets().Count(x => !x.Source && x.Busy);

        hubStatusDot.Fill = runtime.Running
            ? WindowPalette.StatusGreen.Brush
            : (starting ? WindowPalette.StatusOrange.Brush : WindowPalette.StatusRed.Brush);
        ToolTipService.SetToolTip(hubStatusButton,
            $"Hub · {(runtime.Running ? "运行中" : starting ? "连接中…" : "离线")}（点击打开服务与启动设置）");

        qqStatusDot.Fill = !runtime.Running
            ? WindowPalette.Muted.Brush
            : (qqOnline ? WindowPalette.StatusGreen.Brush : WindowPalette.StatusRed.Brush);
        ToolTipService.SetToolTip(qqStatusButton,
            $"QQ / OneBot · {(qqOnline ? "已连接" : "离线")}（点击打开账号与登录）");

        workBuddyStatusDot.Fill = !runtime.Running
            ? WindowPalette.Muted.Brush
            : (lastWorkBuddyAuthStatus is { LoggedIn: false }
                ? WindowPalette.StatusOrange.Brush
                : (workers > 0 ? WindowPalette.StatusBlue.Brush : WindowPalette.StatusGreen.Brush));
        ToolTipService.SetToolTip(workBuddyStatusButton,
            $"WorkBuddy · {(workers > 0 ? $"{workers} 个会话处理中" : "空闲")}（点击打开账号与登录）");
    }

    private Grid BuildConversation()
    {
        if (!conversationThemeHooked)
        {
            conversationThemeHooked = true;
            ConversationPalette.Apply(Root.ActualTheme == ElementTheme.Dark);
            Root.ActualThemeChanged += (_, _) => ConversationPalette.Apply(Root.ActualTheme == ElementTheme.Dark);
        }

        var panel = Rows("auto", "*", "auto", "auto");
        var headerShell = new StackPanel { Spacing = 0 };
        var headerGrid = new Grid { ColumnSpacing = 12, Padding = new Thickness(16, 10, 16, 10) };
        headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var leftHeader = new StackPanel { Spacing = 4, VerticalAlignment = VerticalAlignment.Center };
        showSidebar = Button("‹ 会话列表", () => { pane = "list"; ApplyPane(); return Task.CompletedTask; });
        showSidebar.Visibility = Visibility.Collapsed;
        leftHeader.Children.Add(showSidebar);

        centerHeaderContent = new StackPanel { Spacing = 3 };
        headerTitleRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        centerTitle = new TextBlock
        {
            Text = "选择一个会话",
            FontSize = 19,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            TextTrimming = TextTrimming.CharacterEllipsis,
            VerticalAlignment = VerticalAlignment.Center
        };
        centerSubtitle = new TextBlock
        {
            Text = "QQ AGENT",
            FontSize = 12,
            Foreground = WindowPalette.Muted.Brush,
            VerticalAlignment = VerticalAlignment.Center
        };
        contextLinkPillText = new TextBlock
        {
            FontSize = 11,
            FontWeight = Microsoft.UI.Text.FontWeights.Medium,
            Foreground = ConversationPalette.BlueText.Brush
        };
        var linkPillStack = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        linkPillStack.Children.Add(new FontIcon
        {
            Glyph = "\uE71B",
            FontSize = 11,
            Foreground = ConversationPalette.BlueText.Brush
        });
        linkPillStack.Children.Add(contextLinkPillText);
        contextLinkPill = new Border
        {
            Child = linkPillStack,
            Background = ConversationPalette.BluePillBg.Brush,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(7, 2, 7, 2),
            VerticalAlignment = VerticalAlignment.Center,
            Visibility = Visibility.Collapsed
        };
        headerTitleRow.Children.Add(centerTitle);
        headerTitleRow.Children.Add(centerSubtitle);
        headerTitleRow.Children.Add(contextLinkPill);

        activityRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        activitySpinner = new ProgressRing
        {
            Width = 14,
            Height = 14,
            MinWidth = 0,
            MinHeight = 0,
            IsActive = false,
            Visibility = Visibility.Collapsed,
            VerticalAlignment = VerticalAlignment.Center
        };
        activityWarningIcon = new FontIcon
        {
            Glyph = "\uE7BA",
            FontSize = 12,
            Foreground = ConversationPalette.RedText.Brush,
            Visibility = Visibility.Collapsed,
            VerticalAlignment = VerticalAlignment.Center
        };
        activity = new TextBlock
        {
            Text = "等待消息",
            FontSize = 12,
            Foreground = WindowPalette.Muted.Brush,
            TextWrapping = TextWrapping.Wrap,
            VerticalAlignment = VerticalAlignment.Center
        };
        activityRow.Children.Add(activitySpinner);
        activityRow.Children.Add(activityWarningIcon);
        activityRow.Children.Add(activity);

        centerHeaderContent.Children.Add(headerTitleRow);
        centerHeaderContent.Children.Add(activityRow);
        leftHeader.Children.Add(centerHeaderContent);
        headerGrid.Children.Add(leftHeader);

        headerActions = InlineActions();
        headerActions.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(headerActions, 1);
        headerGrid.Children.Add(headerActions);

        headerDivider = new Border { Height = 1, Background = WindowPalette.SurfaceStroke.Brush };
        headerShell.Children.Add(headerGrid);
        headerShell.Children.Add(headerDivider);
        At(panel, headerShell, 0);

        messages = new StackPanel { Spacing = 10, Padding = new Thickness(16, 12, 16, 16) };
        messageScroll = Scroll(messages);
        messageScroll.ViewChanged += (_, _) =>
        {
            if (programmaticScroll || selectedTarget.Length == 0) return;
            scrollPositions[selectedTarget] = messageScroll.VerticalOffset;
            if (AtLatest) jumpLatest.Visibility = Visibility.Collapsed;
        };
        jumpLatest = Button("回到最新消息 ↓", () => { ScrollToLatest(); return Task.CompletedTask; });
        jumpLatest.Margin = new Thickness(0, 0, 20, 14);
        jumpLatest.HorizontalAlignment = HorizontalAlignment.Right;
        jumpLatest.VerticalAlignment = VerticalAlignment.Bottom;
        jumpLatest.Visibility = Visibility.Collapsed;
        var scrollLayer = new Grid();
        scrollLayer.Children.Add(messageScroll);
        scrollLayer.Children.Add(jumpLatest);
        At(panel, scrollLayer, 1);

        var retryGrid = new Grid { ColumnSpacing = 10 };
        retryGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        retryGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        retryGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var bannerIcon = new FontIcon
        {
            Glyph = "\uE7BA",
            FontSize = 15,
            Foreground = ConversationPalette.RedText.Brush,
            VerticalAlignment = VerticalAlignment.Center
        };
        conversationErrorText = new TextBlock
        {
            FontSize = 13,
            MaxLines = 2,
            TextTrimming = TextTrimming.CharacterEllipsis,
            TextWrapping = TextWrapping.Wrap,
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(conversationErrorText, 1);
        conversationRetryButton = new Button
        {
            Content = "立即重试",
            Style = (Style)Application.Current.Resources["AccentButtonStyle"],
            VerticalAlignment = VerticalAlignment.Center
        };
        conversationRetryButton.Click += async (_, _) =>
        {
            if (CurrentTarget is { Source: false } target) await RetryTargetAsync(target);
        };
        Grid.SetColumn(conversationRetryButton, 2);
        retryGrid.Children.Add(bannerIcon);
        retryGrid.Children.Add(conversationErrorText);
        retryGrid.Children.Add(conversationRetryButton);
        conversationErrorBanner = new Border
        {
            Child = retryGrid,
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(12, 6, 12, 6),
            Background = ConversationPalette.RedBannerBg.Brush,
            BorderBrush = ConversationPalette.RedBorder.Brush,
            BorderThickness = new Thickness(1),
            Visibility = Visibility.Collapsed
        };
        At(panel, conversationErrorBanner, 2);

        var composerSection = new StackPanel { Spacing = 0 };
        composerDivider = new Border { Height = 1, Background = WindowPalette.SurfaceStroke.Brush };
        composerBar = new Grid { ColumnSpacing = 10, Padding = new Thickness(12) };
        composerBar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        composerBar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        composer = Field("", "", "以 OWNER 身份向当前 Agent 会话发送消息或控制指令（Ctrl+Enter 发送）");
        composer.AcceptsReturn = true;
        composer.TextWrapping = TextWrapping.Wrap;
        composer.MinHeight = 44;
        composer.MaxHeight = 110;
        composer.TextChanged += (_, _) =>
        {
            if (selectedTarget.Length > 0 && !syncingComposer)
                drafts[selectedTarget] = composer.Text;
            UpdateSendButtonState();
        };
        composer.KeyDown += async (_, args) =>
        {
            if (args.Key == Windows.System.VirtualKey.Enter && Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(
                Windows.System.VirtualKey.Control).HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down))
            {
                args.Handled = true;
                if (send.IsEnabled) await SendAsync();
            }
        };
        var sendLabel = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        sendLabel.Children.Add(new FontIcon { Glyph = "\uE724", FontSize = 13 });
        sendLabel.Children.Add(new TextBlock { Text = "发送" });
        send = new Button
        {
            Content = sendLabel,
            Style = (Style)Application.Current.Resources["AccentButtonStyle"],
            VerticalAlignment = VerticalAlignment.Bottom,
            Padding = new Thickness(14, 8, 14, 8),
            IsEnabled = false
        };
        send.Click += async (_, _) => await SendAsync();
        ToolTipService.SetToolTip(send, "发送（Ctrl+Enter）");
        composerBar.Children.Add(composer);
        Grid.SetColumn(send, 1);
        composerBar.Children.Add(send);
        composerSection.Children.Add(composerDivider);
        composerSection.Children.Add(composerBar);
        At(panel, composerSection, 3);
        return panel;
    }

    private Grid BuildInspector()
    {
        var panel = Rows("auto", "auto", "*", "auto");
        panel.Padding = new Thickness(12);
        panel.RowSpacing = 10;
        inspectorTitle = Heading("当前会话操作栏");
        var back = Button("返回聊天", () => { pane = "chat"; ApplyPane(); return Task.CompletedTask; });
        back.Visibility = Visibility.Collapsed;
        panel.SizeChanged += (_, _) => back.Visibility = narrow ? Visibility.Visible : Visibility.Collapsed;
        At(panel, InlineActions(inspectorTitle, back), 0);
        inspectorTabs = InlineActions();
        At(panel, inspectorTabs, 1);
        inspectorPanel = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch };
        At(panel, Scroll(inspectorPanel), 2);
        inspectorFooter = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch, Visibility = Visibility.Collapsed };
        At(panel, inspectorFooter, 3);
        return panel;
    }

    private void SelectTarget(Target target)
    {
        if (selectedTarget != target.Key)
        {
            if (selectedTarget.Length > 0)
            {
                scrollPositions[selectedTarget] = messageScroll.VerticalOffset;
                drafts[selectedTarget] = composer.Text;
            }
            selectedTarget = target.Key;
            syncingComposer = true;
            try { composer.Text = drafts.GetValueOrDefault(target.Key, ""); }
            finally { syncingComposer = false; }
        }
        pane = "chat";
        RenderConversation();
        ApplyPane();
    }

    private readonly Dictionary<string, string> drafts = [];
    private bool AtLatest => messageScroll.ScrollableHeight <= 1 || messageScroll.ScrollableHeight - messageScroll.VerticalOffset < 70;

    private void ScrollToLatest()
    {
        programmaticScroll = true;
        messageScroll.UpdateLayout();
        messageScroll.ChangeView(null, messageScroll.ScrollableHeight, null, true);
        jumpLatest.Visibility = Visibility.Collapsed;
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () => programmaticScroll = false);
    }

    private void UpdateSendButtonState()
    {
        if (send is null || composer is null) return;
        send.IsEnabled = CurrentTarget is { Source: false } && !string.IsNullOrWhiteSpace(composer.Text);
    }

    private async Task SendAsync()
    {
        var target = CurrentTarget;
        var text = composer.Text.Trim();
        if (target is null || target.Source || text.Length == 0) return;

        syncingComposer = true;
        try { composer.Text = ""; }
        finally { syncingComposer = false; }
        drafts.Remove(target.Key);
        UpdateSendButtonState();

        try
        {
            await runtime.ApiAsync("/api/qq/agent-message", new { targetType = target.Kind, targetId = target.Id, text });
            await RefreshWorkspaceAsync();
        }
        catch (Exception error)
        {
            if (selectedTarget == target.Key)
            {
                if (string.IsNullOrWhiteSpace(composer.Text))
                {
                    syncingComposer = true;
                    try { composer.Text = text; }
                    finally { syncingComposer = false; }
                    drafts[target.Key] = text;
                    UpdateSendButtonState();
                }
            }
            else if (string.IsNullOrWhiteSpace(drafts.GetValueOrDefault(target.Key, "")))
            {
                drafts[target.Key] = text;
            }
            ShowStatus("发送失败", error.Message, InfoBarSeverity.Error);
        }
    }

    private static Grid Rows(params string[] heights)
    {
        var grid = new Grid();
        foreach (var height in heights)
            grid.RowDefinitions.Add(new RowDefinition { Height = height == "*" ? new GridLength(1, GridUnitType.Star) : GridLength.Auto });
        return grid;
    }
    private static void At(Grid grid, FrameworkElement item, int row) { Grid.SetRow(item, row); grid.Children.Add(item); }
    private static ScrollViewer Scroll(UIElement node) => new()
    {
        Content = node, HorizontalScrollMode = ScrollMode.Disabled, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
        VerticalScrollBarVisibility = ScrollBarVisibility.Auto
    };
    private static FlowPanel InlineActions(params UIElement[] children)
    {
        var panel = new FlowPanel();
        foreach (var child in children) panel.Children.Add(child);
        return panel;
    }
    private static TextBlock Muted(string text) => new() { Text = text, FontSize = 12, Foreground = WindowPalette.Muted.Brush, TextWrapping = TextWrapping.Wrap };
    private static Border CardShell(UIElement content, int column)
    {
        var border = Card(content, 0);
        Grid.SetColumn(border, column);
        return border;
    }
    private static Border Card(UIElement child, int padding = 12, bool highlighted = false) => new()
    {
        Child = child, CornerRadius = new CornerRadius(9), Padding = new Thickness(padding),
        Background = highlighted ? WindowPalette.Selected.Brush : WindowPalette.Surface.Brush,
        BorderBrush = highlighted ? WindowPalette.SelectedStroke.Brush : WindowPalette.SurfaceStroke.Brush,
        BorderThickness = new Thickness(1)
    };

    private static string FormatTime(string input)
    {
        if (DateTimeOffset.TryParse(input, out var date)) return date.ToLocalTime().ToString("MM-dd HH:mm:ss");
        if (long.TryParse(input, out var ms) && ms is > 0 and < 253402300799999)
            return DateTimeOffset.FromUnixTimeMilliseconds(ms).ToLocalTime().ToString("MM-dd HH:mm");
        return input.Length == 0 ? "—" : input;
    }

    private static string Bytes(double value) => value switch
    {
        >= 1_073_741_824 => $"{value / 1_073_741_824:F2} GB",
        >= 1_048_576 => $"{value / 1_048_576:F1} MB",
        >= 1024 => $"{value / 1024:F1} KB",
        _ => $"{value:F0} B"
    };

    private async Task<bool> ConfirmAsync(string title, string description, string action = "确认")
    {
        // Windows ContentDialog owns focus and blocks the action until confirmed.
        var dialog = CreateDialog(title, Body(description));
        dialog.PrimaryButtonText = action;
        dialog.CloseButtonText = "取消";
        dialog.DefaultButton = ContentDialogButton.Close;
        return await ShowDialogSafelyAsync(dialog) == ContentDialogResult.Primary;
    }

    private async Task ShowNoticeAsync(string title, string description, string closeText = "完成", string? copyText = null)
    {
        var dialog = CreateDialog(title, Body(description));
        dialog.CloseButtonText = closeText;
        if (!string.IsNullOrWhiteSpace(copyText))
        {
            dialog.PrimaryButtonText = "复制";
            dialog.DefaultButton = ContentDialogButton.Close;
        }
        if (await ShowDialogSafelyAsync(dialog) == ContentDialogResult.Primary && !string.IsNullOrWhiteSpace(copyText))
            TryCopy(copyText);
    }
}
