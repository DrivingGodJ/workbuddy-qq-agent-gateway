import AppKit
import Foundation
import SwiftUI

enum StickerGallerySection: String, CaseIterable, Identifiable {
    case library = "stickers"
    case trash = "trash"
    case blacklist = "blacklist"

    var id: String { rawValue }
}

struct StickerGalleryView: View {
    @Bindable var appState: AppState
    @State private var section: StickerGallerySection = .library
    @State private var busyId: String?
    @State private var editingSticker: StickerItem?
    @State private var editingUsageText: String = ""
    @State private var confirmEmptyTrash = false
    @State private var actionMessage: String?
    @State private var errorMessage: String?

    private var stickers: StickerCollectionState? {
        appState.gatewayState?.qq?.stickers
    }

    private var syncState: StickerFavoriteSyncState {
        stickers?.resolvedFavoriteSync ?? StickerFavoriteSyncState()
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                headerBar

                // Summary Cards
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                    SummaryMetricCard(
                        title: "已入库",
                        value: "\(stickers?.ready ?? 0) / \(stickers?.collectionLimit ?? 110)",
                        color: .green
                    )
                    SummaryMetricCard(
                        title: "正在识别",
                        value: "\(stickers?.awaitingAi ?? 0)",
                        color: .blue
                    )
                    SummaryMetricCard(
                        title: "等待入库",
                        value: "\(stickers?.awaitingCommit ?? 0)",
                        color: .orange
                    )
                    SummaryMetricCard(
                        title: "识图模型",
                        value: stickers?.labeling?.model ?? "hy3",
                        color: .purple
                    )
                }

                // QQ Favorite Mirror Sync Status Bar
                StickerMirrorSyncBar(
                    syncState: syncState,
                    strictMirrorEnabled: stickers?.strictMirrorAutoPruneRemote ?? true,
                    isBusy: busyId != nil,
                    isReconcilingAction: busyId == "reconcile",
                    onReconcile: {
                        Task { await reconcileFavorites() }
                    },
                    onRetryFailed: { includeSkipped in
                        Task { await retryFailedFavorites(includeSkipped: includeSkipped) }
                    },
                    onCleanQQFavorites: {
                        Task { await cleanBlacklistFavorites() }
                    }
                )

                // Recognition & Curation status
                if let stickers {
                    InfoBannerView(message: curationDescription(stickers.curation), color: .secondary)
                }

                if let actionMessage {
                    InfoBannerView(message: actionMessage) { self.actionMessage = nil }
                }
                if let errorMessage {
                    ErrorBannerView(message: errorMessage) { self.errorMessage = nil }
                }

                sectionToolbar

