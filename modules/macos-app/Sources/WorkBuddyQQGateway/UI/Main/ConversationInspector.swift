import SwiftUI

enum InspectorTab: String, CaseIterable, Identifiable {
    case settings = "参数"
    case subscriptions = "订阅"
    case session = "会话"
    case diagnostics = "诊断"

    var id: String { rawValue }
}

struct ConversationInspector: View {
    let target: ConversationTarget
    @Bindable var appState: AppState
    @State private var selectedTab: InspectorTab = .settings

    private func tabTitle(for tab: InspectorTab) -> String {
        switch tab {
        case .subscriptions:
            let count = target.failedSubscriptions.count
            if count == 1 { return "订阅 (!)" }
            if count > 1 { return "订阅 (\(count)!)" }
            return tab.rawValue
        case .session:
            if target.hasAnyConversationError && target.failedSubscriptions.isEmpty {
                return "会话 (!)"
            }
            return tab.rawValue
        default:
            return tab.rawValue
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Picker("检查器标签", selection: $selectedTab) {
                ForEach(InspectorTab.allCases) { tab in
                    Text(tabTitle(for: tab)).tag(tab)
                }
            }
            .pickerStyle(.segmented)
            .padding(10)

            Divider()

            switch selectedTab {
            case .settings:
                ConversationConfigTab(target: target, appState: appState)
            case .subscriptions:
                ScrollView {
                    ConversationSubscriptionsTab(target: target, appState: appState)
                }
            case .session:
                ScrollView {
                    ConversationMaintenanceTab(target: target, appState: appState)
                }
            case .diagnostics:
                ScrollView {
                    ConversationDiagnosticsTab(target: target, appState: appState)
                }
            }
        }
    }
}

// MARK: - Tab A: 会话参数

private struct ConversationConfigTab: View {
    let target: ConversationTarget
    @Bindable var appState: AppState
    @Environment(\.openSettings) private var openSettings

    @State private var model: String = "auto"
    @State private var effort: String = "auto"
    @State private var contextLimit: ContextTokenLimit = .auto
    @State private var permissionMode: String = "workspaceWrite"
    @State private var calendarEnabled: Bool = false
    @State private var haPermission: String = "owner"
    @State private var groupEssenceEnabled: Bool = false
    @State private var groupMuteEnabled: Bool = false
    @State private var greetings: [SpeakerGreetingPlan] = []
    @State private var contextLinkGroupId: String = ""
    @State private var baselineDraft: ConversationConfigDraft?
    @State private var isSyncingForm = false
    @State private var showContextLinkConfirm = false
    @State private var isSavingConfig = false
    @State private var isSavingContextLink = false
    @State private var contextLinkStatusMessage: String?
    @State private var contextLinkErrorMessage: String?
    @State private var statusMessage: String?
    @State private var errorMessage: String?

    private var availableModels: [AIModelDescriptor] {
        appState.gatewayState?.ai?.availableModels ?? []
    }

    private var pickerModels: [AIModelDescriptor] {
        guard !model.isEmpty, !availableModels.contains(where: { $0.model == model }) else {
            return availableModels
        }
        return [
            AIModelDescriptor(
                model: model,
                displayName: "\(model)（当前已保存）",
                description: "该模型已不在最新可用目录中，继续保留当前选择"
            )
        ] + availableModels
    }

    private var currentModelDescriptor: AIModelDescriptor? {
        pickerModels.first { $0.model == model } ?? pickerModels.first
    }

    private var modelCatalogStatusText: String {
        let ai = appState.gatewayState?.ai
        let count = availableModels.count
        let minutes = max(1, ai?.modelCatalogAutoRefreshMinutes ?? 30)
        if ai?.modelCatalogSource == "live" {
            if let updatedAt = ai?.modelCatalogUpdatedAt, !updatedAt.isEmpty {
                return "每 \(minutes) 分钟自动更新 · \(count) 个可用 · 更新于 \(DateFormatting.shortTime(updatedAt))"
            }
            return "每 \(minutes) 分钟自动更新 · \(count) 个可用"
        }
        return "当前为兜底列表 · 将自动探测最新模型"
    }

    private var supportedEfforts: [ReasoningEffortOption] {
        currentModelDescriptor?.supportedReasoningEfforts ?? [ReasoningEffortOption(reasoningEffort: "auto", description: nil)]
    }

    private var isSharedPrivate: Bool {
        target.targetType == "private" && !(contextLinkGroupId.isEmpty) && target.contextLink != nil
    }

    private var isBusy: Bool {
        target.busy == true
            || target.activeReply?.running == true
            || target.qzoneActivity != nil
            || (target.contextQueue?.active != nil)
            || !(target.contextQueue?.queued?.isEmpty ?? true)
    }

