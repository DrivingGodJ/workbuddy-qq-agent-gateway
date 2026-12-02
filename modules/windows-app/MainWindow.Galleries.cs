using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Storage.Streams;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private ComboBox qzoneTarget = null!;
    private ToggleSwitch qzonePost = null!, qzoneEngage = null!;
    private TextBlock qzoneBanner = null!, qzoneSchedule = null!, qzoneStatus = null!, qzoneTitle = null!, qzoneCursor = null!;
    private StackPanel qzoneFeedItems = null!, qzoneEventItems = null!;
    private string qzoneFilter = "all";
    private bool qzoneDirty, qzoneLoading;

    private Grid BuildQzonePage()
    {
        var layout = new Grid { ColumnSpacing = 10, RowSpacing = 8, Margin = new Thickness(12, 10, 12, 12) };
        layout.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(365) });
        layout.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(0) });
        var settingsPage = Page("QQ 空间");
        settingsPage.Padding = new Thickness(14);
        qzoneBanner = Body("");
        qzoneTarget = Picker("自动任务绑定会话", [], "");
        qzonePost = SettingToggle("定时发布动态", false);
        qzoneEngage = SettingToggle("自动查看与互动", false);
        qzoneSchedule = Muted("");
        qzoneCursor = Muted("");
        qzoneStatus = Body("");
        foreach (var item in new UIElement[] { qzoneBanner, qzoneTarget, qzonePost, qzoneEngage, qzoneSchedule, qzoneCursor }) settingsPage.Children.Add(item);
        qzoneTarget.SelectionChanged += (_, _) => { if (!qzoneLoading) qzoneDirty = true; };
        foreach (var toggle in new[] { qzonePost, qzoneEngage }) toggle.Toggled += (_, _) => { if (!qzoneLoading) qzoneDirty = true; };
        settingsPage.Children.Add(ActionButton("保存动态设置", qzoneStatus, async () =>
        {
            var split = Selected(qzoneTarget).Split(':', 2);
            if (split.Length < 2 && (qzonePost.IsOn || qzoneEngage.IsOn)) return "请先选择绑定会话。";
            var ok = await RunWorkspaceActionAsync("/api/qq/qzone/settings", new
            {
                targetType = split.Length == 2 ? split[0] : null, targetId = split.Length == 2 ? split[1] : null,
                autoPostEnabled = qzonePost.IsOn, autoEngageEnabled = qzoneEngage.IsOn
            }, qzoneStatus);
            if (ok) { qzoneDirty = false; lastQzone = ""; RenderQzone(); }
            return ok ? "已保存。" : qzoneStatus.Text;
        }));
        settingsPage.Children.Add(qzoneStatus);
        settingsPage.Children.Add(Heading("任务记录"));
        qzoneEventItems = new StackPanel { Spacing = 8 };
        settingsPage.Children.Add(qzoneEventItems);
        var sidebarCard = Card(Scroll(settingsPage), 0);
        layout.Children.Add(sidebarCard);

        var feeds = Rows("auto", "auto", "*");
        feeds.Padding = new Thickness(14);
        feeds.RowSpacing = 8;
        qzoneTitle = Heading("今日动态与评论");
        qzoneTitle.FontSize = 20;
        At(feeds, qzoneTitle, 0);
        var controls = new StackPanel { Spacing = 5 };
        var state = Muted("");
        var filterButtons = new List<Button>();
        var toolbar = InlineActions();
        foreach (var (key, label) in new[] { ("all", "全部"), ("engaged", "老代互动"), ("posts", "老代发布") })
        {
            var button = Button(label, () =>
            {
                qzoneFilter = key;
                foreach (var item in filterButtons) item.Background = item.Tag?.ToString() == key ? WindowPalette.Selected.Brush : null;
                lastQzone = ""; RenderQzone();
                return Task.CompletedTask;
            });
            button.Tag = key;
            if (key == qzoneFilter) button.Background = WindowPalette.Selected.Brush;
            toolbar.Children.Add(button);
            filterButtons.Add(button);
        }
        toolbar.Children.Add(ActionButton("刷新今日动态", state, async () =>
        {
            var ok = await RunWorkspaceActionAsync("/api/qq/qzone/refresh-today", new { }, state);
            return ok ? "已刷新今日动态与评论。" : state.Text;
        }));
        controls.Children.Add(toolbar);
        controls.Children.Add(state);
        At(feeds, controls, 1);
        qzoneFeedItems = new StackPanel { Spacing = 10 };
        At(feeds, Scroll(qzoneFeedItems), 2);
        var feedCard = Card(feeds, 0);
        Grid.SetColumn(feedCard, 1);
        layout.Children.Add(feedCard);
        layout.SizeChanged += (_, e) =>
        {
            bool compact = e.NewSize.Width < 850;
            layout.ColumnDefinitions[0].Width = compact ? new GridLength(1, GridUnitType.Star) : new GridLength(365);
            layout.ColumnDefinitions[1].Width = compact ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
            layout.RowDefinitions[0].Height = compact ? new GridLength(240) : new GridLength(1, GridUnitType.Star);
            layout.RowDefinitions[1].Height = compact ? new GridLength(1, GridUnitType.Star) : new GridLength(0);
            Grid.SetRow(feedCard, compact ? 1 : 0);
            Grid.SetColumn(feedCard, compact ? 0 : 1);
        };
        qzoneDirty = false;
        return layout;
    }

    private void RenderQzone()
    {
        if (qzoneTarget is null) return;
        var qq = gatewayState.Get("qq");
        var config = qq.Get("qzone");
        var choices = Targets().Where(x => x.Kind == "group" || x.Kind == "private" && x.Id == qq.Text("ownerId")).ToArray();
        string bound = config.Text("targetType") + ":" + config.Text("targetId");
        var target = choices.FirstOrDefault(x => x.Key == bound);
        string signature = $"{config}/{qzoneFilter}/{AgentName}/{gatewayState.Get("agentDispatch")}/"
            + string.Join('|', choices.Select(i => i.Key + i.Name + i.Data.Text("replyEnabled")));
        if (lastQzone == signature) return;
        lastQzone = signature;
        if (!qzoneDirty)
        {
            qzoneLoading = true;
            SetChoices(qzoneTarget, new[] { new Choice("", "暂不绑定") }.Concat(choices.Select(x =>
                new Choice(x.Key, (x.Kind == "group" ? "群聊 · " : "私聊 · ") + x.Name))), bound);
            qzonePost.IsOn = config.On("autoPostEnabled");
            qzoneEngage.IsOn = config.On("autoEngageEnabled");
            qzoneLoading = false;
        }
        qzoneBanner.Text = !gatewayState.Get("agentDispatch").On("enabled", true) ? "Agent 总开关已关闭，手动发布与定时任务都暂停。"
            : target is null ? "可在任一 Agent 会话手动发动态。自动任务尚未绑定会话。"
            : target.Data.On("replyEnabled", true) ? "手动发布可在任一 Agent 会话进行。定时任务使用绑定会话。"
            : "绑定会话的定时任务暂停。";
        qzoneSchedule.Text = "早中晚时段（北京时间） · " + string.Join("、", config.Get("scheduleTimes").Items().Select(x => x.ToString()));
        qzoneCursor.Text = "上次读到的最新发布时间 · " + FormatTime(config.Text("lastSeenFeedTimeMs"));
        qzoneEventItems.Children.Clear();
        var events = config.Get("events").Items().Take(15).ToArray();
        foreach (var item in events) qzoneEventItems.Children.Add(Card(Body($"{FormatTime(item.Text("at"))}  {EventName(item.Text("kind"))}\n{FirstText(item.Text("message"), item.Text("status"))}"), 8));
        if (events.Length == 0) qzoneEventItems.Children.Add(Muted("尚无任务记录。"));
        var feeds = config.Get("todayFeeds").Items().ToArray();
        qzoneTitle.Text = $"今日动态与评论（{config.Text("todayDate", "今日")} · {feeds.Length} 条）";
        qzoneFeedItems.Children.Clear();
        var visible = feeds.Where(f => qzoneFilter == "all" || qzoneFilter == "posts" && f.On("isBotPost")
            || qzoneFilter == "engaged" && (f.On("botLiked") || f.On("isBotPost") || f.Get("comments").Items().Any(c => c.On("isBot")))).ToArray();
        if (visible.Length == 0) qzoneFeedItems.Children.Add(Card(Muted(feeds.Length == 0 ? "暂无今日动态。" : "没有匹配的动态。")));
        foreach (var item in visible)
        {
            var content = new StackPanel { Spacing = 6 };
            content.Children.Add(Heading(FirstText(item.Text("nickname"), item.Text("uin"), "好友") + " · " + FormatTime(item.Text("timeMs"))));
            var body = Body(FirstText(item.Text("content"), item.Text("text"), "（无文字）"));
            body.IsTextSelectionEnabled = true;
            content.Children.Add(body);
            var comments = item.Get("comments").Items().ToArray();
            var status = item.On("isBotPost") ? $"{AgentName}发布 · " : item.On("botLiked") ? $"{AgentName}已赞 · " : "";
            content.Children.Add(Muted($"{status}图片 {item.Count("imageCount")}  ·  点赞 {item.Count("likeCount")}  ·  评论 {comments.Length}"));
            foreach (var comment in comments)
                content.Children.Add(Card(Body($"{FirstText(comment.Text("nickname"), comment.Text("uin"), "好友")}  {comment.Text("timeText")}\n{comment.Text("content")}"), 8));
            qzoneFeedItems.Children.Add(Card(content));
        }
    }

    private static string EventName(string label) => label switch
    {
        "scheduled-post" => "定时发动态", "post" => "手动发动态", "feed-scan" => "好友动态检查", "like" => "点赞", "comment" => "评论", "error" => "错误", _ => label
    };

    private bool stickerBlacklist;
    private string editingStickerId = "", lastStickerContext = "";
    private readonly Dictionary<string, string> stickerNoteDrafts = [];
    private TextBox stickerSearch = null!;
    private FlowPanel stickerCards = null!;
    private TextBlock stickerStats = null!, stickerRecognition = null!, stickerCuration = null!, stickerFeedback = null!;
    private Button stickerLibrary = null!, stickerBlocked = null!;
    private FlowPanel stickerCleanup = null!;
    private readonly Dictionary<string, Task<byte[]>> stickerImages = [];
    private readonly Queue<string> stickerImageOrder = new();

    private Grid BuildStickerPage()
    {
        var page = Rows("auto", "*");
        page.Margin = new Thickness(12, 10, 12, 12);
        var header = new StackPanel { Spacing = 7, Padding = new Thickness(12, 4, 12, 8) };
        var heading = Heading("表情展示台");
        heading.FontSize = 22;
        header.Children.Add(heading);
        stickerSearch = Field("", "", "搜索表情备注或 ID");
        stickerSearch.Width = 255;
        stickerSearch.TextChanged += (_, _) => { if (stickerCards is not null) RenderStickers(); };
        stickerLibrary = Button("表情库", () => { stickerBlacklist = false; editingStickerId = ""; RenderStickers(); return Task.CompletedTask; });
        stickerBlocked = Button("黑名单", () => { stickerBlacklist = true; editingStickerId = ""; RenderStickers(); return Task.CompletedTask; });
        header.Children.Add(InlineActions(stickerLibrary, stickerBlocked, stickerSearch));
        stickerStats = Muted("");
        stickerRecognition = Body("");
        stickerCuration = Muted("");
        stickerFeedback = Body("");
        foreach (var label in new[] { stickerStats, stickerRecognition, stickerCuration, stickerFeedback }) header.Children.Add(label);
        stickerCleanup = InlineActions(
            Button("清理黑名单本地文件", () => CleanupStickersAsync(false)),
            Button("核对并清理 QQ 收藏", () => CleanupStickersAsync(true)));
        header.Children.Add(stickerCleanup);
        At(page, header, 0);
        stickerCards = new FlowPanel { Spacing = 12, Margin = new Thickness(8) };
        At(page, Scroll(stickerCards), 1);
        return page;
    }

    private void RenderStickers()
    {
        if (stickerCards is null) return;
        var stickers = gatewayState.Get("qq").Get("stickers");
        var items = stickers.Get("items").Items().ToArray();
        var candidates = stickers.Get("candidates").Items().ToArray();
        var blocked = stickers.Get("excludedItems").Items().ToArray();
        var query = stickerSearch.Text.Trim();
        var contextKey = $"{stickerBlacklist}/{query}/{editingStickerId}";
        var key = $"{contextKey}/{stickers}";
        if (key == lastStickers) return;
        lastStickers = key;
        stickerLibrary.Content = $"表情库 {items.Length + candidates.Length}";
        stickerBlocked.Content = $"黑名单 {blocked.Length}";
        stickerLibrary.Background = stickerBlacklist ? null : WindowPalette.Selected.Brush;
        stickerBlocked.Background = stickerBlacklist ? WindowPalette.Selected.Brush : null;
        stickerCleanup.Visibility = stickerBlacklist ? Visibility.Visible : Visibility.Collapsed;
        stickerStats.Text = $"已入库 {items.Length}  ·  识别中 {stickers.Count("awaitingAi")}  ·  待入库 {stickers.Count("awaitingCommit")}  ·  模型 {stickers.Get("labeling").Text("model", "—")}";
        stickerRecognition.Text = stickers.Count("awaitingAi") > 0 ? $"正在识别 {stickers.Count("awaitingAi")} 个新表情。"
            : stickers.Count("awaitingCommit") > 0 ? "识别已完成，等待当前回复结束后入库。" : "识别队列空闲";
        var curation = stickers.Get("curation");
        stickerCuration.Text = curation.Text("status") switch
        {
            "queued" => "表情筛选已排队，等待 Agent 总开关开启。",
            "waiting" => "表情筛选等待正在进行的任务结束。",
            "running" => $"正在筛选 {curation.Get("progress").Count("reviewed")}/{curation.Count("beforeCount")} 个表情。",
            "completed" => $"上次筛选保留 {curation.Count("retainedCount")} 个，移除 {curation.Count("removedCount")} 个。",
            "failed" => "筛选失败 · " + curation.Text("error"),
            _ => "每天北京时间 05:00 检查。超过 100 个时启动筛选。"
        };
        if (editingStickerId.Length > 0 && contextKey == lastStickerContext && stickerCards.Children.Count > 0) return;
        lastStickerContext = contextKey;
        stickerCards.Children.Clear();
        var visible = stickerBlacklist ? blocked.Select(x => (Item: x, Candidate: false))
            : candidates.Select(x => (Item: x, Candidate: true)).Concat(items.Select(x => (Item: x, Candidate: false)));
        foreach (var (item, pending) in visible.Where(x =>
            (x.Item.Text("usage") + " " + x.Item.Text("id")).Contains(query, StringComparison.OrdinalIgnoreCase)))
            stickerCards.Children.Add(StickerCard(item, pending, stickerBlacklist));
        if (stickerCards.Children.Count == 0)
            stickerCards.Children.Add(Card(Muted(query.Length > 0 ? "没有匹配的表情。" : stickerBlacklist ? "黑名单为空。" : "还没有收录表情。")));
    }

    private Border StickerCard(JsonNode item, bool candidate, bool blacklisted)
    {
        var stack = new StackPanel { Spacing = 6, Width = 232 };
        string id = item.Text("id");
        var preview = new Image { Height = 130, Stretch = Stretch.Uniform };
        stack.Children.Add(preview);
        var key = id + "/" + item.Text("lastSeenAt", item.Text("createdAt"));
        if (!blacklisted || item.On("hasPreview")) _ = LoadStickerPreviewAsync(preview, id, key);
        var label = blacklisted ? "黑名单" : candidate ? item.Text("status") switch
        {
            "labeling" => "识别中", "ready" => "待入库", "failed" => "识别失败", _ => "等待识别"
        } : "已入库";
        stack.Children.Add(Muted(label + $" · 收到 {item.Count("receiveCount")} 次" + (candidate || blacklisted ? "" : $" · 发送 {item.Count("sendCount")} 次")));
        stack.Children.Add(Body(FirstText(item.Text("usage"), item.Text("labelError"), candidate ? "等待识别…" : "暂无备注")));
        if (blacklisted)
        {
            var cleanup = item.Text("favoriteCleanupStatus") switch
            {
                "absent" => "QQ 收藏已核对", "pending" => "QQ 收藏待清理", "unknown" => "QQ 收藏删除未确认",
                "protected" => "QQ 收藏冲突保护", _ => "QQ 收藏尚未核对"
            };
            stack.Children.Add(Muted(cleanup));
            stack.Children.Add(InlineActions(
                Button(item.On("canRestore") ? "恢复到表情库" : "解除黑名单", () => StickerActionAsync(item,
                    "restore", "解除黑名单？", "可用的本地副本会恢复到表情库。")),
                Button("彻底删除并忘记", () => StickerActionAsync(item, "forget", "彻底删除并忘记？", "将清理网关记录、去重指纹和表情库副本。"))));
        }
        else if (!candidate && editingStickerId == id)
        {
            var note = Field("使用场景备注", stickerNoteDrafts.GetValueOrDefault(id, item.Text("usage")));
            note.MaxLength = 80;
            note.TextWrapping = TextWrapping.Wrap;
            note.TextChanged += (_, _) => stickerNoteDrafts[id] = note.Text;
            stack.Children.Add(note);
            stack.Children.Add(InlineActions(ActionButton("保存备注", stickerFeedback, async () =>
            {
                var ok = await RunWorkspaceActionAsync(StickerRoute(id, "update"), new { usage = note.Text.Trim() }, stickerFeedback);
                if (ok) { stickerNoteDrafts.Remove(id); editingStickerId = ""; RenderStickers(); }
                return ok ? "备注已保存。" : stickerFeedback.Text;
            }), Button("取消", () => { stickerNoteDrafts.Remove(id); editingStickerId = ""; RenderStickers(); return Task.CompletedTask; })));
        }
        else if (!candidate)
        {
            stack.Children.Add(InlineActions(
                Button("修改备注", () => { editingStickerId = id; stickerNoteDrafts[id] = item.Text("usage"); RenderStickers(); return Task.CompletedTask; }),
                Button("移入黑名单", () => StickerActionAsync(item, "blacklist", "移入黑名单？", "以后收到时不再自动收录，可在黑名单中恢复。")),
                Button("彻底删除并忘记", () => StickerActionAsync(item, "forget", "彻底删除并忘记？", "将清理网关记录、去重指纹和表情库副本。"))));
        }
        return Card(stack);
    }

    private async Task LoadStickerPreviewAsync(Image target, string id, string version)
    {
        try
        {
            if (!stickerImages.TryGetValue(version, out var operation))
            {
                while (stickerImages.Count >= 120 && stickerImageOrder.TryDequeue(out var oldest))
                    stickerImages.Remove(oldest);
                operation = runtime.StickerImageAsync(id);
                stickerImages[version] = operation;
                stickerImageOrder.Enqueue(version);
            }
            var bytes = await operation;
            using var stream = new InMemoryRandomAccessStream();
            using (var writer = new DataWriter(stream))
            {
                writer.WriteBytes(bytes);
                await writer.StoreAsync();
                writer.DetachStream();
            }
            stream.Seek(0);
            if (bytes.Length > 4 && bytes[0] == '<')
            {
                var svg = new SvgImageSource();
                await svg.SetSourceAsync(stream);
                target.Source = svg;
            }
            else
            {
                var image = new BitmapImage { AutoPlay = true };
                await image.SetSourceAsync(stream);
                target.Source = image;
            }
        }
        catch { stickerImages.Remove(version); }
    }

    private static string StickerRoute(string id, string action) => "/api/qq/stickers/" + Uri.EscapeDataString(id) + "/" + action;

    private async Task StickerActionAsync(JsonNode item, string action, string title, string detail)
    {
        if (!await ConfirmAsync(title, FirstText(item.Text("usage"), item.Text("id")) + "\n\n" + detail)) return;
        await RunWorkspaceActionAsync(StickerRoute(item.Text("id"), action), new { }, stickerFeedback,
            action == "forget" ? "已删除表情并忘记指纹。" : action == "restore" ? "已解除黑名单。" : "已移入黑名单。");
    }

    private async Task CleanupStickersAsync(bool favorites)
    {
        if (!await ConfirmAsync(favorites ? "清理黑名单中的 QQ 收藏？" : "清理黑名单本地文件？",
            "保留黑名单和备注。此操作会清理已阻止表情的副本。", "开始清理")) return;
        await RunWorkspaceActionAsync("/api/qq/stickers/blacklist/" + (favorites ? "clean-qq-favorites" : "clean-files"),
            new { }, stickerFeedback, "清理完成。");
    }
}