                sectionContent
            }
            .padding(20)
        }
        .sheet(item: $editingSticker) { sticker in
            VStack(alignment: .leading, spacing: 14) {
                Text("编辑表情使用场景（2–80 字符）")
                    .font(.headline)
                TextField("中文使用场景描述", text: $editingUsageText)
                    .textFieldStyle(.roundedBorder)
                HStack {
                    Spacer()
                    Button("取消") { editingSticker = nil }
                    Button("保存") {
                        Task { await saveUsage(id: sticker.id) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(editingUsageText.trimmingCharacters(in: .whitespacesAndNewlines).count < 2)
                }
            }
            .padding(20)
            .frame(width: 400)
        }
        .confirmationDialog(
            "确认清空 7 天回收站？",
            isPresented: $confirmEmptyTrash,
            titleVisibility: .visible
        ) {
            Button("清空回收站（\(stickers?.resolvedTrashCount ?? 0) 个）", role: .destructive) {
                Task { await emptyTrash() }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("清空后将彻底删除回收站中的本地图片与记录，无法再还原。")
        }
    }

    private var headerBar: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text("表情展示台")
                    .font(.title2.weight(.semibold))
                Text("查看表情库、QQ 收藏镜像同步状态、7 天回收站与黑名单；支持重试同步、还原与彻底清理。")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button {
                Task { await refreshStickers() }
            } label: {
                Label("刷新", systemImage: "arrow.clockwise")
            }
            .controlSize(.small)
            .disabled(busyId != nil)
        }
    }

    private var sectionToolbar: some View {
        HStack(spacing: 12) {
            Picker("分区", selection: $section) {
                Text("表情库 (\((stickers?.items?.count ?? 0) + (stickers?.candidates?.count ?? 0)))")
                    .tag(StickerGallerySection.library)
                Text("回收站 \(stickers?.resolvedTrashRetentionDays ?? 7)天 (\(stickers?.resolvedTrashCount ?? 0))")
                    .tag(StickerGallerySection.trash)
                Text("黑名单 (\(stickers?.resolvedExcludedCount ?? 0))")
                    .tag(StickerGallerySection.blacklist)
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 460)

            Spacer()

            if section == .trash {
                Button("清空回收站", role: .destructive) {
                    confirmEmptyTrash = true
                }
                .disabled(busyId != nil || (stickers?.resolvedTrashCount ?? 0) == 0)
            } else if section == .blacklist {
                Menu("清理本地缓存文件") {
                    Button("强制清理全部本地预览") {
                        Task { await cleanBlacklistFiles(forceAll: true) }
                    }
                    Button("仅清理已过期预览（30 天）") {
                        Task { await cleanBlacklistFiles(forceAll: false) }
                    }
                }
                .disabled(busyId != nil || (stickers?.resolvedExcludedCount ?? 0) == 0)

                Button("清理 QQ 收藏残留", role: .destructive) {
                    Task { await cleanBlacklistFavorites() }
                }
                .disabled(busyId != nil)
            }
        }
    }

    @ViewBuilder
    private var sectionContent: some View {
        switch section {
        case .library:
            librarySectionView
        case .trash:
            trashSectionView
        case .blacklist:
            blacklistSectionView
        }
    }

    @ViewBuilder
    private var librarySectionView: some View {
        if let candidates = stickers?.candidates, !candidates.isEmpty {
            GroupBox("待识别 / 待入库队列 (\(candidates.count))") {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 180), spacing: 12)], spacing: 12) {
                    ForEach(candidates) { cand in
                        StickerCandidateCard(candidate: cand, apiClient: appState.apiClient)
                    }
                }
                .padding(8)
            }
        }

        let items = (stickers?.items ?? []).sorted { ($0.lastSeenAt ?? "") > ($1.lastSeenAt ?? "") }
        if items.isEmpty {
            ContentUnavailableView("暂无已入库表情", systemImage: "face.smiling")
                .padding(.vertical, 30)
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 200), spacing: 12)], spacing: 12) {
                ForEach(items) { item in
                    StickerItemCard(
                        item: item,
                        apiClient: appState.apiClient,
                        isBusy: busyId == item.id,
                        onEdit: {
                            editingSticker = item
                            editingUsageText = item.usage ?? ""
                        },
                        onRetryFavorite: {
                            Task { await retrySingleFavorite(id: item.id) }
                        },
                        onTrash: {
                            Task { await performAction(id: item.id, action: "delete", label: "已移入 7 天回收站") }
                        },
                        onBlacklist: {
                            Task { await performAction(id: item.id, action: "blacklist", label: "已永久拉黑") }
                        }
                    )
                }
            }
        }
    }

    @ViewBuilder
    private var trashSectionView: some View {
        let trashItems = (stickers?.resolvedTrashItems ?? []).sorted { ($0.trashedAt ?? "") > ($1.trashedAt ?? "") }
        if trashItems.isEmpty {
            ContentUnavailableView("回收站为空", systemImage: "trash")
                .padding(.vertical, 30)
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 205), spacing: 12)], spacing: 12) {
                ForEach(trashItems) { item in
                    TrashStickerCard(
                        item: item,
                        apiClient: appState.apiClient,
                        isBusy: busyId == item.id,
                        onRestore: {
                            Task { await restoreTrashed(id: item.id) }
                        },
                        onPurge: {
                            Task { await purgeTrashed(id: item.id) }
                        }
                    )
                }
            }
        }
    }

    @ViewBuilder
    private var blacklistSectionView: some View {
        let excluded = (stickers?.excludedItems ?? []).sorted { ($0.excludedAt ?? "") > ($1.excludedAt ?? "") }
        if excluded.isEmpty {
            ContentUnavailableView("黑名单为空", systemImage: "hand.raised.slash")
                .padding(.vertical, 30)
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 205), spacing: 12)], spacing: 12) {
                ForEach(excluded) { item in
                    ExcludedStickerCard(
                        item: item,
                        apiClient: appState.apiClient,
                        isBusy: busyId == item.id,
                        onRestore: {
                            Task { await performAction(id: item.id, action: "restore", label: "已放回表情库并入队同步 QQ 收藏") }
                        },
                        onForget: {
                            Task { await performAction(id: item.id, action: "forget", label: "已彻底忘掉该表情") }
                        }
                    )
                }
            }
        }
    }

    private func curationDescription(_ curation: StickerCurationState?) -> String {
        switch curation?.status {
        case "queued": return "每日 05:00（北京时间）筛选已排队，等待 Agent 总开关开启。"
        case "waiting": return "表情筛选正在等待进行中的任务结束。"
        case "running":
            return "正在筛选表情：已审阅 \(curation?.progress?.reviewed ?? 0)/\(curation?.beforeCount ?? 0) 个。"
        case "completed":
            return "上次筛选保留 \(curation?.retainedCount ?? 0) 个，移除 \(curation?.removedCount ?? 0) 个。每日 05:00 自动检查。"
        default:
            return "每日 05:00（北京时间）检查表情库；超过 100 个时使用临时任务模型筛选保留 80 个。"
        }
    }

    private func runStickerMutation(
        busyKey: String,
        messageBuilder: (StickerCollectionState) -> String,
        operation: () async throws -> StickerCollectionState
    ) async {
        busyId = busyKey
        errorMessage = nil
        defer { busyId = nil }
        do {
            let updated = try await operation()
            appState.gatewayState?.qq?.stickers = updated
            actionMessage = messageBuilder(updated)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func refreshStickers() async {
        await runStickerMutation(
            busyKey: "refresh",
            messageBuilder: { _ in "已刷新表情库与 QQ 收藏同步状态。" },
            operation: { try await appState.apiClient.fetchStickers() }
        )
    }

    private func saveUsage(id: String) async {
        let trimmed = editingUsageText.trimmingCharacters(in: .whitespacesAndNewlines)
        await runStickerMutation(
            busyKey: id,
            messageBuilder: { _ in
                editingSticker = nil
                return "表情场景备注已更新并加入 QQ 描述同步队列。"
            },
            operation: { try await appState.apiClient.updateStickerUsage(id: id, usage: trimmed) }
        )
    }

    private func performAction(id: String, action: String, label: String) async {
        await runStickerMutation(
            busyKey: id,
            messageBuilder: { _ in label },
            operation: { try await appState.apiClient.performStickerAction(id: id, action: action) }
        )
    }

    private func reconcileFavorites() async {
        await runStickerMutation(
            busyKey: "reconcile",
            messageBuilder: { updated in
                let sync = updated.resolvedFavoriteSync
                if sync.circuitBroken == true {
                    return sync.circuitBreakerReason ?? "已触发镜像保护熔断，未修改远端收藏。"
                }
                if sync.oneBotOnline == false {
                    return "QQ 尚未在线，已暂停对账（待上线后自动继续）。"
                }
                if let summary = sync.lastReconcileSummary {
                    return "全量对账完成：认领 \(summary.claimed ?? 0)，补回 \(summary.healed ?? 0)，清理未登记 \(summary.prunedUnregistered ?? 0)，清理黑名单/回收站 \(summary.prunedExcluded ?? 0)。"
                }
                return "已触发 QQ 收藏全量镜像对账。"
            },
            operation: { try await appState.apiClient.reconcileStickerFavorites() }
        )
    }

    private func retryFailedFavorites(includeSkipped: Bool) async {
        await runStickerMutation(
            busyKey: "retry-failed",
            messageBuilder: { _ in
                includeSkipped ? "已重新入队全部失败、重试中与已跳过表情。" : "已重新入队失败与重试中的表情。"
            },
            operation: { try await appState.apiClient.retryFailedStickerFavorites(includeSkipped: includeSkipped) }
        )
    }

    private func retrySingleFavorite(id: String) async {
        await runStickerMutation(
            busyKey: id,
            messageBuilder: { _ in "已将该表情重新加入 QQ 收藏同步队列。" },
            operation: { try await appState.apiClient.retryStickerFavorite(id: id) }
        )
    }

    private func restoreTrashed(id: String) async {
        await runStickerMutation(
            busyKey: id,
            messageBuilder: { _ in "已从回收站放回表情库，并重新同步 QQ 收藏。" },
            operation: { try await appState.apiClient.restoreTrashedSticker(id: id) }
        )
    }

    private func purgeTrashed(id: String) async {
        await runStickerMutation(
            busyKey: id,
            messageBuilder: { _ in "已从回收站彻底删除该表情。" },
            operation: { try await appState.apiClient.purgeTrashedSticker(id: id) }
        )
    }

    private func emptyTrash() async {
        await runStickerMutation(
            busyKey: "empty-trash",
            messageBuilder: { _ in "已清空 7 天回收站。" },
            operation: { try await appState.apiClient.emptyStickerTrash() }
        )
    }

    private func cleanBlacklistFiles(forceAll: Bool) async {
        await runStickerMutation(
            busyKey: "clean-files",
            messageBuilder: { _ in
                forceAll ? "已强制清理黑名单全部本地缓存预览。" : "已清理满 30 天的黑名单过期本地缓存。"
            },
            operation: { try await appState.apiClient.cleanStickerBlacklistFiles(forceAll: forceAll) }
        )
    }

    private func cleanBlacklistFavorites() async {
        await runStickerMutation(
            busyKey: "clean-fav",
            messageBuilder: { _ in "已触发 QQ 收藏残留对账清理。" },
            operation: { try await appState.apiClient.cleanStickerBlacklistFavorites() }
        )
    }
}

private struct StickerMirrorSyncBar: View {
    let syncState: StickerFavoriteSyncState
    let strictMirrorEnabled: Bool
    let isBusy: Bool
    let isReconcilingAction: Bool
    let onReconcile: () -> Void
    let onRetryFailed: (Bool) -> Void
    let onCleanQQFavorites: () -> Void

    private var syncedCount: Int { syncState.resolvedSyncedCount }
    private var pendingCount: Int { syncState.resolvedPendingCount }
    private var failedCount: Int { syncState.resolvedFailedCount }
    private var skippedCount: Int { syncState.resolvedSkippedCount }
    private var marketCount: Int { syncState.marketNative ?? 0 }
    private var totalCount: Int { syncState.total ?? (syncedCount + pendingCount + failedCount + skippedCount + marketCount) }
    private var syncableTotal: Int { max(0, totalCount - skippedCount - marketCount) }
    private var isSyncingActive: Bool {
        syncState.reconciling == true || (syncState.syncing ?? 0) > 0 || isReconcilingAction
    }

    var body: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .center, spacing: 10) {
                    Image(systemName: syncState.circuitBroken == true ? "exclamationmark.shield.fill" : "arrow.triangle.2.circlepath.circle.fill")
                        .font(.title3)
                        .foregroundStyle(syncState.circuitBroken == true ? Color.red : Color.blue)

                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 8) {
                            Text("QQ 收藏镜像同步")
                                .font(.headline)
                            if isSyncingActive {
                                HStack(spacing: 4) {
                                    ProgressView()
                                        .controlSize(.small)
                                    Text(syncState.reconciling == true || isReconcilingAction ? "正在对账…" : "正在上传…")
                                        .font(.caption)
                                        .foregroundStyle(.blue)
                                }
                            }
                            if syncState.oneBotOnline == false {
                                StatusPill(text: "QQ 离线挂起", color: .orange)
                            } else if syncState.oneBotOnline == true {
                                StatusPill(text: strictMirrorEnabled ? "严格镜像已开启" : "镜像已就绪", color: .green)
                            }
                        }
                        Text(summarySubtitle)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }

                    Spacer()

                    HStack(spacing: 8) {
                        Button("立即全量对账", action: onReconcile)
                            .controlSize(.small)
                            .buttonStyle(.borderedProminent)
                            .disabled(isBusy)

                        if syncState.resolvedRetryableCount > 0 {
                            Button("重试失败项 (\(syncState.resolvedRetryableCount))") {
                                onRetryFailed(false)
                            }
                            .controlSize(.small)
                            .disabled(isBusy)
                        } else if skippedCount > 0 {
                            Button("重试已跳过项 (\(skippedCount))") {
                                onRetryFailed(true)
                            }
                            .controlSize(.small)
                            .disabled(isBusy)
                        } else {
                            Button("重试失败项") {
                                onRetryFailed(false)
                            }
                            .controlSize(.small)
                            .disabled(true)
                        }

                        Button("清理 QQ 收藏残留", action: onCleanQQFavorites)
                            .controlSize(.small)
                            .disabled(isBusy)
                    }
                }

                ProgressView(
                    value: Double(min(syncedCount, max(1, syncableTotal))),
                    total: Double(max(1, syncableTotal))
                )
                .tint(failedCount > 0 ? Color.orange : Color.green)

                HStack(spacing: 12) {
                    StatusPill(text: "已同步 \(syncedCount)", color: .green)
                    StatusPill(text: "待同步 \(pendingCount)", color: .blue)
                    if failedCount > 0 {
                        StatusPill(text: "失败 \(failedCount)", color: .red)
                    }
                    if skippedCount > 0 {
                        StatusPill(text: "仅本地/已跳过 \(skippedCount)", color: .secondary)
                    }
                    if marketCount > 0 {
                        StatusPill(text: "原生市场 \(marketCount)", color: .purple)
                    }
                    Spacer()
                    Text("最近对账：\(DateFormatting.shortTime(syncState.lastReconcileAt))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                if syncState.circuitBroken == true {
                    let breaker = syncState.circuitBreakerReason ?? syncState.lastError ?? "已触发镜像保护熔断"
                    ErrorBannerView(message: "熔断保护：\(breaker)")
                } else if let lastError = syncState.lastError, !lastError.isEmpty {
                    Text("最近同步异常：\(lastError)")
                        .font(.caption)
                        .foregroundStyle(.red)
                        .lineLimit(2)
                }
            }
            .padding(4)
        }
    }

    private var summarySubtitle: String {
        var parts = ["可同步 \(syncedCount)/\(syncableTotal)"]
        if let summary = syncState.lastReconcileSummary {
            if let healed = summary.healed, healed > 0 {
                parts.append("误删自愈 \(healed)")
            }
            if let pruned = summary.prunedUnregistered, pruned > 0 {
                parts.append("清理未登记 \(pruned)")
            }
            if let excluded = summary.prunedExcluded, excluded > 0 {
                parts.append("清理黑名单/回收站 \(excluded)")
            }
            if let claimed = summary.claimed, claimed > 0 {
                parts.append("认领 \(claimed)")
            }
        }
        if let nextRetry = syncState.nextScheduledRetryAt, !nextRetry.isEmpty, (syncState.retryWait ?? 0) > 0 {
            parts.append("下次退避重试 \(DateFormatting.shortTime(nextRetry))")
        }
        return parts.joined(separator: " · ")
    }
}

