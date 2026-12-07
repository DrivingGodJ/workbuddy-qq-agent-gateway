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

    private string stickerView = "library";
    private string editingStickerId = "", lastStickerContext = "";
    private readonly Dictionary<string, string> stickerNoteDrafts = [];
    private TextBox stickerSearch = null!;
    private FlowPanel stickerCards = null!;
    private TextBlock stickerStats = null!, stickerRecognition = null!, stickerCuration = null!, stickerMirrorSummary = null!, stickerMirrorMeta = null!, stickerFeedback = null!;
    private Button stickerLibrary = null!, stickerTrash = null!, stickerBlocked = null!;
    private Button stickerReconcileBtn = null!, stickerRetryFailedBtn = null!;
    private Border stickerMirrorBar = null!;
    private FlowPanel stickerTrashTools = null!, stickerCleanup = null!;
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
        stickerLibrary = Button("表情库", () => SwitchStickerView("library"));
        stickerTrash = Button("回收站 (7天)", () => SwitchStickerView("trash"));
        stickerBlocked = Button("黑名单", () => SwitchStickerView("blacklist"));
        header.Children.Add(InlineActions(stickerLibrary, stickerTrash, stickerBlocked, stickerSearch));
        stickerStats = Muted("");
        stickerRecognition = Body("");
        stickerCuration = Muted("");
        header.Children.Add(stickerStats);
        header.Children.Add(stickerRecognition);
        header.Children.Add(stickerCuration);

        stickerMirrorSummary = Body("");
        stickerMirrorMeta = Muted("");
        stickerReconcileBtn = Button("立即全量对账", ReconcileStickerFavoritesAsync);
        stickerRetryFailedBtn = Button("重试失败项", RetryFailedStickerFavoritesAsync);
        var mirrorContent = new StackPanel { Spacing = 5 };
        mirrorContent.Children.Add(stickerMirrorSummary);
        mirrorContent.Children.Add(stickerMirrorMeta);
        mirrorContent.Children.Add(InlineActions(stickerReconcileBtn, stickerRetryFailedBtn));
        stickerMirrorBar = Card(mirrorContent, 10);
        header.Children.Add(stickerMirrorBar);

        stickerTrashTools = InlineActions(
            Button("清空回收站", EmptyStickerTrashAsync),
            Muted("移入回收站的表情保留 7 天，到期自动彻底清理；7 天内可随时还原回表情库并补回 QQ 收藏。"));
        header.Children.Add(stickerTrashTools);

        stickerCleanup = InlineActions(
            Button("清理过期缓存(30天+)", () => CleanupStickersAsync(cleanFavorites: false, forceAll: false)),
            Button("清理全部本地文件", () => CleanupStickersAsync(cleanFavorites: false, forceAll: true)),
            Button("核对并清理 QQ 收藏", () => CleanupStickersAsync(cleanFavorites: true, forceAll: false)));
        header.Children.Add(stickerCleanup);

        stickerFeedback = Body("");
        header.Children.Add(stickerFeedback);
        At(page, header, 0);
        stickerCards = new FlowPanel { Spacing = 12, Margin = new Thickness(8) };
        At(page, Scroll(stickerCards), 1);
        return page;
    }

    private Task SwitchStickerView(string view)
    {
        stickerView = view;
        editingStickerId = "";
        RenderStickers();
        return Task.CompletedTask;
    }

    private void RenderStickers()
    {
        if (stickerCards is null) return;
        var stickers = gatewayState.Get("qq").Get("stickers");
        var items = stickers.Get("items").Items().ToArray();
        var candidates = stickers.Get("candidates").Items().ToArray();
        var trashItems = stickers.Get("trash").Items().ToArray();
        if (trashItems.Length == 0) trashItems = stickers.Get("trashItems").Items().ToArray();
        var blocked = stickers.Get("excludedItems").Items().ToArray();
        var mirror = stickers.Get("favoriteSync");
        if (mirror is null) mirror = stickers.Get("mirror");

        var query = stickerSearch.Text.Trim();
        var contextKey = $"{stickerView}/{query}/{editingStickerId}";
        var key = $"{contextKey}/{stickers}";
        if (key == lastStickers) return;
        lastStickers = key;

        int trashCount = Math.Max(stickers.Count("trashCount"), trashItems.Length);
        int blockedCount = Math.Max(stickers.Count("excludedCount"), blocked.Length);
        stickerLibrary.Content = $"表情库 {items.Length + candidates.Length}";
        stickerTrash.Content = $"回收站 (7天) {trashCount}";
        stickerBlocked.Content = $"黑名单 {blockedCount}";
        stickerLibrary.Background = stickerView == "library" ? WindowPalette.Selected.Brush : null;
        stickerTrash.Background = stickerView == "trash" ? WindowPalette.Selected.Brush : null;
        stickerBlocked.Background = stickerView == "blacklist" ? WindowPalette.Selected.Brush : null;
        stickerTrashTools.Visibility = stickerView == "trash" ? Visibility.Visible : Visibility.Collapsed;
        stickerCleanup.Visibility = stickerView == "blacklist" ? Visibility.Visible : Visibility.Collapsed;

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

        RenderStickerMirrorBar(stickers, mirror, items);

        if (editingStickerId.Length > 0 && contextKey == lastStickerContext && stickerCards.Children.Count > 0) return;
        lastStickerContext = contextKey;
        stickerCards.Children.Clear();

        if (stickerView == "trash")
        {
            var visibleTrash = trashItems.Where(x =>
                (x.Text("usage") + " " + x.Text("id")).Contains(query, StringComparison.OrdinalIgnoreCase)).ToArray();
            foreach (var item in visibleTrash)
                stickerCards.Children.Add(TrashStickerCard(item));
            if (visibleTrash.Length == 0)
                stickerCards.Children.Add(Card(Muted(query.Length > 0 ? "没有匹配的回收站表情。" : "回收站为空（删除的表情会保留 7 天，可在此还原）。")));
            return;
        }

        if (stickerView == "blacklist")
        {
            var visibleBlocked = blocked.Where(x =>
                (x.Text("usage") + " " + x.Text("id")).Contains(query, StringComparison.OrdinalIgnoreCase)).ToArray();
            foreach (var item in visibleBlocked)
                stickerCards.Children.Add(StickerCard(item, candidate: false, blacklisted: true));
            if (visibleBlocked.Length == 0)
                stickerCards.Children.Add(Card(Muted(query.Length > 0 ? "没有匹配的黑名单表情。" : "黑名单为空。")));
            return;
        }

        var visibleLibrary = candidates.Select(x => (Item: x, Candidate: true))
            .Concat(items.Select(x => (Item: x, Candidate: false)))
            .Where(x => (x.Item.Text("usage") + " " + x.Item.Text("id")).Contains(query, StringComparison.OrdinalIgnoreCase));
        foreach (var (item, pending) in visibleLibrary)
            stickerCards.Children.Add(StickerCard(item, pending, blacklisted: false));
        if (stickerCards.Children.Count == 0)
            stickerCards.Children.Add(Card(Muted(query.Length > 0 ? "没有匹配的表情。" : "还没有收录表情。")));
    }

    private void RenderStickerMirrorBar(JsonNode? stickers, JsonNode? mirror, JsonNode[] items)
    {
        int synced = mirror is not null ? Math.Max(mirror.Count("synced"), mirror.Count("added"))
            : items.Count(x => x.Text("favoriteStatus") is "added" or "synced");
        int pending = mirror is not null ? mirror.Count("pending") + mirror.Count("syncing")
            : items.Count(x => x.Text("favoriteStatus") is "pending" or "syncing");
        int retryWait = mirror is not null ? mirror.Count("retryWait")
            : items.Count(x => x.Text("favoriteStatus") == "retry_wait");
        int failed = mirror is not null ? mirror.Count("failed")
            : items.Count(x => x.Text("favoriteStatus") == "failed");
        int skipped = mirror is not null ? mirror.Count("skippedUnsupported")
            : items.Count(x => x.Text("favoriteStatus") == "skipped_unsupported");
        int marketNative = mirror is not null ? mirror.Count("marketNative")
            : items.Count(x => x.Text("favoriteStatus") == "market_native");

        bool reconciling = mirror.On("reconciling");
        bool oneBotOnline = mirror?.Get("oneBotOnline") is not null ? mirror.On("oneBotOnline") : true;
        bool circuitBroken = mirror.On("circuitBroken");
        string onlineText = oneBotOnline ? "OneBot 在线" : "OneBot 离线（等待重连）";
        string syncPhase = reconciling ? " · 正在全量对账…" : "";
        string marketPart = marketNative > 0 ? $"  ·  原生市场 {marketNative}" : "";
        stickerMirrorSummary.Text = $"QQ 收藏镜像：{onlineText}{syncPhase}  ·  已同步 {synced}  ·  待同步 {pending}  ·  等待重试 {retryWait}  ·  失败 {failed}  ·  已跳过 {skipped}{marketPart}";

        var metaParts = new List<string>();
        string lastAt = mirror.Text("lastReconcileAt");
        if (lastAt.Length > 0)
        {
            var s = mirror.Get("lastReconcileSummary");
            string summaryText = s is not null
                ? $"（认领 {s.Count("claimed")} · 误删补回 {s.Count("healed")} · 清理未登记 {s.Count("prunedUnregistered")} · 清理黑名单 {s.Count("prunedExcluded")}）"
                : "";
            metaParts.Add($"上次对账 {FormatTime(lastAt)}{summaryText}");
        }
        else
        {
            metaParts.Add("尚未执行对账（每 30 分钟及重连后自动对账）");
        }
        string nextRetry = mirror.Text("nextScheduledRetryAt");
        if (nextRetry.Length > 0) metaParts.Add($"下次自动重试 {FormatTime(nextRetry)}");
        if (circuitBroken)
        {
            string reason = FirstText(mirror.Text("circuitBreakerReason"), mirror.Text("lastError"), "触发防误清空保护熔断");
            metaParts.Add($"⚠ 熔断保护：{reason}");
            stickerMirrorBar.Background = ConversationPalette.RedBannerBg.Brush;
            stickerMirrorBar.BorderBrush = ConversationPalette.RedBorder.Brush;
        }
        else
        {
            string lastErr = mirror.Text("lastError");
            if (lastErr.Length > 0) metaParts.Add($"最近同步提示：{lastErr}");
            stickerMirrorBar.Background = WindowPalette.Surface.Brush;
            stickerMirrorBar.BorderBrush = WindowPalette.SurfaceStroke.Brush;
        }
        stickerMirrorMeta.Text = string.Join("  ·  ", metaParts);
        stickerReconcileBtn.IsEnabled = !reconciling;
        stickerRetryFailedBtn.IsEnabled = failed + retryWait + skipped > 0;
        stickerRetryFailedBtn.Content = failed + retryWait > 0
            ? $"重试失败项 ({failed + retryWait})"
            : skipped > 0 ? $"重试跳过项 ({skipped})" : "重试失败项";
    }

    private static (string Label, SolidColorBrush Fg, SolidColorBrush Bg) FavoriteBadgeInfo(JsonNode item)
    {
        string status = item.Text("favoriteStatus", "pending");
        int retryCount = item.Count("favoriteRetryCount");
        return status switch
        {
            "added" or "synced" => ("QQ已同步", ConversationPalette.GreenText.Brush, ConversationPalette.GreenPillBg.Brush),
            "pending" => ("待上传", ConversationPalette.BlueText.Brush, ConversationPalette.BluePillBg.Brush),
            "syncing" => ("同步中", ConversationPalette.BlueText.Brush, ConversationPalette.BluePillBg.Brush),
            "retry_wait" => (retryCount > 0 ? $"等待重试({retryCount})" : "等待重试", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush),
            "failed" => ("同步失败", ConversationPalette.RedText.Brush, ConversationPalette.RedPillBg.Brush),
            "skipped_unsupported" => ("已跳过", WindowPalette.Muted.Brush, ConversationPalette.NeutralPillBg.Brush),
            "market_native" => ("原生市场", ConversationPalette.PurpleText.Brush, ConversationPalette.PurplePillBg.Brush),
            _ => ("待同步", ConversationPalette.BlueText.Brush, ConversationPalette.BluePillBg.Brush)
        };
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
            "labeling" => "识别中", "ready_to_commit" or "ready" => "待入库", "label_failed" or "failed" => "识别失败", _ => "等待识别"
        } : "已入库";

        if (!candidate && !blacklisted)
        {
            var (favLabel, favFg, favBg) = FavoriteBadgeInfo(item);
            var badges = InlineActions(
                StatusPill(label, ConversationPalette.GreenText.Brush, ConversationPalette.GreenPillBg.Brush),
                StatusPill(favLabel, favFg, favBg));
            if (item.On("favoriteDescDirty"))
                badges.Children.Add(StatusPill("备注待同步", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush));
            stack.Children.Add(badges);
        }

        string sizeText = long.TryParse(item.Text("size"), out var bytes) && bytes > 0 ? $" · {Bytes(bytes)}" : "";
        stack.Children.Add(Muted(label + $" · 收到 {item.Count("receiveCount")} 次" + (candidate || blacklisted ? "" : $" · 发送 {item.Count("sendCount")} 次") + sizeText));
        stack.Children.Add(Body(FirstText(item.Text("usage"), item.Text("labelError"), candidate ? "等待识别…" : "暂无备注")));

        if (blacklisted)
        {
            var cleanup = item.Text("favoriteCleanupStatus") switch
            {
                "deleted" => "QQ 收藏已清理", "absent" => "QQ 收藏已核对", "pending" => "QQ 收藏待清理",
                "unknown" => "QQ 收藏删除未确认", "protected" => "QQ 收藏冲突保护", _ => "QQ 收藏尚未核对"
            };
            string autoCleanAt = item.Text("autoCleanPreviewAt");
            string cleanHint = item.On("hasPreview") && autoCleanAt.Length > 0 ? $" · 缓存保留至 {FormatTime(autoCleanAt)}" : "";
            stack.Children.Add(Muted(cleanup + cleanHint));
            stack.Children.Add(InlineActions(
                Button(item.On("canRestore") ? "恢复到表情库" : "解除黑名单", () => StickerActionAsync(item,
                    "restore", "解除黑名单？", "可用的本地副本会恢复到表情库并重新同步 QQ 收藏。")),
                Button("彻底删除并忘记", () => StickerActionAsync(item, "forget", "彻底删除并忘记？", "将清理网关记录、去重指纹和表情库副本。"))));
        }
        else if (!candidate)
        {
            string favStatus = item.Text("favoriteStatus");
            string favError = item.Text("favoriteError");
            if (favError.Length > 0)
            {
                var errText = Muted($"同步提示：{favError}");
                if (favStatus == "failed") errText.Foreground = ConversationPalette.RedText.Brush;
                else if (favStatus == "retry_wait") errText.Foreground = ConversationPalette.OrangeText.Brush;
                stack.Children.Add(errText);
            }
            string nextRetry = item.Text("favoriteNextRetryAt");
            if (favStatus == "retry_wait" && nextRetry.Length > 0)
                stack.Children.Add(Muted($"下次重试：{FormatTime(nextRetry)}"));
            int healCount = item.Count("favoriteAutoHealCount");
            if (healCount > 0)
                stack.Children.Add(Muted($"已自动补回 QQ 收藏 {healCount} 次"));

            if (editingStickerId == id)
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
            else
            {
                var actions = InlineActions(
                    Button("修改备注", () => { editingStickerId = id; stickerNoteDrafts[id] = item.Text("usage"); RenderStickers(); return Task.CompletedTask; }),
                    Button("移入回收站", () => StickerActionAsync(item, "delete", "移入 7 天回收站？", "将从表情库移出并在对账时清理 QQ 收藏；7 天内可在回收站一键还原。")),
                    Button("移入黑名单", () => StickerActionAsync(item, "blacklist", "移入黑名单？", "以后收到时不再自动收录，并清理 QQ 收藏；可在黑名单中恢复。")));
                if (favStatus is "failed" or "retry_wait" or "skipped_unsupported" || item.On("favoriteDescDirty"))
                {
                    actions.Children.Insert(0, Button("重试同步", () => RetrySingleStickerFavoriteAsync(id)));
                }
                stack.Children.Add(actions);
            }
        }
        return Card(stack);
    }

    private Border TrashStickerCard(JsonNode item)
    {
        var stack = new StackPanel { Spacing = 6, Width = 232 };
        string id = item.Text("id");
        var preview = new Image { Height = 130, Stretch = Stretch.Uniform };
        stack.Children.Add(preview);
        var key = id + "/trash/" + item.Text("trashedAt");
        if (item.On("hasPreview", true)) _ = LoadStickerPreviewAsync(preview, id, key);

        int remainingDays = item.Count("remainingDays");
        string remainLabel = remainingDays > 0 ? $"剩余 {remainingDays} 天" : "即将到期清理";
        stack.Children.Add(InlineActions(
            StatusPill("回收站", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush),
            StatusPill(remainLabel, WindowPalette.Muted.Brush, ConversationPalette.NeutralPillBg.Brush)));
        stack.Children.Add(Body(FirstText(item.Text("usage"), item.Text("id"), "暂无备注")));

        string purgeAt = item.Text("purgeAt");
        var detailParts = new List<string>();
        if (purgeAt.Length > 0) detailParts.Add($"到期 {FormatTime(purgeAt)}");
        string cleanup = item.Text("favoriteCleanupStatus") switch
        {
            "deleted" => "QQ 收藏已清理", "absent" => "QQ 收藏已核对", "pending" => "QQ 收藏待清理",
            "protected" => "QQ 收藏冲突保护", _ => ""
        };
        if (cleanup.Length > 0) detailParts.Add(cleanup);
        if (long.TryParse(item.Text("size"), out var bytes) && bytes > 0) detailParts.Add(Bytes(bytes));
        if (detailParts.Count > 0) stack.Children.Add(Muted(string.Join(" · ", detailParts)));

        stack.Children.Add(InlineActions(
            Button("还原", () => RestoreTrashedStickerAsync(item)),
            Button("彻底删除", () => PurgeTrashedStickerAsync(item)),
            Button("移入黑名单", () => StickerActionAsync(item, "blacklist", "移入黑名单？", "将从回收站转入黑名单，以后收到不再自动收录。"))));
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
        var doneText = action switch
        {
            "forget" => "已彻底删除并忘记指纹。",
            "restore" => "已解除黑名单。",
            "delete" => "已移入 7 天回收站。",
            _ => "已移入黑名单。"
        };
        await RunWorkspaceActionAsync(StickerRoute(item.Text("id"), action), new { }, stickerFeedback, doneText);
    }

    private async Task ReconcileStickerFavoritesAsync()
    {
        await RunWorkspaceActionAsync("/api/qq/stickers/favorite/reconcile", new { }, stickerFeedback, "全量镜像对账已触发。");
    }

    private async Task RetryFailedStickerFavoritesAsync()
    {
        var stickers = gatewayState.Get("qq").Get("stickers");
        var mirror = stickers.Get("favoriteSync") ?? stickers.Get("mirror");
        int failedAndRetry = mirror is not null ? mirror.Count("failed") + mirror.Count("retryWait")
            : stickers.Get("items").Items().Count(x => x.Text("favoriteStatus") is "failed" or "retry_wait");
        bool includeSkipped = false;
        if (failedAndRetry == 0)
        {
            if (!await ConfirmAsync("重试已跳过的表情？", "当前没有失败/等待重试项；是否重新尝试上传此前因超限或格式被跳过的表情？", "开始重试")) return;
            includeSkipped = true;
        }
        await RunWorkspaceActionAsync("/api/qq/stickers/favorite/retry-failed", new { includeSkipped }, stickerFeedback, "已加入收藏重传队列。");
    }

    private async Task RetrySingleStickerFavoriteAsync(string id)
    {
        await RunWorkspaceActionAsync(StickerRoute(id, "retry-favorite"), new { }, stickerFeedback, "已触发单张表情重试同步。");
    }

    private async Task RestoreTrashedStickerAsync(JsonNode item)
    {
        string id = item.Text("id");
        await RunWorkspaceActionAsync("/api/qq/stickers/trash/" + Uri.EscapeDataString(id) + "/restore", new { }, stickerFeedback, "已还原回表情库并重新同步 QQ 收藏。");
    }

    private async Task PurgeTrashedStickerAsync(JsonNode item)
    {
        if (!await ConfirmAsync("彻底删除该表情？", FirstText(item.Text("usage"), item.Text("id")) + "\n\n将立即删除本地副本与指纹记录，不可还原。", "彻底删除")) return;
        string id = item.Text("id");
        await RunWorkspaceActionAsync("/api/qq/stickers/trash/" + Uri.EscapeDataString(id) + "/purge", new { }, stickerFeedback, "已从回收站彻底删除。");
    }

    private async Task EmptyStickerTrashAsync()
    {
        if (!await ConfirmAsync("清空回收站？", "将立即彻底销毁回收站内全部表情的本地副本与记录，不可还原。", "清空回收站")) return;
        await RunWorkspaceActionAsync("/api/qq/stickers/trash/empty", new { }, stickerFeedback, "已清空回收站。");
    }

    private async Task CleanupStickersAsync(bool cleanFavorites, bool forceAll)
    {
        string title = cleanFavorites ? "核对并清理黑名单中的 QQ 收藏？"
            : forceAll ? "清理全部黑名单本地文件？" : "清理超过 30 天的黑名单缓存文件？";
        string detail = cleanFavorites
            ? "触发镜像对账，清理 QQ 收藏夹中不在表情库的残留项。"
            : forceAll ? "保留黑名单和备注，立即删除全部黑名单本地预览副本。"
            : "保留黑名单和备注，仅清理已确认不在 QQ 收藏且超过 30 天的本地预览副本。";
        if (!await ConfirmAsync(title, detail, "开始清理")) return;
        if (cleanFavorites)
            await RunWorkspaceActionAsync("/api/qq/stickers/blacklist/clean-qq-favorites", new { }, stickerFeedback, "QQ 收藏核对与清理完成。");
        else
            await RunWorkspaceActionAsync("/api/qq/stickers/blacklist/clean-files", new { forceAll }, stickerFeedback, "本地缓存清理完成。");
    }
}
