import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { isUsableStickerDescription } from "./sticker-label.js";
import { collectEntryDigests, selectBlacklistedFavorites, validMd5 } from "./blacklisted-favorites.js";

export const STICKER_COLLECTION_LIMIT = 110;
export const DEFAULT_TRASH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_BLACKLIST_PREVIEW_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const KNOWN_FAVORITE_STATUSES = new Set([
  "pending",
  "syncing",
  "added",
  "retry_wait",
  "failed",
  "skipped_unsupported",
  "market_native",
  "not_added"
]);

export class QqStickerStore {
  constructor({
    filePath,
    libraryDir,
    oneBot,
    fileManager,
    maxPromptItems = 24,
    clock = () => new Date(),
    deferFavoriteSync = false,
    trashOnDelete = Boolean(deferFavoriteSync),
    trashRetentionMs = DEFAULT_TRASH_RETENTION_MS,
    blacklistPreviewRetentionMs = DEFAULT_BLACKLIST_PREVIEW_RETENTION_MS,
    strictMirrorAutoPruneRemote = true,
    syncMarketEmojiToFavorites = false,
    onSyncNeeded = null,
    onStateChanged = null
  } = {}) {
    this.filePath = resolve(filePath);
    this.libraryDir = resolve(libraryDir);
    this.oneBot = oneBot;
    this.fileManager = fileManager;
    this.maxPromptItems = Math.max(1, Number(maxPromptItems) || 24);
    this.clock = clock;
    this.deferFavoriteSync = Boolean(deferFavoriteSync);
    this.trashOnDelete = Boolean(trashOnDelete);
    this.trashRetentionMs = Math.max(60_000, Number(trashRetentionMs) || DEFAULT_TRASH_RETENTION_MS);
    this.blacklistPreviewRetentionMs = Math.max(60_000, Number(blacklistPreviewRetentionMs) || DEFAULT_BLACKLIST_PREVIEW_RETENTION_MS);
    this.strictMirrorAutoPruneRemote = strictMirrorAutoPruneRemote !== false;
    this.syncMarketEmojiToFavorites = Boolean(syncMarketEmojiToFavorites);
    this.onSyncNeeded = typeof onSyncNeeded === "function" ? onSyncNeeded : null;
    this.onStateChanged = typeof onStateChanged === "function" ? onStateChanged : null;
    this.state = {
      version: 5,
      updatedAt: null,
      lastKnownLibraryCount: 0,
      candidates: {},
      stickers: {},
      trash: {},
      excluded: {},
      garbagePaths: []
    };
    this.operationChain = Promise.resolve();
    this.favoriteDetails = [];
    this.favoriteDetailsFetchedAt = 0;
    this.syncStatus = {
      reconciling: false,
      oneBotOnline: null,
      lastReconcileAt: null,
      lastReconcileReason: null,
      lastReconcileSummary: null,
      nextScheduledRetryAt: null,
      lastError: null,
      circuitBroken: false,
      circuitBreakerReason: null
    };
  }

