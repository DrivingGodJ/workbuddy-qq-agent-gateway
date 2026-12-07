import Foundation

public enum StickerFavoriteStatusKind: String, Sendable, Equatable, CaseIterable {
    case synced
    case pending
    case syncing
    case retryWait = "retry_wait"
    case failed
    case skippedUnsupported = "skipped_unsupported"
    case marketNative = "market_native"

    public init(rawStatus: String?) {
        switch rawStatus?.lowercased() {
        case "added", "synced":
            self = .synced
        case "syncing":
            self = .syncing
        case "retry_wait":
            self = .retryWait
        case "failed":
            self = .failed
        case "skipped_unsupported":
            self = .skippedUnsupported
        case "market_native":
            self = .marketNative
        default:
            self = .pending
        }
    }

    public var displayLabel: String {
        switch self {
        case .synced: return "已同步"
        case .pending: return "待上传"
        case .syncing: return "同步中"
        case .retryWait: return "重试中"
        case .failed: return "同步失败"
        case .skippedUnsupported: return "已跳过(超限/不支持)"
        case .marketNative: return "原生市场"
        }
    }

    public var isSynced: Bool {
        self == .synced
    }

    public var canManualRetry: Bool {
        switch self {
        case .failed, .retryWait, .skippedUnsupported:
            return true
        case .synced, .pending, .syncing, .marketNative:
            return false
        }
    }
}

public struct StickerReconcileSummary: Codable, Sendable, Equatable {
    public var claimed: Int?
    public var healed: Int?
    public var descSynced: Int?
    public var prunedExcluded: Int?
    public var prunedUnregistered: Int?
    public var failed: Int?
    public var skippedProtected: Int?
    public var skippedAmbiguous: Int?
    public var trashPurged: Int?
    public var blacklistFilesCleaned: Int?
    public var circuitBroken: Bool?

    public init(
        claimed: Int? = nil,
        healed: Int? = nil,
        descSynced: Int? = nil,
        prunedExcluded: Int? = nil,
        prunedUnregistered: Int? = nil,
        failed: Int? = nil,
        skippedProtected: Int? = nil,
        skippedAmbiguous: Int? = nil,
        trashPurged: Int? = nil,
        blacklistFilesCleaned: Int? = nil,
        circuitBroken: Bool? = nil
    ) {
        self.claimed = claimed
        self.healed = healed
        self.descSynced = descSynced
        self.prunedExcluded = prunedExcluded
        self.prunedUnregistered = prunedUnregistered
        self.failed = failed
        self.skippedProtected = skippedProtected
        self.skippedAmbiguous = skippedAmbiguous
        self.trashPurged = trashPurged
        self.blacklistFilesCleaned = blacklistFilesCleaned
        self.circuitBroken = circuitBroken
    }
}

public struct StickerFavoriteSyncState: Codable, Sendable, Equatable {
    public var total: Int?
    public var synced: Int?
    public var added: Int?
    public var pending: Int?
    public var syncing: Int?
    public var retryWait: Int?
    public var failed: Int?
    public var skippedUnsupported: Int?
    public var marketNative: Int?
    public var trashed: Int?
    public var blacklisted: Int?
    public var reconciling: Bool?
    public var oneBotOnline: Bool?
    public var lastReconcileAt: String?
    public var lastReconcileReason: String?
    public var lastReconcileSummary: StickerReconcileSummary?
    public var nextScheduledRetryAt: String?
    public var lastError: String?
    public var circuitBroken: Bool?
    public var circuitBreakerReason: String?

    public init(
        total: Int? = nil,
        synced: Int? = nil,
        added: Int? = nil,
        pending: Int? = nil,
        syncing: Int? = nil,
        retryWait: Int? = nil,
        failed: Int? = nil,
        skippedUnsupported: Int? = nil,
        marketNative: Int? = nil,
        trashed: Int? = nil,
        blacklisted: Int? = nil,
        reconciling: Bool? = nil,
        oneBotOnline: Bool? = nil,
        lastReconcileAt: String? = nil,
        lastReconcileReason: String? = nil,
        lastReconcileSummary: StickerReconcileSummary? = nil,
        nextScheduledRetryAt: String? = nil,
        lastError: String? = nil,
        circuitBroken: Bool? = nil,
        circuitBreakerReason: String? = nil
    ) {
        self.total = total
        self.synced = synced
        self.added = added
        self.pending = pending
        self.syncing = syncing
        self.retryWait = retryWait
        self.failed = failed
        self.skippedUnsupported = skippedUnsupported
        self.marketNative = marketNative
        self.trashed = trashed
        self.blacklisted = blacklisted
        self.reconciling = reconciling
        self.oneBotOnline = oneBotOnline
        self.lastReconcileAt = lastReconcileAt
        self.lastReconcileReason = lastReconcileReason
        self.lastReconcileSummary = lastReconcileSummary
        self.nextScheduledRetryAt = nextScheduledRetryAt
        self.lastError = lastError
        self.circuitBroken = circuitBroken
        self.circuitBreakerReason = circuitBreakerReason
    }