    private var haReady: Bool { appState.homeAssistantReadiness?.ready == true }
    private var speakerReady: Bool { appState.homeAssistantReadiness?.speakerReady == true }
    private var canEditSpeakerPlans: Bool { speakerReady && haPermission != "disabled" }
    private var calendarReady: Bool { appState.permissionSummary.calendarRemindersReady }
    private var botIsGroupAdmin: Bool { target.targetType == "group" && target.botIsGroupAdmin }
    private var hasMissingWeekdays: Bool { canEditSpeakerPlans && greetings.contains { $0.days.isEmpty } }
    private var weatherCity: String? { appState.gatewayState?.ai?.speakerWeatherCity }

    private var savedBaselineDraft: ConversationConfigDraft {
        baselineDraft ?? ConversationConfigDraft(target: target, aiDefaults: appState.gatewayState?.ai)
    }

    private var currentConfigDraft: ConversationConfigDraft {
        ConversationConfigDraft(
            model: model,
            effort: effort,
            contextLimit: contextLimit,
            permissionMode: permissionMode,
            calendarEnabled: calendarReady ? calendarEnabled : savedBaselineDraft.calendarEnabled,
            haPermission: haReady ? haPermission : savedBaselineDraft.haPermission,
            groupEssenceEnabled: (target.targetType == "group" && (botIsGroupAdmin || groupEssenceEnabled))
                ? groupEssenceEnabled
                : savedBaselineDraft.groupEssenceEnabled,
            groupMuteEnabled: (target.targetType == "group" && (botIsGroupAdmin || groupMuteEnabled))
                ? groupMuteEnabled
                : savedBaselineDraft.groupMuteEnabled,
            greetings: canEditSpeakerPlans ? greetings : savedBaselineDraft.greetings
        )
    }

    private var hasConfigChanges: Bool {
        currentConfigDraft.hasChanges(
            comparedTo: savedBaselineDraft,
            isSharedPrivate: target.targetType == "private" && target.contextLink != nil,
            isGroup: target.targetType == "group"
        )
    }