private struct SummaryMetricCard: View {
    let title: String
    let value: String
    let color: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.title3.weight(.semibold))
                .foregroundStyle(color)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 10))
    }
}

private struct AuthenticatedStickerImage: View {
    let stickerId: String
    let apiClient: GatewayAPIClient
    @State private var image: NSImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                Image(nsImage: image)
                    .resizable()
                    .scaledToFit()
            } else if failed {
                Image(systemName: "photo.badge.exclamationmark")
                    .font(.title2)
                    .foregroundStyle(.secondary)
            } else {
                ProgressView()
                    .controlSize(.small)
            }
        }
        .frame(height: 110)
        .frame(maxWidth: .infinity)
        .background(.quaternary.opacity(0.25), in: RoundedRectangle(cornerRadius: 8))
        .task(id: stickerId) {
            do {
                let data = try await apiClient.fetchStickerImage(id: stickerId)
                if let decoded = NSImage(data: data) {
                    image = decoded
                } else {
                    failed = true
                }
            } catch {
                failed = true
            }
        }
    }
}

private struct StickerCandidateCard: View {
    let candidate: StickerCandidate
    let apiClient: GatewayAPIClient

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            AuthenticatedStickerImage(stickerId: candidate.id, apiClient: apiClient)
            StatusPill(text: candidate.status ?? "识别中", color: .blue)
            if let usage = candidate.usage, !usage.isEmpty {
                Text(usage).font(.caption).lineLimit(2)
            }
            if let err = candidate.labelError {
                Text(err).font(.caption2).foregroundStyle(.red).lineLimit(2)
            }
        }
        .padding(10)
        .background(.quaternary.opacity(0.25), in: RoundedRectangle(cornerRadius: 10))
    }
}

