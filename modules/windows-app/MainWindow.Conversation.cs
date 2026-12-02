using System.Text.Json.Nodes;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private string lastHeader = "", retryTarget = "";
    private readonly HashSet<string> retrySubscriptions = [];
    private readonly HashSet<string> savingReplies = [];
    private bool updatingReplySwitch;
    private TextBlock? activeStatusLabel;
    private TextBlock? streamedBody;

    private static JsonNode[] FailedSubscriptions(Target target) => target.FailedSubscriptions;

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
        if (target.HasAnyConversationError) return "异常";
        var lockStatus = data.Get("threadLock").Text("status");
        if (lockStatus == "external_writer") return "被占用";
        if (lockStatus == "error") return "未锁定";
        if (data.Get("pendingTrigger").Text("reason") == "mention") return "待处理";
        return data.Count("pendingCount") > 0 ? data.Count("pendingCount").ToString() : "空闲";
    }

    private static string ActivityDescription(Target target)
    {
        var data = target.Data;
        var active = data.Get("activeReply");
        if (active is not null)
        {
            if (active.On("waiting")) return "正在等待后续消息…";
            if (active.On("uploading")) return "正在上传文件或图片…";
            if (active.On("running"))
            {
                var diagnostics = data.Get("diagnostics");
                return diagnostics.Text("stage") switch
                {
                    "tool" => $"正在执行工具：{FirstText(diagnostics.Text("toolName"), "Agent 工具")}",
                    "compacting" => "正在自动压缩上下文…",
                    "recovering" => "上游瞬时波动，正在恢复本轮…",
                    "text" or "response" => "正在生成回复…",
                    _ => "正在思考…"
                };
            }
        }
        var triggerReason = data.Get("pendingTrigger").Text("reason");
        if (!string.IsNullOrWhiteSpace(triggerReason))
            return $"待触发（{triggerReason}）";
        if (target.HasSubscriptionErrors)
        {
            int failedCount = target.FailedSubscriptions.Length;
            return failedCount == 1
                ? "消息订阅执行失败（可重试）"
                : $"{failedCount} 个消息订阅执行失败（可重试）";
        }
        if (target.HasAnyConversationError)
            return "消息处理出错（可重试）";
        int pendingCount = data.Count("pendingCount");
        if (pendingCount > 0)
            return $"有 {pendingCount} 条消息等待处理";
        return "等待消息";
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
        var signature = string.Join('|', shown.Select(x => string.Join('/',
            x.Key, x.Name, x.IsRunning, x.Busy, x.Linked, x.Data.On("replyEnabled", true),
            x.Data.Count("pendingCount"), x.HasAnyConversationError, x.PrimaryErrorSummary ?? "",
            x.Data.Count("subscriptionCount"), x.Data.Count("failedSubscriberCount"), x.Data.Count("pendingSubscriberCount"))))
            + "|" + selectedTarget + "|" + query;
        var workers = targets.Count(x => !x.Source && x.Busy);
        services.Text = $"Hub                    {(runtime.Running ? "运行中" : "离线")}\nQQ / OneBot      {(qqOnline ? "已连接" : "离线")}\nWorkBuddy       {(workers > 0 ? $"{workers} 个会话处理中" : "空闲")}";
        if (signature == lastNavigation) return;
        lastNavigation = signature;
        navigation.Children.Clear();
        foreach (var (kind, name) in new[] { ("group", "Agent 群聊"), ("private", "Agent 私聊"), ("source", "只读通知源") })
        {
            var list = shown.Where(x => x.Kind == kind).ToArray();
            var sectionHeader = new Grid { Margin = new Thickness(2, 6, 2, 2) };
            sectionHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            sectionHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            sectionHeader.Children.Add(new TextBlock
            {
                Text = $"{name} ({list.Length})",
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = WindowPalette.Muted.Brush,
                VerticalAlignment = VerticalAlignment.Center
            });
            if (kind != "source")
            {
                var addButton = new Button
                {
                    Content = new FontIcon { Glyph = "\uE710", FontSize = 12 },
                    Padding = new Thickness(6, 4, 6, 4),
                    MinWidth = 26,
                    MinHeight = 24
                };
                ToolTipService.SetToolTip(addButton, kind == "group" ? "从机器人已加入的群添加白名单" : "添加私聊 QQ 号白名单");
                addButton.Click += async (_, _) => await RunUiActionAsync(() => OpenAddTargetAsync(kind));
                Grid.SetColumn(addButton, 1);
                sectionHeader.Children.Add(addButton);
            }
            navigation.Children.Add(sectionHeader);
            if (list.Length == 0)
            {
                var emptyHint = Muted(query.Length > 0 ? "没有匹配会话" :
                    kind == "source" ? "添加订阅后会显示通知源" : "尚未配置 " + name);
                emptyHint.Margin = new Thickness(4, 0, 4, 4);
                navigation.Children.Add(emptyHint);
            }
            foreach (var target in list)
            {
                bool isSelected = target.Key == selectedTarget;
                navigation.Children.Add(target.Source
                    ? BuildSourceSidebarRow(target, isSelected)
                    : BuildConversationSidebarRow(target, isSelected));
            }
        }
    }

    private bool qqOnline;

    private void RenderHeader(Target? target)
    {
        if (target is null)
        {
            centerHeaderContent.Visibility = Visibility.Visible;
            headerDivider.Visibility = Visibility.Visible;
            centerTitle.Text = "选择一个会话";
            centerSubtitle.Text = "QQ AGENT";
            contextLinkPill.Visibility = Visibility.Collapsed;
            activitySpinner.IsActive = false;
            activitySpinner.Visibility = Visibility.Collapsed;
            activityWarningIcon.Visibility = Visibility.Collapsed;
            activity.Text = "从左侧选择群聊、私聊或只读通知源。";
            activity.Foreground = WindowPalette.Muted.Brush;
            headerActions.Children.Clear();
            lastHeader = "";
            composerDivider.Visibility = composerBar.Visibility = Visibility.Collapsed;
            conversationErrorBanner.Visibility = Visibility.Collapsed;
            UpdateSendButtonState();
            return;
        }

        if (target.Source)
        {
            centerHeaderContent.Visibility = Visibility.Collapsed;
            headerDivider.Visibility = Visibility.Collapsed;
            headerActions.Children.Clear();
            lastHeader = "";
            composerDivider.Visibility = composerBar.Visibility = Visibility.Collapsed;
            conversationErrorBanner.Visibility = Visibility.Collapsed;
            UpdateSendButtonState();
            return;
        }

        centerHeaderContent.Visibility = Visibility.Visible;
        headerDivider.Visibility = Visibility.Visible;
        centerTitle.Text = target.Name;
        centerSubtitle.Text = target.Kind == "private" ? $"私聊 · {target.Id}" : $"群聊 · {target.Id}";

        if (target.Data.Get("contextLink") is JsonObject link)
        {
            var linkName = FirstText(link.Text("groupName"), link.Text("groupId"));
            contextLinkPillText.Text = $"共享群 {linkName}";
            contextLinkPill.Visibility = Visibility.Visible;
        }
        else
        {
            contextLinkPill.Visibility = Visibility.Collapsed;
        }

        bool isRunning = target.IsRunning;
        bool shouldShowErrorUI = target.HasAnyConversationError && !target.Data.Get("activeReply").On("running");
        activitySpinner.IsActive = isRunning;
        activitySpinner.Visibility = isRunning ? Visibility.Visible : Visibility.Collapsed;
        activityWarningIcon.Visibility = !isRunning && shouldShowErrorUI ? Visibility.Visible : Visibility.Collapsed;
        activity.Text = ActivityDescription(target);
        activity.Foreground = shouldShowErrorUI ? ConversationPalette.RedText.Brush : WindowPalette.Muted.Brush;

        composerDivider.Visibility = composerBar.Visibility = Visibility.Visible;
        composer.IsEnabled = true;
        composer.PlaceholderText = $"以 OWNER 身份向 {target.Name} 发送消息或控制指令（Ctrl+Enter 发送）";
        UpdateSendButtonState();

        bool replyEnabled = target.Data.On("replyEnabled", true);
        bool savingReply = savingReplies.Contains(target.Key);
        var header = $"{target.Key}/{isRunning}/{target.Linked}/{replyEnabled}/{savingReply}";
        if (header != lastHeader && !savingReply)
        {
            lastHeader = header;
            headerActions.Children.Clear();

            var replySwitch = new ToggleSwitch
            {
                OnContent = "",
                OffContent = "",
                MinWidth = 0,
                IsEnabled = true
            };
            updatingReplySwitch = true;
            try { replySwitch.IsOn = replyEnabled; }
            finally { updatingReplySwitch = false; }
            AutomationProperties.SetName(replySwitch, "允许回复");
            replySwitch.Toggled += async (_, _) =>
            {
                if (updatingReplySwitch || !replySwitch.IsEnabled || !savingReplies.Add(target.Key)) return;
                bool desired = replySwitch.IsOn;
                bool previous = !desired;
                replySwitch.IsEnabled = false;
                try
                {
                    if (!await RunWorkspaceActionAsync(target.Route + "/reply-enabled", new { enabled = desired }))
                    {
                        updatingReplySwitch = true;
                        try { replySwitch.IsOn = previous; }
                        finally { updatingReplySwitch = false; }
                    }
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
            var replySetting = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center };
            replySetting.Children.Add(replyLabel);
            replySetting.Children.Add(replySwitch);
            headerActions.Children.Add(replySetting);

            bool canReset = !isRunning && !(target.Kind == "private" && target.Linked);
            var resetBtn = HeaderIconButton("\uE72C", "新建会话", canReset, () => ResetTargetAsync(target));
            ToolTipService.SetToolTip(resetBtn, "清空旧会话的工作目录、聊天记录与上下文并新建会话");
            headerActions.Children.Add(resetBtn);

            bool canDelete = !isRunning && !target.Linked;
            var deleteBtn = HeaderIconButton("\uE74D", "删除会话", canDelete, () => DeleteTargetAsync(target), destructive: true);
            ToolTipService.SetToolTip(deleteBtn, target.Linked
                ? "请先在右侧操作栏解除共享群聊上下文关联，再删除会话"
                : "从白名单删除并清理工作目录与记录");
            headerActions.Children.Add(deleteBtn);

            var stopBtn = HeaderIconButton("\uE71A", "立即终止", isRunning,
                () => RunWorkspaceActionAsync("/api/qq/agent/cancel", new { targetType = target.Kind, targetId = target.Id }),
                destructive: true);
            headerActions.Children.Add(stopBtn);
        }

        bool isRetryingTarget = retryTarget == target.Key;
        bool isAnySubRetrying = target.FailedSubscriptions.Any(s => retrySubscriptions.Contains(s.Text("id")));
        bool isRetryDisabled = target.Busy || isRetryingTarget || isAnySubRetrying;
        conversationErrorBanner.Visibility = shouldShowErrorUI ? Visibility.Visible : Visibility.Collapsed;
        if (shouldShowErrorUI)
        {
            conversationErrorText.Text = target.PrimaryErrorSummary ?? "消息处理出错，请点击立即重试";
            conversationRetryButton.Content = isRetryingTarget ? "重试中…" : "立即重试";
            conversationRetryButton.IsEnabled = !isRetryDisabled;
        }
    }

    private Button HeaderIconButton(string glyph, string label, bool enabled, Func<Task> run, bool destructive = false)
    {
        var content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5 };
        var icon = new FontIcon { Glyph = glyph, FontSize = 13 };
        var text = new TextBlock { Text = label, FontSize = 13 };
        if (destructive && enabled)
        {
            icon.Foreground = ConversationPalette.RedText.Brush;
            text.Foreground = ConversationPalette.RedText.Brush;
        }
        content.Children.Add(icon);
        content.Children.Add(text);
        var button = new Button { Content = content, IsEnabled = enabled, Padding = new Thickness(9, 5, 9, 5) };
        button.Click += async (_, _) =>
        {
            button.IsEnabled = false;
            try { await run(); }
            catch (Exception error)
            {
                if (!quitting) ShowStatus("操作失败", error.Message, InfoBarSeverity.Error);
            }
            finally { button.IsEnabled = enabled; }
        };
        return button;
    }

    private void RenderTimeline(Target? target)
    {
        var data = target?.Data;
        var active = data.Get("activeReply");
        var timelineNode = data.Get("messageTimeline") ?? data.Get("pendingMessages");
        bool showActiveCard = target is { Source: false } && active is not null
            && (active.On("running") || active.On("uploading") || !string.IsNullOrEmpty(active.Text("text")));
        bool shouldShowErrorUI = target is { Source: false } && target.HasAnyConversationError && !active.On("running");
        var failed = target is { Source: false } ? target.FailedSubscriptions : [];

        var signature = string.Join("|",
            target?.Key,
            AgentName,
            data.Get("lastCompletedReply")?.ToJsonString(),
            timelineNode?.ToJsonString(),
            data.Get("visibleMessages")?.ToJsonString(),
            data.Get("retainedMessages")?.ToJsonString(),
            data.Get("subscriberProgress")?.ToJsonString(),
            data.Get("qzoneActivity")?.ToJsonString(),
            data.Get("speakerGreetingActivity")?.ToJsonString(),
            showActiveCard,
            active.On("running"),
            active.On("waiting"),
            active.On("uploading"),
            shouldShowErrorUI,
            target?.RawConversationError,
            target?.DeduplicatedConversationError,
            data.Get("failedDelivery")?.ToJsonString(),
            string.Join('|', failed.Select(x => x.ToJsonString())),
            data.On("replyEnabled", true),
            retryTarget == target?.Key,
            string.Join(',', retrySubscriptions.Order()),
            target?.Busy);

        if (lastTimeline == signature)
        {
            if (target is { Source: false } && showActiveCard && streamedBody is not null && activeStatusLabel is not null)
            {
                string nextStatus = $"{AgentName} · {ActivityDescription(target)}";
                if (activeStatusLabel.Text != nextStatus) activeStatusLabel.Text = nextStatus;

                string rawText = active.Text("text");
                bool hasText = !string.IsNullOrEmpty(rawText);
                string displayText = hasText ? rawText : "等待模型返回文本…";
                if (streamedBody.Text != displayText)
                {
                    bool latest = AtLatest;
                    streamedBody.Text = displayText;
                    streamedBody.FontSize = hasText ? 14 : 13;
                    streamedBody.Foreground = hasText ? ConversationPalette.PrimaryText.Brush : WindowPalette.Muted.Brush;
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
        activeStatusLabel = null;
        streamedBody = null;
        programmaticScroll = true;
        messages.Children.Clear();

        if (target is null)
        {
            messages.Children.Add(Card(Body("没有可显示的会话。请先配置 Agent 群或私聊。")));
        }
        else if (target.Source)
        {
            RenderSourceGroupTimeline(messages, target);
        }
        else
        {
            var last = data.Get("lastCompletedReply");
            if (!string.IsNullOrEmpty(last.Text("text")))
                messages.Children.Add(BuildLastCompletedReplyCard(AgentName, last!));

            var timeline = timelineNode.Items().ToArray();
            if (timeline.Length == 0 && !active.On("running") && !shouldShowErrorUI)
            {
                messages.Children.Add(BuildEmptyTimelineState());
            }
            else if (timeline.Length > 0)
            {
                foreach (var message in timeline)
                    messages.Children.Add(BuildMessageBubbleCard(message, AgentName));
            }

            if (data.Get("qzoneActivity") is JsonNode qzone)
            {
                messages.Children.Add(BuildActivityNoticeCard("QQ 空间实时状态",
                    $"{qzone.Text("stage")}  {qzone.Count("processed")}/{qzone.Count("total")}"));
            }

            if (data.Get("speakerGreetingActivity") is JsonNode greeting)
            {
                messages.Children.Add(BuildActivityNoticeCard("小爱定时播报 " + greeting.Text("label"),
                    FirstText(greeting.Text("error"), greeting.Text("text"), greeting.Text("stage"))));
            }

            if (showActiveCard)
            {
                messages.Children.Add(BuildActiveReplyCard(AgentName, active!, ActivityDescription(target),
                    out activeStatusLabel, out streamedBody));
            }

            if (shouldShowErrorUI)
            {
                bool isRetryingTarget = retryTarget == target.Key;
                bool isAnySubRetrying = failed.Any(s => retrySubscriptions.Contains(s.Text("id")));
                bool isRetryDisabled = target.Busy || isRetryingTarget || isAnySubRetrying;
                messages.Children.Add(BuildConversationFailureCard(target, isRetryingTarget, isRetryDisabled));
            }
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

    private Button TargetButton(string label, Func<Task> run, bool enabled)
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
        RenderTimeline(target);
        try { await RunWorkspaceActionAsync(target.Route + "/retry", new { }); }
        finally
        {
            retryTarget = "";
            if (CurrentTarget?.Key == target.Key)
            {
                RenderHeader(CurrentTarget);
                RenderTimeline(CurrentTarget);
            }
        }
    }

    private async Task RetrySubscriptionAsync(JsonNode sub)
    {
        string id = sub.Text("id");
        if (!retrySubscriptions.Add(id)) return;
        if (CurrentTarget is { Source: false } target)
        {
            RenderHeader(target);
            RenderTimeline(target);
        }
        try { await RunWorkspaceActionAsync("/api/qq/subscriptions/" + Uri.EscapeDataString(id) + "/retry", new { }); }
        finally
        {
            retrySubscriptions.Remove(id);
            if (CurrentTarget is { Source: false } current)
            {
                RenderHeader(current);
                RenderTimeline(current);
            }
        }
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
        if (dialogOpen || quitting || Root.XamlRoot is null) return;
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
        await ShowDialogSafelyAsync(dialog);
    }
}