    private var hasContextLinkChanges: Bool {
        ConversationConfigDraft.hasContextLinkChanges(draftGroupId: contextLinkGroupId, target: target)
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if target.targetType == "private" {
                        GroupBox("共享群聊上下文") {
                            VStack(alignment: .leading, spacing: 8) {
                                Picker("关联群聊", selection: $contextLinkGroupId) {
                                    Text("独立私聊").tag("")
                                    ForEach(appState.sortedGroups) { grp in
                                        Text("\(grp.resolvedTitle) · \(grp.targetId)").tag(grp.targetId)
                                    }
                                }
                                .disabled(isSavingContextLink || isSavingConfig)

                                Text("绑定后共用群聊模型上下文与工作区，模型/思考/压缩阈值将锁定跟随群设置。")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)

                                if let contextLinkErrorMessage {
                                    ErrorBannerView(message: contextLinkErrorMessage)
                                }
                                if let contextLinkStatusMessage {
                                    InfoBannerView(message: contextLinkStatusMessage)
                                }

                                if hasContextLinkChanges || isSavingContextLink {
                                    VStack(alignment: .leading, spacing: 8) {
                                        Text(
                                            isSavingContextLink
                                                ? "正在保存关联群聊…"
                                                : (isBusy ? "会话运行或排队中，暂不可保存" : "关联群聊已修改，尚未保存")
                                        )
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(isBusy ? .orange : .accentColor)

                                        HStack(spacing: 8) {
                                            Button("放弃修改") {
                                                discardContextLinkChanges()
                                            }
                                            .buttonStyle(.bordered)
                                            .controlSize(.small)
                                            .disabled(isSavingContextLink)

                                            Spacer(minLength: 0)

                                            Button {
                                                showContextLinkConfirm = true
                                            } label: {
                                                HStack(spacing: 5) {
                                                    if isSavingContextLink {
                                                        ProgressView().controlSize(.mini)
                                                    }
                                                    Text(isSavingContextLink ? "保存中…" : "保存修改")
                                                }
                                            }
                                            .buttonStyle(.borderedProminent)
                                            .controlSize(.small)
                                            .disabled(isSavingContextLink || isSavingConfig || isBusy)
                                        }
                                    }
                                    .padding(8)
                                    .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 8))
                                    .transition(.move(edge: .top).combined(with: .opacity))
                                }
                            }
                            .padding(6)
                            .animation(.snappy(duration: 0.2), value: hasContextLinkChanges || isSavingContextLink)
                        }
                    }

            GroupBox("模型与执行权限") {
                VStack(alignment: .leading, spacing: 10) {
                    Picker("模型", selection: $model) {
                        ForEach(pickerModels) { item in
                            Text(item.displayName ?? item.model).tag(item.model)
                        }
                    }
                    .disabled(isSharedPrivate)
                    .onChange(of: model) { _, _ in
                        guard !isSyncingForm else { return }
                        if !supportedEfforts.contains(where: { $0.reasoningEffort == effort }) {
                            effort = supportedEfforts.first?.reasoningEffort ?? "auto"
                        }
                    }

                    HStack(spacing: 8) {
                        Text(modelCatalogStatusText)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 4)
                        Button {
                            Task { await appState.refreshModelCatalog() }
                        } label: {
                            HStack(spacing: 4) {
                                if appState.isRefreshingModels {
                                    ProgressView().controlSize(.mini)
                                } else {
                                    Image(systemName: "arrow.clockwise")
                                }
                                Text(appState.isRefreshingModels ? "刷新中" : "刷新")
                            }
                        }
                        .controlSize(.mini)
                        .buttonStyle(.bordered)
                        .disabled(appState.isRefreshingModels)
                    }

                    Picker("思考强度", selection: $effort) {
                        ForEach(supportedEfforts, id: \.reasoningEffort) { opt in
                            Text(opt.reasoningEffort).tag(opt.reasoningEffort)
                        }
                    }
                    .disabled(isSharedPrivate)

                    Picker("自动压缩阈值", selection: $contextLimit) {
                        ForEach(appState.gatewayState?.ai?.contextTokenOptions ?? []) { opt in
                            Text(opt.label).tag(opt.value)
                        }
                    }
                    .disabled(isSharedPrivate)

                    if isSharedPrivate {
                        Text("当前私聊正在共享群上下文，模型/思考强度/压缩阈值跟随目标群聊。")
                            .font(.caption)
                            .foregroundStyle(.blue)
                    }

                    Divider()

                    Picker("执行权限", selection: $permissionMode) {
                        ForEach(filteredPermissionOptions) { opt in
                            Text(opt.label).tag(opt.value)
                        }
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(filteredPermissionOptions) { opt in
                            let isSelected = opt.value == permissionMode
                            Text("\(opt.label)：\(opt.description ?? "")")
                                .font(.caption)
                                .fontWeight(isSelected ? .semibold : .regular)
                                .foregroundStyle(isSelected ? (opt.value == "dangerFullAccess" ? Color.orange : Color.primary) : Color.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.leading, 2)

                    Button("管理当前会话的扩展…") {
                        appState.extensionTarget = target.targetType + ":" + target.targetId
                        appState.settingsRequestedTab = "extensions"
                        openSettings()
                    }

                    Toggle("日历与待办自动化权限", isOn: calendarReady ? $calendarEnabled : .constant(false))
                        .font(.callout)
                        .disabled(!calendarReady || isSavingConfig || isSavingContextLink || isBusy)
                    if !calendarReady {
                        permissionHelp("需要为老代授予日历与提醒事项的完全访问权限。")
                    }

                    Picker("智能家居与小爱权限", selection: $haPermission) {
                        ForEach(filteredHaOptions) { opt in
                            Text(opt.label).tag(opt.value)
                        }
                    }
                    .disabled(!haReady || isSavingConfig || isSavingContextLink || isBusy)
                    if !haReady {
                        permissionHelp(appState.homeAssistantReadiness?.reason ?? "网关尚未确认 Home Assistant 连接。")
                    }
                }
                .padding(6)
            }

            if target.targetType == "group" {
                GroupBox {
                    VStack(alignment: .leading, spacing: 8) {
                        Toggle(
                            "允许设置精华消息",
                            isOn: (botIsGroupAdmin || groupEssenceEnabled) ? $groupEssenceEnabled : .constant(false)
                        )
                        .disabled((!botIsGroupAdmin && !groupEssenceEnabled) || isSavingConfig || isSavingContextLink || isBusy)
                        Text("开启后自动在系统提示词中引导机器人将优质或重要消息设为精华，无需每次手动授权。")
                            .font(.caption)
                            .foregroundStyle(.secondary)

                        Toggle(
                            "允许管理群禁言（违反公序良俗酌情禁言）",
                            isOn: (botIsGroupAdmin || groupMuteEnabled) ? $groupMuteEnabled : .constant(false)
                        )
                        .disabled((!botIsGroupAdmin && !groupMuteEnabled) || isSavingConfig || isSavingContextLink || isBusy)
                        Text("开启后自动在系统提示词中引导机器人对违反公序良俗、恶意辱骂或刷屏的普通成员酌情限时禁言（最长 10 分钟）。")
                            .font(.caption)
                            .foregroundStyle(.secondary)

                        if !botIsGroupAdmin {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("当前机器人在本群身份为「\(target.botRoleLabel)」，设为群管理员后点击右侧或顶部刷新即可开启上述权限。")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                                Button("立即刷新群身份") {
                                    Task { await appState.refreshNow(forceMetadata: true) }
                                }
                                .buttonStyle(.link)
                                .controlSize(.small)
                            }
                        }
                    }
                    .padding(6)
                } label: {
                    HStack {
                        Text("群管理员自主权限")
                        Spacer()
                        StatusPill(text: target.botRoleLabel, color: botIsGroupAdmin ? .green : .secondary)
                    }
                }
            }

            GroupBox("小爱定时播报 (\(greetings.count))") {
                VStack(alignment: .leading, spacing: 8) {
                    if haPermission == "disabled", haReady {
                        Text("先开启本会话的智能家居权限，再设置播报。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else if !speakerReady {
                        permissionHelp(appState.homeAssistantReadiness?.reason ?? "网关尚未确认可用的小爱播报设备。")
                    }

                    VStack(alignment: .leading, spacing: 10) {
                        ForEach($greetings) { $plan in
                            SpeakerGreetingEditor(plan: $plan, weatherCity: weatherCity) {
                                let id = plan.id
                                greetings.removeAll { $0.id == id }
                            }
                        }
                        Button {
                            let newId = "plan-\(UUID().uuidString.lowercased())"
                            greetings.append(SpeakerGreetingPlan(id: newId, time: "08:00", days: [1, 2, 3, 4, 5], enabled: false, weather: false))
                        } label: {
                            Label("添加播报计划", systemImage: "plus")
                        }
                        .controlSize(.small)
                        .disabled(greetings.count >= 32)
                    }
                    .disabled(!canEditSpeakerPlans || isSavingConfig || isSavingContextLink || isBusy)
                }
                .padding(6)
            }

            if let errorMessage {
                ErrorBannerView(message: errorMessage)
            }
            if let statusMessage {
                InfoBannerView(message: statusMessage)
            }
                }
                .padding(12)
            }

            if hasConfigChanges || isSavingConfig {
                VStack(alignment: .leading, spacing: 8) {
                    Divider()
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 6) {
                            Image(systemName: hasMissingWeekdays ? "exclamationmark.triangle.fill" : (isBusy ? "clock.fill" : "pencil.circle.fill"))
                                .foregroundStyle(hasMissingWeekdays ? .red : (isBusy ? .orange : Color.accentColor))
                            Text(configActionBarHint)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(hasMissingWeekdays ? .red : (isBusy ? .orange : .secondary))
                        }

                        HStack(spacing: 8) {
                            Button("放弃修改") {
                                discardConfigChanges()
                            }
                            .buttonStyle(.bordered)
                            .disabled(isSavingConfig)

                            Spacer(minLength: 0)

                            Button {
                                Task { await saveConfig() }
                            } label: {
                                HStack(spacing: 5) {
                                    if isSavingConfig {
                                        ProgressView().controlSize(.mini)
                                    }
                                    Text(isSavingConfig ? "保存中…" : "保存修改")
                                }
                            }
                            .buttonStyle(.borderedProminent)
                            .disabled(isSavingConfig || isSavingContextLink || isBusy || hasMissingWeekdays)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(.bar)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.snappy(duration: 0.22), value: hasConfigChanges || isSavingConfig)
        .onAppear { syncAllFromTarget() }
        .onChange(of: target.id) { _, _ in syncAllFromTarget() }
        .onChange(of: target.effectiveConfig) { _, _ in
            if !hasConfigChanges && !isSavingConfig {
                syncConfigFromTarget(clearMessages: false)
            }
        }
        .onChange(of: target.contextLink?.groupId) { _, _ in
            if !hasContextLinkChanges && !isSavingContextLink {
                contextLinkGroupId = target.contextLink?.groupId ?? ""
            }
        }
        .confirmationDialog(
            "确认更改共享群聊上下文？",
            isPresented: $showContextLinkConfirm,
            titleVisibility: .visible
        ) {
            Button("确认保存") {
                Task { await saveContextLink() }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text(contextLinkGroupId.isEmpty
                 ? "解除关联后将恢复原独立私聊会话；已进入群上下文的内容不会从群会话中抹除。"
                 : "绑定后该私聊将与所选群共用模型上下文与工作区；原私聊会话会搁置保留。")
        }
    }

    private var configActionBarHint: String {
        if isSavingConfig { return "正在保存会话参数…" }
        if hasMissingWeekdays { return "每条播报至少需要选择一个星期" }
        if isBusy { return "会话运行或排队中，暂不可保存" }
        return "有未保存的参数修改"
    }

    private func permissionHelp(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(text).font(.caption).foregroundStyle(.secondary)
            Button("打开智能家居与权限设置") {
                appState.settingsRequestedTab = "permissions"
                openSettings()
            }
            .buttonStyle(.link)
            .controlSize(.small)
        }
    }

    private var filteredPermissionOptions: [PermissionOption] {
        (appState.gatewayState?.ai?.permissionModeOptions ?? [])
            .filter { $0.targetTypes?.contains(target.targetType) ?? true }
    }

    private var filteredHaOptions: [PermissionOption] {
        (appState.gatewayState?.ai?.homeAssistantPermissionOptions ?? [])
            .filter { $0.targetTypes?.contains(target.targetType) ?? true }
    }

    private func syncAllFromTarget() {
        syncConfigFromTarget(clearMessages: true)
        contextLinkGroupId = target.contextLink?.groupId ?? ""
        contextLinkStatusMessage = nil
        contextLinkErrorMessage = nil
    }

    private func syncConfigFromTarget(clearMessages: Bool) {
        let draft = ConversationConfigDraft(target: target, aiDefaults: appState.gatewayState?.ai)
        applyConfigDraft(draft)
        baselineDraft = draft
        if clearMessages {
            statusMessage = nil
            errorMessage = nil
        }
    }

    private func applyConfigDraft(_ draft: ConversationConfigDraft) {
        isSyncingForm = true
        model = draft.model
        effort = draft.effort
        contextLimit = draft.contextLimit
        permissionMode = draft.permissionMode
        calendarEnabled = draft.calendarEnabled
        haPermission = draft.haPermission
        groupEssenceEnabled = draft.groupEssenceEnabled
        groupMuteEnabled = draft.groupMuteEnabled
        greetings = draft.greetings
        Task { @MainActor in
            isSyncingForm = false
        }
    }

    private func discardConfigChanges() {
        applyConfigDraft(savedBaselineDraft)
        errorMessage = nil
        statusMessage = nil
    }

    private func discardContextLinkChanges() {
        contextLinkGroupId = target.contextLink?.groupId ?? ""
        contextLinkErrorMessage = nil
        contextLinkStatusMessage = nil
    }

    private func saveConfig() async {
        guard !hasMissingWeekdays else { return }
        isSavingConfig = true
        errorMessage = nil
        statusMessage = nil
        defer { isSavingConfig = false }
        let draft = currentConfigDraft
        let payload = AgentConfig(
            model: draft.model,
            reasoningEffort: draft.effort,
            contextTokenLimit: draft.contextLimit,
            workingMode: "agent",
            permissionMode: draft.permissionMode,
            calendarRemindersEnabled: calendarReady ? draft.calendarEnabled : target.agentConfig?.calendarRemindersEnabled ?? false,
            homeAssistantPermission: haReady ? draft.haPermission : target.agentConfig?.homeAssistantPermission ?? "owner",
            groupEssenceEnabled: target.targetType == "group" ? draft.groupEssenceEnabled : false,
            groupMuteEnabled: target.targetType == "group" ? draft.groupMuteEnabled : false,
            speakerGreetings: canEditSpeakerPlans ? draft.greetings : target.agentConfig?.speakerGreetings
        )
        do {
            try await appState.apiClient.saveConfig(targetType: target.targetType, targetId: target.targetId, config: payload)
            baselineDraft = draft
            statusMessage = "已保存；将从下一轮对话生效。"
            await appState.refreshNow()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func saveContextLink() async {
        isSavingContextLink = true
        contextLinkErrorMessage = nil
        contextLinkStatusMessage = nil
        defer { isSavingContextLink = false }
        do {
            try await appState.apiClient.setContextLink(
                privateId: target.targetId,
                groupId: contextLinkGroupId.isEmpty ? nil : contextLinkGroupId
            )
            contextLinkStatusMessage = "上下文关联已更新。"
            await appState.refreshNow()
        } catch {
            contextLinkErrorMessage = error.localizedDescription
        }
    }
}

private struct SpeakerGreetingEditor: View {
    @Binding var plan: SpeakerGreetingPlan
    let weatherCity: String?
    let remove: () -> Void

    private static let weekdays = [
        (1, "一"), (2, "二"), (3, "三"), (4, "四"), (5, "五"), (6, "六"), (0, "日")
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                DatePicker("播报时间", selection: $plan.timeSelection, displayedComponents: [.hourAndMinute])
                    .datePickerStyle(.stepperField)
                    .environment(\.timeZone, SpeakerGreetingPlan.timeZone)
                    .environment(\.locale, Locale(identifier: "en_GB"))
                    .accessibilityHint("北京时间")
                Spacer(minLength: 0)
                Button(role: .destructive, action: remove) {
                    Image(systemName: "trash")
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("删除播报计划")
            }

            Text("每周重复 · 北京时间")
                .font(.caption)
                .foregroundStyle(.secondary)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 3), count: 7), spacing: 3) {
                ForEach(Self.weekdays, id: \.0) { day, name in
                    Toggle(name, isOn: weekday(day))
                        .toggleStyle(.button)
                        .controlSize(.small)
                        .accessibilityLabel("星期\(name)")
                }
            }
            if plan.days.isEmpty {
                Text("至少选择一天才能保存。")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }

            Toggle("启用", isOn: $plan.enabled)
            Toggle(weatherCity.map { "播报\($0)天气" } ?? "播报天气", isOn: $plan.weather)
                .disabled(weatherCity == nil)
            if weatherCity == nil {
                Text("请在智能家居设置中填写天气城市。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(8)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 6))
    }

    private func weekday(_ day: Int) -> Binding<Bool> {
        Binding(
            get: { plan.days.contains(day) },
            set: { plan.setWeekday(day, selected: $0) }
        )
    }
}

