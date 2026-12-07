import {
  buildProtectedFavoriteSets,
  collectEntryDigests,
  validateRemoteFaces
} from "./blacklisted-favorites.js";
import { StickerOptimizer } from "./sticker-optimizer.js";

export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([
  60_000,
  5 * 60_000,
  15 * 60_000,
  60 * 60_000,
  6 * 60 * 60_000
]);

const DETERMINISTIC_UNSUPPORTED_PATTERN = /custom face length is zero|zero length|unsupported|invalid image|not supported|corrupt|文件为空|不支持的图片|格式不受支持|超出.*上限|FILE_TOO_LARGE|UNSUPPORTED_FORMAT/iu;

function classifyFavoriteError(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || error || "QQ 收藏同步失败");
  if (code === "FILE_TOO_LARGE" || code === "UNSUPPORTED_FORMAT" || DETERMINISTIC_UNSUPPORTED_PATTERN.test(message)) {
    return {
      unsupported: true,
      errorCode: code === "FILE_TOO_LARGE" ? "FILE_TOO_LARGE" : "UNSUPPORTED_FORMAT",
      message: message.slice(0, 500)
    };
  }
  if (code === "ONEBOT_FILE_UPLOAD_TIMEOUT" || /timeout|timed out/iu.test(message)) {
    return {
      unsupported: false,
      errorCode: "TRANSFER_TIMEOUT",
      message: `上传超时：${message}`.slice(0, 500)
    };
  }
  return {
    unsupported: false,
    errorCode: "REMOTE_REJECTED",
    message: message.slice(0, 500)
  };
}

function localDateKey(date, utcOffsetMinutes = 8 * 60) {
  const shifted = new Date(date.getTime() + utcOffsetMinutes * 60_000);
  return {
    dateKey: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes()
  };
}

export class StickerFavoriteSyncCoordinator {
  constructor({
    store,
    oneBot,
    fileManager,
    optimizer = new StickerOptimizer(),
    reconcileIntervalMs = Number(process.env.WORKBUDDY_QQ_STICKER_RECONCILE_MINUTES || 30) * 60 * 1000,
    retryPollIntervalMs = 60_000,
    dailyReconcileHour = 5,
    dailyReconcileMinute = 10,
    dailyTimezoneOffsetMinutes = 8 * 60,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    maxRetries = 5,
    strictMirrorAutoPruneRemote = true,
    syncMarketEmojiToFavorites = false,
    readyDebounceMs = 2000,
    clock = () => new Date(),
    onEvent = () => {},
    onStateChanged = () => {}
  } = {}) {
    this.store = store;
    this.oneBot = oneBot;
    this.fileManager = fileManager;
    this.optimizer = optimizer;
    this.reconcileIntervalMs = Math.max(10_000, Number(reconcileIntervalMs) || 30 * 60 * 1000);
    this.retryPollIntervalMs = Math.max(1000, Number(retryPollIntervalMs) || 60_000);
    this.dailyReconcileHour = Number(dailyReconcileHour);
    this.dailyReconcileMinute = Number(dailyReconcileMinute);
    this.dailyTimezoneOffsetMinutes = Number(dailyTimezoneOffsetMinutes);
    this.retryDelaysMs = Array.isArray(retryDelaysMs) && retryDelaysMs.length ? retryDelaysMs : DEFAULT_RETRY_DELAYS_MS;
    this.maxRetries = Math.max(1, Number(maxRetries) || 5);
    this.strictMirrorAutoPruneRemote = strictMirrorAutoPruneRemote !== false;
    this.syncMarketEmojiToFavorites = Boolean(syncMarketEmojiToFavorites);
    this.readyDebounceMs = Math.max(0, Number(readyDebounceMs) || 0);
    this.clock = clock;
    this.onEvent = onEvent;
    this.onStateChanged = onStateChanged;

    this.workChain = Promise.resolve();
    this.reconcileTimer = null;
    this.retryTimer = null;
    this.notifyTimer = null;
    this.readyTimer = null;
    this.stopped = false;
    this.lastDailyReconcileDate = null;
  }

  start() {
    this.stopped = false;
    if (!this.reconcileTimer) {
      this.reconcileTimer = setInterval(() => {
        this.reconcile("periodic").catch((error) => {
          console.warn(`Periodic sticker favorite reconcile failed: ${error.message}`);
        });
      }, this.reconcileIntervalMs);
      this.reconcileTimer.unref?.();
    }
    if (!this.retryTimer) {
      this.retryTimer = setInterval(() => {
        this.onRetryTick().catch((error) => {
          console.warn(`Sticker favorite retry tick failed: ${error.message}`);
        });
      }, this.retryPollIntervalMs);
      this.retryTimer.unref?.();
    }
  }