    public var resolvedSyncedCount: Int {
        synced ?? added ?? 0
    }

    public var resolvedPendingCount: Int {
        (pending ?? 0) + (syncing ?? 0) + (retryWait ?? 0)
    }

    public var resolvedFailedCount: Int {
        failed ?? 0
    }

    public var resolvedSkippedCount: Int {
        skippedUnsupported ?? 0
    }

    public var resolvedRetryableCount: Int {
        (failed ?? 0) + (retryWait ?? 0)
    }
}

public struct StickerCollectionState: Codable, Sendable, Equatable {
    public var total: Int?
    public var collectionLimit: Int?
    public var collectionFull: Bool?
    public var ready: Int?
    public var awaitingAi: Int?
    public var awaitingCommit: Int?
    public var needsReview: Int?
    public var favoritePending: Int?
    public var cleanupPending: Int?
    public var excludedCount: Int?
    public var excludedItems: [ExcludedStickerItem]?
    public var trashCount: Int?
    public var trashRetentionDays: Int?
    public var trash: [TrashStickerItem]?
    public var trashItems: [TrashStickerItem]?
    public var strictMirrorAutoPruneRemote: Bool?
    public var favoriteSync: StickerFavoriteSyncState?
    public var mirror: StickerFavoriteSyncState?
    public var items: [StickerItem]?
    public var candidates: [StickerCandidate]?
    public var labeling: StickerLabelingState?
    public var curation: StickerCurationState?

    public init(
        total: Int? = 0,
        collectionLimit: Int? = 110,
        collectionFull: Bool? = false,
        ready: Int? = 0,
        awaitingAi: Int? = 0,
        awaitingCommit: Int? = 0,
        needsReview: Int? = 0,
        favoritePending: Int? = 0,
        cleanupPending: Int? = 0,
        excludedCount: Int? = 0,
        excludedItems: [ExcludedStickerItem]? = [],
        trashCount: Int? = 0,
        trashRetentionDays: Int? = 7,
        trash: [TrashStickerItem]? = [],
        trashItems: [TrashStickerItem]? = nil,
        strictMirrorAutoPruneRemote: Bool? = true,
        favoriteSync: StickerFavoriteSyncState? = nil,
        mirror: StickerFavoriteSyncState? = nil,
        items: [StickerItem]? = [],
        candidates: [StickerCandidate]? = [],
        labeling: StickerLabelingState? = nil,
        curation: StickerCurationState? = nil
    ) {
        self.total = total
        self.collectionLimit = collectionLimit
        self.collectionFull = collectionFull
        self.ready = ready
        self.awaitingAi = awaitingAi
        self.awaitingCommit = awaitingCommit
        self.needsReview = needsReview
        self.favoritePending = favoritePending
        self.cleanupPending = cleanupPending
        self.excludedCount = excludedCount
        self.excludedItems = excludedItems
        self.trashCount = trashCount
        self.trashRetentionDays = trashRetentionDays
        self.trash = trash
        self.trashItems = trashItems
        self.strictMirrorAutoPruneRemote = strictMirrorAutoPruneRemote
        self.favoriteSync = favoriteSync
        self.mirror = mirror
        self.items = items
        self.candidates = candidates
        self.labeling = labeling
        self.curation = curation
    }

    public var resolvedTrashItems: [TrashStickerItem] {
        trash ?? trashItems ?? []
    }

    public var resolvedTrashCount: Int {
        trashCount ?? resolvedTrashItems.count
    }

    public var resolvedTrashRetentionDays: Int {
        max(1, trashRetentionDays ?? 7)
    }

    public var resolvedExcludedCount: Int {
        excludedCount ?? excludedItems?.count ?? 0
    }