private struct StickerItemCard: View {
    let item: StickerItem
    let apiClient: GatewayAPIClient
    let isBusy: Bool
    let onEdit: () -> Void
    let onRetryFavorite: () -> Void
    let onTrash: () -> Void
    let onBlacklist: () -> Void

    private var statusKind: StickerFavoriteStatusKind {
        item.resolvedFavoriteStatus
    }

    private var badgeColor: Color {
        switch statusKind {
        case .synced: return .green
        case .pending, .syncing: return .blue
        case .retryWait: return .orange
        case .failed: return .red
        case .skippedUnsupported: return .secondary
        case .marketNative: return .purple
        }
    }

    private var badgeText: String {
        if statusKind == .retryWait, let count = item.favoriteRetryCount, count > 0 {
            return "重试中(\(count))"
        }
        return statusKind.displayLabel
    }

    private var tooltipText: String {
        var lines: [String] = ["QQ 收藏状态：\(badgeText)"]
        if let size = item.size, size > 0 {
            lines.append("原图大小：\(formatStickerByteSize(size))")
        }
        if let optSize = item.favoriteOptimizedSize, optSize > 0 {
            lines.append("压缩上传副本：\(formatStickerByteSize(optSize))")
        }
        if let healCount = item.favoriteAutoHealCount, healCount > 0 {
            lines.append("QQ 误删自动补回：\(healCount) 次")
        }
        if let nextRetry = item.favoriteNextRetryAt, !nextRetry.isEmpty, statusKind == .retryWait {
            lines.append("下次重试时间：\(DateFormatting.shortTime(nextRetry))")
        }
        if let err = item.favoriteError, !err.isEmpty {
            lines.append("详情：\(err)")
        }
        return lines.joined(separator: "\n")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            AuthenticatedStickerImage(stickerId: item.id, apiClient: apiClient)

            Text(item.usage?.isEmpty == false ? (item.usage ?? "") : "未填写使用场景")
                .font(.callout.weight(.medium))
                .lineLimit(2)

            HStack(spacing: 6) {
                StatusPill(
                    text: badgeText,
                    color: badgeColor,
                    systemImage: statusKind == .syncing ? "arrow.triangle.2.circlepath" : nil
                )
                .help(tooltipText)

                if item.favoriteDescDirty == true {
                    StatusPill(text: "备注待同步", color: .orange)
                }

                Spacer()
            }

            HStack(spacing: 6) {
                Text("收 \(item.receiveCount ?? 0) · 发 \(item.sendCount ?? 0)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                if let size = item.size, size > 0 {
                    Text("· \(formatStickerByteSize(size))")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if let healCount = item.favoriteAutoHealCount, healCount > 0 {
                    Text("自愈 \(healCount)")
                        .font(.caption2)
                        .foregroundStyle(.teal)
                }
            }

            if let err = item.favoriteError, !err.isEmpty {
                Text(err)
                    .font(.caption2)
                    .foregroundStyle(statusKind == .failed ? Color.red : Color.secondary)
                    .lineLimit(2)
                    .help(err)
            } else if statusKind == .retryWait, let nextRetry = item.favoriteNextRetryAt, !nextRetry.isEmpty {
                Text("下次重试：\(DateFormatting.shortTime(nextRetry))")
                    .font(.caption2)
                    .foregroundStyle(.orange)
            }

            HStack(spacing: 6) {
                Button("编辑", action: onEdit)
                    .controlSize(.small)
                if statusKind.canManualRetry {
                    Button("重试同步", action: onRetryFavorite)
                        .controlSize(.small)
                }
                Spacer()
                Button("拉黑", action: onBlacklist)
                    .controlSize(.small)
                    .help("永久拉黑并从 QQ 收藏移除")
                Button("移入回收站", role: .destructive, action: onTrash)
                    .controlSize(.small)
                    .help("移入 7 天回收站（7 天内可还原，同时从 QQ 收藏移除）")
            }
            .disabled(isBusy)
        }
        .padding(10)
        .background(.quaternary.opacity(0.3), in: RoundedRectangle(cornerRadius: 10))
    }
}

