import SwiftUI

struct ConversationView: View {
    let target: ConversationTarget
    @Bindable var appState: AppState

    private var shouldShowErrorUI: Bool {
        target.hasAnyConversationError && target.activeReply?.running != true
    }

    private var isRetryingTarget: Bool {
        appState.isRetryingConversation(target)
    }

    private var isAnySubscriptionRetrying: Bool {
        target.failedSubscriptions.contains { appState.isRetryingSubscription($0.id) }
    }

    private var isRetryDisabled: Bool {
        appState.isTargetBusy(target) || isRetryingTarget || isAnySubscriptionRetrying
    }

    var body: some View {
        VStack(spacing: 0) {
            ConversationHeaderView(target: target, appState: appState)
            Divider()

            ConversationTimelineView(
                target: target,
                appState: appState,
                shouldShowErrorUI: shouldShowErrorUI,
                isRetryingTarget: isRetryingTarget,
                isRetryDisabled: isRetryDisabled
            )

            if shouldShowErrorUI {
                ConversationErrorRetryBanner(
                    target: target,
                    isRetrying: isRetryingTarget,
                    isRetryDisabled: isRetryDisabled
                ) {
                    Task { await appState.retryConversation(target) }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
            }

            Divider()
            ConversationComposerBar(targetTitle: target.resolvedTitle, appState: appState)
        }
    }
}

private func conversationActivityDescription(for target: ConversationTarget) -> String {
    if let active = target.activeReply {
        if active.waiting == true {
            return "正在等待后续消息…"
        }
        if active.uploading == true {
            return "正在上传文件或图片…"
        }
        if active.running == true {
            switch target.diagnostics?.stage {
            case "tool":
                return "正在执行工具：\(target.diagnostics?.toolName ?? "Agent 工具")"
            case "compacting":
                return "正在自动压缩上下文…"
            case "recovering":
                return "上游瞬时波动，正在恢复本轮…"
            case "text", "response":
                return "正在生成回复…"
            default:
                return "正在思考…"
            }
        }
    }
    if let trigger = target.pendingTrigger?.reason {
        return "待触发（\(trigger)）"
    }
    if target.hasSubscriptionErrors {
        return target.failedSubscriptions.count == 1
            ? "消息订阅执行失败（可重试）"
            : "\(target.failedSubscriptions.count) 个消息订阅执行失败（可重试）"
    }
    if target.hasAnyConversationError {
        return "消息处理出错（可重试）"
    }
    if (target.pendingCount ?? 0) > 0 {
        return "有 \(target.pendingCount ?? 0) 条消息等待处理"
    }
    return "等待消息"
}

private struct ConversationHeaderView: View {
    let target: ConversationTarget
    let appState: AppState

    private var isRunning: Bool {
        target.activeReply?.running == true || target.busy == true
    }

    private var shouldShowErrorUI: Bool {
        target.hasAnyConversationError && target.activeReply?.running != true
    }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(target.resolvedTitle)
                        .font(.title3.weight(.semibold))
                    Text(target.targetType == "private" ? "私聊 · \(target.targetId)" : "群聊 · \(target.targetId)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    if let link = target.contextLink {
                        StatusPill(
                            text: "共享群 \(link.groupName ?? link.groupId ?? "")",
                            color: .blue,
                            systemImage: "link"
                        )
                    }
                }
                HStack(spacing: 8) {
                    if isRunning {
                        ProgressView().controlSize(.mini)
                    } else if shouldShowErrorUI {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.caption2)
                            .foregroundStyle(.red)
                    }
                    Text(conversationActivityDescription(for: target))
                        .font(.caption)
                        .foregroundStyle(shouldShowErrorUI ? .red : .secondary)
                }
            }

            Spacer()

            Toggle(
                "允许回复",
                isOn: Binding(
                    get: { target.replyEnabled },
                    set: { newValue in
                        Task { await appState.toggleReplyEnabled(newValue, target: target) }
                    }
                )
            )
            .toggleStyle(.switch)
            .controlSize(.small)

            Button {
                appState.pendingResetTarget = target
            } label: {
                Label("新建会话", systemImage: "arrow.counterclockwise")
            }
            .controlSize(.small)
            .buttonStyle(.bordered)
            .disabled(isRunning || (target.targetType == "private" && target.contextLink != nil))
            .help("清空旧会话的工作目录、聊天记录与上下文并新建会话")

            Button(role: .destructive) {
                appState.pendingDeleteTarget = target
            } label: {
                Label("删除会话", systemImage: "trash")
            }
            .controlSize(.small)
            .buttonStyle(.bordered)
            .disabled(isRunning || target.contextLink != nil)
            .help(target.contextLink != nil ? "请先在右侧操作栏解除共享群聊上下文关联，再删除会话" : "从白名单删除并清理工作目录与记录")

            Button(role: .destructive) {
                Task { await appState.cancelCurrentTurn() }
            } label: {
                Label("立即终止", systemImage: "stop.circle.fill")
            }
            .disabled(!isRunning)
            .controlSize(.small)
            .buttonStyle(.bordered)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.bar)
    }
}