// MARK: - Tab B: 通知订阅

private struct ConversationSubscriptionsTab: View {
    let target: ConversationTarget
    @Bindable var appState: AppState

    @State private var showFormSheet = false
    @State private var editingSubscription: SubscriptionItem?
    @State private var errorMessage: String?

    private var subscriptions: [SubscriptionItem] {
        target.subscriptions ?? []
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("已订阅通知源 (\(subscriptions.count))")
                    .font(.headline)
                Spacer()
                Button {
                    editingSubscription = nil
                    showFormSheet = true
                } label: {
                    Label("新增", systemImage: "plus")
                }
                .controlSize(.small)
            }

            if subscriptions.isEmpty {
                Text("当前会话尚未订阅任何只读通知源群。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 12)
            } else {
                ForEach(subscriptions) { sub in
                    let isRetryingThis = appState.isRetryingSubscription(sub.id)
                    let isRetryDisabled = appState.isTargetBusy(target)
                        || appState.isRetryingConversation(target)
                        || isRetryingThis
                    GroupBox {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 6) {
                                Text(sub.resolvedSourceName)
                                    .font(.callout.weight(.semibold))
                                Spacer()
                                if sub.enabled && sub.hasError {
                                    StatusPill(text: "失败", color: .red, systemImage: "exclamationmark.triangle.fill")
                                }
                                StatusPill(text: sub.enabled ? "已启用" : "已停用", color: sub.enabled ? .green : .secondary)
                            }
                            Text("来源群号：\(sub.sourceGroupId)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text("范围：\(sub.intakeMode == "ADMIN_ONLY" ? "仅群管触发" : "全部消息") · 等待 \(String(format: "%.1f", sub.collectionDelayMinutes)) 分钟")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            if let pending = sub.state?.pendingCount, pending > 0 {
                                Text("待汇总消息：\(pending) 条")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                            }
                            if let err = sub.trimmedLastError {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(err)
                                        .font(.caption)
                                        .foregroundStyle(.red)
                                        .textSelection(.enabled)
                                    if let errAt = sub.state?.lastErrorAt, !errAt.isEmpty {
                                        Text("失败时间：\(DateFormatting.shortTime(errAt))")
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                .padding(8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
                            }
                            HStack(spacing: 8) {
                                if sub.enabled && sub.hasError {
                                    RetryActionButton(
                                        title: "重试",
                                        isRetrying: isRetryingThis,
                                        isDisabled: isRetryDisabled,
                                        controlSize: .small
                                    ) {
                                        Task { await appState.retrySubscription(sub) }
                                    }
                                    .help("重试此消息订阅")
                                }
                                Button("编辑") {
                                    editingSubscription = sub
                                    showFormSheet = true
                                }
                                .controlSize(.small)
                                Spacer()
                                Button("删除", role: .destructive) {
                                    Task { await deleteSubscription(sub.id) }
                                }
                                .controlSize(.small)
                            }
                        }
                        .padding(4)
                    }
                }
            }

            if let errorMessage {
                ErrorBannerView(message: errorMessage)
            }
        }
        .padding(12)
        .sheet(isPresented: $showFormSheet) {
            SubscriptionEditorSheet(target: target, existing: editingSubscription, appState: appState)
        }
    }

    private func deleteSubscription(_ id: String) async {
        errorMessage = nil
        do {
            try await appState.apiClient.deleteSubscription(id: id)
            await appState.refreshNow()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct SubscriptionEditorSheet: View {
    let target: ConversationTarget
    let existing: SubscriptionItem?
    @Bindable var appState: AppState
    @Environment(\.dismiss) private var dismiss

    @State private var sourceGroupId: String = ""
    @State private var intakeMode: String = "ADMIN_ONLY"
    @State private var delayMinutes: Double = 10
    @State private var enabled: Bool = true
    @State private var isSaving = false
    @State private var errorMessage: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(existing == nil ? "新增通知源订阅" : "编辑通知源订阅")
                .font(.headline)

            Form {
                if let candidates = appState.gatewayState?.qq?.availableSourceGroups, !candidates.isEmpty {
                    Picker("选择来源群", selection: $sourceGroupId) {
                        Text("请选择来源群").tag("")
                        ForEach(candidates) { cand in
                            Text("\(cand.groupName ?? "未命名群") · \(cand.groupId)").tag(cand.groupId)
                        }
                    }
                }
                TextField("来源 QQ 群号", text: $sourceGroupId)
                Picker("消息范围", selection: $intakeMode) {
                    Text("群管触发（附带上下文）").tag("ADMIN_ONLY")
                    Text("全部消息").tag("ALL")
                }
                TextField("最后消息后等待（分钟，0.1–1440）", value: $delayMinutes, format: .number)
                Toggle("启用订阅", isOn: $enabled)
            }
            .formStyle(.grouped)

            if let errorMessage {
                ErrorBannerView(message: errorMessage)
            }

            HStack {
                Spacer()
                Button("取消") { dismiss() }
                Button("保存订阅") {
                    Task { await save() }
                }
                .buttonStyle(.borderedProminent)
                .disabled(sourceGroupId.trimmingCharacters(in: .whitespaces).isEmpty || isSaving)
            }
        }
        .padding(20)
        .frame(width: 440)
        .onAppear {
            if let existing {
                sourceGroupId = existing.sourceGroupId
                intakeMode = existing.intakeMode
                delayMinutes = existing.collectionDelayMinutes
                enabled = existing.enabled
            } else if let first = appState.gatewayState?.qq?.availableSourceGroups?.first {
                sourceGroupId = first.groupId
            }
        }
    }

    private func save() async {
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }
        do {
            _ = try await appState.apiClient.upsertSubscription(
                id: existing?.id,
                targetType: target.targetType,
                targetId: target.targetId,
                sourceGroupId: sourceGroupId.trimmingCharacters(in: .whitespacesAndNewlines),
                intakeMode: intakeMode,
                collectionDelayMinutes: min(1440, max(0.1, delayMinutes)),
                enabled: enabled
            )
            await appState.refreshNow()
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - Tab C: 会话状态与维护

private struct ConversationMaintenanceTab: View {
    let target: ConversationTarget
    @Bindable var appState: AppState

    @State private var actionStatus: String?
    @State private var errorMessage: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            GroupBox("会话状态") {
                Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 6) {
                    GridRow {
                        Text("threadId").foregroundStyle(.secondary)
                        Text(target.threadId ?? "—").textSelection(.enabled).font(.caption.monospaced())
                    }
                    GridRow {
                        Text("会话锁").foregroundStyle(.secondary)
                        Text(target.threadLock?.status ?? "—")
                    }
                    GridRow {
                        Text("创建时间").foregroundStyle(.secondary)
                        Text(DateFormatting.shortTime(target.threadCreatedAt))
                    }
                    GridRow {
                        Text("最近活动").foregroundStyle(.secondary)
                        Text(DateFormatting.shortTime(target.lastActivityAt))
                    }
                    GridRow {
                        Text("待处理消息").foregroundStyle(.secondary)
                        Text("\(target.pendingCount ?? 0)")
                    }
                    GridRow {
                        Text("Worker").foregroundStyle(.secondary)
                        Text(target.activeReply?.status ?? "idle")
                    }
                    GridRow {
                        Text("Trigger").foregroundStyle(.secondary)
                        Text(target.pendingTrigger?.reason ?? "—")
                    }
                }
                .font(.caption)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(6)
            }

            VStack(spacing: 8) {
                Button("查看会话 ID") {
                    Task { await runAction("session") }
                }
                .frame(maxWidth: .infinity)
                if target.hasAnyConversationError {
                    RetryActionButton(
                        title: "重试待处理消息",
                        isRetrying: appState.isRetryingConversation(target),
                        isDisabled: appState.isTargetBusy(target),
                        fullWidth: true
                    ) {
                        Task { await appState.retryConversation(target) }
                    }
                } else {
                    Button {
                        Task { await appState.retryConversation(target) }
                    } label: {
                        HStack(spacing: 5) {
                            if appState.isRetryingConversation(target) {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "arrow.clockwise")
                            }
                            Text(appState.isRetryingConversation(target) ? "正在重试…" : "重试待处理消息")
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .disabled(appState.isTargetBusy(target) || appState.isRetryingConversation(target))
                }
                Button("新建当前会话（清空工作区与记录）", role: .destructive) {
                    appState.pendingResetTarget = target
                }
                .frame(maxWidth: .infinity)
                .disabled(appState.isTargetBusy(target) || (target.targetType == "private" && target.contextLink != nil))
            }

            if let actionStatus {
                InfoBannerView(message: actionStatus)
            }
            if let errorMessage {
                ErrorBannerView(message: errorMessage)
            }

            Divider()

            GroupBox("删除会话与数据清理") {
                VStack(alignment: .leading, spacing: 8) {
                    Text("从网关白名单删除该会话，并彻底清空其工作目录、本地聊天记录、缓存媒体与 WorkBuddy 会话历史（不会退群或删好友）。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Button("删除网关会话…", role: .destructive) {
                        appState.pendingDeleteTarget = target
                    }
                    .frame(maxWidth: .infinity)
                    .disabled(appState.isTargetBusy(target) || target.contextLink != nil)
                }
                .padding(6)
            }
        }
        .padding(12)
    }

    private func runAction(_ action: String) async {
        errorMessage = nil
        actionStatus = nil
        do {
            try await appState.apiClient.performTargetAction(targetType: target.targetType, targetId: target.targetId, action: action)
            actionStatus = "已提交操作：\(action)"
            await appState.refreshNow()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - Tab D: 本轮用量与诊断

private struct ConversationDiagnosticsTab: View {
    let target: ConversationTarget
    @Bindable var appState: AppState

    @State private var detailedDiagnostics: TurnDiagnosticsSnapshot?
    @State private var isLoadingPreview = false
    @State private var errorMessage: String?

    private var diag: TurnDiagnosticsSnapshot? {
        detailedDiagnostics ?? target.diagnostics
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            GroupBox("SDK 用量指标") {
                Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 6) {
                    metricRow("模型启动次数", diag?.requests.map(String.init))
                    metricRow("本轮工具调用", diag?.toolCalls.map(String.init))
                    metricRow("输入 Token", diag?.usage?.inputTokens.map { $0.formatted() })
                    metricRow("缓存读取", diag?.usage?.cachedTokens.map { $0.formatted() })
                    metricRow("缓存写入", diag?.usage?.cacheCreationTokens.map { $0.formatted() })
                    metricRow("输出 Token", diag?.usage?.outputTokens.map { $0.formatted() })
                    metricRow("SDK 轮次", diag?.usage?.modelCalls.map(String.init))
                    metricRow("本轮消息字符", diag?.inputChars.map { $0.formatted() })
                    metricRow("视觉图片数", diag?.imageCount.map(String.init))
                    metricRow("首段文字耗时", diag?.firstTextMs.map { String(format: "%.1f 秒", $0 / 1000) })
                }
                .font(.caption)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(6)
            }

            Button {
                Task { await loadPreview() }
            } label: {
                Text(isLoadingPreview ? "正在拉取…" : "拉取最新提交内容预览")
                    .frame(maxWidth: .infinity)
            }
            .disabled(isLoadingPreview)

            if let errorMessage {
                ErrorBannerView(message: errorMessage)
            }

            GroupBox("本轮实际提交文本预览") {
                ScrollView {
                    Text(previewText)
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(6)
                }
                .frame(minHeight: 160, maxHeight: 320)
            }
        }
        .padding(12)
        .onChange(of: target.id) { _, _ in
            detailedDiagnostics = nil
            errorMessage = nil
        }
    }

    private var previewText: String {
        if let preview = detailedDiagnostics?.inputPreview, !preview.isEmpty {
            return preview + (detailedDiagnostics?.inputTruncated == true ? "\n（预览截断至 32,000 字符）" : "")
        }
        if diag?.stage == "complete" {
            return "本轮已正常完成，输入正文已清理。"
        }
        return "点击上方按钮可按需读取本轮提交文本预览（不含系统提示词）。"
    }

    @ViewBuilder
    private func metricRow(_ label: String, _ value: String?) -> some View {
        GridRow {
            Text(label).foregroundStyle(.secondary)
            Text(value ?? "未提供").monospacedDigit()
        }
    }

    private func loadPreview() async {
        isLoadingPreview = true
        errorMessage = nil
        defer { isLoadingPreview = false }
        do {
            detailedDiagnostics = try await appState.apiClient.fetchDiagnostics(
                targetType: target.targetType,
                targetId: target.targetId
            )
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