private struct TrashStickerCard: View {
    let item: TrashStickerItem
    let apiClient: GatewayAPIClient
    let isBusy: Bool
    let onRestore: () -> Void
    let onPurge: () -> Void

    private var retentionBadgeText: String {
        if let days = item.resolvedRemainingDays {
            return days <= 0 ? "即将自动清理" : "\(days) 天后自动清理"
        }
        return "7 天后自动清理"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if item.hasPreview != false {
                AuthenticatedStickerImage(stickerId: item.id, apiClient: apiClient)
            } else {
                Text("本地预览不可用")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(height: 110)
                    .frame(maxWidth: .infinity)
                    .background(.quaternary.opacity(0.25), in: RoundedRectangle(cornerRadius: 8))
            }

            Text(item.usage?.isEmpty == false ? (item.usage ?? "") : "无备注")
                .font(.callout.weight(.medium))
                .lineLimit(2)

            HStack(spacing: 6) {
                StatusPill(text: retentionBadgeText, color: .orange, systemImage: "clock")
                    .help("移入时间：\(DateFormatting.shortTime(item.trashedAt))\n到期清理：\(DateFormatting.shortTime(item.purgeAt))")
                Spacer()
                if let size = item.size, size > 0 {
                    Text(formatStickerByteSize(size))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            if let cleanupStatus = item.favoriteCleanupStatus, !cleanupStatus.isEmpty {
                Text("QQ 收藏状态：\(cleanupStatusLabel(cleanupStatus))")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }

            if let err = item.favoriteCleanupError, !err.isEmpty {
                Text(err)
                    .font(.caption2)
                    .foregroundStyle(.red)
                    .lineLimit(2)
            }

            HStack {
                Button("放回表情库", action: onRestore)
                    .controlSize(.small)
                    .disabled(isBusy || item.canRestore == false)
                Spacer()
                Button("彻底删除", role: .destructive, action: onPurge)
                    .controlSize(.small)
                    .disabled(isBusy)
            }
        }
        .padding(10)
        .background(.quaternary.opacity(0.3), in: RoundedRectangle(cornerRadius: 10))
    }
}

private struct ExcludedStickerCard: View {
    let item: ExcludedStickerItem
    let apiClient: GatewayAPIClient
    let isBusy: Bool
    let onRestore: () -> Void
    let onForget: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if item.hasPreview == true {
                AuthenticatedStickerImage(stickerId: item.id, apiClient: apiClient)
            } else {
                Text("本地预览已清理")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(height: 110)
                    .frame(maxWidth: .infinity)
                    .background(.quaternary.opacity(0.25), in: RoundedRectangle(cornerRadius: 8))
            }