private struct ConversationTimelineView: View {
    let target: ConversationTarget
    @Bindable var appState: AppState
    let shouldShowErrorUI: Bool
    let isRetryingTarget: Bool
    let isRetryDisabled: Bool

    @State private var autoScrollPinned = true
    @State private var showJumpToLatest = false
    @State private var lastAutoScrollAt: Date = .distantPast

    private var timelineMessages: [ConversationMessage] {
        target.messageTimeline ?? target.pendingMessages ?? []
    }

    private var isActiveReplyVisible: Bool {
        if let active = target.activeReply {
            return active.running == true || active.uploading == true || !(active.text ?? "").isEmpty
        }
        return false
    }

    var body: some View {
        ScrollViewReader { proxy in
            timelineContainer(proxy: proxy)
                .onChange(of: timelineMessages.count) { _, _ in
                    if autoScrollPinned {
                        scrollToBottom(proxy: proxy, animated: true)
                    } else if #available(macOS 15.0, *) {
                        if !showJumpToLatest {
                            showJumpToLatest = true
                        }
                    }
                }
                .onChange(of: target.activeReply?.text) { _, _ in
                    if autoScrollPinned {
                        scrollToBottomThrottled(proxy: proxy)
                    }
                }
                .onChange(of: shouldShowErrorUI) { _, isVisible in
                    if isVisible && autoScrollPinned {
                        scrollToBottom(proxy: proxy, animated: true)
                    }
                }
        }
    }

    @ViewBuilder
    private func timelineContainer(proxy: ScrollViewProxy) -> some View {
        if #available(macOS 15.0, *) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    timelineContent
                }
                .padding(16)
            }
            .onScrollGeometryChange(for: Bool.self) { geo in
                let distanceToBottom = geo.contentSize.height - (geo.contentOffset.y + geo.containerSize.height)
                return distanceToBottom <= 44
            } action: { oldAtBottom, newAtBottom in
                guard oldAtBottom != newAtBottom else { return }
                if autoScrollPinned != newAtBottom {
                    autoScrollPinned = newAtBottom
                }
                let shouldShow = !newAtBottom
                if showJumpToLatest != shouldShow {
                    showJumpToLatest = shouldShow
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if showJumpToLatest {
                    jumpToLatestButton(proxy: proxy)
                }
            }
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    timelineContent
                }
                .padding(16)
            }
            .overlay(alignment: .bottomTrailing) {
                if !timelineMessages.isEmpty || isActiveReplyVisible {
                    jumpToLatestButton(proxy: proxy)
                }
            }
        }
    }

    @ViewBuilder
    private var timelineContent: some View {
        if let lastReply = target.lastCompletedReply,
           let text = lastReply.text, !text.isEmpty {
            LastCompletedReplyCard(agentName: appState.agentName, reply: lastReply)
        }

        if timelineMessages.isEmpty && target.activeReply?.running != true && !shouldShowErrorUI {
            ContentUnavailableView(
                "当前暂无待处理消息",
                systemImage: "tray",
                description: Text("新到达的 QQ 消息会实时显示在此处；可在下方以 OWNER 身份直接发送指令。")
            )
            .padding(.top, 40)
        } else if !timelineMessages.isEmpty {
            ForEach(timelineMessages) { msg in
                MessageBubbleCard(message: msg, agentName: appState.agentName)
                    .id(msg.id)
            }
        }

        if let active = target.activeReply,
           (active.running == true || active.uploading == true || !(active.text ?? "").isEmpty) {
            ActiveReplyCard(
                agentName: appState.agentName,
                active: active,
                statusText: conversationActivityDescription(for: target)
            )
            .id("active-reply-anchor")
        }

        if shouldShowErrorUI {
            ConversationFailureCard(
                target: target,
                appState: appState,
                isRetryingTarget: isRetryingTarget,
                isRetryDisabled: isRetryDisabled
            )
            .id("conversation-failure-card")
        }

        Color.clear
            .frame(height: 1)
            .id("bottom-anchor")
    }

    private func jumpToLatestButton(proxy: ScrollViewProxy) -> some View {
        Button {
            autoScrollPinned = true
            showJumpToLatest = false
            scrollToBottom(proxy: proxy, animated: true)
        } label: {
            Label("回到最新消息", systemImage: "arrow.down.circle.fill")
                .font(.callout.weight(.medium))
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(.regularMaterial, in: Capsule())
                .shadow(radius: 3)
        }
        .buttonStyle(.plain)
        .padding(16)
    }

    private func scrollToBottom(proxy: ScrollViewProxy, animated: Bool) {
        lastAutoScrollAt = Date()
        if animated {
            withAnimation {
                proxy.scrollTo("bottom-anchor", anchor: .bottom)
            }
        } else {
            proxy.scrollTo("bottom-anchor", anchor: .bottom)
        }
    }

    private func scrollToBottomThrottled(proxy: ScrollViewProxy) {
        let now = Date()
        guard now.timeIntervalSince(lastAutoScrollAt) >= 0.25 else { return }
        lastAutoScrollAt = now
        proxy.scrollTo("bottom-anchor", anchor: .bottom)
    }
}

