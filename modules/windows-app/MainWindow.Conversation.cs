using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private string lastHeader = "", retryTarget = "";
    private readonly HashSet<string> retrySubscriptions = [];
    private readonly HashSet<string> savingReplies = [];
    private static JsonNode[] FailedSubscriptions(Target target) => target.Data.Get("subscriptions").Items()
        .Where(x => x.On("enabled", true) && x.Get("state").Text("lastError").Length > 0).ToArray();

    private static string TargetError(Target target) => FirstText(target.Data.Text("lastError"),
        target.Data.Get("activeReply").Text("error"), target.Data.Get("failedDelivery").Text("error"));

    private static string FirstText(params string[] parts) => parts.FirstOrDefault(x => !string.IsNullOrWhiteSpace(x)) ?? "";

    private string TargetStatus(Target target)
    {
        var data = target.Data;
        var active = data.Get("activeReply");
        if (target.Source) return data.Count("failedSubscriberCount") > 0 ? "需重试" :
            data.Count("pendingSubscriberCount") > 0 ? data.Count("pendingSubscriberCount") + " 待完成" : "只读";
        if (!data.On("replyEnabled", true)) return "不回复";
        if (data.Get("qzoneActivity") is not null) return "动态处理中";
        if (data.Get("speakerGreetingActivity").Text("stage") is "queued" or "generating" or "speaking") return "播报中";
        if (active.On("uploading")) return "传文件";
        if (active.On("waiting")) return "接话运行中";
        if (target.Busy) return "生成中";
        if (TargetError(target).Length > 0 || data.Get("failedDelivery") is not null || FailedSubscriptions(target).Length > 0) return "异常";
        var lockStatus = data.Get("threadLock").Text("status");
        if (lockStatus == "external_writer") return "被占用";
        if (lockStatus == "error") return "未锁定";
        if (data.Get("pendingTrigger").Text("reason") == "mention") return "待处理";
        return data.Count("pendingCount") > 0 ? data.Count("pendingCount").ToString() : "空闲";
    }

    private string TargetDetail(Target target)
    {
        var data = target.Data;
        if (target.Source)
        {
            var pending = data.Count("pendingSubscriberCount");
            return pending > 0 ? $"{pending} / {data.Count("subscriptionCount")} 个订阅会话尚未完成；全部送达后才清理来源消息"
                : $"{data.Count("subscriptionCount")} 个会话订阅 · 当前没有待发送通知";
        }
        if (!data.On("replyEnabled", true)) return "本会话不回复 · 消息继续记录，重新开启后继续处理";
        if (!gatewayState.Get("agentDispatch").On("enabled", true) && !target.Busy) return "总开关已暂停 · 消息继续记录";
        return TargetStatus(target) switch
        {
            "传文件" => "QQ 正在上传文件…",
            "生成中" => data.Get("activeReply").Text("trigger") == "subscription_auto" ? "WorkBuddy 正在整理自动通知…" : "WorkBuddy 正在回复…",
            "接话运行中" => "新消息立即续接 · 连续两分钟无人发消息后结束",
            "异常" when FailedSubscriptions(target).Length > 0 => $"有 {FailedSubscriptions(target).Length} 个通知订阅处理失败",
            "异常" => "本次回复失败 · 消息仍保留",
            "空闲" => "消息已处理完毕",
            "待处理" => "待处理 · " + data.Count("pendingCount") + " 条消息",
            "被占用" => "会话被其他写入端占用，网关会自动重试",
            "未锁定" => "会话暂未锁定，网关会自动重试",
            _ when data.Count("pendingCount") > 0 && !target.Busy => $"{data.Count("pendingCount")} 条消息等待处理",
            var status => status
        };
    }

    private void RenderConversation()
    {
        if (!workspaceReady || messages is null) return;
        var targets = Targets().ToArray();
        if (!targets.Any(x => x.Key == selectedTarget))
            selectedTarget = (targets.FirstOrDefault(x => !x.Source) ?? targets.FirstOrDefault())?.Key ?? "";
        var target = targets.FirstOrDefault(x => x.Key == selectedTarget);
        RenderNavigation(targets);
        RenderHeader(target);
        RenderTimeline(target);
        RenderInspector(target);
    }

    private void RenderNavigation(Target[] targets)
    {
        if (search is null || navigation is null) return;
        var query = search.Text.Trim();
        var shown = targets.Where(x => (x.Name + " " + x.Id).Contains(query, StringComparison.OrdinalIgnoreCase)).ToArray();
        var signature = string.Join('|', shown.Select(x => $"{x.Key}/{x.Name}/{TargetStatus(x)}/{x.Linked}/{x.Busy}"))
            + "|" + selectedTarget + "|" + query;
        var workers = targets.Count(x => !x.Source && x.Busy);
        services.Text = $"Hub                    {(runtime.Running ? "运行中" : "离线")}\nQQ / OneBot      {(qqOnline ? "已连接" : "离线")}\nWorkBuddy       {(workers > 0 ? $"{workers} 个会话处理中" : "空闲")}";
        if (signature == lastNavigation) return;
        lastNavigation = signature;
        navigation.Children.Clear();
        foreach (var (kind, name) in new[] { ("group", "Agent 群聊"), ("private", "Agent 私聊"), ("source", "只读通知源") })
        {
            var list = shown.Where(x => x.Kind == kind).ToArray();
            var heading = InlineActions(Muted($"{name} · {list.Length}"));
            if (kind != "source") heading.Children.Add(Button("添加", () => OpenAddTargetAsync(kind)));
            navigation.Children.Add(heading);
            if (list.Length == 0) navigation.Children.Add(Muted(query.Length > 0 ? "没有匹配会话" :
                kind == "source" ? "添加订阅后会显示通知源" : "尚未配置 " + name));
            foreach (var target in list)
            {
                var title = new TextBlock { Text = target.Name, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis };
                var copy = new StackPanel { Spacing = 2 };
                copy.Children.Add(title);
                copy.Children.Add(Muted($"{(target.Source ? "来源群" : "QQ")} {target.Id} · {TargetStatus(target)}"));
                var button = Button("", () => { SelectTarget(target); return Task.CompletedTask; });
                button.Content = copy;
                button.HorizontalAlignment = HorizontalAlignment.Stretch;
                button.HorizontalContentAlignment = HorizontalAlignment.Stretch;
                if (target.Key == selectedTarget)
                {
                    button.Background = WindowPalette.Selected.Brush;
                    button.BorderBrush = WindowPalette.SelectedStroke.Brush;
                }
                if (TargetStatus(target) == "异常") title.Foreground = WindowPalette.Danger.Brush;
                if (target.Source)
                {
                    navigation.Children.Add(button);
                    continue;
                }
                var row = new Grid { ColumnSpacing = 5 };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                var remove = TargetButton("删除会话", () => DeleteTargetAsync(target), !target.Busy && !target.Linked);
                remove.Content = new FontIcon { Glyph = "\uE74D", FontSize = 15 };
                remove.MinWidth = 36;
                remove.VerticalAlignment = VerticalAlignment.Center;
                AutomationProperties.SetName(remove, "删除会话 " + target.Name);
                ToolTipService.SetToolTip(remove, target.Linked ? "先解除共享上下文关联" :
                    target.Busy ? "请等待本轮结束" : "删除会话");
                Grid.SetColumn(remove, 1);
                row.Children.Add(button);
                row.Children.Add(remove);
                navigation.Children.Add(row);
            }
        }
    }

    private bool qqOnline;

    private void RenderHeader(Target? target)
    {
        centerTitle.Text = target?.Name ?? "选择一个会话";
        centerSubtitle.Text = target is null ? "QQ AGENT" : (target.Kind switch
        {
            "group" => "AGENT 群", "private" => "AGENT 私聊", _ => "只读通知源"
        }) + " · " + target.Id;
        activity.Text = target is null ? "从左侧选择群聊、私聊或只读通知源。" : TargetDetail(target);
        bool active = target is { Source: false };
        composer.Visibility = send.Visibility = active ? Visibility.Visible : Visibility.Collapsed;
        composer.IsEnabled = send.IsEnabled = active && target!.Data.On("replyEnabled", true) && !sending;
        var header = $"{target?.Key}/{target?.Busy}/{target?.Linked}/{target?.Data.On("replyEnabled", true)}";
        if (header != lastHeader)
        {
            lastHeader = header;
            headerActions.Children.Clear();
            if (active)
            {
                var replies = target!.Data.On("replyEnabled", true);
                var reply = new ToggleSwitch { IsOn = replies, OnContent = "", OffContent = "", MinWidth = 0,
                    IsEnabled = !savingReplies.Contains(target.Key) };
                AutomationProperties.SetName(reply, "允许回复");
                reply.Toggled += async (_, _) =>
                {
                    if (!reply.IsEnabled || !savingReplies.Add(target.Key)) return;
                    reply.IsEnabled = false;
                    try
                    {
                        if (!await RunWorkspaceActionAsync(target.Route + "/reply-enabled", new { enabled = reply.IsOn }))
                            reply.IsOn = replies;
                    }
                    finally
                    {
                        savingReplies.Remove(target.Key);
                        lastHeader = "";
                        QueueRender();
                    }
                };
                var replyLabel = Body("允许回复");
                replyLabel.VerticalAlignment = VerticalAlignment.Center;
                var replySetting = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                replySetting.Children.Add(replyLabel);
                replySetting.Children.Add(reply);
                headerActions.Children.Add(replySetting);
                headerActions.Children.Add(TargetButton("立即终止", async () => await RunWorkspaceActionAsync("/api/qq/agent/cancel",
                    new { targetType = target.Kind, targetId = target.Id }), target.Busy));
            }
        }
        var failed = active ? FailedSubscriptions(target!) : [];
        var error = active ? TargetError(target!) : "";
        bool failedDelivery = active && target!.Data.Get("failedDelivery") is not null;
        conversationError.IsOpen = active && !target!.Busy && (error.Length > 0 || failedDelivery || failed.Length > 0);
        if (conversationError.IsOpen)
        {
            var from = failed.FirstOrDefault();
            conversationError.Title = failed.Length > 0 ? "通知订阅处理失败" : failedDelivery ? "回复投递失败" : "本次回复失败";
            conversationError.Message = FirstText(error, from.Get("state").Text("lastError"), "处理中断，待处理消息仍保留。");
            bool retrying = retryTarget == target!.Key;
            var retry = TargetButton(retrying ? "正在重试…" : "立即重试", () => RetryTargetAsync(target), !retrying);
            retry.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
            conversationError.ActionButton = retry;
        }
    }

    private bool sending;
    private TextBlock? streamedBody;
    private void RenderTimeline(Target? target)
    {
        var data = target?.Data;
        var active = data.Get("activeReply");
        var failed = target is { Source: false } ? FailedSubscriptions(target) : [];
        var signature = string.Join("|", target?.Key, AgentName, data.Get("lastCompletedReply"),
            data.Get("messageTimeline") ?? data.Get("pendingMessages"), data.Get("processing"), data.Get("visibleMessages"),
            data.Get("subscriberProgress"), data.Get("qzoneActivity"), data.Get("speakerGreetingActivity"),
            active.Text("status"), active.On("running"), active.On("waiting"), active.On("uploading"),
            TargetErrorFor(target), data.Get("failedDelivery"), string.Join('|', failed.Select(x => x.ToJsonString())));
        if (lastTimeline == signature)
        {
            if (streamedBody is not null)
            {
                string text = active.Text("text", "正在思考……");
                if (text != streamedBody.Text)
                {
                    bool latest = AtLatest;
                    streamedBody.Text = text;
                    if (latest) ScrollToLatest();
                    else jumpLatest.Visibility = Visibility.Visible;
                }
            }
            return;
        }
        bool switched = lastPanelTarget != selectedTarget;
        bool follow = AtLatest;
        double offset = messageScroll.VerticalOffset;
        lastPanelTarget = selectedTarget;
        lastTimeline = signature;
        streamedBody = null;
        programmaticScroll = true;
        messages.Children.Clear();
        if (target is null)
        {
            messages.Children.Add(Card(Body("没有可显示的会话。请先配置 Agent 群或私聊。")));
        }
        else if (target.Source)
        {
            messages.Children.Add(Card(Body("只读通知源 · 每个订阅会话分别处理。全部目标成功回复后才清理被引用的来源消息。")));
            foreach (var progress in data.Get("subscriberProgress").Items())
                messages.Children.Add(Card(Body($"{progress.Text("targetName", progress.Text("targetId"))} · {SubscriptionState(progress)}")));
            var sourceMessages = (data.Get("visibleMessages") ?? data.Get("retainedMessages")).Items().ToArray();
            messages.Children.Add(Muted(sourceMessages.Length > 0 ? "最近来源消息" : "暂无近期消息"));
            foreach (var message in sourceMessages) AddMessage(message, true, 0);
        }
        else
        {
            var timeline = (data.Get("messageTimeline") ?? data.Get("pendingMessages")).Items().ToArray();
            var last = data.Get("lastCompletedReply");
            string lastText = last.Text("text");
            if (lastText.Length > 0 && !timeline.Any(x => x.On("isSelf") && x.Text("text") == lastText))
            {
                messages.Children.Add(Muted("上一次完整回答  ·  " + FormatTime(last.Text("completedAt"))));
                AddBubble(AgentName + " · WorkBuddy", lastText, "已发送到 QQ", true);
            }
            if (timeline.Length > 0) messages.Children.Add(Muted((target.Kind == "private" ? "私聊" : "群聊") + "活动消息"));
            var cutoff = data.Get("processing").Count("cutoffSequence");
            foreach (var message in timeline) AddMessage(message, false, cutoff);
            var qzone = data.Get("qzoneActivity");
            if (qzone is not null)
                AddBubble("QQ 空间实时状态", $"{qzone.Text("stage")}  {qzone.Count("processed")}/{qzone.Count("total")}", "", true);
            var greeting = data.Get("speakerGreetingActivity");
            if (greeting is not null)
                AddBubble("小爱定时播报 " + greeting.Text("label"), FirstText(greeting.Text("error"), greeting.Text("text"), greeting.Text("stage")),
                    greeting.Text("time"), true);
            if (active.On("waiting"))
                AddBubble(AgentName + "正在等待接话", "新消息到达会立即继续判断。连续两分钟无人发消息后结束。", "等待期间不调用模型", true);
            else if (active.On("uploading"))
                streamedBody = AddBubble("QQ 文件发送", active.Text("text", "正在上传文件…"), "上传中", true);
            else if (active.On("running") && qzone is null)
                streamedBody = AddBubble("WorkBuddy 正在回复", active.Text("text", "正在思考……"), "实时生成", true);
            if (!target.Busy && (TargetError(target).Length > 0 || data.Get("failedDelivery") is not null || failed.Length > 0))
            {
                var failures = new StackPanel { Spacing = 6 };
                failures.Children.Add(Heading(failed.Length > 0 ? "通知订阅处理失败" : "上一次任务失败"));
                var error = TargetError(target);
                if (error.Length > 0) failures.Children.Add(Body(error));
                var delivery = data.Get("failedDelivery");
                if (delivery is not null)
                    failures.Children.Add(Body(FirstText(delivery.Text("error"), "QQ 投递结果异常，请检查诊断。")));
                foreach (var sub in failed)
                {
                    failures.Children.Add(Body($"{sub.Text("sourceGroupName", sub.Text("sourceGroupId"))} · {sub.Get("state").Text("lastError")}"));
                    failures.Children.Add(TargetButton("重试此订阅", () => RetrySubscriptionAsync(sub), !retrySubscriptions.Contains(sub.Text("id"))));
                }
                messages.Children.Add(Card(failures));
            }
            if (messages.Children.Count == 0) messages.Children.Add(Muted("当前会话暂无消息"));
        }
        var key = selectedTarget;
        DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, () =>
        {
            if (selectedTarget == key)
            {
                if (switched && scrollPositions.TryGetValue(key, out double previous))
                    messageScroll.ChangeView(null, previous, null, true);
                else if (follow || switched) ScrollToLatest();
                else
                {
                    messageScroll.ChangeView(null, offset, null, true);
                    jumpLatest.Visibility = Visibility.Visible;
                }
            }
            programmaticScroll = false;
        });
    }

    private string TargetErrorFor(Target? target) => target is { Source: false } ? TargetError(target) : "";

    private void AddMessage(JsonNode message, bool source, int cutoff)
    {
        bool self = message.On("isSelf") && !source;
        var name = self ? AgentName + " · 已发送" : message.Text("senderName", "群成员");
        var time = message.Text("displayTime", FormatTime(message.Text("timestamp")));
        var text = message.Text("text", "（无文字）");
        var attachments = message.Get("attachments").Items().Select(a => $"{a.Text("name", "附件")} · {(a.Get("error") is not null ? "缓存失败" : a.Get("localPath") is not null ? "已缓存" : "未缓存")}");
        var images = message.Get("images").Items().Select(a => a.Get("error") is not null ? "图片下载失败" : "图片 · " + Bytes(a.Count("size")));
        var media = string.Join("  ·  ", images.Concat(attachments));
        var state = source ? message.On("retainedBySubscription") ? $"仍被 {message.Count("pendingSubscriberCount")} 个会话引用" : "近期上下文缓冲"
            : message.Get("readAt") is not null ? "已读 · 已进入上下文"
            : self ? "下次读取时按顺序提供" : message.Count("sequence") <= cutoff ? "处理中 · 尚未读取" : "未读 · 等待读取";
        AddBubble(name + "  " + time, text, media.Length > 0 ? media + "\n" + state : state, self);
    }

    private TextBlock AddBubble(string header, string text, string detail, bool own)
    {
        var bubble = new StackPanel { Spacing = 4 };
        var name = Muted(header);
        if (own) name.Foreground = WindowPalette.PositiveText.Brush;
        bubble.Children.Add(name);
        var body = Body(text);
        body.IsTextSelectionEnabled = true;
        bubble.Children.Add(body);
        if (detail.Length > 0) bubble.Children.Add(Muted(detail));
        var card = Card(bubble, 11, !own);
        card.HorizontalAlignment = own ? HorizontalAlignment.Right : HorizontalAlignment.Left;
        card.Width = double.NaN;
        card.MaxWidth = Math.Max(250, center.ActualWidth > 50 ? (center.ActualWidth - 30) * .84 : 540);
        if (own) card.Background = WindowPalette.Positive.Brush;
        messages.Children.Add(card);
        return body;
    }

    private static Button TargetButton(string label, Func<Task> run, bool enabled)
    {
        var button = Button(label, run);
        button.IsEnabled = enabled;
        return button;
    }

    private async Task RetryTargetAsync(Target target)
    {
        if (retryTarget == target.Key) return;
        retryTarget = target.Key;
        RenderHeader(target);
        try { await RunWorkspaceActionAsync(target.Route + "/retry", new { }); }
        finally { retryTarget = ""; if (CurrentTarget?.Key == target.Key) RenderHeader(CurrentTarget); }
    }

    private async Task RetrySubscriptionAsync(JsonNode sub)
    {
        string id = sub.Text("id");
        if (!retrySubscriptions.Add(id)) return;
        try { await RunWorkspaceActionAsync("/api/qq/subscriptions/" + Uri.EscapeDataString(id) + "/retry", new { }); }
        finally { retrySubscriptions.Remove(id); }
    }

    private async Task ResetTargetAsync(Target target)
    {
        if (!await ConfirmAsync("新建会话", $"清空「{target.Name}」的工作目录、聊天记录与上下文并新建会话？", "清空并新建")) return;
        await RunWorkspaceActionAsync(target.Route + "/reset", new { });
    }

    private async Task DeleteTargetAsync(Target target)
    {
        if (!await ConfirmAsync("确认删除网关会话？",
            $"「{target.Name}」将移出白名单，解除订阅和动态绑定，并清理工作目录、WorkBuddy 历史、聊天记录与缓存媒体。\nQQ 群聊和好友关系会保留。", "删除并清理")) return;
        if (await RunWorkspaceActionAsync(target.Route + "/delete", new { confirmTargetId = target.Id }))
        {
            parameterDrafts.Remove(target.Key);
            groupLinkDrafts.Remove(target.Key);
        }
    }

    private async Task OpenAddTargetAsync(string kind)
    {
        var page = new StackPanel { Spacing = 10, MinWidth = 420 };
        var choice = new ComboBox { Header = kind == "group" ? "选择机器人已加入的群" : "从机器人好友列表选择（可选）", HorizontalAlignment = HorizontalAlignment.Stretch };
        var status = Muted("");
        var id = Field("QQ 号");
        var name = Field("备注", "", "可选");
        var dialog = CreateDialog(kind == "group" ? "添加 Agent 群聊" : "添加 Agent 私聊", page);
        dialog.CloseButtonText = "取消";
        dialog.PrimaryButtonText = "加入白名单";
        page.Children.Add(choice);
        async Task LoadAsync()
        {
            try
            {
                status.Text = "正在读取列表…";
                var data = JsonNode.Parse((await runtime.ApiAsync(kind == "group" ? "/api/qq/groups/available" : "/api/qq/friends/available")).GetRawText());
                var groups = data.Get(kind == "group" ? "groups" : "friends").Items();
                var options = groups.Select(x => new Choice(kind == "group" ? x.Text("groupId") : x.Text("userId"),
                    kind == "group" ? x.Text("groupName", x.Text("groupId")) : FirstText(x.Text("displayName"), x.Text("remark"), x.Text("nickname"), x.Text("userId")))).ToArray();
                SetChoices(choice, options, "");
                status.Text = options.Length == 0 ? "暂无可选项" : "";
            }
            catch (Exception error) { status.Text = error.Message; }
        }
        page.Children.Add(Button("刷新列表", LoadAsync));
        if (kind == "private")
        {
            page.Children.Add(id);
            page.Children.Add(name);
            choice.SelectionChanged += (_, _) => { if (choice.SelectedItem is Choice value) { id.Text = value.Value; name.Text = value.Label; } };
        }
        else page.Children.Add(Muted("仅显示尚未管理且未用作只读通知源的群。"));
        page.Children.Add(status);
        dialog.PrimaryButtonClick += async (_, args) =>
        {
            var deferral = args.GetDeferral();
            try
            {
                var qq = kind == "group" ? Selected(choice) : id.Text.Trim();
                if (!System.Text.RegularExpressions.Regex.IsMatch(qq, "^[0-9]{5,14}$"))
                { status.Text = "请选择群或填写 5–14 位 QQ 号。"; args.Cancel = true; return; }
                args.Cancel = !await RunWorkspaceActionAsync(kind == "group" ? "/api/qq/groups" : "/api/qq/private-chats",
                    kind == "group" ? new { groupId = qq } : new { userId = qq, displayName = name.Text.Trim() }, status);
            }
            finally { deferral.Complete(); }
        };
        _ = LoadAsync();
        await dialog.ShowAsync();
    }
}
