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
    private ScrollViewer messageScroll = null!;
    private TextBlock centerTitle = null!, centerSubtitle = null!, activity = null!, services = null!, inspectorTitle = null!;
    private TextBox search = null!, composer = null!;
    private InfoBar conversationError = null!;
    private Button send = null!, jumpLatest = null!, showSidebar = null!;
    private ContentControl inspectorPanel = null!;
    private ContentControl inspectorFooter = null!;
    private string currentWorkspaceSection = "";

    private sealed record Target(string Kind, string Id, JsonNode Data)
    {
        public string Key => Kind + ":" + Id;
        public string Name => Kind == "private" ? Data.Text("displayName", Id) : Data.Text("groupName", Id);
        public string Route => "/api/qq/" + (Kind == "private" ? "private" : "groups") + "/" + Uri.EscapeDataString(Id);
        public bool Source => Kind == "source";
        public bool Busy => Data.On("busy") || Data.Get("activeReply").On("running") || Data.Get("qzoneActivity") is not null
            || Data.Get("speakerGreetingActivity").Text("stage") is "queued" or "generating" or "speaking";
        public bool Linked => Data.Get("contextLink") is JsonObject;
    }

    private IEnumerable<Target> Targets()
    {
        foreach (var (key, type) in new[] { ("groups", "group"), ("privateChats", "private"), ("sourceGroups", "source") })
            foreach (var data in gatewayState.Get("qq").Get(key).Items())
            {
                string id = data.Text("targetId", data.Text(type == "private" ? "userId" : "groupId"));
                if (id.Length > 0) yield return new Target(type, id, data);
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
        InspectorButton.Label = narrow ? "详情" : inspectorOpen ? "收起操作栏" : "展开操作栏";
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
                        if (frame.Get("state") is JsonObject state) gatewayState = (JsonObject)state.DeepClone();
                        else if (frame.Text("type") == "target-update")
                        {
                            foreach (var entry in frame.Get("targets") as JsonObject ?? new())
                            {
                                var key = entry.Key.Split(':', 2);
                                if (key.Length == 2 && gatewayState.Get("qq").Get(key[0] == "private" ? "privateChats" : "groups") is JsonObject groups
                                    && groups.ContainsKey(key[1])) groups[key[1]] = entry.Value?.DeepClone();
                            }
                        }
                        else { await RefreshWorkspaceAsync(); continue; }
                        QueueRender();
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
            UpdateDispatchSwitch();
            NotifyModelCatalogChanged();
            var stickers = gatewayState.Get("qq").Get("stickers");
            var count = stickers.Get("items").Items().Count() + stickers.Get("candidates").Items().Count();
            StickersTab.Content = count > 0 ? $"表情包 ({count})" : "表情包";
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
        navigation = new StackPanel { Spacing = 8 };
        At(panel, Scroll(navigation), 2);
        services = Muted("Hub · 检查中");
        At(panel, services, 3);
        sidebarTitle.Children[1].Visibility = Visibility.Collapsed;
        panel.SizeChanged += (_, _) => sidebarTitle.Children[1].Visibility = narrow && CurrentTarget is not null ? Visibility.Visible : Visibility.Collapsed;
        return panel;
    }

    private Grid BuildConversation()
    {
        var panel = Rows("auto", "*", "auto", "auto");
        var content = new StackPanel { Spacing = 5, Padding = new Thickness(14, 11, 14, 11) };
        showSidebar = Button("‹ 会话列表", () => { pane = "list"; ApplyPane(); return Task.CompletedTask; });
        showSidebar.Visibility = Visibility.Collapsed;
        centerSubtitle = Muted("QQ AGENT");
        centerTitle = Heading("选择一个会话");
        centerTitle.FontSize = 21;
        activity = Muted("等待消息");
        headerActions = InlineActions();
        foreach (var control in new UIElement[] { showSidebar, centerSubtitle, centerTitle, activity, headerActions }) content.Children.Add(control);
        At(panel, content, 0);
        messages = new StackPanel { Spacing = 9, Padding = new Thickness(14, 4, 14, 12) };
        messageScroll = Scroll(messages);
        messageScroll.ViewChanged += (_, _) =>
        {
            if (programmaticScroll || selectedTarget.Length == 0) return;
            scrollPositions[selectedTarget] = messageScroll.VerticalOffset;
            if (AtLatest) jumpLatest.Visibility = Visibility.Collapsed;
        };
        jumpLatest = Button("回到最新消息 ↓", () => { ScrollToLatest(); return Task.CompletedTask; });
        jumpLatest.Margin = new Thickness(0, 0, 24, 10);
        jumpLatest.HorizontalAlignment = HorizontalAlignment.Right;
        jumpLatest.VerticalAlignment = VerticalAlignment.Bottom;
        jumpLatest.Visibility = Visibility.Collapsed;
        var scrollLayer = new Grid();
        scrollLayer.Children.Add(messageScroll);
        scrollLayer.Children.Add(jumpLatest);
        At(panel, scrollLayer, 1);
        conversationError = new InfoBar { Severity = InfoBarSeverity.Error, IsClosable = false, Margin = new Thickness(12, 0, 12, 8) };
        At(panel, conversationError, 2);
        var inputArea = new Grid { ColumnSpacing = 8, Padding = new Thickness(12, 6, 12, 12) };
        inputArea.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        inputArea.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        composer = Field("", "", "以 OWNER 身份向当前 Agent 会话发送消息……");
        composer.AcceptsReturn = true;
        composer.TextWrapping = TextWrapping.Wrap;
        composer.MinHeight = 52;
        composer.MaxHeight = 130;
        composer.KeyDown += async (_, args) =>
        {
            if (args.Key == Windows.System.VirtualKey.Enter && Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(
                Windows.System.VirtualKey.Control).HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down))
            { args.Handled = true; if (send.IsEnabled) await SendAsync(); }
        };
        send = Button("发送", SendAsync);
        send.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
        inputArea.Children.Add(composer);
        Grid.SetColumn(send, 1);
        inputArea.Children.Add(send);
        At(panel, inputArea, 3);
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
            if (selectedTarget.Length > 0) { scrollPositions[selectedTarget] = messageScroll.VerticalOffset; drafts[selectedTarget] = composer.Text; }
            selectedTarget = target.Key;
            composer.Text = drafts.GetValueOrDefault(target.Key, "");
        }
        pane = "chat";
        RenderConversation();
        ApplyPane();
    }

    private readonly Dictionary<string, string> drafts = [];
    private bool AtLatest => messageScroll.ScrollableHeight - messageScroll.VerticalOffset < 70;

    private void ScrollToLatest()
    {
        messageScroll.UpdateLayout();
        messageScroll.ChangeView(null, messageScroll.ScrollableHeight, null, true);
        jumpLatest.Visibility = Visibility.Collapsed;
    }

    private async Task SendAsync()
    {
        var target = CurrentTarget;
        var text = composer.Text.Trim();
        if (target is null || target.Source || text.Length == 0 || sending) return;
        sending = true;
        RenderHeader(target);
        try
        {
            if (await RunWorkspaceActionAsync("/api/qq/agent-message", new { targetType = target.Kind, targetId = target.Id, text }))
            {
                if (selectedTarget == target.Key && composer.Text.Trim() == text) composer.Text = "";
                if (drafts.GetValueOrDefault(target.Key, "").Trim() == text) drafts.Remove(target.Key);
            }
        }
        finally
        {
            sending = false;
            RenderHeader(CurrentTarget);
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
        return await dialog.ShowAsync() == ContentDialogResult.Primary;
    }
}