private struct ConversationComposerBar: View {
    let targetTitle: String
    let appState: AppState

    @State private var draftMessage = ""

    var body: some View {
        HStack(alignment: .bottom, spacing: 10) {
            TextEditor(text: $draftMessage)
                .font(.body)
                .frame(minHeight: 44, maxHeight: 110)
                .padding(6)
                .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 8))
                .overlay(alignment: .topLeading) {
                    if draftMessage.isEmpty {
                        Text("以 OWNER 身份向 \(targetTitle) 发送消息或控制指令（⌘↩ 发送）")
                            .font(.callout)
                            .foregroundStyle(.tertiary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 10)
                            .allowsHitTesting(false)
                    }
                }
                .onKeyPress(keys: [.return]) { press in
                    if press.modifiers.contains(.command) {
                        sendDraft()
                        return .handled
                    }
                    return .ignored
                }

            Button {
                sendDraft()
            } label: {
                Label("发送", systemImage: "paperplane.fill")
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.return, modifiers: .command)
            .disabled(draftMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(12)
    }

    private func sendDraft() {
        let text = draftMessage.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draftMessage = ""
        Task { await appState.sendOwnerMessage(text: text) }
    }
}

private struct LastCompletedReplyCard: View {
    let agentName: String
    let reply: CompletedReplySummary

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Label("\(agentName) 上一条已发回复", systemImage: "checkmark.message")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                Text(reply.displayTime ?? DateFormatting.shortTime(reply.sentAt))
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                if reply.recalled == true {
                    StatusPill(text: "已撤回", color: .orange)
                }
            }
            Text(reply.text ?? "")
                .font(.callout)
                .textSelection(.enabled)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.green.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    }
}

private struct MessageBubbleCard: View {
    let message: ConversationMessage
    let agentName: String