    public var resolvedFavoriteSync: StickerFavoriteSyncState {
        if let summary = favoriteSync ?? mirror {
            return summary
        }
        let entries = items ?? []
        var syncedCount = 0
        var pendingCount = 0
        var syncingCount = 0
        var retryWaitCount = 0
        var failedCount = 0
        var skippedCount = 0
        var marketCount = 0
        for entry in entries {
            switch entry.resolvedFavoriteStatus {
            case .synced: syncedCount += 1
            case .pending: pendingCount += 1
            case .syncing: syncingCount += 1
            case .retryWait: retryWaitCount += 1
            case .failed: failedCount += 1
            case .skippedUnsupported: skippedCount += 1
            case .marketNative: marketCount += 1
            }
        }
        return StickerFavoriteSyncState(
            total: total ?? entries.count,
            synced: syncedCount,
            added: syncedCount,
            pending: pendingCount,
            syncing: syncingCount,
            retryWait: retryWaitCount,
            failed: failedCount,
            skippedUnsupported: skippedCount,
            marketNative: marketCount,
            trashed: resolvedTrashCount,
            blacklisted: resolvedExcludedCount
        )
    }
}

public struct StickerItem: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var usage: String?
    public var labelStatus: String?
    public var labelSource: String?
    public var favoriteStatus: String?
    public var favoriteError: String?
    public var favoriteErrorCode: String?
    public var favoriteEmojiId: String?
    public var favoriteRetryCount: Int?
    public var favoriteNextRetryAt: String?
    public var favoriteLastAttemptAt: String?
    public var favoriteSyncedAt: String?
    public var favoriteOptimizedMd5: String?
    public var favoriteOptimizedSize: Int?
    public var favoriteAutoHealCount: Int?
    public var favoriteDescSyncedUsage: String?
    public var favoriteDescDirty: Bool?
    public var size: Int?
    public var mimeType: String?
    public var isMarketEmoji: Bool?
    public var receiveCount: Int?
    public var sendCount: Int?
    public var createdAt: String?
    public var lastSeenAt: String?
    public var lastUsedAt: String?

    public var resolvedFavoriteStatus: StickerFavoriteStatusKind {
        StickerFavoriteStatusKind(rawStatus: favoriteStatus)
    }
}

public struct StickerCandidate: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var status: String?
    public var usage: String?
    public var receiveCount: Int?
    public var createdAt: String?
    public var lastSeenAt: String?
    public var labelError: String?
}

public struct TrashStickerItem: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var usage: String?
    public var trashedAt: String?
    public var purgeAt: String?
    public var remainingMs: Double?
    public var remainingDays: Int?
    public var reason: String?
    public var previousFavoriteStatus: String?
    public var favoriteCleanupStatus: String?
    public var favoriteCleanupError: String?
    public var size: Int?
    public var mimeType: String?
    public var hasPreview: Bool?
    public var canRestore: Bool?

    public var resolvedRemainingDays: Int? {
        if let remainingDays {
            return max(0, remainingDays)
        }
        if let remainingMs {
            return max(0, Int((max(0, remainingMs) / 86_400_000.0).rounded(.up)))
        }
        return nil
    }
}

public struct ExcludedStickerItem: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var reason: String?
    public var excludedAt: String?
    public var lastSeenAt: String?
    public var receiveCount: Int?
    public var usage: String?
    public var filesCleanedAt: String?
    public var autoCleanPreviewAt: String?
    public var favoriteCleanupStatus: String?
    public var favoriteCleanupError: String?
    public var favoriteCleanupCheckedAt: String?
    public var hasPreview: Bool?
    public var canRestore: Bool?
}

public struct StickerLabelingState: Codable, Sendable, Equatable {
    public var model: String?
    public var ephemeralSession: Bool?
    public var retainsContext: Bool?
    public var cleanupPolicy: String?
}

public struct StickerCurationProgress: Codable, Sendable, Equatable {
    public var reviewed: Int?
    public var phase: String?
}

public struct StickerCurationState: Codable, Sendable, Equatable {
    public var status: String?
    public var requestedAt: String?
    public var nextCheckAt: String?
    public var beforeCount: Int?
    public var retainedCount: Int?
    public var removedCount: Int?
    public var error: String?
    public var schedule: String?
    public var timezone: String?
    public var threshold: Int?
    public var keepCount: Int?
    public var progress: StickerCurationProgress?
}