  async init() {
    await mkdir(dirname(this.filePath), { recursive: true });
    await mkdir(this.libraryDir, { recursive: true });
    await mkdir(join(this.libraryDir, "pending"), { recursive: true });
    await mkdir(join(this.libraryDir, "blacklist"), { recursive: true });
    try {
      const loaded = JSON.parse(await readFile(this.filePath, "utf8"));
      if (loaded?.stickers && typeof loaded.stickers === "object") {
        this.state = normalizeState(loaded, { syncMarketEmojiToFavorites: this.syncMarketEmojiToFavorites });
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await this.save();
    await this.cleanupPrunedFiles();
  }

  setSyncStatus(patch = {}) {
    this.syncStatus = { ...this.syncStatus, ...patch };
    this.onStateChanged?.();
  }

  notifySync(reason = "store-change") {
    if (!this.onSyncNeeded) return;
    queueMicrotask(() => {
      try {
        this.onSyncNeeded(reason);
      } catch (error) {
        console.warn(`Sticker favorite sync notification failed (${reason}): ${error.message}`);
      }
    });
  }

  collectFromMessage(message, { contextMessages = [] } = {}) {
    return this.enqueue(async () => {
      const collected = [];
      let changed = false;
      for (const image of message?.images || []) {
        if (!image?.isSticker || !image.localPath || image.context === "quoted") continue;
        const entry = await this.collectOne(image, message, contextMessages);
        if (!entry) {
          delete image.stickerId;
          image.stickerNeedsReview = false;
          image.stickerCandidate = false;
          image.stickerCollectionSkipped = "capacity";
          image.stickerLabel = `表情库已达 ${STICKER_COLLECTION_LIMIT} 个，未收录；原消息图片保留`;
          continue;
        }
        image.stickerId = entry.id;
        image.stickerExcluded = entry.labelStatus === "excluded";
        image.stickerLabel = image.stickerExcluded ? "已排除，不再收录" : entry.usage || "待 AI 看图标注";
        image.stickerNeedsReview = !image.stickerExcluded && entry.labelStatus !== "ready";
        image.stickerCandidate = image.stickerNeedsReview;
        if (!image.stickerExcluded) collected.push(structuredClone(entry));
        changed = true;
      }
      if (changed) await this.save();
      return collected;
    });
  }

  async collectOne(image, message, contextMessages) {
    void contextMessages;
    const bytes = await readFile(image.localPath);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const md5 = createHash("md5").update(bytes).digest("hex");
    const marketEmojiId = normalizeMarketEmojiId(image.emojiId);
    const excluded = Object.values(this.state.excluded).find((item) => (
      item.sha256s.includes(sha256) || item.md5s.includes(md5)
      || (marketEmojiId && item.marketEmojiIds.includes(marketEmojiId))
    ));
    if (excluded) {
      excluded.receiveCount += 1;
      excluded.lastSeenAt = this.nowIso();
      excluded.sha256s = [...new Set([...excluded.sha256s, sha256])];
      excluded.md5s = [...new Set([...excluded.md5s, md5])];
      if (marketEmojiId) excluded.marketEmojiIds = [...new Set([...excluded.marketEmojiIds, marketEmojiId])];
      if (!excluded.filesCleanedAt && !excluded.archivedSticker?.localPath) {
        const localPath = join(this.libraryDir, "blacklist", `${excluded.id}${safeExtension(image.localPath, image.mimeType)}`);
        await writeFile(localPath, bytes, { mode: 0o600 });
        excluded.archivedSticker = normalizeEntry(excluded.id, {
          sha256, md5, localPath, mimeType: image.mimeType, size: bytes.length,
          marketEmojiId, qqSummary: image.summary, createdAt: excluded.excludedAt,
          lastSeenAt: excluded.lastSeenAt, usage: "", labelStatus: "needs_review"
        });
      }
      return { ...excluded, labelStatus: "excluded" };
    }
    const duplicate = [...Object.values(this.state.stickers), ...Object.values(this.state.candidates)].find((item) => (
      item.sha256 === sha256
      || (item.sha256s || []).includes(sha256)
      || normalizeMd5(item.md5) === md5
      || normalizeMd5(item.favoriteOptimizedMd5) === md5
      || (item.md5s || []).includes(md5)
      || (marketEmojiId && item.marketEmojiId === marketEmojiId)
      || (marketEmojiId && (item.marketEmojiIds || []).includes(marketEmojiId))
    ));
    if (duplicate) {
      duplicate.receiveCount += 1;
      duplicate.lastSeenAt = this.nowIso();
      duplicate.lastSource = sourceInfo(message);
      return duplicate;
    }

    if (Object.keys(this.state.stickers).length + Object.keys(this.state.candidates).length >= STICKER_COLLECTION_LIMIT) return null;

    const id = uniqueStickerId({
      ...this.state.stickers,
      ...this.state.candidates,
      ...this.state.trash,
      ...this.state.excluded
    }, sha256);
    const extension = safeExtension(image.localPath, image.mimeType);
    const localPath = join(this.libraryDir, "pending", `${id}${extension}`);
    await writeFile(localPath, bytes, { mode: 0o600 });
    const entry = normalizeEntry(id, {
      sha256,
      md5,
      localPath,
      mimeType: String(image.mimeType || "application/octet-stream"),
      size: Number(image.size || bytes.length),
      marketEmojiId,
      marketPackageId: Number(image.emojiPackageId || 0),
      marketKey: String(image.emojiKey || ""),
      qqSummary: cleanLabel(image.summary),
      usage: "",
      labelStatus: "awaiting_ai",
      labelSource: null,
      labelError: null,
      favoriteEmojiId: null,
      favoriteStatus: "not_added",
      favoriteError: null,
      receiveCount: 1,
      sendCount: 0,
      createdAt: this.nowIso(),
      lastSeenAt: this.nowIso(),
      lastUsedAt: null,
      lastSource: sourceInfo(message)
    });
    entry.labelStatus = "awaiting_ai";
    entry.labelSource = null;
    entry.favoriteStatus = "not_added";
    this.state.candidates[id] = entry;
    return entry;
  }

  async ensureFavorite(entry, { forceRefresh = false } = {}) {
    if (!entry) return entry;
    if (entry.marketEmojiId && !this.syncMarketEmojiToFavorites) {
      entry.favoriteStatus = "market_native";
      entry.favoriteError = null;
      entry.favoriteErrorCode = null;
      return entry;
    }
    if (entry.favoriteStatus === "added") return entry;
    await this.refreshFavoriteDetails(forceRefresh);
    const entryDigests = new Set(collectEntryDigests(entry));
    const existing = this.favoriteDetails.find((item) => entryDigests.has(validMd5(item.md5)));
    if (existing?.emoji_id) {
      entry.favoriteEmojiId = String(existing.emoji_id);
      entry.favoriteStatus = "added";
      entry.favoriteError = null;
      entry.favoriteErrorCode = null;
      entry.favoriteSyncedAt = entry.favoriteSyncedAt || this.nowIso();
      if (entry.usage && entry.favoriteDescSyncedUsage !== entry.usage) {
        await this.syncFavoriteDescription(entry).catch(() => {});
      }
      return entry;
    }
    if (!this.fileManager?.addCustomFace) throw new Error("QQ native favorite staging is unavailable");
    const result = await this.fileManager.addCustomFace(entry);
    const emojiId = String(result?.emojiId || result?.emoji_id || "").trim();
    entry.favoriteEmojiId = emojiId || null;
    entry.favoriteStatus = "added";
    entry.favoriteError = null;
    entry.favoriteErrorCode = null;
    entry.favoriteSyncedAt = this.nowIso();
    this.favoriteDetailsFetchedAt = 0;
    if (entry.usage) {
      await this.syncFavoriteDescription(entry).catch(() => {});
    }
    return entry;
  }

  async refreshFavoriteDetails(force = false) {
    if (!this.oneBot?.fetchCustomFaceDetails) return [];
    if (!force && Date.now() - this.favoriteDetailsFetchedAt < 5 * 60 * 1000) return this.favoriteDetails;
    this.favoriteDetails = await this.oneBot.fetchCustomFaceDetails(1000);
    this.favoriteDetailsFetchedAt = Date.now();
    return this.favoriteDetails;
  }

  resolveRequests(requests = []) {
    const resolved = [];
    const seen = new Set();
    for (const request of requests) {
      const id = String(request?.id || "").trim();
      if (!id || seen.has(id)) continue;
      const entry = this.state.stickers[id];
      if (!entry || entry.labelStatus !== "ready") continue;
      seen.add(id);
      resolved.push({
        id: entry.id,
        sourcePath: entry.localPath,
        name: basename(entry.localPath),
        size: entry.size,
        mimeType: entry.mimeType,
        usage: entry.usage,
        marketEmojiId: entry.marketEmojiId,
        marketPackageId: entry.marketPackageId,
        marketKey: entry.marketKey,
        qqSummary: entry.qqSummary,
        delivered: false
      });
    }
    return resolved;
  }

  async sendSticker(targetType, targetId, sticker) {
    let result;
    if (sticker.marketEmojiId) {
      const marketFace = {
        emojiId: sticker.marketEmojiId,
        emojiPackageId: sticker.marketPackageId,
        key: sticker.marketKey,
        summary: sticker.qqSummary || sticker.usage || "表情"
      };
      result = targetType === "private"
        ? await this.oneBot.sendPrivateMarketFace(targetId, marketFace)
        : await this.oneBot.sendGroupMarketFace(targetId, marketFace);
    } else {
      result = await this.fileManager.sendSticker(targetType, targetId, sticker);
    }
    if (result?.ok) {
      await this.enqueue(async () => {
        const entry = this.state.stickers[sticker.id];
        if (!entry) return;
        entry.sendCount += 1;
        entry.lastUsedAt = this.nowIso();
        await this.save();
      });
    }
    return result;
  }

  applyLabels(labels = []) {
    let shouldNotify = false;
    return this.enqueue(async () => {
      const updated = [];
      let changed = false;
      for (const candidate of labels) {
        const id = String(candidate?.id || "");
        const usage = normalizeUsage(candidate?.usage);
        if (candidate?.decision === "blacklist" && isUsableStickerDescription(usage)) {
          const pending = this.state.candidates[id];
          if (!pending) continue;
          await this.excludeEntries([{ ...pending, usage }], "ai_rejected");
          updated.push({ id, usage, labelStatus: "excluded", decision: "blacklist" });
          changed = true;
          continue;
        }
        if (!isUsableStickerDescription(usage)) {
          const pending = this.state.candidates[id];
          if (pending) {
            await this.removeManagedFile(pending.localPath, { pendingOnly: true });
            delete this.state.candidates[id];
            changed = true;
          }
          continue;
        }
        let entry = this.state.stickers[id];
        if (!entry) {
          const pending = this.state.candidates[id];
          if (!pending) continue;
          if (Object.keys(this.state.stickers).length >= STICKER_COLLECTION_LIMIT) {
            await this.removeManagedFile(pending.localPath, { pendingOnly: true });
            delete this.state.candidates[id];
            updated.push({ id, usage: "收录容量已满，未入库", labelStatus: "capacity_skipped" });
            changed = true;
            continue;
          }
          const extension = safeExtension(pending.localPath, pending.mimeType);
          const admittedPath = join(this.libraryDir, `${id}${extension}`);
          if (resolve(pending.localPath) !== resolve(admittedPath)) {
            await rename(pending.localPath, admittedPath);
          }
          const isMarketNative = Boolean(pending.marketEmojiId && !this.syncMarketEmojiToFavorites);
          entry = normalizeEntry(id, {
            ...pending,
            localPath: admittedPath,
            usage,
            labelStatus: "ready",
            labelSource: "agent-vision",
            labelError: null,
            favoriteStatus: isMarketNative ? "market_native" : "pending",
            favoriteError: null,
            favoriteErrorCode: null,
            favoriteRetryCount: 0,
            favoriteNextRetryAt: null
          });
          delete this.state.candidates[id];
          this.state.stickers[id] = entry;
          this.state.lastKnownLibraryCount = Object.keys(this.state.stickers).length;
          changed = true;
        }
        entry.usage = usage;
        entry.labelStatus = "ready";
        entry.labelSource = "agent-vision";
        entry.labelError = null;
        entry.favoriteError = null;

        if (entry.marketEmojiId && !this.syncMarketEmojiToFavorites) {
          entry.favoriteStatus = "market_native";
        } else if (this.deferFavoriteSync) {
          if (entry.favoriteStatus !== "added") {
            entry.favoriteStatus = "pending";
            entry.favoriteErrorCode = null;
          }
          shouldNotify = true;
        } else {
          try {
            await this.ensureFavorite(entry);
          } catch (error) {
            entry.favoriteStatus = "failed";
            entry.favoriteError = String(error?.message || error).slice(0, 500);
          }
        }
        updated.push(structuredClone(entry));
        changed = true;
      }
      if (changed) await this.save();
      if (shouldNotify) this.notifySync("label-admitted");
      return updated;
    });
  }

  claimLabelRequests(messages = []) {
    return this.enqueue(async () => {
      const requests = this.labelRequests(messages);
      for (const request of requests) {
        const candidate = this.state.candidates[request.id];
        if (candidate) candidate.labelStatus = "labeling";
      }
      if (requests.length) await this.save();
      return requests;
    });
  }

  stageLabels(labels = []) {
    return this.enqueue(async () => {
      const staged = [];
      let changed = false;
      for (const label of labels) {
        const id = String(label?.id || "");
        const usage = normalizeUsage(label?.usage);
        const candidate = this.state.candidates[id];
        if (!candidate) continue;
        if (!isUsableStickerDescription(usage)) {
          await this.removeManagedFile(candidate.localPath, { pendingOnly: true });
          delete this.state.candidates[id];
          changed = true;
          continue;
        }
        candidate.usage = usage;
        candidate.labelDecision = label?.decision === "blacklist" ? "blacklist" : "keep";
        candidate.labelStatus = "ready_to_commit";
        candidate.labelSource = "agent-vision";
        candidate.labelError = null;
        staged.push(structuredClone(candidate));
        changed = true;
      }
      if (changed) await this.save();
      return staged;
    });
  }

  commitStagedLabels(ids = []) {
    const wanted = new Set((ids || []).map(String));
    const labels = Object.values(this.state.candidates)
      .filter((candidate) => wanted.has(candidate.id) && candidate.labelStatus === "ready_to_commit" && normalizeUsage(candidate.usage))
      .map((candidate) => ({
        id: candidate.id,
        usage: candidate.usage,
        ...(candidate.labelDecision === "blacklist" ? { decision: "blacklist" } : {})
      }));
    return this.applyLabels(labels);
  }

  stagedLabels(messages = []) {
    const ids = new Set((messages || []).flatMap((message) => (
      (message?.images || []).map((image) => String(image?.stickerId || "")).filter(Boolean)
    )));
    return Object.values(this.state.candidates)
      .filter((candidate) => ids.has(candidate.id) && candidate.labelStatus === "ready_to_commit" && normalizeUsage(candidate.usage))
      .map((candidate) => ({
        id: candidate.id,
        usage: candidate.usage,
        ...(candidate.labelDecision === "blacklist" ? { decision: "blacklist" } : {})
      }));
  }

  async syncFavoriteDescription(entry) {
    if (!entry?.favoriteEmojiId || !this.oneBot?.modifyCustomFace) return;
    await this.oneBot.modifyCustomFace(entry.favoriteEmojiId, `场景：${entry.usage}`.slice(0, 80));
    entry.favoriteDescSyncedUsage = entry.usage;
  }

  retryPendingFavorites() {
    if (this.deferFavoriteSync) {
      return this.retryAllFailedFavorites().then(() => []);
    }
    return this.enqueue(async () => {
      const updated = [];
      for (const entry of Object.values(this.state.stickers)) {
        if (entry.labelStatus !== "ready" || entry.favoriteStatus === "added" || entry.favoriteStatus === "skipped_unsupported" || entry.favoriteStatus === "market_native") continue;
        try {
          await this.ensureFavorite(entry);
        } catch (error) {
          entry.favoriteStatus = "failed";
          entry.favoriteError = String(error?.message || error).slice(0, 500);
        }
        updated.push(structuredClone(entry));
      }
      if (updated.length) await this.save();
      return updated;
    });
  }

  retryFavorite(id) {
    return this.enqueue(async () => {
      const normalizedId = String(id || "").trim();
      const entry = this.state.stickers[normalizedId];
      if (!entry) return null;
      if (entry.marketEmojiId && !this.syncMarketEmojiToFavorites) {
        entry.favoriteStatus = "market_native";
        await this.save();
        return { id: normalizedId, queued: false, skipped: true, reason: "商城原生表情不加入自定义收藏", item: publicStickerEntry(entry) };
      }
      if (entry.favoriteStatus === "added") {
        // Allow forcing description resync if dirty
        if (entry.usage && entry.favoriteDescSyncedUsage !== entry.usage) {
          entry.favoriteError = null;
          await this.save();
          this.notifySync("manual-retry-desc");
          return { id: normalizedId, queued: true, item: publicStickerEntry(entry) };
        }
        return { id: normalizedId, queued: false, alreadySynced: true, item: publicStickerEntry(entry) };
      }
      entry.favoriteStatus = "pending";
      entry.favoriteError = null;
      entry.favoriteErrorCode = null;
      entry.favoriteRetryCount = 0;
      entry.favoriteNextRetryAt = null;
      await this.save();
      if (this.deferFavoriteSync) {
        this.notifySync("manual-retry");
      } else {
        try {
          await this.ensureFavorite(entry);
        } catch (error) {
          entry.favoriteStatus = "failed";
          entry.favoriteError = String(error?.message || error).slice(0, 500);
        }
        await this.save();
      }
      return { id: normalizedId, queued: true, item: publicStickerEntry(entry) };
    });
  }

  retryAllFailedFavorites({ includeSkipped = false } = {}) {
    return this.enqueue(async () => {
      const ids = [];
      for (const entry of Object.values(this.state.stickers)) {
        if (entry.labelStatus !== "ready") continue;
        if (entry.marketEmojiId && !this.syncMarketEmojiToFavorites) continue;
        const shouldRetry = entry.favoriteStatus === "failed"
          || entry.favoriteStatus === "retry_wait"
          || (includeSkipped && entry.favoriteStatus === "skipped_unsupported");
        if (!shouldRetry) continue;
        entry.favoriteStatus = "pending";
        entry.favoriteError = null;
        entry.favoriteErrorCode = null;
        entry.favoriteRetryCount = 0;
        entry.favoriteNextRetryAt = null;
        ids.push(entry.id);
      }
      if (ids.length) {
        await this.save();
        if (this.deferFavoriteSync) this.notifySync("manual-retry-all");
      }
      return { queuedCount: ids.length, ids };
    });
  }

  promptCatalog({ all = false } = {}) {
    return Object.values(this.state.stickers)
      .filter((entry) => entry.localPath && entry.usage && entry.labelStatus === "ready")
      .sort((a, b) => {
        const aTime = Date.parse(a.lastUsedAt || a.lastSeenAt || a.createdAt || 0) || 0;
        const bTime = Date.parse(b.lastUsedAt || b.lastSeenAt || b.createdAt || 0) || 0;
        return bTime - aTime;
      })
      .slice(0, all ? undefined : this.maxPromptItems)
      .map((entry) => ({
        id: entry.id,
        usage: entry.usage,
        labelStatus: entry.labelStatus,
        qqSummary: entry.qqSummary || null
      }));
  }

  curationCatalog() {
    return Object.values(this.state.stickers)
      .filter((entry) => entry.localPath && entry.labelStatus === "ready" && isUsableStickerDescription(entry.usage))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((entry) => ({ id: entry.id, localPath: entry.localPath, usage: entry.usage, receiveCount: entry.receiveCount, sendCount: entry.sendCount }));
  }

  retainSelection(snapshot, keepIds) {
    return this.enqueue(async () => {
      const selected = new Set(keepIds);
      const current = this.curationCatalog();
      if (selected.size !== 80 || keepIds.length !== 80 || selected.size > snapshot.length
        || keepIds.some((id) => !snapshot.some((entry) => entry.id === id))) throw new Error("拒绝无效表情筛选结果");
      if (JSON.stringify(current.map(({ id, usage, localPath }) => ({ id, usage, localPath })))
        !== JSON.stringify(snapshot.map(({ id, usage, localPath }) => ({ id, usage, localPath })))) {
        throw new Error("筛选期间表情库已被编辑；本次未删除任何表情");
      }
      const removed = current.filter((entry) => !selected.has(entry.id));
      for (const entry of removed) {
        const managedPath = resolve(entry.localPath);
        if (!managedPath.startsWith(`${this.libraryDir}${sep}`) || managedPath.startsWith(`${this.libraryDir}${sep}pending${sep}`)) {
          throw new Error("筛选删除目标不属于已入库表情目录");
        }
      }
      await this.excludeEntries(removed.map((entry) => this.state.stickers[entry.id]), "curation");
      return removed.map((entry) => entry.id);
    });
  }

  // Called inside the store's operation queue.
  async excludeEntries(entries, reason) {
    for (const entry of entries) {
      const path = resolve(entry.localPath);
      if (path === this.libraryDir || !path.startsWith(`${this.libraryDir}${sep}`)) {
        throw new Error("排除目标不属于表情库目录");
      }
    }
    const previous = this.state;
    const removedIds = new Set(entries.map((entry) => entry.id));
    const excluded = { ...previous.excluded };
    for (const entry of entries) excluded[entry.id] = exclusionRecord(entry, reason, this.nowIso());
    const nextStickers = Object.fromEntries(Object.entries(previous.stickers).filter(([id]) => !removedIds.has(id)));
    const nextTrash = Object.fromEntries(Object.entries(previous.trash || {}).filter(([id]) => !removedIds.has(id)));
    this.state = {
      ...previous,
      stickers: nextStickers,
      candidates: Object.fromEntries(Object.entries(previous.candidates).filter(([id]) => !removedIds.has(id))),
      trash: nextTrash,
      excluded,
      lastKnownLibraryCount: Object.keys(nextStickers).length
    };
    try { await this.save(); }
    catch (error) { this.state = previous; throw error; }

    if (this.deferFavoriteSync) {
      this.notifySync("excluded");
    } else {
      await this.flushExcludedFavorites([...removedIds]).catch((error) => console.warn(`QQ blacklist favorite cleanup deferred: ${error.message}`));
    }
    await this.flushPrunedFiles().catch((error) => console.warn(`Excluded file cleanup will resume on recovery: ${error.message}`));
  }

  cleanupExcludedFavorites() { return this.enqueue(() => this.flushExcludedFavorites()); }

  async flushExcludedFavorites(ids = null) {
    const wanted = new Set(ids || Object.keys(this.state.excluded));
    const excluded = Object.fromEntries(Object.entries(this.state.excluded).filter(([id]) => wanted.has(id)));
    if (!this.oneBot?.fetchCustomFaceDetails || !this.oneBot?.deleteCustomFace) return { supported: false, deleted: 0, remaining: null };
    const select = (faces) => selectBlacklistedFavorites({ ...this.state, excluded }, faces);
    let targets, remaining, afterFaces, failure = null, attempted = 0;
    try {
      targets = select(await this.refreshFavoriteDetails(true));
      for (const target of targets) {
        try {
          await this.oneBot.deleteCustomFace(target.emojiId);
          attempted++;
        } catch (error) {
          failure = String(error.message || error).slice(0, 300);
          // Do not abort remaining deletions on single-item error.
        }
      }
      afterFaces = await this.refreshFavoriteDetails(true);
      remaining = select(afterFaces);
    } catch (error) { failure = String(error.message || error).slice(0, 300); }
    for (const entry of Object.values(excluded)) {
      const digests = new Set([
        ...collectEntryDigests(entry),
        ...collectEntryDigests(entry.archivedSticker)
      ]);
      const stillPresent = remaining?.some((target) => digests.has(target.md5));
      const protectedPresent = !stillPresent && afterFaces?.some((face) => digests.has(validMd5(face.md5)));
      entry.favoriteCleanupStatus = remaining ? stillPresent ? "pending" : protectedPresent ? "protected" : "absent" : "unknown";
      entry.favoriteCleanupError = protectedPresent ? "与可用表情、候选或歧义标识冲突，未删除" : stillPresent || !remaining ? failure : null;
      entry.favoriteCleanupCheckedAt = this.nowIso();
    }
    await this.save();
    const remainingIds = new Set((remaining || []).map((target) => target.emojiId));
    return {
      supported: true,
      matched: targets?.length || 0,
      deleted: remaining ? (targets || []).filter((target) => !remainingIds.has(target.emojiId)).length : 0,
      remaining: remaining?.length ?? null,
      protected: Object.values(excluded).filter((entry) => entry.favoriteCleanupStatus === "protected").length,
      attempted,
      error: failure
    };
  }

  cleanupPrunedFiles() { return this.enqueue(() => this.flushPrunedFiles()); }

  cleanExcludedFiles() {
    return this.cleanBlacklistFilesInternal({ forceAll: true });
  }

  cleanExpiredBlacklistFiles({ maxAgeMs = this.blacklistPreviewRetentionMs, forceAll = false } = {}) {
    return this.cleanBlacklistFilesInternal({ maxAgeMs, forceAll });
  }

  cleanBlacklistFilesInternal({ maxAgeMs = this.blacklistPreviewRetentionMs, forceAll = true } = {}) {
    return this.enqueue(async () => {
      const nowMs = this.clock().getTime();
      const entries = Object.values(this.state.excluded);
      const targets = entries.filter((entry) => {
        if (!entry.archivedSticker?.localPath) return false;
        if (forceAll) return true;
        if (!["absent", "deleted"].includes(entry.favoriteCleanupStatus || "")) return false;
        const anchor = Date.parse(entry.excludedAt || entry.archivedSticker?.createdAt || "");
        return Number.isFinite(anchor) && (nowMs - anchor) >= maxAgeMs;
      });
      if (!targets.length) {
        return { cleanedCount: 0, freedBytes: 0, pendingFiles: (this.state.garbagePaths || []).length };
      }

      const targetIds = new Set(targets.map((entry) => entry.id));
      const paths = [...new Set(targets.map((entry) => entry.archivedSticker?.localPath).filter(Boolean).map((path) => resolve(path)))];
      const protectedPaths = new Set();
      for (const entry of [
        ...Object.values(this.state.stickers),
        ...Object.values(this.state.candidates),
        ...Object.values(this.state.trash || {}).map((record) => record.entry).filter(Boolean)
      ]) {
        protectedPaths.add(resolve(entry.localPath));
        try { protectedPaths.add(await realpath(entry.localPath)); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      const sizes = new Map();
      for (const path of paths) {
        const info = await this.inspectManagedFile(path);
        if (protectedPaths.has(path) || (info && protectedPaths.has(await realpath(path)))) {
          throw new Error("黑名单文件仍被可用表情、回收站或识别任务引用，未清理");
        }
        if (info) sizes.set(path, info.size);
      }
      const previous = this.state;
      const excluded = Object.fromEntries(entries.map((entry) => {
        if (!targetIds.has(entry.id)) return [entry.id, entry];
        const { archivedSticker, ...record } = entry;
        return [entry.id, {
          ...record,
          usage: entry.usage || archivedSticker?.usage || "",
          filesCleanedAt: entry.filesCleanedAt || this.nowIso()
        }];
      }));
      this.state = {
        ...previous,
        excluded,
        garbagePaths: [...new Set([...(previous.garbagePaths || []), ...paths])]
      };
      try { await this.save(); } catch (error) { this.state = previous; throw error; }
      await this.flushPrunedFiles();
      let cleanedCount = 0, freedBytes = 0;
      for (const [path, size] of sizes) {
        try { await lstat(path); }
        catch (error) {
          if (error.code !== "ENOENT") throw error;
          cleanedCount++; freedBytes += size;
        }
      }
      return { cleanedCount, freedBytes, pendingFiles: this.state.garbagePaths.length };
    });
  }

  async flushPrunedFiles() {
    const livePaths = new Set([
      ...Object.values(this.state.stickers),
      ...Object.values(this.state.candidates),
      ...Object.values(this.state.trash || {}).map((record) => record.entry).filter(Boolean),
      ...Object.values(this.state.excluded).map((entry) => entry.archivedSticker).filter(Boolean)
    ].filter((entry) => entry.localPath).map((entry) => resolve(entry.localPath)));
    const remaining = [];
    for (const path of this.state.garbagePaths || []) {
      if (livePaths.has(resolve(path))) continue;
      try { await this.removeManagedFile(path); }
      catch (error) { remaining.push(path); console.warn(`Pruned sticker cleanup deferred: ${error.message}`); }
    }
    this.state.garbagePaths = remaining;
    if (remaining.length) console.warn(`${remaining.length} pruned sticker files will be cleaned on recovery`);
    await this.save();
  }

  updateUsage(id, value) {
    return this.enqueue(async () => {
      const normalizedId = String(id || "").trim();
      const entry = this.state.stickers[normalizedId];
      if (!entry) return null;
      const usage = normalizeUsage(value);
      if (usage.length < 2 || !isUsableStickerDescription(usage)) {
        throw new Error("表情备注需要是有效的中文使用场景，长度为 2–80 个字符");
      }
      entry.usage = usage;
      entry.labelStatus = "ready";
      entry.labelSource = "owner-edit";
      entry.labelError = null;
      entry.favoriteError = null;
      if (this.deferFavoriteSync) {
        await this.save();
        this.notifySync("usage-updated");
        return publicStickerEntry(entry);
      }
      try {
        await this.syncFavoriteDescription(entry);
      } catch (error) {
        entry.favoriteError = String(error?.message || error).slice(0, 500);
      }
      await this.save();
      return publicStickerEntry(entry);
    });
  }

  trashSticker(id, { reason = "manual" } = {}) {
    return this.enqueue(async () => {
      const normalizedId = String(id || "").trim();
      const entry = this.state.stickers[normalizedId];
      if (!entry) return null;
      this.assertManagedPath(entry.localPath);
      const nowIso = this.nowIso();
      const purgeAt = new Date(Date.parse(nowIso) + this.trashRetentionMs).toISOString();
      const previous = this.state;
      const nextStickers = Object.fromEntries(Object.entries(previous.stickers).filter(([key]) => key !== normalizedId));
      const trashRecord = {
        id: entry.id,
        trashedAt: nowIso,
        purgeAt,
        reason: String(reason || "manual"),
        previousFavoriteStatus: entry.favoriteStatus || "pending",
        favoriteCleanupStatus: entry.favoriteEmojiId ? "pending" : "unchecked",
        favoriteCleanupError: null,
        favoriteCleanupCheckedAt: null,
        entry: structuredClone(entry)
      };
      this.state = {
        ...previous,
        stickers: nextStickers,
        trash: { ...(previous.trash || {}), [normalizedId]: trashRecord },
        lastKnownLibraryCount: Object.keys(nextStickers).length
      };
      try { await this.save(); } catch (error) { this.state = previous; throw error; }
      if (this.deferFavoriteSync) {
        this.notifySync("trashed");
      } else if (entry.favoriteEmojiId && this.oneBot?.deleteCustomFace) {
        // Best effort sync delete in non-deferred mode
        await this.oneBot.deleteCustomFace(entry.favoriteEmojiId).catch(() => {});
      }
      return {
        ...publicStickerEntry(entry),
        ...publicTrashEntry(trashRecord, this.clock().getTime())
      };
    });
  }

  deleteSticker(id, options = {}) {
    const useTrash = options.trash ?? this.trashOnDelete;
    if (useTrash) return this.trashSticker(id, options);
    return this.blacklistSticker(id, "manual");
  }

  blacklistSticker(id, reason = "manual") {
    return this.enqueue(async () => {
      const normalizedId = String(id || "").trim();
      const entry = this.state.stickers[normalizedId]
        || this.state.candidates[normalizedId]
        || this.state.trash?.[normalizedId]?.entry;
      if (!entry) return null;
      await this.excludeEntries([entry], reason);
      return publicStickerEntry(entry);
    });
  }

  restoreTrashedSticker(id) {
    return this.enqueue(async () => {
      const normalizedId = String(id || "").trim();
      const record = this.state.trash?.[normalizedId];
      if (!record) return null;
      if (Object.keys(this.state.stickers).length + Object.keys(this.state.candidates).length >= STICKER_COLLECTION_LIMIT) {
        throw new Error(`表情库已达 ${STICKER_COLLECTION_LIMIT} 个，请先移除一个表情再恢复。`);
      }
      if (this.state.stickers[normalizedId] || this.state.candidates[normalizedId]) {
        throw new Error("表情记录发生冲突，未覆盖现有表情");
      }
      const entry = normalizeEntry(normalizedId, record.entry);
      this.assertManagedPath(entry.localPath);
      const info = await this.inspectManagedFile(entry.localPath);
      if (!info) {
        const previous = this.state;
        this.state = {
          ...previous,
          trash: Object.fromEntries(Object.entries(previous.trash || {}).filter(([key]) => key !== normalizedId))
        };
        await this.save();
        return { id: normalizedId, restored: false, missingFile: true };
      }

      const isMarketNative = Boolean(entry.marketEmojiId && !this.syncMarketEmojiToFavorites);
      const restored = {
        ...entry,
        labelStatus: "ready",
        favoriteStatus: isMarketNative ? "market_native" : "pending",
        favoriteEmojiId: null,
        favoriteError: null,
        favoriteErrorCode: null,
        favoriteRetryCount: 0,
        favoriteNextRetryAt: null,
        favoriteDescSyncedUsage: null
      };
      if (!this.deferFavoriteSync && !isMarketNative) {
        try {
          await this.ensureFavorite(restored, { forceRefresh: true });
        } catch (error) {
          restored.favoriteStatus = "failed";
          restored.favoriteError = String(error?.message || error).slice(0, 500);
        }
      }
      const previous = this.state;
      const nextStickers = { ...previous.stickers, [normalizedId]: restored };
      this.state = {
        ...previous,
        trash: Object.fromEntries(Object.entries(previous.trash || {}).filter(([key]) => key !== normalizedId)),
        stickers: nextStickers,
        lastKnownLibraryCount: Object.keys(nextStickers).length
      };
      try { await this.save(); } catch (error) { this.state = previous; throw error; }
      if (this.deferFavoriteSync && !isMarketNative) this.notifySync("restored-trash");
      return { id: normalizedId, restored: true, item: publicStickerEntry(restored) };
    });
  }

  restoreSticker(id) {
    const normalizedId = String(id || "").trim();
    if (this.state.trash?.[normalizedId]) return this.restoreTrashedSticker(normalizedId);
    return this.restoreExcluded(normalizedId);
  }

  purgeSticker(id) {
    return this.enqueue(async () => {
      const normalizedId = String(id || "").trim();
      const record = this.state.trash?.[normalizedId];
      if (!record) return null;
      const localPath = record.entry?.localPath;
      if (localPath) this.assertManagedPath(localPath);
      const previous = this.state;
      this.state = {
        ...previous,
        trash: Object.fromEntries(Object.entries(previous.trash || {}).filter(([key]) => key !== normalizedId)),
        garbagePaths: [...new Set([...(previous.garbagePaths || []), ...(localPath ? [localPath] : [])])]
      };
      try { await this.save(); } catch (error) { this.state = previous; throw error; }
      await this.flushPrunedFiles().catch((error) => console.warn(`Purged trash sticker cleanup deferred: ${error.message}`));
      if (this.deferFavoriteSync) this.notifySync("trash-purged");
      return { id: normalizedId, purged: true, forgotten: true };
    });
  }

  emptyTrash() {
    return this.enqueue(async () => {
      const records = Object.values(this.state.trash || {});
      if (!records.length) return { purgedCount: 0, ids: [] };
      const localPaths = [];
      for (const record of records) {
        if (record.entry?.localPath) {
          this.assertManagedPath(record.entry.localPath);
          localPaths.push(record.entry.localPath);
        }
      }
      const ids = records.map((record) => record.id);
      const previous = this.state;
      this.state = {
        ...previous,
        trash: {},
        garbagePaths: [...new Set([...(previous.garbagePaths || []), ...localPaths])]
      };
      try { await this.save(); } catch (error) { this.state = previous; throw error; }
      await this.flushPrunedFiles().catch((error) => console.warn(`Emptied trash cleanup deferred: ${error.message}`));
      if (this.deferFavoriteSync) this.notifySync("trash-emptied");
      return { purgedCount: ids.length, ids };
    });
  }

  purgeExpiredTrash() {
    return this.enqueue(async () => {
      const nowMs = this.clock().getTime();
      const expired = Object.values(this.state.trash || {}).filter((record) => {
        const purgeMs = Date.parse(record.purgeAt || "");
        return Number.isFinite(purgeMs) && purgeMs <= nowMs;
      });
      if (!expired.length) return { purgedCount: 0, ids: [] };
      const expiredIds = new Set(expired.map((record) => record.id));
      const localPaths = [];
      for (const record of expired) {
        if (record.entry?.localPath) {
          this.assertManagedPath(record.entry.localPath);
          localPaths.push(record.entry.localPath);
        }
      }
      const previous = this.state;
      this.state = {
        ...previous,
        trash: Object.fromEntries(Object.entries(previous.trash || {}).filter(([key]) => !expiredIds.has(key))),
        garbagePaths: [...new Set([...(previous.garbagePaths || []), ...localPaths])]
      };
      try { await this.save(); } catch (error) { this.state = previous; throw error; }
      await this.flushPrunedFiles().catch((error) => console.warn(`Expired trash cleanup deferred: ${error.message}`));
      return { purgedCount: expired.length, ids: [...expiredIds] };
    });
  }

  restoreExcluded(id) {
    return this.enqueue(async () => {
      const entry = this.state.excluded[String(id || "").trim()];
      if (!entry) return null;
      if (Object.keys(this.state.stickers).length + Object.keys(this.state.candidates).length >= STICKER_COLLECTION_LIMIT) {
        throw new Error(`表情库已达 ${STICKER_COLLECTION_LIMIT} 个，请先移除一个表情再恢复。`);
      }
      if (this.state.stickers[entry.id] || this.state.candidates[entry.id]) {
        throw new Error("表情记录发生冲突，未覆盖现有表情");
      }
      const archive = entry.archivedSticker;
      let canRestore = archive?.labelStatus === "ready" && isUsableStickerDescription(archive.usage);
      if (canRestore) {
        this.assertManagedPath(archive.localPath);
        try {
          const bytes = await readFile(archive.localPath);
          const sha256 = createHash("sha256").update(bytes).digest("hex");
          const md5 = createHash("md5").update(bytes).digest("hex");
          if (!entry.sha256s.includes(sha256) && !entry.md5s.includes(md5)) {
            throw new Error("黑名单预览指纹不匹配，未恢复表情");
          }
        } catch (error) {
          if (error.code === "ENOENT") canRestore = false;
          else throw error;
        }
      }
      if (!canRestore) {
        await this.forgetEntry(entry.id);
        return { id: entry.id, restored: false, awaitingNewArrival: true };
      }
      const previous = this.state;
      const isMarketNative = Boolean(archive.marketEmojiId && !this.syncMarketEmojiToFavorites);
      const restored = {
        ...normalizeEntry(entry.id, archive),
        labelStatus: "ready",
        sha256s: entry.sha256s,
        md5s: entry.md5s,
        marketEmojiIds: entry.marketEmojiIds,
        receiveCount: (archive.receiveCount || 1) + entry.receiveCount,
        lastSeenAt: entry.lastSeenAt || archive.lastSeenAt,
        favoriteStatus: isMarketNative ? "market_native" : "pending",
        favoriteEmojiId: null,
        favoriteError: null,
        favoriteErrorCode: null,
        favoriteRetryCount: 0,
        favoriteNextRetryAt: null,
        favoriteDescSyncedUsage: null
      };
      if (!this.deferFavoriteSync && !isMarketNative) {
        try {
          await this.ensureFavorite(restored, { forceRefresh: true });
        } catch (error) {
          restored.favoriteStatus = "failed";
          restored.favoriteError = String(error?.message || error).slice(0, 500);
        }
      }
      const nextStickers = { ...previous.stickers, [entry.id]: restored };
      this.state = {
        ...previous,
        excluded: Object.fromEntries(Object.entries(previous.excluded).filter(([key]) => key !== entry.id)),
        stickers: nextStickers,
        lastKnownLibraryCount: Object.keys(nextStickers).length
      };
      try { await this.save(); } catch (error) { this.state = previous; throw error; }
      if (this.deferFavoriteSync && !isMarketNative) this.notifySync("restored-excluded");
      return { id: entry.id, restored: true, awaitingNewArrival: false };
    });
  }

  forgetSticker(id) {
    const normalizedId = String(id || "").trim();
    if (this.state.trash?.[normalizedId]) return this.purgeSticker(normalizedId);
    return this.enqueue(() => this.forgetEntry(normalizedId));
  }

  // Called only within the operation queue.
  async forgetEntry(id) {
    const entry = this.state.stickers[id] || this.state.excluded[id] || this.state.trash?.[id]?.entry;
    if (!entry) return null;
    const localPaths = [
      this.state.stickers[id]?.localPath,
      this.state.excluded[id]?.archivedSticker?.localPath,
      this.state.trash?.[id]?.entry?.localPath
    ].filter(Boolean);
    for (const localPath of localPaths) this.assertManagedPath(localPath);
    const previous = this.state;
    const nextStickers = Object.fromEntries(Object.entries(previous.stickers).filter(([key]) => key !== id));
    this.state = {
      ...previous,
      stickers: nextStickers,
      trash: Object.fromEntries(Object.entries(previous.trash || {}).filter(([key]) => key !== id)),
      excluded: Object.fromEntries(Object.entries(previous.excluded).filter(([key]) => key !== id)),
      garbagePaths: [...new Set([...(previous.garbagePaths || []), ...localPaths])],
      lastKnownLibraryCount: Object.keys(nextStickers).length
    };
    try { await this.save(); } catch (error) { this.state = previous; throw error; }
    await this.flushPrunedFiles().catch((error) => console.warn(`Forgotten sticker cleanup deferred: ${error.message}`));
    if (this.deferFavoriteSync) this.notifySync("forgotten");
    return { id, forgotten: true };
  }

  // --- Coordinator two-phase lock methods ---

  claimNextFavoriteTask() {
    return this.enqueue(async () => {
      const nowMs = this.clock().getTime();
      let changed = false;

      // Pass 1: pending or due retry_wait uploads
      for (const entry of Object.values(this.state.stickers)) {
        if (entry.labelStatus !== "ready") continue;
        if (entry.marketEmojiId && !this.syncMarketEmojiToFavorites) {
          if (entry.favoriteStatus !== "market_native") {
            entry.favoriteStatus = "market_native";
            entry.favoriteError = null;
            entry.favoriteErrorCode = null;
            changed = true;
          }
          continue;
        }
        const isPending = entry.favoriteStatus === "pending";
        const isDueRetry = entry.favoriteStatus === "retry_wait"
          && (!entry.favoriteNextRetryAt || Date.parse(entry.favoriteNextRetryAt) <= nowMs);
        if (isPending || isDueRetry) {
          entry.favoriteStatus = "syncing";
          entry.favoriteLastAttemptAt = this.nowIso();
          await this.save();
          return { kind: "upload", entry: structuredClone(entry) };
        }
      }

      // Pass 2: description sync dirty on already-added favorites
      for (const entry of Object.values(this.state.stickers)) {
        if (entry.labelStatus !== "ready") continue;
        if (entry.favoriteStatus === "added" && entry.favoriteEmojiId && entry.usage && entry.favoriteDescSyncedUsage !== entry.usage) {
          if (changed) await this.save();
          return { kind: "desc", entry: structuredClone(entry) };
        }
      }

      if (changed) await this.save();
      return null;
    });
  }

  completeFavoriteTask(id, result = {}) {
    return this.enqueue(async () => {
      const entry = this.state.stickers[id];
      if (!entry) return false;
      const nowIso = this.nowIso();

      if (result.kind === "desc") {
        if (result.ok) {
          if (entry.usage === result.syncedUsage) {
            entry.favoriteDescSyncedUsage = result.syncedUsage;
          }
          entry.favoriteError = null;
        } else if (result.error) {
          entry.favoriteError = String(result.error).slice(0, 500);
        }
        await this.save();
        return true;
      }

      if (result.status === "offline") {
        if (entry.favoriteStatus === "syncing") {
          entry.favoriteStatus = entry.favoriteRetryCount > 0 ? "retry_wait" : "pending";
        }
        await this.save();
        return true;
      }

      if (result.status === "market_native") {
        entry.favoriteStatus = "market_native";
        entry.favoriteError = null;
        entry.favoriteErrorCode = null;
        await this.save();
        return true;
      }

      if (result.status === "added") {
        entry.favoriteStatus = "added";
        entry.favoriteEmojiId = result.emojiId || entry.favoriteEmojiId || null;
        entry.favoriteSyncedAt = result.syncedAt || nowIso;
        entry.favoriteLastAttemptAt = nowIso;
        entry.favoriteError = null;
        entry.favoriteErrorCode = null;
        entry.favoriteRetryCount = 0;
        entry.favoriteNextRetryAt = null;
        if (result.descSyncedUsage) entry.favoriteDescSyncedUsage = result.descSyncedUsage;
        if (result.optimizedMd5) {
          entry.favoriteOptimizedMd5 = result.optimizedMd5;
          entry.md5s = [...new Set([...(entry.md5s || []), result.optimizedMd5])];
        }
        if (result.optimizedSha256) {
          entry.sha256s = [...new Set([...(entry.sha256s || []), result.optimizedSha256])];
        }
        if (result.optimizedSize != null) entry.favoriteOptimizedSize = Number(result.optimizedSize);
        await this.save();
        return true;
      }

      if (result.status === "skipped_unsupported") {
        entry.favoriteStatus = "skipped_unsupported";
        entry.favoriteLastAttemptAt = nowIso;
        entry.favoriteError = String(result.error || "表情格式或大小不受支持").slice(0, 500);
        entry.favoriteErrorCode = result.errorCode || "UNSUPPORTED_FORMAT";
        entry.favoriteNextRetryAt = null;
        await this.save();
        return true;
      }

      if (result.status === "retry_wait" || result.status === "failed") {
        entry.favoriteStatus = result.status;
        entry.favoriteLastAttemptAt = nowIso;
        entry.favoriteError = String(result.error || "QQ 收藏同步失败").slice(0, 500);
        entry.favoriteErrorCode = result.errorCode || "REMOTE_REJECTED";
        entry.favoriteRetryCount = Number(result.retryCount ?? (entry.favoriteRetryCount || 0));
        entry.favoriteNextRetryAt = result.status === "retry_wait" ? (result.nextRetryAt || null) : null;
        await this.save();
        return true;
      }

      return false;
    });
  }

  snapshotForReconcile() {
    return this.enqueue(async () => structuredClone({
      stickers: this.state.stickers,
      candidates: this.state.candidates,
      trash: this.state.trash || {},
      excluded: this.state.excluded,
      lastKnownLibraryCount: this.state.lastKnownLibraryCount ?? Object.keys(this.state.stickers).length
    }));
  }

  applyReconcileUpdates({ claims = [], heals = [], descUpdates = [], excludedUpdates = [], trashUpdates = [] } = {}) {
    return this.enqueue(async () => {
      let changed = false;
      const nowIso = this.nowIso();

      for (const claim of claims) {
        const entry = this.state.stickers[claim.id];
        if (!entry) continue;
        entry.favoriteStatus = "added";
        entry.favoriteEmojiId = claim.emojiId;
        entry.favoriteSyncedAt = entry.favoriteSyncedAt || nowIso;
        entry.favoriteError = null;
        entry.favoriteErrorCode = null;
        entry.favoriteRetryCount = 0;
        entry.favoriteNextRetryAt = null;
        changed = true;
      }

      for (const heal of heals) {
        const entry = this.state.stickers[heal.id];
        if (!entry || entry.favoriteStatus !== "added") continue;
        entry.favoriteStatus = "pending";
        entry.favoriteEmojiId = null;
        entry.favoriteError = null;
        entry.favoriteErrorCode = null;
        entry.favoriteRetryCount = 0;
        entry.favoriteNextRetryAt = null;
        entry.favoriteDescSyncedUsage = null;
        entry.favoriteAutoHealCount = (entry.favoriteAutoHealCount || 0) + 1;
        entry.favoriteLastHealedAt = nowIso;
        changed = true;
      }

      for (const desc of descUpdates) {
        const entry = this.state.stickers[desc.id];
        if (!entry) continue;
        if (desc.ok && entry.usage === desc.usage) {
          entry.favoriteDescSyncedUsage = desc.usage;
          entry.favoriteError = null;
        } else if (desc.error) {
          entry.favoriteError = String(desc.error).slice(0, 500);
        }
        changed = true;
      }

      for (const item of excludedUpdates) {
        const entry = this.state.excluded[item.id];
        if (!entry) continue;
        entry.favoriteCleanupStatus = item.status;
        entry.favoriteCleanupError = item.error || null;
        entry.favoriteCleanupCheckedAt = nowIso;
        changed = true;
      }

      for (const item of trashUpdates) {
        const record = this.state.trash?.[item.id];
        if (!record) continue;
        record.favoriteCleanupStatus = item.status;
        record.favoriteCleanupError = item.error || null;
        record.favoriteCleanupCheckedAt = nowIso;
        changed = true;
      }

      if (changed) await this.save();
      return changed;
    });
  }

  isProtectedFace(md5, emojiId) {
    const normalizedMd5 = validMd5(md5);
    const normalizedId = String(emojiId || "").trim();
    const active = [...Object.values(this.state.stickers), ...Object.values(this.state.candidates)];
    return active.some((entry) => (
      (normalizedId && String(entry.favoriteEmojiId || "").trim() === normalizedId)
      || (normalizedMd5 && collectEntryDigests(entry).includes(normalizedMd5))
    ));
  }

  assertManagedPath(path) {
    const managedPath = resolve(String(path || ""));
    if (managedPath === this.libraryDir || !managedPath.startsWith(`${this.libraryDir}${sep}`)) {
      throw new Error("表情副本不属于网关表情库，未进行操作");
    }
  }

  publicState() {
    const nowMs = this.clock().getTime();
    const entries = Object.values(this.state.stickers);
    const candidates = Object.values(this.state.candidates);
    const trashEntries = Object.values(this.state.trash || {});
    const excludedEntries = Object.values(this.state.excluded);

    const addedCount = entries.filter((entry) => entry.favoriteStatus === "added").length;
    const pendingCount = entries.filter((entry) => entry.favoriteStatus === "pending").length;
    const syncingCount = entries.filter((entry) => entry.favoriteStatus === "syncing").length;
    const retryWaitCount = entries.filter((entry) => entry.favoriteStatus === "retry_wait").length;
    const failedCount = entries.filter((entry) => entry.favoriteStatus === "failed").length;
    const skippedUnsupportedCount = entries.filter((entry) => entry.favoriteStatus === "skipped_unsupported").length;
    const marketNativeCount = entries.filter((entry) => entry.favoriteStatus === "market_native").length;

    const retryTimestamps = entries
      .filter((entry) => entry.favoriteStatus === "retry_wait" && entry.favoriteNextRetryAt)
      .map((entry) => Date.parse(entry.favoriteNextRetryAt))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const nextRetryIso = retryTimestamps.length
      ? new Date(retryTimestamps[0]).toISOString()
      : this.syncStatus.nextScheduledRetryAt || null;

    const favoriteSync = {
      total: entries.length,
      synced: addedCount,
      added: addedCount,
      pending: pendingCount,
      syncing: syncingCount,
      retryWait: retryWaitCount,
      failed: failedCount,
      skippedUnsupported: skippedUnsupportedCount,
      marketNative: marketNativeCount,
      trashed: trashEntries.length,
      blacklisted: excludedEntries.length,
      reconciling: Boolean(this.syncStatus.reconciling),
      oneBotOnline: this.syncStatus.oneBotOnline,
      lastReconcileAt: this.syncStatus.lastReconcileAt || null,
      lastReconcileReason: this.syncStatus.lastReconcileReason || null,
      lastReconcileSummary: this.syncStatus.lastReconcileSummary || null,
      nextScheduledRetryAt: nextRetryIso,
      lastError: this.syncStatus.lastError || null,
      circuitBroken: Boolean(this.syncStatus.circuitBroken),
      circuitBreakerReason: this.syncStatus.circuitBreakerReason || null
    };

    const trashItems = trashEntries
      .map((record) => publicTrashEntry(record, nowMs))
      .sort((a, b) => Date.parse(b.trashedAt || 0) - Date.parse(a.trashedAt || 0));

    return {
      total: entries.length,
      collectionLimit: STICKER_COLLECTION_LIMIT,
      collectionFull: entries.length + candidates.length >= STICKER_COLLECTION_LIMIT,
      ready: entries.filter((entry) => entry.labelStatus === "ready").length,
      awaitingAi: candidates.filter((entry) => entry.labelStatus !== "ready_to_commit").length,
      awaitingCommit: candidates.filter((entry) => entry.labelStatus === "ready_to_commit").length,
      needsReview: candidates.length,
      favoritePending: entries.filter((entry) => entry.favoriteStatus !== "added" && entry.favoriteStatus !== "market_native").length,
      cleanupPending: (this.state.garbagePaths || []).length,
      excludedCount: excludedEntries.length,
      excludedItems: excludedEntries.map((entry) => {
        const excludedMs = Date.parse(entry.excludedAt || "");
        const autoCleanPreviewAt = entry.archivedSticker?.localPath && !entry.filesCleanedAt && Number.isFinite(excludedMs)
          ? new Date(excludedMs + this.blacklistPreviewRetentionMs).toISOString()
          : null;
        return {
          id: entry.id,
          reason: entry.reason,
          excludedAt: entry.excludedAt,
          lastSeenAt: entry.lastSeenAt,
          receiveCount: entry.receiveCount,
          usage: entry.usage || entry.archivedSticker?.usage || "",
          filesCleanedAt: entry.filesCleanedAt || null,
          autoCleanPreviewAt,
          favoriteCleanupStatus: entry.favoriteCleanupStatus || "unchecked",
          favoriteCleanupError: entry.favoriteCleanupError || null,
          favoriteCleanupCheckedAt: entry.favoriteCleanupCheckedAt || null,
          hasPreview: Boolean(entry.archivedSticker?.localPath),
          canRestore: Boolean(entry.archivedSticker?.localPath && entry.archivedSticker.labelStatus === "ready"
            && isUsableStickerDescription(entry.archivedSticker.usage))
        };
      }),
      trashCount: trashItems.length,
      trashRetentionDays: Math.round(this.trashRetentionMs / (24 * 60 * 60 * 1000)),
      trash: trashItems,
      trashItems,
      strictMirrorAutoPruneRemote: this.strictMirrorAutoPruneRemote,
      favoriteSync,
      mirror: favoriteSync,
      items: entries.map(publicStickerEntry),
      candidates: candidates.map((entry) => ({
        id: entry.id,
        status: entry.labelStatus,
        usage: entry.labelStatus === "ready_to_commit" ? entry.usage : "",
        receiveCount: entry.receiveCount,
        createdAt: entry.createdAt,
        lastSeenAt: entry.lastSeenAt,
        labelError: entry.labelError || null
      }))
    };
  }

  imageAsset(id) {
    const normalizedId = String(id || "").trim();
    if (!/^st_[a-f0-9]{12,64}$/i.test(normalizedId)) return null;
    const entry = this.state.stickers[normalizedId]
      || this.state.candidates[normalizedId]
      || this.state.trash?.[normalizedId]?.entry
      || this.state.excluded[normalizedId]?.archivedSticker;
    if (!entry?.localPath) return null;
    const localPath = resolve(entry.localPath);
    if (localPath === this.libraryDir || !localPath.startsWith(`${this.libraryDir}${sep}`)) return null;
    return {
      id: normalizedId,
      localPath,
      mimeType: /^image\/(?:jpeg|png|gif|webp|bmp)$/i.test(entry.mimeType) ? entry.mimeType : mimeTypeForPath(localPath),
      ready: Boolean(this.state.stickers[normalizedId]),
      updatedAt: entry.lastSeenAt || entry.createdAt || this.state.updatedAt
    };
  }

  removeInvalidEntries() {
    return this.enqueue(async () => {
      const removed = [];
      for (const [id, entry] of Object.entries(this.state.stickers)) {
        if (entry.labelStatus === "ready" && isUsableStickerDescription(entry.usage)) continue;
        await this.removeManagedFile(entry.localPath);
        delete this.state.stickers[id];
        removed.push({ id, reason: "invalid-or-empty-label" });
      }
      for (const [id, entry] of Object.entries(this.state.candidates)) {
        if (entry.labelStatus !== "ready_to_commit" || isUsableStickerDescription(entry.usage)) continue;
        await this.removeManagedFile(entry.localPath, { pendingOnly: true });
        delete this.state.candidates[id];
        removed.push({ id, reason: "invalid-staged-label" });
      }
      if (removed.length) {
        this.state.lastKnownLibraryCount = Object.keys(this.state.stickers).length;
        await this.save();
      }
      return removed;
    });
  }

  labelRequests(messages = [], { includeInProgress = false } = {}) {
    const requests = [];
    const seen = new Set();
    for (const message of messages || []) {
      for (const image of message?.images || []) {
        const id = String(image?.stickerId || "");
        const candidate = this.state.candidates[id];
        if (!id || !candidate || seen.has(id) || !candidate.localPath) continue;
        if (!includeInProgress && candidate.labelStatus !== "awaiting_ai") continue;
        seen.add(id);
        requests.push({
          id,
          localPath: candidate.localPath,
          mimeType: candidate.mimeType,
          qqSummary: candidate.qqSummary || null,
          sourceText: String(message?.text || "")
        });
      }
    }
    return requests;
  }

  markLabelFailure(requests = [], error) {
    return this.enqueue(async () => {
      const message = String(error?.message || error || "AI 表情标注失败").slice(0, 500);
      let changed = false;
      for (const request of requests) {
        const candidate = this.state.candidates[String(request?.id || "")];
        if (!candidate) continue;
        candidate.labelStatus = "label_failed";
        candidate.labelError = message;
        changed = true;
      }
      if (changed) await this.save();
    });
  }

  discardCandidates(requests = []) {
    return this.enqueue(async () => {
      const discarded = [];
      const pendingRoot = resolve(this.libraryDir, "pending");
      for (const request of requests) {
        const id = String(request?.id || "");
        const candidate = this.state.candidates[id];
        if (!candidate) continue;
        const candidatePath = resolve(candidate.localPath);
        if (candidatePath === pendingRoot || !candidatePath.startsWith(`${pendingRoot}${sep}`)) {
          throw new Error(`Refusing to delete sticker candidate outside pending directory: ${id}`);
        }
        await rm(candidatePath, { force: true });
        delete this.state.candidates[id];
        discarded.push(id);
      }
      if (discarded.length) await this.save();
      return discarded;
    });
  }

  async inspectManagedFile(path, { pendingOnly = false } = {}) {
    const managedRoot = pendingOnly ? resolve(this.libraryDir, "pending") : this.libraryDir;
    const managedPath = resolve(String(path || ""));
    if (managedPath === managedRoot || !managedPath.startsWith(`${managedRoot}${sep}`)) {
      throw new Error(`Refusing to delete sticker outside managed directory: ${managedPath}`);
    }
    let info;
    try { info = await lstat(managedPath); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    const root = await realpath(managedRoot), parent = await realpath(dirname(managedPath));
    if (!info.isFile() || parent !== root && !parent.startsWith(`${root}${sep}`)) {
      throw new Error("拒绝清理符号链接、目录或表情库外的文件");
    }
    return info;
  }

  async removeManagedFile(path, options = {}) {
    if (!await this.inspectManagedFile(path, options)) return;
    const managedPath = resolve(String(path));
    await rm(managedPath, { force: true });
  }

  enqueue(operation) {
    const next = this.operationChain.then(operation, operation);
    this.operationChain = next.catch(() => {});
    return next;
  }

  async save() {
    this.state.version = 5;
    this.state.updatedAt = this.nowIso();
    const temporary = `${this.filePath}.tmp-${process.pid}`;
    await writeFile(temporary, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    await rename(temporary, this.filePath);
    this.onStateChanged?.();
  }

  nowIso() {
    return this.clock().toISOString();
  }
}

function normalizeState(value, { syncMarketEmojiToFavorites = false } = {}) {
  const stickers = {};
  const candidates = {};
  for (const [id, raw] of Object.entries(value.stickers || {})) {
    if (!raw?.localPath || !raw?.sha256) continue;
    const normalized = normalizeEntry(id, raw, { isStartupLoad: true, syncMarketEmojiToFavorites });
    if (raw.labelStatus === "ready") {
      stickers[id] = { ...normalized, usage: normalizeUsage(raw.usage), labelStatus: "ready" };
    } else {
      candidates[id] = {
        ...normalized,
        usage: "",
        labelStatus: "awaiting_ai",
        labelSource: null,
        favoriteStatus: "not_added"
      };
    }
  }
  for (const [id, raw] of Object.entries(value.candidates || {})) {
    if (!raw?.localPath || !raw?.sha256 || stickers[id]) continue;
    const stagedUsage = normalizeUsage(raw.usage);
    const readyToCommit = raw.labelStatus === "ready_to_commit" && stagedUsage;
    candidates[id] = {
      ...normalizeEntry(id, raw, { isStartupLoad: true, syncMarketEmojiToFavorites }),
      usage: readyToCommit ? stagedUsage : "",
      labelStatus: readyToCommit ? "ready_to_commit" : "awaiting_ai",
      labelSource: readyToCommit ? "agent-vision" : null,
      favoriteStatus: "not_added"
    };
  }
  const trash = {};
  for (const [id, raw] of Object.entries(value.trash || {})) {
    if (!/^st_[a-f0-9]{12,64}$/i.test(id) || !raw?.entry?.localPath || !raw?.entry?.sha256) continue;
    if (stickers[id] || candidates[id]) continue;
    trash[id] = {
      id,
      trashedAt: raw.trashedAt || value.updatedAt || null,
      purgeAt: raw.purgeAt || null,
      reason: String(raw.reason || "manual"),
      previousFavoriteStatus: String(raw.previousFavoriteStatus || raw.entry.favoriteStatus || "pending"),
      favoriteCleanupStatus: ["absent", "deleted", "pending", "unknown", "protected", "unchecked"].includes(raw.favoriteCleanupStatus)
        ? raw.favoriteCleanupStatus
        : "unchecked",
      favoriteCleanupError: raw.favoriteCleanupError ? String(raw.favoriteCleanupError).slice(0, 300) : null,
      favoriteCleanupCheckedAt: raw.favoriteCleanupCheckedAt || null,
      entry: normalizeEntry(id, raw.entry, { isStartupLoad: true, syncMarketEmojiToFavorites })
    };
  }
  const excluded = {};
  for (const [id, raw] of Object.entries(value.excluded || {})) {
    if (!/^st_[a-f0-9]{12,64}$/i.test(id) || !raw || !["manual", "curation", "ai_rejected"].includes(raw.reason)) continue;
    const entry = {
      id,
      sha256s: validDigests(raw.sha256s, 64),
      md5s: validDigests(raw.md5s, 32),
      marketEmojiIds: validDigests(raw.marketEmojiIds, 32),
      reason: raw.reason,
      favoriteCleanupStatus: ["absent", "deleted", "pending", "unknown", "protected"].includes(raw.favoriteCleanupStatus) ? raw.favoriteCleanupStatus : "unchecked",
      favoriteCleanupError: raw.favoriteCleanupError ? String(raw.favoriteCleanupError).slice(0, 300) : null,
      favoriteCleanupCheckedAt: raw.favoriteCleanupCheckedAt || null,
      excludedAt: raw.excludedAt || null,
      lastSeenAt: raw.lastSeenAt || null,
      receiveCount: Math.max(0, Number(raw.receiveCount) || 0),
      usage: normalizeUsage(raw.usage || raw.archivedSticker?.usage),
      filesCleanedAt: typeof raw.filesCleanedAt === "string" && Number.isFinite(Date.parse(raw.filesCleanedAt)) ? raw.filesCleanedAt : null
    };
    if (!entry.filesCleanedAt && raw.archivedSticker?.localPath && raw.archivedSticker?.sha256) {
      entry.archivedSticker = normalizeEntry(id, raw.archivedSticker, { isStartupLoad: true, syncMarketEmojiToFavorites });
    }
    if (entry.sha256s.length || entry.md5s.length || entry.marketEmojiIds.length) excluded[id] = entry;
  }

  const loadedCount = Object.keys(stickers).length;
  const rawLastKnown = Number(value.lastKnownLibraryCount);
  const lastKnownLibraryCount = Number.isFinite(rawLastKnown) && rawLastKnown >= 0
    ? (loadedCount > 0 ? loadedCount : Math.floor(rawLastKnown))
    : loadedCount;

  return {
    version: 5,
    updatedAt: value.updatedAt || null,
    lastKnownLibraryCount,
    candidates,
    stickers,
    trash,
    excluded,
    garbagePaths: Array.isArray(value.garbagePaths) ? value.garbagePaths.filter((path) => typeof path === "string") : []
  };
}

function validDigests(values, length) {
  const pattern = new RegExp(`^[a-f0-9]{${length}}$`, "i");
  return [...new Set((Array.isArray(values) ? values : []).filter((value) => typeof value === "string" && pattern.test(value)).map((value) => value.toLowerCase()))];
}

function exclusionRecord(entry, reason, now) {
  const record = {
    id: entry.id,
    sha256s: validDigests([entry.sha256, ...(entry.sha256s || [])], 64),
    md5s: validDigests([entry.md5, entry.favoriteOptimizedMd5, ...(entry.md5s || [])], 32),
    marketEmojiIds: validDigests([entry.marketEmojiId, ...(entry.marketEmojiIds || [])], 32),
    reason,
    excludedAt: now,
    lastSeenAt: entry.lastSeenAt || null,
    receiveCount: 0,
    archivedSticker: structuredClone(entry)
  };
  if (!record.sha256s.length && !record.md5s.length && !record.marketEmojiIds.length) {
    throw new Error("表情缺少有效指纹，未删除表情");
  }
  return record;
}

function normalizeFavoriteStatus(rawStatus, { isStartupLoad = false, marketEmojiId = null, syncMarketEmojiToFavorites = false } = {}) {
  if (marketEmojiId && !syncMarketEmojiToFavorites && rawStatus !== "added" && rawStatus !== "synced") {
    return "market_native";
  }
  if (rawStatus === "synced" || rawStatus === "added") return "added";
  if (rawStatus === "syncing") return isStartupLoad ? "pending" : "syncing";
  if (KNOWN_FAVORITE_STATUSES.has(rawStatus)) return rawStatus;
  return "pending";
}

function normalizeEntry(id, raw, options = {}) {
  const marketEmojiId = normalizeMarketEmojiId(raw.marketEmojiId);
  const optimizedMd5 = validMd5(raw.favoriteOptimizedMd5) || null;
  const md5s = validDigests([...(Array.isArray(raw.md5s) ? raw.md5s : []), ...(optimizedMd5 ? [optimizedMd5] : [])], 32);
  return {
    id,
    sha256: String(raw.sha256),
    md5: String(raw.md5 || ""),
    sha256s: validDigests(raw.sha256s, 64),
    md5s,
    marketEmojiIds: validDigests(raw.marketEmojiIds, 32),
    localPath: String(raw.localPath),
    mimeType: String(raw.mimeType || "application/octet-stream"),
    size: Number(raw.size || 0),
    marketEmojiId,
    marketPackageId: Number(raw.marketPackageId || 0),
    marketKey: String(raw.marketKey || ""),
    qqSummary: cleanLabel(raw.qqSummary),
    usage: normalizeUsage(raw.usage),
    labelDecision: raw.labelDecision === "blacklist" ? "blacklist" : "keep",
    labelStatus: raw.labelStatus === "ready" ? "ready" : "needs_review",
    labelSource: String(raw.labelSource || "legacy"),
    labelError: raw.labelError ? String(raw.labelError).slice(0, 500) : null,
    favoriteEmojiId: raw.favoriteEmojiId ? String(raw.favoriteEmojiId) : null,
    favoriteStatus: normalizeFavoriteStatus(raw.favoriteStatus, { ...options, marketEmojiId }),
    favoriteError: raw.favoriteError ? String(raw.favoriteError).slice(0, 500) : null,
    favoriteErrorCode: raw.favoriteErrorCode ? String(raw.favoriteErrorCode).slice(0, 64) : null,
    favoriteRetryCount: Math.max(0, Math.floor(Number(raw.favoriteRetryCount) || 0)),
    favoriteNextRetryAt: typeof raw.favoriteNextRetryAt === "string" && Number.isFinite(Date.parse(raw.favoriteNextRetryAt))
      ? raw.favoriteNextRetryAt : null,
    favoriteLastAttemptAt: typeof raw.favoriteLastAttemptAt === "string" && Number.isFinite(Date.parse(raw.favoriteLastAttemptAt))
      ? raw.favoriteLastAttemptAt : null,
    favoriteSyncedAt: typeof raw.favoriteSyncedAt === "string" && Number.isFinite(Date.parse(raw.favoriteSyncedAt))
      ? raw.favoriteSyncedAt : null,
    favoriteDescSyncedUsage: raw.favoriteDescSyncedUsage ? normalizeUsage(raw.favoriteDescSyncedUsage) : null,
    favoriteOptimizedMd5: optimizedMd5,
    favoriteOptimizedSize: raw.favoriteOptimizedSize != null && Number.isFinite(Number(raw.favoriteOptimizedSize))
      ? Math.max(0, Number(raw.favoriteOptimizedSize)) : null,
    favoriteAutoHealCount: Math.max(0, Math.floor(Number(raw.favoriteAutoHealCount) || 0)),
    favoriteLastHealedAt: typeof raw.favoriteLastHealedAt === "string" && Number.isFinite(Date.parse(raw.favoriteLastHealedAt))
      ? raw.favoriteLastHealedAt : null,
    receiveCount: Math.max(1, Number(raw.receiveCount || 1)),
    sendCount: Math.max(0, Number(raw.sendCount || 0)),
    createdAt: raw.createdAt || null,
    lastSeenAt: raw.lastSeenAt || null,
    lastUsedAt: raw.lastUsedAt || null,
    lastSource: raw.lastSource || null
  };
}

function sourceInfo(message) {
  return {
    type: message?.rawType === "private" ? "private" : "group",
    id: String(message?.groupId || message?.senderId || ""),
    messageId: String(message?.messageId || ""),
    senderId: String(message?.senderId || ""),
    seenAt: message?.timestamp || null
  };
}

function uniqueStickerId(stickers, sha256) {
  for (const length of [12, 16, 24, 32, 64]) {
    const id = `st_${sha256.slice(0, length)}`;
    if (!stickers[id]) return id;
  }
  throw new Error("Unable to allocate a unique sticker id");
}

function safeExtension(path, mimeType) {
  const extension = extname(String(path || "")).toLowerCase();
  if ([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"].includes(extension)) return extension;
  return ({
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/bmp": ".bmp"
  })[String(mimeType || "").toLowerCase()] || ".img";
}

function cleanLabel(value) {
  return String(value || "").replace(/[\r\n|]+/g, " ").trim().slice(0, 80);
}

function normalizeUsage(value) {
  return String(value || "").replace(/[\r\n|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

function publicStickerEntry(entry) {
  const usage = entry.usage || "";
  return {
    id: entry.id,
    usage,
    labelStatus: entry.labelStatus,
    labelSource: entry.labelSource,
    favoriteStatus: entry.favoriteStatus,
    favoriteError: entry.favoriteError || null,
    favoriteErrorCode: entry.favoriteErrorCode || null,
    favoriteEmojiId: entry.favoriteEmojiId || null,
    favoriteRetryCount: Number(entry.favoriteRetryCount || 0),
    favoriteNextRetryAt: entry.favoriteNextRetryAt || null,
    favoriteLastAttemptAt: entry.favoriteLastAttemptAt || null,
    favoriteSyncedAt: entry.favoriteSyncedAt || null,
    favoriteOptimizedMd5: entry.favoriteOptimizedMd5 || null,
    favoriteOptimizedSize: entry.favoriteOptimizedSize ?? null,
    favoriteAutoHealCount: Number(entry.favoriteAutoHealCount || 0),
    favoriteDescSyncedUsage: entry.favoriteDescSyncedUsage || null,
    favoriteDescDirty: Boolean(entry.favoriteStatus === "added" && usage && entry.favoriteDescSyncedUsage !== usage),
    size: Number(entry.size || 0),
    mimeType: entry.mimeType || "application/octet-stream",
    isMarketEmoji: Boolean(entry.marketEmojiId),
    receiveCount: entry.receiveCount,
    sendCount: entry.sendCount,
    createdAt: entry.createdAt,
    lastSeenAt: entry.lastSeenAt,
    lastUsedAt: entry.lastUsedAt
  };
}

function publicTrashEntry(record, nowMs) {
  const entry = record.entry || {};
  const purgeMs = Date.parse(record.purgeAt || "");
  const remainingMs = Number.isFinite(purgeMs) ? Math.max(0, purgeMs - nowMs) : 0;
  const remainingDays = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));
  return {
    id: record.id,
    usage: entry.usage || "",
    trashedAt: record.trashedAt || null,
    purgeAt: record.purgeAt || null,
    remainingMs,
    remainingDays,
    reason: record.reason || "manual",
    previousFavoriteStatus: record.previousFavoriteStatus || entry.favoriteStatus || "pending",
    favoriteCleanupStatus: record.favoriteCleanupStatus || "unchecked",
    favoriteCleanupError: record.favoriteCleanupError || null,
    size: Number(entry.size || 0),
    mimeType: entry.mimeType || "application/octet-stream",
    hasPreview: Boolean(entry.localPath),
    canRestore: Boolean(entry.localPath && isUsableStickerDescription(entry.usage))
  };
}

function normalizeMd5(value) {
  return String(value || "").replace(/[^a-f0-9]/gi, "").toLowerCase();
}

function normalizeMarketEmojiId(value) {
  const id = String(value || "").trim().toLowerCase();
  return /^[a-f0-9]{32}$/.test(id) ? id : null;
}

function mimeTypeForPath(path) {
  return ({
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp"
  })[extname(String(path || "")).toLowerCase()] || "application/octet-stream";
}