    private var isOutgoing: Bool { message.direction == "outgoing" }
    private var isOwner: Bool { message.trust == "OWNER" }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(isOutgoing ? agentName : (message.senderName ?? message.senderId ?? "成员"))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(isOwner ? .blue : (isOutgoing ? .green : .primary))
                if isOwner {
                    StatusPill(text: "OWNER", color: .blue)
                } else if message.senderRole == "owner" || message.senderRole == "admin" {
                    StatusPill(text: message.senderRole == "owner" ? "群主" : "管理", color: .purple)
                }
                if message.mentionedBot == true {
                    StatusPill(text: "提及", color: .orange)
                }
                if message.recalled == true {
                    StatusPill(text: "已撤回", color: .red)
                }
                Spacer()
                Text(message.displayTime ?? DateFormatting.shortTime(message.timestamp))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }

            if let quoted = message.quotedMessage {
                VStack(alignment: .leading, spacing: 2) {
                    Text("引用 \(quoted.senderName ?? quoted.senderId ?? "消息")：")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(.secondary)
                    Text(quoted.text ?? "")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(3)
                }
                .padding(6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 6))
            } else if let quoteErr = message.quoteError {
                Text("引用：\(quoteErr)")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }

            if let text = message.text, !text.isEmpty {
                Text(text)
                    .font(.body)
                    .textSelection(.enabled)
            }

            if let images = message.images, !images.isEmpty {
                Label("附带 \(images.count) 张图片", systemImage: "photo")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let attachments = message.attachments, !attachments.isEmpty {
                ForEach(Array(attachments.enumerated()), id: \.offset) { _, file in
                    Label(file.fileName ?? file.name ?? "附件", systemImage: "doc")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            isOutgoing ? Color.accentColor.opacity(0.10) : Color.secondary.opacity(0.08),
            in: RoundedRectangle(cornerRadius: 10)
        )
    }
}

private struct ActiveReplyCard: View {
    let agentName: String
    let active: ActiveReplyState
    let statusText: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                ProgressView().controlSize(.small)
                Text("\(agentName) · \(statusText)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
                Spacer()
            }
            if let text = active.text, !text.isEmpty {
                Text(text)
                    .font(.body)
                    .textSelection(.enabled)
            } else {
                Text("等待模型返回文本…")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .stroke(Color.accentColor.opacity(0.35), lineWidth: 1)
        )
    }
}

private struct ConversationFailureCard: View {
    let target: ConversationTarget
    @Bindable var appState: AppState
    let isRetryingTarget: Bool
    let isRetryDisabled: Bool

    private var failedSubscriptions: [SubscriptionItem] {
        target.failedSubscriptions
    }

    private var showPerSubscriptionRetry: Bool {
        failedSubscriptions.count > 1
            || target.deduplicatedConversationError != nil
            || target.failedDelivery != nil
    }

    private var cardTitle: String {
        if !failedSubscriptions.isEmpty {
            return failedSubscriptions.count > 1
                ? "消息订阅执行失败（\(failedSubscriptions.count) 项）"
                : "消息订阅执行失败"
        }
        if target.failedDelivery != nil {
            return "消息发送未完成"
        }
        return "消息处理出错"
    }

    private var cardSubtitle: String {
        if !failedSubscriptions.isEmpty {
            return "以下来源群通知汇总未能完成，已暂停自动推送；点击下方按钮即可立即重试。"
        }
        if target.failedDelivery != nil {
            return "回复内容已生成，但在发送到 QQ 时失败；点击立即重试可重新补发。"
        }
        return "上一轮消息处理发生异常，点击立即重试可重新拉起处理。"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.title3)
                    .foregroundStyle(.red)
                    .padding(.top, 1)

