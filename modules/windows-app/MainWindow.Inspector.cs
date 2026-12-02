using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private sealed record Choice(string Value, string Label, string Description = "")
    {
        public override string ToString() => Label;
    }

    private static void SetChoices(ComboBox box, IEnumerable<Choice> values, string selected)
    {
        var options = values.ToArray();
        box.ItemsSource = options;
        box.SelectedItem = options.FirstOrDefault(x => x.Value == selected) ?? options.FirstOrDefault();
    }

    private static ComboBox Picker(string header, IEnumerable<Choice> options, string selected)
    {
        var box = new ComboBox { Header = header, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch };
        SetChoices(box, options, selected);
        return box;
    }

    private static string Selected(ComboBox box) => (box.SelectedItem as Choice)?.Value ?? "";
    private static IEnumerable<Choice> AiOptions(JsonNode? ai, string list, string key = "value", string name = "label", string? kind = null)
        => ai.Get(list).Items().Where(x => kind is null || x.Get("targetTypes").Items().Any(t => t.ToString() == kind))
            .Select(x => new Choice(x.Text(key), x.Text(name, x.Text(key)), x.Text("description")));

    private event Action? ModelCatalogChanged;
    private string lastModelCatalog = "";
    private bool updatingModelPicker;

    private void NotifyModelCatalogChanged()
    {
        var ai = gatewayState.Get("ai");
        var key = ai.Text("modelCatalogSource") + "/" + ai.Get("availableModels")?.ToJsonString();
        if (key == lastModelCatalog) return;
        lastModelCatalog = key;
        ModelCatalogChanged?.Invoke();
    }

    private void BindModelPicker(ComboBox picker, TextBlock note, string initialSelection, Action? afterRefresh = null)
    {
        string previous = "";
        void Update()
        {
            var ai = gatewayState.Get("ai");
            var source = ai.Text("modelCatalogSource");
            note.Text = source switch
            {
                "account" => "账号模型列表 · 自动更新",
                "cached" => "显示上次取得的模型列表，将自动重试同步。",
                _ => "暂显示初始列表。登录 WorkBuddy 后自动同步。"
            };
            if (picker.IsDropDownOpen) return;
            var key = source + "/" + ai.Get("availableModels")?.ToJsonString();
            if (key == previous) return;
            previous = key;
            var selected = FirstText(Selected(picker), initialSelection);
            var choices = AiOptions(ai, "availableModels", "model", "displayName").Where(model => model.Value.Length > 0).ToList();
            if (selected.Length != 0 && !choices.Any(item => item.Value == selected))
                choices.Insert(0, new Choice(selected, selected + "（当前目录未列出）"));
            updatingModelPicker = true;
            try { SetChoices(picker, choices, selected); }
            finally { updatingModelPicker = false; }
            afterRefresh?.Invoke();
        }
        picker.Loaded += (_, _) => { ModelCatalogChanged += Update; Update(); };
        picker.Unloaded += (_, _) => ModelCatalogChanged -= Update;
        picker.DropDownClosed += (_, _) => Update();
        Update();
    }

    private string inspectorTabSignature = "";
    private Button? configSave;
    private JsonNode? editingSubscription;
    private string subscriptionEditTarget = "";
    private bool showSubscriptionForm;

    private void RenderInspector(Target? target)
    {
        inspectorTitle.Text = target?.Name ?? "当前会话操作栏";
        var editable = target is { Source: false };
        int errors = editable ? FailedSubscriptions(target!).Length : 0;
        int subscriptions = target?.Data.Get("subscriptions").Items().Count() ?? 0;
        var tabSignature = $"{editable}/{inspectorTab}/{subscriptions}/{errors}";
        if (tabSignature != inspectorTabSignature)
        {
            inspectorTabSignature = tabSignature;
            inspectorTabs.Children.Clear();
            var labels = new[] { "参数", subscriptions == 0 ? "订阅" : $"订阅 {subscriptions}" + (errors > 0 ? $" !{errors}" : ""), "会话", "诊断" };
            for (int i = 0; i < labels.Length; i++)
            {
                int index = i;
                var button = TargetButton(labels[i], () =>
                {
                    inspectorTab = index;
                    RenderInspector(CurrentTarget);
                    return Task.CompletedTask;
                }, editable);
                if (index == inspectorTab) button.Background = WindowPalette.Selected.Brush;
                if (index == 1 && errors > 0) button.Foreground = WindowPalette.Danger.Brush;
                inspectorTabs.Children.Add(button);
            }
        }
        if (!editable)
        {
            var signature = target?.Key ?? "empty";
            if (lastInspector == signature) return;
            lastInspector = signature;
            inspectorPanel.Content = Muted(target?.Source == true
                ? "只读通知源展示通知和订阅投递进度。会话参数与订阅设置位于对应群聊或私聊的详情。"
                : "请在左侧选择一个群聊或私聊。");
            return;
        }
        if (configSave is not null && inspectorTab == 0) configSave.IsEnabled = !target!.Busy;
        var data = target!.Data;
        var detail = inspectorTab switch
        {
            0 => $"{data.Get("agentConfig")}/{data.Get("contextLink")}/{data.Text("botRole")}",
            1 when showSubscriptionForm && subscriptionEditTarget == target.Key =>
                "edit:" + (editingSubscription?.Text("id") ?? "new"),
            1 => $"{data.Get("subscriptions")}/{target.Busy}",
            2 => $"{data.Text("threadId")}/{data.Get("threadLock")}/{data.Text("lastActivityAt")}/{data.Count("pendingCount")}/{TargetStatus(target)}",
            _ => $"{data.Get("diagnostics")}"
        };
        var key = $"{target.Key}/{inspectorTab}/{detail}";
        if (key == lastInspector) return;
        lastInspector = key;
        inspectorPanel.Content = inspectorTab switch
        {
            0 => ConfigPanel(target),
            1 => SubscriptionPanel(target),
            2 => SessionPanel(target),
            _ => DiagnosticsPanel(target)
        };
    }

    private StackPanel ConfigPanel(Target target)
    {
        var stack = new StackPanel { Spacing = 9 };
        var ai = gatewayState.Get("ai");
        var config = target.Data.Get("agentConfig");
        if (target.Kind == "private")
        {
            var link = target.Data.Get("contextLink");
            stack.Children.Add(Heading("共享群聊上下文"));
            var selected = link.Text("groupId");
            var linkedGroup = Picker("关联群聊", new[] { new Choice("", "独立私聊") }.Concat(
                Targets().Where(x => x.Kind == "group").Select(x => new Choice(x.Id, x.Name))), selected);
            stack.Children.Add(linkedGroup);
            stack.Children.Add(Muted("绑定后共用群聊模型上下文与工作区。各会话分别读取和发送，文件、家居与日历权限独立设置。"));
            var linkStatus = Muted("");
            stack.Children.Add(ActionButton("保存上下文关联", linkStatus, async () =>
            {
                var id = Selected(linkedGroup);
                if (id == selected) return "上下文关联没有变更。";
                if (!await ConfirmAsync(id.Length > 0 ? "关联群上下文？" : "解除群上下文关联？",
                    "原私聊会话将在关联期间搁置。解除关联后恢复原会话，已进入群上下文的内容会继续保留。")) return "";
                var ok = await RunWorkspaceActionAsync(target.Route + "/context-link",
                    new { groupId = id.Length > 0 ? id : null, acknowledgeSharedContext = true }, linkStatus);
                return ok ? "关联设置已保存。" : linkStatus.Text;
            }));
            stack.Children.Add(linkStatus);
        }
        var model = Picker("模型", [], "");
        var catalogNote = Muted("");
        var effort = Picker("思考强度", [], "");
        var context = Picker("自动压缩阈值", AiOptions(ai, "contextTokenOptions"), config.Text("contextTokenLimit", "auto"));
        var permission = Picker("执行权限（独立设置）", AiOptions(ai, "permissionModeOptions", kind: target.Kind), config.Text("permissionMode", "workspaceWrite"));
        var calendar = SettingToggle("iCloud 日历自动化权限", config.On("calendarRemindersEnabled"));
        var ha = Picker("智能家居与小爱发言权限", AiOptions(ai, "homeAssistantPermissionOptions", kind: target.Kind), config.Text("homeAssistantPermission", "owner"));
        var calendarNote = Muted("iCloud 日历不可用。请到「设置 → 智能家居与权限」连接。");
        var haNote = Muted("Home Assistant 不可用。请到「设置 → 智能家居与权限」登录。");
        var essence = SettingToggle("允许设置精华消息", config.On("groupEssenceEnabled"));
        var mute = SettingToggle("允许管理群禁言", config.On("groupMuteEnabled"));
        var botRole = FirstText(target.Data.Text("botRole"), target.Data.Text("botGroupRole"));
        var description = Muted("");
        void SelectEfforts(string choice)
        {
            var item = gatewayState.Get("ai").Get("availableModels").Items().FirstOrDefault(x => x.Text("model") == Selected(model));
            var options = item.Get("supportedReasoningEfforts").Items().Select(x =>
                new Choice(x.Text("reasoningEffort", x.ToString()), x.Text("reasoningEffort", x.ToString()), x.Text("description")));
            SetChoices(effort, options.DefaultIfEmpty(new Choice(FirstText(choice, "low"), FirstText(choice, "low"))),
                FirstText(choice, item.Text("defaultReasoningEffort", "low")));
        }
        void Explain() => description.Text = string.Join("\n",
            new[] { model, effort, context, permission, ha }.Select(x => (x.SelectedItem as Choice)?.Description)
                .Where(x => !string.IsNullOrEmpty(x)));
        SelectEfforts(config.Text("reasoningEffort", "low"));
        model.SelectionChanged += (_, _) =>
        {
            if (updatingModelPicker) return;
            SelectEfforts("");
            Explain();
        };
        foreach (var box in new[] { effort, context, permission, ha }) box.SelectionChanged += (_, _) => Explain();
        BindModelPicker(model, catalogNote, config.Text("model", ai.Text("model", "auto")), () =>
        {
            SelectEfforts(Selected(effort));
            Explain();
        });
        model.IsEnabled = effort.IsEnabled = context.IsEnabled = !target.Linked;
        foreach (var control in new UIElement[] { model, catalogNote, effort, context, permission, calendar, calendarNote, ha, haNote }) stack.Children.Add(control);
        if (target.Linked) stack.Children.Add(Muted("模型、思考强度与压缩阈值跟随目标群聊。"));
        if (target.Kind == "group")
        {
            stack.Children.Add(Heading("群管理员自主权限"));
            stack.Children.Add(Muted(string.IsNullOrEmpty(botRole) ? "机器人群角色未检测" : "机器人群角色 · " + botRole));
            essence.IsEnabled = mute.IsEnabled = botRole is "owner" or "admin";
            stack.Children.Add(essence);
            stack.Children.Add(mute);
        }
        stack.Children.Add(Heading("小爱定时播报"));
        var greetingNote = Muted("");
        stack.Children.Add(greetingNote);
        var greetingList = new StackPanel { Spacing = 8 };
        var greetingForm = new StackPanel { Spacing = 8 };
        var greetingControls = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch, Content = greetingForm };
        var greetings = new List<GreetingDraft>();
        void AddGreeting(JsonNode? plan)
        {
            if (greetings.Count >= 12) return;
            var item = new GreetingDraft(plan);
            var children = new StackPanel { Spacing = 5 };
            children.Children.Add(item.Time);
            var days = InlineActions(item.Days);
            children.Children.Add(days);
            children.Children.Add(item.Enabled);
            children.Children.Add(item.Weather);
            var card = Card(children);
            children.Children.Add(Button("删除播报计划", () => { greetings.Remove(item); greetingList.Children.Remove(card); return Task.CompletedTask; }));
            greetings.Add(item);
            greetingList.Children.Add(card);
        }
        foreach (var plan in config.Get("speakerGreetings").Items()) AddGreeting(plan);
        greetingForm.Children.Add(greetingList);
        greetingForm.Children.Add(Button("添加播报", () => { AddGreeting(null); return Task.CompletedTask; }));
        stack.Children.Add(greetingControls);
        void UpdateAvailability()
        {
            calendar.IsEnabled = calendarAvailable;
            calendarNote.Visibility = calendarAvailable ? Visibility.Collapsed : Visibility.Visible;
            ha.IsEnabled = homeAssistantAvailable;
            haNote.Visibility = homeAssistantAvailable ? Visibility.Collapsed : Visibility.Visible;
            greetingControls.IsEnabled = homeAssistantAvailable && speakerAvailable;
            greetingNote.Text = greetingControls.IsEnabled ? "按北京时间在所选星期播报。"
                : homeAssistantAvailable ? "暂无可用的小爱播报设备。" : "连接 Home Assistant 后可用。";
        }
        stack.Loaded += (_, _) => { IntegrationAvailabilityChanged += UpdateAvailability; UpdateAvailability(); };
        stack.Unloaded += (_, _) => IntegrationAvailabilityChanged -= UpdateAvailability;
        UpdateAvailability();
        Explain();
        stack.Children.Add(description);
        var status = Muted("保存后从下一轮起生效。");
        stack.Children.Add(status);
        configSave = ActionButton("保存会话参数", status, async () =>
        {
            if (CurrentTarget?.Busy != false) return "请等待当前任务结束。";
            if (greetingControls.IsEnabled && greetings.Any(x => !System.Text.RegularExpressions.Regex.IsMatch(x.Time.Text, "^(?:[01][0-9]|2[0-3]):[0-5][0-9]$") || x.Days.All(d => d.IsChecked != true)))
                return "每条播报须填写 HH:mm，并至少选择一天。";
            string mode = Selected(permission), haMode = ha.IsEnabled ? Selected(ha) : config.Text("homeAssistantPermission", "owner");
            if (target.Kind == "group" && mode == "dangerFullAccess" && config.Text("permissionMode") != mode
                && !await ConfirmAsync("开启完全访问？", "本群成员可请求机器人操作本机及发送文件。")) return "";
            if (target.Kind == "group" && haMode == "group" && config.Text("homeAssistantPermission") != haMode
                && !await ConfirmAsync("开启全群家居权限？", "本群成员可请求控制已开放的设备，并让小爱音箱播报。")) return "";
            var body = new Dictionary<string, object?>
            {
                ["permissionMode"] = mode, ["calendarRemindersEnabled"] = calendar.IsEnabled ? calendar.IsOn : config.On("calendarRemindersEnabled"),
                ["homeAssistantPermission"] = haMode
            };
            if (greetingControls.IsEnabled) body["speakerGreetings"] = greetings.Select(x => x.Value()).ToArray();
            if (!target.Linked)
            {
                body["model"] = Selected(model);
                body["reasoningEffort"] = Selected(effort);
                body["contextTokenLimit"] = int.TryParse(Selected(context), out int limit) ? limit : "auto";
            }
            if (target.Kind == "group") { body["groupEssenceEnabled"] = essence.IsOn; body["groupMuteEnabled"] = mute.IsOn; }
            var ok = await RunWorkspaceActionAsync(target.Route + "/config", body, status);
            return ok ? "已保存。家居权限立即生效，其他参数下轮生效。" : status.Text;
        });
        configSave.IsEnabled = !target.Busy;
        stack.Children.Add(configSave);
        return stack;
    }

    private sealed class GreetingDraft
    {
        private readonly string id;
        public TextBox Time { get; }
        public CheckBox[] Days { get; }
        public CheckBox Enabled { get; }
        public CheckBox Weather { get; }

        public GreetingDraft(JsonNode? plan)
        {
            id = plan.Text("id", Guid.NewGuid().ToString());
            Time = Field("播报时间", plan.Text("time"), "07:00");
            var days = plan is null ? Enumerable.Range(0, 7).Select(x => x.ToString()).ToArray()
                : plan.Get("days").Items().Select(x => x.ToString()).ToArray();
            var labels = new[] { "日", "一", "二", "三", "四", "五", "六" };
            Days = new[] { 1, 2, 3, 4, 5, 6, 0 }.Select(day =>
                new CheckBox { Content = labels[day], Tag = day, IsChecked = days.Contains(day.ToString()), MinWidth = 32, MinHeight = 29 }).ToArray();
            Enabled = new CheckBox { Content = "启用计划", IsChecked = plan.On("enabled") };
            Weather = new CheckBox { Content = "天气和穿衣建议", IsChecked = plan.On("weather") };
        }
        public object Value() => new { id, time = Time.Text.Trim(), days = Days.Where(x => x.IsChecked == true).Select(x => (int)x.Tag).ToArray(),
            enabled = Enabled.IsChecked == true, weather = Weather.IsChecked == true };
    }

    private StackPanel SubscriptionPanel(Target target)
    {
        var stack = new StackPanel { Spacing = 8 };
        var subscriptions = target.Data.Get("subscriptions").Items().ToArray();
        if (subscriptions.Length == 0) stack.Children.Add(Muted("当前会话还没有订阅通知群"));
        foreach (var sub in subscriptions)
        {
            var data = sub.Get("state");
            var card = new StackPanel { Spacing = 4 };
            card.Children.Add(Heading(sub.Text("sourceGroupName", sub.Text("sourceGroupId"))));
            card.Children.Add(Muted((sub.On("enabled", true) ? "自动处理" : "已停用") + " · " +
                (sub.Text("intakeMode") == "ALL" ? "全部消息" : "群管触发（附带上下文）")));
            if (data.Count("pendingCount") > 0) card.Children.Add(Muted($"待汇总 {data.Count("pendingCount")} 条 · {FormatTime(data.Text("collectionDeadline"))}"));
            var actions = InlineActions();
            var error = data.Text("lastError");
            if (error.Length > 0)
            {
                var line = Body("错误 · " + FormatTime(data.Text("lastErrorAt")) + "\n" + error);
                line.Foreground = WindowPalette.Danger.Brush;
                card.Children.Add(line);
                actions.Children.Add(TargetButton("重试", () => RetrySubscriptionAsync(sub), !target.Busy));
            }
            actions.Children.Add(Button("编辑", () => { EditSubscription(target, sub); return Task.CompletedTask; }));
            actions.Children.Add(Button("删除", async () =>
            {
                if (await ConfirmAsync("删除通知订阅？", $"移除当前会话对「{sub.Text("sourceGroupName", sub.Text("sourceGroupId"))}」的订阅。", "删除"))
                    await RunWorkspaceActionAsync("/api/qq/subscriptions/" + Uri.EscapeDataString(sub.Text("id")) + "/delete", new { });
            }));
            card.Children.Add(actions);
            stack.Children.Add(Card(card));
        }
        if (!showSubscriptionForm || subscriptionEditTarget != target.Key)
        {
            stack.Children.Add(Button("+ 添加通知源", () => { EditSubscription(target, null); return Task.CompletedTask; }));
            return stack;
        }
        var chosenId = editingSubscription.Text("sourceGroupId");
        var already = subscriptions.Where(x => x.Text("id") != editingSubscription.Text("id")).Select(x => x.Text("sourceGroupId")).ToHashSet();
        var sources = gatewayState.Get("qq").Get("availableSourceGroups").Items()
            .Where(x => !already.Contains(x.Text("groupId")))
            .Select(x => new Choice(x.Text("groupId"), x.Text("groupName", x.Text("groupId")) + " · " + x.Text("groupId"))).ToList();
        if (chosenId.Length > 0 && !sources.Any(x => x.Value == chosenId))
            sources.Add(new Choice(chosenId, editingSubscription.Text("sourceGroupName", chosenId)));
        var source = Picker("通知来源", sources, chosenId);
        var intake = Picker("消息范围", [new("ADMIN_ONLY", "群管触发（附带上下文）"), new("ALL", "全部消息")],
            editingSubscription.Text("intakeMode", "ADMIN_ONLY"));
        var delay = new NumberBox { Header = "最后消息后等待（分钟）", SmallChange = 0.1, Minimum = 0.1, Maximum = 1440 };
        delay.Value = double.TryParse(editingSubscription.Text("collectionDelayMinutes"), System.Globalization.CultureInfo.InvariantCulture, out var currentDelay) ? currentDelay : 10;
        var enabled = new CheckBox { Content = "启用订阅", IsChecked = editingSubscription.On("enabled", true) };
        var status = Muted(sources.Count == 0 ? "没有可添加的来源群" : "");
        var form = new StackPanel { Spacing = 8 };
        foreach (var control in new UIElement[] { source, intake, delay, enabled, status }) form.Children.Add(control);
        var editing = editingSubscription;
        form.Children.Add(InlineActions(ActionButton("保存订阅", status, async () =>
        {
            if (Selected(source).Length == 0 || !double.IsFinite(delay.Value)) return "请选择通知来源并填写等待时间。";
            var ok = await RunWorkspaceActionAsync("/api/qq/subscriptions", new { id = editing?.Text("id"),
                targetType = target.Kind, targetId = target.Id, sourceGroupId = Selected(source), mode = "AUTO",
                intakeMode = Selected(intake), collectionDelayMinutes = delay.Value, enabled = enabled.IsChecked == true }, status);
            if (ok) { showSubscriptionForm = false; RenderInspector(CurrentTarget); }
            return ok ? "订阅已保存。" : status.Text;
        }), Button("取消", () => { showSubscriptionForm = false; RenderInspector(CurrentTarget); return Task.CompletedTask; })));
        stack.Children.Add(Card(form));
        return stack;
    }

    private void EditSubscription(Target target, JsonNode? subscription)
    {
        showSubscriptionForm = true;
        subscriptionEditTarget = target.Key;
        editingSubscription = subscription;
        lastInspector = "";
        RenderInspector(target);
    }

    private static string SubscriptionState(JsonNode node) => node.Text("status") switch
    {
        "complete" or "completed" => "已完成", "failed" => "失败 · 可重试", "collecting" => "收集中",
        "processing" => "处理中", "disabled" => "已停用", _ => node.Count("pendingCount") > 0 ? $"{node.Count("pendingCount")} 条待处理" : "等待通知"
    };

    private StackPanel SessionPanel(Target target)
    {
        var stack = new StackPanel { Spacing = 8 };
        string thread = FirstText(target.Data.Get("contextLink").Text("threadId"), target.Data.Text("threadId"), "尚未创建");
        stack.Children.Add(Body("会话 ID\n" + thread));
        stack.Children.Add(Muted($"会话占用 {target.Data.Get("threadLock").Text("status", "—")}\n" +
            $"创建时间 {FormatTime(target.Data.Text("threadCreatedAt"))}\n最近活动 {FormatTime(target.Data.Text("lastActivityAt"))}\n" +
            $"待处理 {target.Data.Count("pendingCount")}\n运行状态 {TargetStatus(target)}\n触发 {target.Data.Get("pendingTrigger").Text("reason", "—")}"));
        stack.Children.Add(Button("查看会话 ID", async () =>
        {
            try
            {
                var r = await runtime.ApiAsync(target.Route + "/session", new { });
                string value = r.TryGetProperty("threadId", out var t) ? t.ToString() : thread;
                await ConfirmAsync("会话 ID", value, "完成");
            }
            catch (Exception error) { ShowStatus("读取会话 ID 失败", error.Message, InfoBarSeverity.Error); }
        }));
        stack.Children.Add(TargetButton("重试待处理消息", () => RetryTargetAsync(target), !target.Busy));
        stack.Children.Add(TargetButton("新建会话（清空工作区与记录）", () => ResetTargetAsync(target), !target.Busy && !target.Linked));
        if (target.Linked) stack.Children.Add(Muted("请先在参数页解除共享上下文关联。"));
        return stack;
    }

    private StackPanel DiagnosticsPanel(Target target)
    {
        var stack = new StackPanel { Spacing = 8 };
        var data = target.Data.Get("diagnostics");
        var usage = data.Get("usage");
        stack.Children.Add(Body(string.Join("\n", new[]
        {
            "模型启动次数 · " + data.Text("requests", "未提供"),
            "QQ 工具调用 · " + data.Text("toolCalls", "未提供"),
            "输入 token · " + usage.Text("inputTokens", "未提供"),
            "缓存读取 / 写入 · " + usage.Text("cachedTokens", "未提供") + " / " + usage.Text("cacheCreationTokens", "未提供"),
            "输出 token · " + usage.Text("outputTokens", "未提供"),
            "SDK 轮次 · " + usage.Text("modelCalls", "未提供"),
            "文本字符 / 图片数 · " + data.Text("inputChars", "未提供") + " / " + data.Text("imageCount", "未提供")
        })));
        stack.Children.Add(Muted("统计使用 SDK 原始字段。输入预览不含系统提示词、历史对话或图片像素。"));
        var preview = Body("点击查看本轮实际提交内容。");
        preview.IsTextSelectionEnabled = true;
        var load = ActionButton("查看最新提交内容", preview, async () =>
        {
            var result = JsonNode.Parse((await runtime.ApiAsync(target.Route + "/diagnostics")).GetRawText()).Get("diagnostics");
            return FirstText(result.Text("inputPreview"), result.Text("stage") == "complete"
                ? "本轮正常完成，输入正文已清理。" : "尚无本轮模型输入记录。")
                + (result.On("inputTruncated") ? "\n（预览限 32000 字符，真实输入未截断）" : "");
        });
        stack.Children.Add(load);
        stack.Children.Add(Card(preview));
        return stack;
    }
}