            Text(item.usage?.isEmpty == false ? (item.usage ?? "") : "无备注")
                .font(.callout)
                .lineLimit(2)

            Text("原因：\(item.reason ?? "manual") · QQ 收藏：\(cleanupStatusLabel(item.favoriteCleanupStatus))")
                .font(.caption2)
                .foregroundStyle(.secondary)

            if let autoCleanAt = item.autoCleanPreviewAt, item.hasPreview == true {
                Text("预览自动清理：\(DateFormatting.shortTime(autoCleanAt))")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }

            if let err = item.favoriteCleanupError, !err.isEmpty {
                Text(err)
                    .font(.caption2)
                    .foregroundStyle(.red)
                    .lineLimit(2)
            }

            HStack {
                Button("放回表情库", action: onRestore)
                    .controlSize(.small)
                    .disabled(isBusy || item.canRestore == false)
                Spacer()
                Button("彻底忘掉", role: .destructive, action: onForget)
                    .controlSize(.small)
                    .disabled(isBusy)
            }
        }
        .padding(10)
        .background(.quaternary.opacity(0.3), in: RoundedRectangle(cornerRadius: 10))
    }
}

private func cleanupStatusLabel(_ raw: String?) -> String {
    switch raw {
    case "deleted": return "已移除"
    case "absent": return "已不在收藏"
    case "pending": return "待清理"
    case "protected": return "受保护跳过"
    case "unknown": return "待核对"
    default: return "未核对"
    }
}

private func formatStickerByteSize(_ bytes: Int) -> String {
    if bytes >= 1024 * 1024 {
        return String(format: "%.2f MB", Double(bytes) / (1024.0 * 1024.0))
    }
    if bytes >= 1024 {
        return "\(bytes / 1024) KB"
    }
    return "\(bytes) B"
}