                VStack(alignment: .leading, spacing: 2) {
                    Text(cardTitle)
                        .font(.headline)
                        .foregroundStyle(.primary)
                    Text(cardSubtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Spacer(minLength: 8)

                StatusPill(text: "需要重试", color: .red, systemImage: "exclamationmark.circle.fill")
            }

            if !failedSubscriptions.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(failedSubscriptions) { sub in
                        failedSubscriptionRow(sub)
                    }
                }
            }

            if let extraError = target.deduplicatedConversationError {
                VStack(alignment: .leading, spacing: 4) {
                    Label("会话执行报错", systemImage: "bubble.left.and.exclamationmark.bubble.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(extraError)
                        .font(.callout)
                        .foregroundStyle(.red)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(10)
                .background(.background.opacity(0.75), in: RoundedRectangle(cornerRadius: 8))
                .overlay(
                    RoundedRectangle(cornerRadius: 8)
                        .stroke(Color.red.opacity(0.2), lineWidth: 1)
                )
            }

            if let delivery = target.failedDelivery {
                HStack(spacing: 8) {
                    Label("待补发记录", systemImage: "paperplane.circle.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.orange)
                    if let failedAt = delivery.failedAt, !failedAt.isEmpty {
                        Text("失败时间：\(DateFormatting.shortTime(failedAt))")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    if let subIds = delivery.subscriptionIds, !subIds.isEmpty {
                        StatusPill(text: "关联 \(subIds.count) 个订阅", color: .orange)
                    }
                    Spacer()
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 8))
            }

            HStack(alignment: .center, spacing: 10) {
                if !target.replyEnabled {
                    Label("当前会话已暂停自动回复，如需立即触发请确认已开启「允许回复」", systemImage: "speaker.slash.fill")
                        .font(.caption)
                        .foregroundStyle(.orange)
                }

                Spacer(minLength: 8)

                RetryActionButton(
                    title: failedSubscriptions.count > 1 ? "立即重试全部" : "立即重试",
                    isRetrying: isRetryingTarget,
                    isDisabled: isRetryDisabled
                ) {
                    Task { await appState.retryConversation(target) }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(Color.red.opacity(0.35), lineWidth: 1.2)
        )
    }

    @ViewBuilder
    private func failedSubscriptionRow(_ sub: SubscriptionItem) -> some View {
        let isRetryingThis = appState.isRetryingSubscription(sub.id)
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Label("来源群：\(sub.resolvedSourceName)", systemImage: "bell.badge.fill")
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(.primary)

                if let pending = sub.state?.pendingCount, pending > 0 {
                    StatusPill(text: "待汇总 \(pending) 条", color: .orange)
                }

                Spacer(minLength: 6)

                if let errAt = sub.state?.lastErrorAt, !errAt.isEmpty {
                    Text(DateFormatting.shortTime(errAt))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }

                if showPerSubscriptionRetry {
                    Button {
                        Task { await appState.retrySubscription(sub) }
                    } label: {
                        HStack(spacing: 4) {
                            if isRetryingThis {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: "arrow.clockwise")
                            }
                            Text(isRetryingThis ? "重试中…" : "重试此订阅")
                        }
                    }
                    .buttonStyle(.bordered)
                    .tint(.orange)
                    .controlSize(.small)
                    .disabled(!sub.enabled || appState.isTargetBusy(target) || isRetryingTarget || isRetryingThis)
                    .help(sub.enabled ? "重试此消息订阅" : "该订阅已停用，请先启用后再重试")
                }
            }

            if let err = sub.trimmedLastError {
                Text(err)
                    .font(.callout)
                    .foregroundStyle(.red)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(10)
        .background(.background.opacity(0.75), in: RoundedRectangle(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8)
                .stroke(Color.red.opacity(0.22), lineWidth: 1)
        )
    }
}

private struct ConversationErrorRetryBanner: View {
    let target: ConversationTarget
    let isRetrying: Bool
    let isRetryDisabled: Bool
    let onRetry: () -> Void

    private var summaryText: String {
        target.primaryErrorSummary ?? "消息处理出错，请点击立即重试"
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)

            Text(summaryText)
                .font(.callout)
                .foregroundStyle(.primary)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)

            RetryActionButton(
                title: "立即重试",
                isRetrying: isRetrying,
                isDisabled: isRetryDisabled,
                controlSize: .small,
                action: onRetry
            )
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.red.opacity(0.11), in: RoundedRectangle(cornerRadius: 8))
        .overlay(
            RoundedRectangle(cornerRadius: 8)
                .stroke(Color.red.opacity(0.3), lineWidth: 1)
        )
    }
}