  stop() {
    this.stopped = true;
    clearInterval(this.reconcileTimer);
    clearInterval(this.retryTimer);
    clearTimeout(this.notifyTimer);
    clearTimeout(this.readyTimer);
    this.reconcileTimer = null;
    this.retryTimer = null;
    this.notifyTimer = null;
    this.readyTimer = null;
  }

  notify(reason = "store-change") {
    if (this.stopped || this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      if (this.stopped) return;
      this.flushQueue(reason).catch((error) => {
        console.warn(`Sticker favorite flush failed (${reason}): ${error.message}`);
      });
    }, 15);
    this.notifyTimer.unref?.();
  }

  kick(reason = "kick") {
    this.notify(reason);
  }

  onOneBotReady(reason = "onebot-ready") {
    if (this.stopped) return;
    if (this.readyTimer) return;
    if (this.readyDebounceMs <= 0) {
      this.reconcile(reason).catch((error) => {
        console.warn(`Sticker favorite ready reconcile failed: ${error.message}`);
      });
      return;
    }
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (this.stopped) return;
      this.reconcile(reason).catch((error) => {
        console.warn(`Sticker favorite ready reconcile failed: ${error.message}`);
      });
    }, this.readyDebounceMs);
    this.readyTimer.unref?.();
  }

  async onRetryTick() {
    if (this.stopped) return;
    const now = this.clock();
    const local = localDateKey(now, this.dailyTimezoneOffsetMinutes);
    const pastDailyTime = local.hour > this.dailyReconcileHour
      || (local.hour === this.dailyReconcileHour && local.minute >= this.dailyReconcileMinute);
    if (pastDailyTime && this.lastDailyReconcileDate !== local.dateKey) {
      this.lastDailyReconcileDate = local.dateKey;
      await this.reconcile("daily-0510");
      return;
    }
    await this.flushQueue("retry-poll");
  }

  runSerialized(operation) {
    const next = this.workChain.then(operation, operation);
    this.workChain = next.catch(() => {});
    return next;
  }

  async checkOneBotOnline() {
    if (!this.oneBot?.loginStatus) return true;
    try {
      const status = await this.oneBot.loginStatus();
      const ok = Boolean(status?.ok);
      this.store.setSyncStatus({ oneBotOnline: ok });
      return ok;
    } catch {
      this.store.setSyncStatus({ oneBotOnline: false });
      return false;
    }
  }

  flushQueue(reason = "flush") {
    return this.runSerialized(() => this.processPendingQueue(reason));
  }

  async processPendingQueue(reason = "flush") {
    if (this.stopped) return { skipped: true, reason: "stopped", processed: 0 };
    const online = await this.checkOneBotOnline();
    if (!online) {
      return { skipped: true, reason: "onebot_offline", processed: 0 };
    }

    let processed = 0;
    let added = 0;
    let failed = 0;
    let skippedUnsupported = 0;

    while (!this.stopped) {
      const task = await this.store.claimNextFavoriteTask();
      if (!task) break;
      processed += 1;

      if (task.kind === "desc") {
        try {
          await this.oneBot.modifyCustomFace(task.entry.favoriteEmojiId, `场景：${task.entry.usage}`.slice(0, 80));
          await this.store.completeFavoriteTask(task.entry.id, {
            kind: "desc",
            ok: true,
            syncedUsage: task.entry.usage
          });
        } catch (error) {
          await this.store.completeFavoriteTask(task.entry.id, {
            kind: "desc",
            ok: false,
            error: String(error?.message || error)
          });
        }
        continue;
      }

      const entry = task.entry;
      if (entry.marketEmojiId && !this.syncMarketEmojiToFavorites) {
        await this.store.completeFavoriteTask(entry.id, { status: "market_native" });
        continue;
      }

      const prepared = await this.optimizer.prepareForFavorite(entry);
      if (!prepared.uploadable) {
        skippedUnsupported += 1;
        await this.store.completeFavoriteTask(entry.id, {
          status: prepared.unsupported ? "skipped_unsupported" : "retry_wait",
          error: prepared.reason,
          errorCode: prepared.errorCode,
          retryCount: entry.favoriteRetryCount || 0,
          nextRetryAt: new Date(this.clock().getTime() + this.retryDelaysMs[0]).toISOString()
        });
        continue;
      }

      try {
        const uploadTarget = prepared.compressed
          ? { filePath: prepared.filePath, name: `${entry.id}${prepared.ext}` }
          : entry;
        if (!this.fileManager?.addCustomFace) {
          throw new Error("QQ native favorite staging is unavailable");
        }
        const uploadResult = await this.fileManager.addCustomFace(uploadTarget);
        const emojiId = String(uploadResult?.emojiId || uploadResult?.emoji_id || "").trim() || null;

        let descSyncedUsage = null;
        if (emojiId && entry.usage && this.oneBot?.modifyCustomFace) {
          try {
            await this.oneBot.modifyCustomFace(emojiId, `场景：${entry.usage}`.slice(0, 80));
            descSyncedUsage = entry.usage;
          } catch {
            // Leave descSyncedUsage null so next pass retries description cleanly.
          }
        }

        await this.store.completeFavoriteTask(entry.id, {
          status: "added",
          emojiId,
          syncedAt: this.clock().toISOString(),
          descSyncedUsage,
          optimizedMd5: prepared.compressed ? prepared.md5 : null,
          optimizedSha256: prepared.compressed ? prepared.sha256 : null,
          optimizedSize: prepared.compressed ? prepared.size : null
        });
        added += 1;
      } catch (error) {
        const classified = classifyFavoriteError(error);
        if (classified.unsupported) {
          skippedUnsupported += 1;
          await this.store.completeFavoriteTask(entry.id, {
            status: "skipped_unsupported",
            error: classified.message,
            errorCode: classified.errorCode
          });
          continue;
        }

        const stillOnline = await this.checkOneBotOnline();
        if (!stillOnline) {
          await this.store.completeFavoriteTask(entry.id, { status: "offline" });
          break;
        }

        const nextRetryCount = (entry.favoriteRetryCount || 0) + 1;
        const exhausted = nextRetryCount >= this.maxRetries;
        const delayMs = this.retryDelaysMs[Math.min(nextRetryCount - 1, this.retryDelaysMs.length - 1)];
        const nextRetryAt = exhausted ? null : new Date(this.clock().getTime() + delayMs).toISOString();
        await this.store.completeFavoriteTask(entry.id, {
          status: exhausted ? "failed" : "retry_wait",
          error: classified.message,
          errorCode: classified.errorCode,
          retryCount: nextRetryCount,
          nextRetryAt
        });
        failed += 1;
      } finally {
        await prepared.cleanup();
      }
    }

    if (processed > 0) {
      this.onEvent({
        type: "sticker-favorite-flush",
        reason,
        processed,
        added,
        failed,
        skippedUnsupported,
        at: this.clock().toISOString()
      });
      this.onStateChanged();
    }

    return { ok: true, processed, added, failed, skippedUnsupported };
  }

  reconcile(reason = "manual") {
    return this.runSerialized(() => this.reconcileInternal(reason));
  }

  async reconcileInternal(reason = "manual") {
    this.store.setSyncStatus({ reconciling: true });
    this.onStateChanged();
    try {
      const trashPurged = await this.store.purgeExpiredTrash().catch(() => ({ purgedCount: 0, ids: [] }));
      const blacklistFilesCleaned = await this.store.cleanExpiredBlacklistFiles({ forceAll: false }).catch(() => ({ cleanedCount: 0, freedBytes: 0 }));

      const online = await this.checkOneBotOnline();
      if (!online) {
        this.store.setSyncStatus({
          reconciling: false,
          oneBotOnline: false
        });
        return {
          ok: false,
          skipped: true,
          reason: "onebot_offline",
          trashPurged: trashPurged.purgedCount || 0,
          blacklistFilesCleaned: blacklistFilesCleaned.cleanedCount || 0
        };
      }

      if (!this.oneBot?.fetchCustomFaceDetails) {
        this.store.setSyncStatus({ reconciling: false });
        return { ok: false, skipped: true, reason: "unsupported" };
      }

      let faces;
      let parsed;
      try {
        faces = await this.oneBot.fetchCustomFaceDetails(1000);
        parsed = validateRemoteFaces(faces);
      } catch (error) {
        const message = String(error?.message || error).slice(0, 300);
        this.store.setSyncStatus({
          reconciling: false,
          lastError: message
        });
        this.onEvent({
          type: "sticker-favorite-reconcile-aborted",
          reason,
          error: message,
          at: this.clock().toISOString()
        });
        return { ok: false, aborted: true, reason: "invalid_remote_list", error: message };
      }

      const snapshot = await this.store.snapshotForReconcile();
      const activeStickers = Object.values(snapshot.stickers || {});

      // Circuit Breaker 1: local library unexpectedly empty when historical count > 0
      if (activeStickers.length === 0 && (snapshot.lastKnownLibraryCount || 0) > 0) {
        const breakerMessage = "检测到本地表情库为空而历史记录非空，已触发防误清空熔断，未删除任何 QQ 收藏";
        this.store.setSyncStatus({
          reconciling: false,
          circuitBroken: true,
          circuitBreakerReason: breakerMessage,
          lastError: breakerMessage
        });
        this.onEvent({
          type: "sticker-favorite-circuit-breaker",
          reason,
          breaker: "local_empty",
          error: breakerMessage,
          at: this.clock().toISOString()
        });
        return { ok: false, circuitBroken: true, reason: "local_empty_circuit_breaker", error: breakerMessage };
      }

      // Circuit Breaker 2: local library has synced favorites (or active > 0 when remote is suspiciously empty)
      const hasSyncedStickers = activeStickers.some((entry) => entry.favoriteStatus === "added");
      if (hasSyncedStickers && faces.length === 0) {
        const breakerMessage = "QQ 收藏接口返回空列表，疑似异常空表，已熔断跳过本轮删减与状态重置";
        this.store.setSyncStatus({
          reconciling: false,
          circuitBroken: true,
          circuitBreakerReason: breakerMessage,
          lastError: breakerMessage
        });
        this.onEvent({
          type: "sticker-favorite-circuit-breaker",
          reason,
          breaker: "remote_empty_anomaly",
          error: breakerMessage,
          at: this.clock().toISOString()
        });
        return { ok: false, circuitBroken: true, reason: "remote_empty_anomaly", error: breakerMessage };
      }

      const { protectedMd5s, protectedIds } = buildProtectedFavoriteSets(snapshot);
      const { ambiguousIds, uniqueById, byMd5 } = parsed;

      const claims = [];
      const heals = [];
      const descUpdates = [];

      for (const entry of activeStickers) {
        if (entry.labelStatus !== "ready") continue;
        if (entry.marketEmojiId && !this.syncMarketEmojiToFavorites) continue;
        if (entry.favoriteStatus === "skipped_unsupported" || entry.favoriteStatus === "syncing") continue;

        let matched = null;
        if (entry.favoriteEmojiId && uniqueById.has(entry.favoriteEmojiId)) {
          matched = { emojiId: entry.favoriteEmojiId, md5: uniqueById.get(entry.favoriteEmojiId) };
        } else {
          for (const digest of collectEntryDigests(entry)) {
            const list = byMd5.get(digest);
            if (list?.length) {
              matched = list[0];
              break;
            }
          }
        }

        if (matched) {
          if (entry.favoriteStatus !== "added" || entry.favoriteEmojiId !== matched.emojiId) {
            claims.push({ id: entry.id, emojiId: matched.emojiId });
          }
          if (entry.usage && entry.favoriteDescSyncedUsage !== entry.usage && this.oneBot?.modifyCustomFace) {
            try {
              await this.oneBot.modifyCustomFace(matched.emojiId, `场景：${entry.usage}`.slice(0, 80));
              descUpdates.push({ id: entry.id, ok: true, usage: entry.usage });
            } catch (error) {
              descUpdates.push({ id: entry.id, ok: false, error: String(error?.message || error) });
            }
          }
        } else if (entry.favoriteStatus === "added") {
          heals.push({ id: entry.id });
        }
      }

      const excludedDigestsById = new Map();
      const allExcludedAndTrashDigests = new Set();
      for (const entry of Object.values(snapshot.excluded || {})) {
        const digests = new Set([
          ...collectEntryDigests(entry),
          ...collectEntryDigests(entry.archivedSticker)
        ]);
        excludedDigestsById.set(entry.id, digests);
        for (const d of digests) allExcludedAndTrashDigests.add(d);
      }

      const trashDigestsById = new Map();
      for (const record of Object.values(snapshot.trash || {})) {
        const digests = new Set([
          ...collectEntryDigests(record),
          ...collectEntryDigests(record.entry)
        ]);
        trashDigestsById.set(record.id, digests);
        for (const d of digests) allExcludedAndTrashDigests.add(d);
      }

      const deletedEmojiIds = new Set();
      const deletedMd5s = new Set();
      const deleteErrorsByMd5 = new Map();
      let prunedExcluded = 0;
      let prunedUnregistered = 0;
      let deleteFailed = 0;
      let skippedAmbiguous = ambiguousIds.size;
      let skippedProtected = 0;

      if (this.oneBot?.deleteCustomFace) {
        for (const [emojiId, md5] of uniqueById) {
          if (protectedIds.has(emojiId) || protectedMd5s.has(md5) || this.store.isProtectedFace?.(md5, emojiId)) {
            skippedProtected += 1;
            continue;
          }
          const isExcludedOrTrash = allExcludedAndTrashDigests.has(md5);
          if (!isExcludedOrTrash && !this.strictMirrorAutoPruneRemote) {
            continue;
          }
          try {
            await this.oneBot.deleteCustomFace(emojiId);
            deletedEmojiIds.add(emojiId);
            deletedMd5s.add(md5);
            if (isExcludedOrTrash) prunedExcluded += 1;
            else prunedUnregistered += 1;
          } catch (error) {
            deleteFailed += 1;
            deleteErrorsByMd5.set(md5, String(error?.message || error).slice(0, 300));
            // Never break on single-item deletion error.
          }
        }
      }

      const remainingMd5s = new Set();
      for (const [emojiId, md5] of uniqueById) {
        if (!deletedEmojiIds.has(emojiId)) remainingMd5s.add(md5);
      }
      for (const emojiId of ambiguousIds) {
        for (const md5 of parsed.byId.get(emojiId) || []) {
          remainingMd5s.add(md5);
        }
      }

      const computeCleanupStatus = (digests) => {
        const list = [...digests];
        if (!list.length) return { status: "absent", error: null };
        const hasProtected = list.some((d) => protectedMd5s.has(d) && remainingMd5s.has(d));
        if (hasProtected) {
          return { status: "protected", error: "与可用表情或候选冲突，未删除" };
        }
        const stillInRemote = list.some((d) => remainingMd5s.has(d));
        if (stillInRemote) {
          const err = list.map((d) => deleteErrorsByMd5.get(d)).find(Boolean) || "QQ 收藏尚存在残留";
          return { status: "pending", error: err };
        }
        const deletedNow = list.some((d) => deletedMd5s.has(d));
        return { status: deletedNow ? "deleted" : "absent", error: null };
      };

      const excludedUpdates = [];
      for (const [id, digests] of excludedDigestsById) {
        const outcome = computeCleanupStatus(digests);
        excludedUpdates.push({ id, ...outcome });
      }

      const trashUpdates = [];
      for (const [id, digests] of trashDigestsById) {
        const outcome = computeCleanupStatus(digests);
        trashUpdates.push({ id, ...outcome });
      }

      await this.store.applyReconcileUpdates({
        claims,
        heals,
        descUpdates,
        excludedUpdates,
        trashUpdates
      });

      const nowIso = this.clock().toISOString();
      const summary = {
        claimed: claims.length,
        healed: heals.length,
        descSynced: descUpdates.filter((item) => item.ok).length,
        prunedExcluded,
        prunedUnregistered,
        failed: deleteFailed,
        skippedProtected,
        skippedAmbiguous,
        trashPurged: trashPurged.purgedCount || 0,
        blacklistFilesCleaned: blacklistFilesCleaned.cleanedCount || 0,
        circuitBroken: false
      };

      this.store.setSyncStatus({
        reconciling: false,
        oneBotOnline: true,
        lastReconcileAt: nowIso,
        lastReconcileReason: reason,
        lastReconcileSummary: summary,
        lastError: deleteFailed > 0 ? `有 ${deleteFailed} 条远端清理失败，将在下次对账重试` : null,
        circuitBroken: false,
        circuitBreakerReason: null
      });

      this.onEvent({
        type: "sticker-favorite-reconciled",
        reason,
        ...summary,
        at: nowIso
      });
      this.onStateChanged();

      // Upload newly healed or pending items right away in the same serialized cycle.
      await this.processPendingQueue(`post-reconcile:${reason}`);

      return { ok: true, ...summary };
    } catch (error) {
      this.store.setSyncStatus({
        reconciling: false,
        lastError: String(error?.message || error).slice(0, 300)
      });
      throw error;
    }
  }
}
