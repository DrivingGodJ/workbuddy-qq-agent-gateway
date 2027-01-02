import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { EventEmitter } from "node:events";
import { formatLocalTime } from "../qq/message-normalizer.js";
import { normalizeSpeakerGreetings } from "../qq/speaker-greeting-settings.js";
import { hasLocalVisualImage, isImageAttachment } from "../security/subscription-input.js";

// A due subscription queues behind the active turn, then runs before later
// ordinary wake-ups. Delivery retries and explicit controls still take precedence.
export const TRIGGER_PRIORITY = Object.freeze({ scheduled: 1, followup: 3, message_count: 3, mention: 4, poke: 4, subscription_auto: 5, retry: 6, control: 7 });
export const REPLY_FOLLOWUP_MS = 120_000;
const MESSAGE_WAKE_REASONS = new Set(["scheduled", "followup", "message_count", "mention", "poke"]);
const LEGACY_EMPTY_REPLY_PLACEHOLDER = "这条消息暂时无法安全回复。";
const HOME_ASSISTANT_ATTEMPT_TTL_MS = 30 * 60_000;
const HOME_ASSISTANT_ATTEMPT_LIMIT = 256;
const HOME_ASSISTANT_ACTION_KEY = /^[a-f0-9]{24,64}$/u;
const RECENT_MEDIA_MESSAGES_LIMIT = 80;

export function rateLimitResumeAt(error) {
  const match = String(error || "").match(/\b429\b[\s\S]*?(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+UTC\+8/u);
  if (!match) return null;
  const timestamp = Date.parse(`${match[1]}T${match[2]}+08:00`);
  return Number.isFinite(timestamp) ? timestamp + 5_000 : null;
}

export function isAuthTurnError(error) {
  const code = String(error?.code || "");
  if (["WORKBUDDY_AUTH_ERROR", "AUTH_REQUIRED", "UNAUTHENTICATED"].includes(code)) return true;
  const message = String(error?.message || error || "");
  return /未登录|请先登录|登录已失效|authentication failed|not logged in|unauthorized/i.test(message);
}

export function isBridgeOrTimeoutError(error) {
  const code = String(error?.code || "");
  if ([
    "WORKBUDDY_BRIDGE_DISCONNECTED",
    "WORKBUDDY_IDLE_TIMEOUT",
    "WORKBUDDY_COMPACTION_TIMEOUT",
    "WORKBUDDY_TRANSIENT_UPSTREAM",
    "WORKBUDDY_BRIDGE_TIMEOUT",
    "THREAD_RESUME_FAILED"
  ].includes(code)) return true;
  if (error?.name === "WorkBuddyResumeError") return true;
  const message = String(error?.message || error || "");
  return /bridge disconnected|timed out|EPIPE|ETIMEDOUT|ECONNRESET|ECONNREFUSED/i.test(message);
}

export function isRecoverableTurnError(error) {
  if (!error) return false;
  const code = String(error?.code || "");
  if (["RECALLED_INPUT", "REPLY_DISABLED", "CANCELLED"].includes(code)) return false;
  if (error?.name === "WorkBuddyTurnCancelledError") return false;
  if (isAuthTurnError(error)) return false;
  if (rateLimitResumeAt(error) != null) return false;
  return isBridgeOrTimeoutError(error) || error?.safeToRetry === true;
}

function rollbackUnconfirmedTurnReads(group, processing) {
  if (Number(group.liveSession?.lastSentSequence || 0) > 0 || group.failedDelivery) return;
  const hasBaseline = Array.isArray(processing?.priorReadSequences);
  const priorReadSet = new Set((processing?.priorReadSequences || []).map(Number));
  const priorLastRead = Math.max(0, Number(processing?.priorReadSequence || 0));
  let rolledBack = false;
  for (const message of group.pendingMessages) {
    if (message.readAt && (!hasBaseline || !priorReadSet.has(Number(message.sequence)))) {
      delete message.readAt;
      rolledBack = true;
    }
  }
  if (group.liveSession && Number(group.liveSession.lastReadSequence || 0) > priorLastRead) {
    group.liveSession.lastReadSequence = priorLastRead;
  }
  if (rolledBack) {
    const deferred = Number(group.deferredThroughSequence || 0);
    if (Number(group.periodicCheckedThroughSequence || 0) > deferred) {
      group.periodicCheckedThroughSequence = deferred;
    }
  }
}

export class SessionStore {
  constructor({ filePath, clock = () => new Date(), defaultAgentConfig = null } = {}) {
    this.filePath = filePath;
    this.clock = clock;
    this.defaultAgentConfig = normalizeAgentConfig(defaultAgentConfig);
    this.state = { version: 4, updatedAt: null, nextSequence: 1, groups: {} };
    this.saveChain = Promise.resolve();
    this.messageEvents = new EventEmitter();
  }

  async init({ allowedGroups = [], legacyContextPath = null } = {}) {
    await mkdir(dirname(this.filePath), { recursive: true });
    let loaded = null;
    try {
      loaded = JSON.parse(await readFile(this.filePath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (loaded?.groups && typeof loaded.groups === "object") {
      this.state = normalizeState(loaded, this.defaultAgentConfig, this.clock().getTime());
    } else if (legacyContextPath) {
      await this.importLegacyThreads(legacyContextPath);
    }
    for (const groupId of allowedGroups) this.ensureGroup(groupId);
    for (const group of Object.values(this.state.groups)) {
      if (Date.parse(group.replyFollowup?.expiresAt) <= this.clock().getTime()) group.replyFollowup = null;
      // The old count/clock triggers must not wake conversations after the policy changes.
      if (!group.failedDelivery && !group.busy && !group.processing
        && ["message_count", "scheduled"].includes(group.pendingTrigger?.reason)) group.pendingTrigger = null;
      if (group.busy || group.processing) {
        group.replyFollowup = null;
        const interruptedProcessing = group.processing;
        const interruptedAuto = !group.failedDelivery && interruptedProcessing?.trigger?.reason === "subscription_auto";
        const interruptedStickerLabel = !group.failedDelivery && interruptedProcessing?.kind === "sticker_label";
        if (interruptedProcessing?.kind === "agent" && Array.isArray(interruptedProcessing.priorReadSequences)) {
          rollbackUnconfirmedTurnReads(group, interruptedProcessing);
        }
        group.busy = false;
        group.processing = null;
        if (!interruptedStickerLabel) {
          group.pendingTrigger = strongerTrigger(group.pendingTrigger, {
            reason: interruptedAuto ? "subscription_auto" : "retry",
            priority: interruptedAuto ? TRIGGER_PRIORITY.subscription_auto : TRIGGER_PRIORITY.retry,
            requestedAt: this.nowIso(),
            messageId: null,
            sequence: null,
            trust: null
          });
        }
      }
      if (group.pendingTrigger?.reason === "sticker_label") group.pendingTrigger = null;
    }
    await this.save();
  }

  async importLegacyThreads(legacyContextPath) {
    let legacy = null;
    try {
      legacy = JSON.parse(await readFile(legacyContextPath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return;
    }
    for (const [groupId, context] of Object.entries(legacy?.groups || {})) {
      const group = this.ensureGroup(groupId);
      if (!context?.threadId) continue;
      group.threadId = String(context.threadId);
      group.threadCreatedAt = context.summaryUpdatedAt || legacy.updatedAt || this.nowIso();
      group.lastActivityAt = context.summaryUpdatedAt || legacy.updatedAt || this.nowIso();
      group.bootstrapComplete = true;
      group.migratedFromLegacy = true;
    }
  }

  ensureGroup(groupId) {
    const id = String(groupId || "");
    if (!id) throw new Error("Group id is required");
    if (!this.state.groups[id]) this.state.groups[id] = createGroupState(id, this.defaultAgentConfig);
    return this.state.groups[id];
  }

  snapshot(groupId = null) {
    if (groupId == null) return structuredClone(this.state);
    return structuredClone(this.ensureGroup(groupId));
  }

  listGroups() {
    return Object.values(this.state.groups).map((group) => structuredClone(group));
  }

  rateLimitUntil(groupId) {
    return rateLimitResumeAt(this.ensureGroup(groupId).lastError);
  }

  async addConversation(groupId) {
    const group = this.ensureGroup(groupId);
    await this.save();
    return structuredClone(group);
  }

  async removeConversation(groupId) {
    const id = String(groupId);
    const group = this.state.groups[id];
    if (!group) return null;
    if (group.busy || group.processing) throw new Error("会话仍有进行中的任务，请先终止或等待完成");
    delete this.state.groups[id];
    await this.save();
    this.messageEvents.emit(id);
    return structuredClone(group);
  }

  referencedImages() {
    return Object.values(this.state.groups).flatMap((group) => [
      ...group.pendingMessages.flatMap((message) => [
        ...(message.images || []),
        ...(message.attachments || []).filter(isImageAttachment)
      ]),
      ...(group.recentMediaMessages || []).flatMap((message) => [
        ...(message.images || []),
        ...(message.attachments || []).filter(isImageAttachment)
      ])
    ]);
  }

  referencedMedia() {
    return Object.values(this.state.groups).flatMap((group) => [
      ...group.pendingMessages.flatMap((message) => [
        ...(message.images || []),
        ...(message.attachments || [])
      ]),
      ...(group.recentMediaMessages || []).flatMap((message) => [
        ...(message.images || []),
        ...(message.attachments || [])
      ])
    ]);
  }

  findRecentMediaMessage(targetId, messageId) {
    const id = String(messageId || "").trim();
    const key = String(targetId || "").trim();
    if (!id || !key) return null;
    const group = this.state.groups[key];
    if (!group || group.recalledMessageIds.includes(id)) return null;
    for (let i = (group.recentMediaMessages || []).length - 1; i >= 0; i -= 1) {
      const entry = group.recentMediaMessages[i];
      if (String(entry?.messageId || "") === id) return structuredClone(entry);
    }
    for (let i = (group.pendingMessages || []).length - 1; i >= 0; i -= 1) {
      const entry = group.pendingMessages[i];
      if (String(entry?.messageId || "") === id && hasSaveableMedia(entry)) {
        return structuredClone(compactRecentMediaMessage(entry, group.groupId));
      }
    }
    return null;
  }

  isRecalled(groupId, messageId) {
    return this.ensureGroup(groupId).recalledMessageIds.includes(String(messageId));
  }

  async recallMessage(groupId, messageId) {
    const group = this.ensureGroup(groupId);
    const id = String(messageId);
    if (!id || group.recalledMessageIds.includes(id)) return { removedMessages: [], removedImages: [], wasProcessing: false };
    group.recalledMessageIds = [...group.recalledMessageIds, id].slice(-512);
    const removedMessages = group.pendingMessages.filter((message) => String(message.messageId) === id);
    group.pendingMessages = group.pendingMessages.filter((message) => String(message.messageId) !== id);
    const removedRecent = (group.recentMediaMessages || []).filter((message) => String(message.messageId) === id);
    group.recentMediaMessages = (group.recentMediaMessages || []).filter((message) => String(message.messageId) !== id);
    const removedImages = [];
    for (const entry of removedRecent) {
      removedImages.push(...(entry.images || []));
    }
    const redactedPending = [];
    const redactQuote = (message) => {
      if (String(message.replyToMessageId || "") === id || String(message.quotedMessage?.messageId || "") === id) {
        message.quotedMessage = null;
        message.quoteError = "被引用消息已撤回";
        removedImages.push(...(message.images || []).filter((image) => image.context === "quoted"));
        message.images = (message.images || []).filter((image) => image.context !== "quoted");
        if (Array.isArray(message.imageRefs)) {
          message.imageRefs = message.imageRefs.filter((ref) => ref?.context !== "quoted");
        }
        return true;
      }
      return false;
    };
    for (const message of group.pendingMessages) if (redactQuote(message)) redactedPending.push(message);
    for (const entry of group.recentMediaMessages) {
      const hasMatchingQuoted = String(entry.replyToMessageId || "") === id
        || (entry.images || []).some((image) => image?.context === "quoted" && String(image.sourceMessageId || "") === id)
        || (entry.imageRefs || []).some((ref) => ref?.context === "quoted" && String(ref.sourceMessageId || "") === id);
      if (hasMatchingQuoted) {
        removedImages.push(...(entry.images || []).filter((image) => image?.context === "quoted" && (!image.sourceMessageId || String(image.sourceMessageId) === id)));
        entry.images = (entry.images || []).filter((image) => !(image?.context === "quoted" && (!image.sourceMessageId || String(image.sourceMessageId) === id)));
        entry.imageRefs = (entry.imageRefs || []).filter((ref) => !(ref?.context === "quoted" && (!ref.sourceMessageId || String(ref.sourceMessageId) === id)));
      }
    }
    if (String(group.pendingTrigger?.messageId || "") === id) group.pendingTrigger = null;
    const wasProcessing = [...removedMessages, ...redactedPending].some((message) => group.processing?.kind === "agent"
      && Number(message.sequence) <= Math.max(Number(group.processing.cutoffSequence || 0), Number(group.liveSession?.lastReadSequence || 0)));
    if (wasProcessing) group.processing.invalidatedByRecall = true;
    await this.save();
    this.messageEvents.emit(String(groupId));
    return { removedMessages, removedImages, wasProcessing };
  }

  async markLiveReadSequence(groupId, sequence) {
    const group = this.ensureGroup(groupId);
    if (!group.busy || group.processing?.kind !== "agent") return;
    const live = group.liveSession || { lastSentSequence: 0, lastReply: "", actions: [] };
    const next = Math.max(Number(live.lastReadSequence || 0), Math.max(0, Number(sequence || 0)));
    if (next === Number(live.lastReadSequence || 0)) return;
    live.lastReadSequence = next;
    group.liveSession = live;
    await this.save();
  }

  /** Read acknowledgements are durable, but never delete pending input on failure. */
  async markMessagesRead(groupId, messages) {
    const group = this.ensureGroup(groupId);
    const sequences = new Set(messages.map((message) => Number(message.sequence)));
    const at = this.nowIso();
    let changed = false;
    for (const message of [...group.pendingMessages, ...group.outgoingMessages]) {
      if (!message.readAt && sequences.has(Number(message.sequence))) {
        message.readAt = at;
        changed = true;
      }
    }
    if (!changed) return;
    if (MESSAGE_WAKE_REASONS.has(group.pendingTrigger?.reason)
      && !group.pendingMessages.some((message) => !message.readAt
        && Number(message.sequence) === Number(group.pendingTrigger.sequence))) group.pendingTrigger = null;
    await this.save();
    this.messageEvents.emit(String(groupId));
  }

  async completeAcknowledgedMessages(groupId) {
    const group = this.ensureGroup(groupId);
    const processed = group.pendingMessages.filter((message) => message.readAt);
    for (const message of processed) recordRecentMediaMessage(group, message);
    group.pendingMessages = group.pendingMessages.filter((message) => !message.readAt);
    group.outgoingMessages = group.outgoingMessages.filter((message) => !message.readAt);
    await this.save();
    this.messageEvents.emit(String(groupId));
    return processed;
  }

  recordOutgoingMessage(group, { summary, messageId, kind, at }) {
    if (messageId && group.outgoingMessages.some((message) => message.messageId === messageId)) return;
    group.outgoingMessages.push({
      groupId: group.groupId, messageId: messageId || `self:${this.state.nextSequence}`,
      sequence: this.state.nextSequence++, senderId: "self", senderName: "自己", trust: "SELF",
      isSelf: true, source: "qq_self", kind, text: String(summary || "").slice(0, 12000),
      timestamp: at, displayTime: formatLocalTime(new Date(at)), receivedAt: at, readAt: null
    });
  }

  async invalidateActiveWorkForRecall(groupId) {
    const group = this.ensureGroup(groupId);
    if (!group.busy || group.processing?.kind !== "agent") return false;
    group.processing.invalidatedByRecall = true;
    await this.save();
    return true;
  }

  getSentMessage(groupId, messageId) {
    return structuredClone(this.ensureGroup(groupId).sentMessages.find((item) =>
      String(item.messageId) === String(messageId) && !item.recalledAt) || null);
  }

  async markSentMessageRecalled(groupId, messageId) {
    const group = this.ensureGroup(groupId);
    const sent = group.sentMessages.find((item) => String(item.messageId) === String(messageId));
    if (!sent || sent.recalledAt) return false;
    sent.recalledAt = this.nowIso();
    group.outgoingMessages = group.outgoingMessages.filter((message) => String(message.messageId) !== String(messageId));
    if (group.liveSession) {
      for (const action of group.liveSession.actions || []) {
        if (String(action.messageId) === String(messageId)) action.recalledAt = sent.recalledAt;
      }
      group.liveSession.lastSentSequence = Math.max(0, ...(group.liveSession.actions || [])
        .filter((item) => item.chatReply && !item.recalledAt)
        .map((item) => Number(item.observedSequence || 0)));
      if (String(group.liveSession.lastReplyMessageId) === String(messageId)) {
        const previous = [...(group.liveSession.actions || [])].reverse().find((item) =>
          item.chatReply && !item.recalledAt && item.messageId);
        group.liveSession.lastReply = previous?.summary || "";
        group.liveSession.lastReplyMessageId = previous?.messageId || null;
      }
    }
    if (String(group.lastCompletedReply?.messageId) === String(messageId)) {
      group.lastCompletedReply = null;
      group.lastReply = "";
    }
    await this.save();
    return true;
  }

  async appendMessage(message) {
    const group = this.ensureGroup(message.groupId);
    if (group.recalledMessageIds.includes(String(message.messageId))) return null;
    const stored = {
      ...structuredClone(message),
      sequence: this.state.nextSequence++,
      receivedAt: this.nowIso()
    };
    recordRecentMediaMessage(group, stored);
    delete stored.imageRefs;
    delete stored.followupWake;
    group.pendingMessages.push(stored);
    group.lastActivityAt = stored.timestamp || this.nowIso();
    let followupWake = false;
    const followup = group.replyFollowup;
    if (followup && Date.parse(stored.receivedAt) >= Date.parse(followup.expiresAt)) group.replyFollowup = null;
    else if (followup && !stored.isSelf && Number(stored.sequence) > followup.afterSequence
      && Date.parse(stored.receivedAt) >= Date.parse(followup.startedAt)
      && !(stored.eventType === "poke" && stored.mentionedBot)) {
      // Consume the window and queue the new round in the same durable write as
      // the message. A burst queues one round; later messages join that batch.
      group.replyFollowup = null;
      group.pendingTrigger = strongerTrigger(group.pendingTrigger, makeTrigger("followup", stored, this.nowIso()));
      followupWake = true;
    }
    await this.save();
    this.messageEvents.emit(String(message.groupId));
    return { ...structuredClone(stored), followupWake };
  }

  async armReplyFollowup(groupId, { deferredImageAfterSequence = null, afterSequence = null, durationMs = REPLY_FOLLOWUP_MS } = {}) {
    const group = this.ensureGroup(groupId);
    this.assertReplyEnabled(groupId);
    if (!group.busy || group.processing?.kind !== "agent") throw new Error("No live Agent conversation is active");
    const now = this.clock();
    // A wake for a message already read in this turn must not outrank the
    // unread followup below, then disappear during completion's cutoff cleanup.
    // Explicit controls, retries and subscription tasks keep their priority.
    if (afterSequence != null && MESSAGE_WAKE_REASONS.has(group.pendingTrigger?.reason)
      && group.pendingTrigger.sequence != null
      && Number(group.pendingTrigger.sequence) <= Number(afterSequence)) group.pendingTrigger = null;
    const effectiveDurationMs = Math.max(0, Math.min(REPLY_FOLLOWUP_MS, Number(durationMs) || 0));
    // Measure silence from actual chat activity, not from the end of inference.
    // A second arm after end_conversation, a SELF echo or a tool call is not a
    // new message. Periodic checks can be opening a chat from older input.
    const incoming = group.pendingMessages.findLast((message) => !message.isSelf
      && (afterSequence == null || Number(message.sequence) <= Number(afterSequence)));
    const reply = group.liveSession?.actions?.findLast((action) => action.chatReply && !action.recalledAt);
    const reason = group.processing.trigger?.reason;
    if (reason === "subscription_auto" && !incoming && !reply) {
      return structuredClone(group.replyFollowup);
    }
    const times = [incoming?.receivedAt, reply?.at];
    if (reason === "scheduled") times.push(group.processing.startedAt);
    const activityAt = Math.max(...times.map(Date.parse).filter(Number.isFinite));
    const startedAt = Number.isFinite(activityAt) ? Math.min(now.getTime(), activityAt) : now.getTime();
    const expiresAt = startedAt + effectiveDurationMs;
    group.replyFollowup = expiresAt > now.getTime()
      ? {
          startedAt: new Date(startedAt).toISOString(),
          expiresAt: new Date(expiresAt).toISOString(),
          afterSequence: afterSequence == null ? this.state.nextSequence - 1 : Number(afterSequence)
        }
      : null;
    // Program-controlled completion also catches messages received while the
    // model was finishing, even when they did not @ the bot.
    const unread = afterSequence == null ? null : group.pendingMessages.find((message) =>
      !message.readAt && !message.isSelf && Number(message.sequence) > Number(afterSequence));
    if (unread) {
      group.replyFollowup = null;
      group.pendingTrigger = strongerTrigger(group.pendingTrigger, makeTrigger("followup", unread, now.toISOString()));
    }
    // A new picture cannot be inserted into the current model request. If an
    // active wait saw it, queue a fresh visual round as soon as this one ends.
    if (deferredImageAfterSequence != null) {
      const image = group.pendingMessages.find((message) => Number(message.sequence) > Number(deferredImageAfterSequence)
        && hasLocalVisualImage(message));
      if (image) {
        group.replyFollowup = null;
        group.pendingTrigger = strongerTrigger(group.pendingTrigger, makeTrigger("followup", image, now.toISOString()));
      }
    }
    await this.save();
    return structuredClone(group.replyFollowup);
  }

  // Called on each cancellation poll. Do not clone the full conversation here.
  isAwaitingReply(groupId) {
    const group = this.state.groups[String(groupId)];
    return Boolean(group?.replyFollowup && !group.pendingTrigger
      && Date.parse(group.replyFollowup.expiresAt) > this.clock().getTime());
  }

  async expireReplyFollowups() {
    let changed = false;
    for (const group of Object.values(this.state.groups)) {
      if (group.replyFollowup && Date.parse(group.replyFollowup.expiresAt) <= this.clock().getTime()) {
        group.replyFollowup = null;
        this.messageEvents.emit(String(group.groupId));
        changed = true;
      }
    }
    if (changed) await this.save();
  }

  async cancelReplyFollowup(groupId) {
    const group = this.ensureGroup(groupId);
    group.replyFollowup = null;
    await this.save();
    this.messageEvents.emit(String(groupId));
  }

  waitForNewMessages(groupId, { afterSequence = 0, timeoutMs = 0, shouldStop = () => false } = {}) {
    const id = String(groupId);
    const hasNew = () => this.ensureGroup(id).pendingMessages.some((message) => !message.isSelf && Number(message.sequence) > afterSequence);
    if (hasNew() || shouldStop() || timeoutMs <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      let timeout;
      let cancellation;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        clearInterval(cancellation);
        this.messageEvents.removeListener(id, onChange);
        resolve();
      };
      const onChange = () => {
        try { if (hasNew() || shouldStop()) finish(); }
        catch { finish(); }
      };
      this.messageEvents.on(id, onChange);
      timeout = setTimeout(finish, timeoutMs);
      // Only cancellation is polled; message arrival wakes the listener directly.
      cancellation = setInterval(() => {
        try { if (shouldStop()) finish(); }
        catch { finish(); }
      }, 100);
      onChange(); // Close the check/subscribe race without missing an arrival.
    });
  }

  async requestTrigger(groupId, reason, meta = {}) {
    const group = this.ensureGroup(groupId);
    const activeTrigger = group.processing?.kind === "agent" ? group.processing.trigger : null;
    // appendMessage can wake the worker before intake finishes classifying the
    // same message as an @ or poke. It is already being handled, not a new task.
    if (group.busy && MESSAGE_WAKE_REASONS.has(reason) && meta.sequence != null
      && activeTrigger?.sequence != null
      && Number(meta.sequence) === Number(activeTrigger.sequence)) {
      return structuredClone(group.pendingTrigger);
    }
    const candidate = makeTrigger(reason, meta, this.nowIso());
    group.pendingTrigger = strongerTrigger(group.pendingTrigger, candidate);
    await this.save();
    this.messageEvents.emit(String(groupId));
    return structuredClone(group.pendingTrigger);
  }

  async requestPeriodicTrigger(groupId, startupSequence = 0) {
    const group = this.ensureGroup(groupId);
    const processingCutoff = group.busy ? Number(group.processing?.cutoffSequence || 0) : 0;
    const lastChecked = Math.max(
      Number(group.periodicCheckedThroughSequence || 0),
      Number(group.deferredThroughSequence || 0),
      Number(startupSequence || 0),
      processingCutoff
    );
    const latest = [...group.pendingMessages].reverse().find((message) => !message.readAt && Number(message.sequence) > lastChecked);
    if (!latest) return null;
    const sequence = Number(latest.sequence);
    const candidate = {
      reason: "scheduled",
      priority: TRIGGER_PRIORITY.scheduled,
      requestedAt: this.nowIso(),
      messageId: latest.messageId == null ? null : String(latest.messageId),
      sequence,
      senderId: latest.senderId == null ? null : String(latest.senderId),
      trust: latest.trust || null
    };
    group.periodicCheckedThroughSequence = sequence;
    group.pendingTrigger = strongerTrigger(group.pendingTrigger, candidate);
    await this.save();
    return structuredClone(group.pendingTrigger);
  }

  async beginWork(groupId) {
    const group = this.ensureGroup(groupId);
    if (this.rateLimitUntil(groupId) > this.clock().getTime()) return null;
    if (group.replyEnabled === false || group.busy || !group.pendingTrigger) return null;
    if (group.pendingMessages.length === 0 && group.pendingTrigger.reason !== "subscription_auto" && !group.failedDelivery) {
      // A stale wake can survive after its messages were cleared. Retire it here;
      // otherwise the worker re-kicks itself in a microtask forever.
      group.pendingTrigger = null;
      await this.save();
      return null;
    }
    const trigger = group.pendingTrigger;
    // A background subscription may run in the middle of a chat. Preserve
    // its original deadline unless the turn actually reads or sends chat.
    if (trigger.reason !== "subscription_auto") group.replyFollowup = null;
    group.pendingTrigger = null;
    group.busy = true;

    if (trigger.reason === "control" && trigger.sequence != null) {
      const commandMessage = group.pendingMessages.find((message) => message.sequence === trigger.sequence);
      if (!commandMessage) {
        group.busy = false;
        await this.save();
        return null;
      }
      group.processing = {
        kind: "control",
        replyRevision: group.replyRevision,
        cutoffSequence: commandMessage.sequence,
        processingUntilMessageId: commandMessage.messageId,
        trigger,
        startedAt: this.nowIso()
      };
      await this.save();
      return { kind: "control", trigger, messages: [structuredClone(commandMessage)], delivery: null };
    }

    if (group.failedDelivery) {
      const retained = Number(group.failedDelivery.cutoffSequence || 0) === 0
        || group.pendingMessages.some((message) => message.sequence <= group.failedDelivery.cutoffSequence);
      if (retained) {
        group.processing = {
          kind: "delivery",
          replyRevision: group.replyRevision,
          cutoffSequence: group.failedDelivery.cutoffSequence,
          processingUntilMessageId: group.failedDelivery.processingUntilMessageId,
          trigger,
          startedAt: this.nowIso()
        };
        await this.save();
        return { kind: "delivery", trigger, messages: [], delivery: structuredClone(group.failedDelivery) };
      }
      group.failedDelivery = null;
    }

    const cutoffSequence = group.pendingMessages.at(-1)?.sequence ?? 0;
    if (cutoffSequence === 0 && trigger.reason !== "subscription_auto") {
      group.busy = false;
      group.processing = null;
      await this.save();
      return null;
    }
    const messages = group.pendingMessages.filter((message) => message.sequence <= cutoffSequence);
    group.processing = {
      kind: "agent",
      replyRevision: group.replyRevision,
      cutoffSequence,
      processingUntilMessageId: messages.at(-1)?.messageId || null,
      trigger,
      startedAt: this.nowIso(),
      priorReadSequence: Math.max(0, Number(group.liveSession?.lastReadSequence || 0)),
      priorReadSequences: group.pendingMessages
        .filter((message) => Boolean(message.readAt))
        .map((message) => Number(message.sequence))
    };
    await this.save();
    return { kind: "agent", trigger: structuredClone(trigger), messages: structuredClone(messages), delivery: null };
  }

  async completeAgentWork(groupId, {
    reply, turnId, trigger, messages, bootstrapComplete = true, bootstrapRevision = null
  }) {
    const group = this.ensureGroup(groupId);
    const processing = group.processing;
    if (!processing || processing.kind !== "agent") throw new Error("No agent batch is active for this group");
    const processed = group.pendingMessages.filter((message) => message.sequence <= processing.cutoffSequence);
    for (const message of processed) recordRecentMediaMessage(group, message);
    group.pendingMessages = group.pendingMessages.filter((message) => message.sequence > processing.cutoffSequence);
    group.busy = false;
    group.processing = null;
    group.failedDelivery = null;
    group.liveSession = null;
    group.deferredThroughSequence = 0;
    group.lastError = null;
    group.resumeError = null;
    if (reply) {
      group.lastReply = String(reply);
      group.lastCompletedReply = {
        text: String(reply),
        completedAt: this.nowIso()
      };
    }
    group.lastActivityAt = this.nowIso();
    group.bootstrapComplete = Boolean(bootstrapComplete);
    if (bootstrapRevision != null) group.bootstrapRevision = Math.max(0, Math.floor(Number(bootstrapRevision) || 0));
    await this.save();
    return processed;
  }

  /** Claim before a physical effect; unlike display receipts, this survives turn completion. */
  async claimHomeActionAttempt(groupId, key) {
    if (typeof key !== "string" || !HOME_ASSISTANT_ACTION_KEY.test(key)) throw new Error("家居操作登记键无效，未发送指令。");
    const group = this.ensureGroup(groupId);
    group.homeAssistantAttempts = normalizeHomeAssistantAttempts(group.homeAssistantAttempts, this.clock().getTime());
    if (group.homeAssistantAttempts.some((entry) => entry.key === key)) throw new Error("相同家居请求此前已经尝试，不能重复执行；请查询状态或重新明确请求。");
    if (group.homeAssistantAttempts.length >= HOME_ASSISTANT_ATTEMPT_LIMIT) throw new Error("近期家居操作登记已满，未发送指令；请稍后再试。");
    const entry = { key, at: this.nowIso() };
    // Synchronous reservation closes parallel-tool races. Keep it even if save
    // fails: without a durable claim the caller must not perform the effect.
    group.homeAssistantAttempts.push(entry);
    await this.save();
    return structuredClone(entry);
  }

  async recordLiveActionSent(groupId, { kind, summary = "", observedSequence = 0, chatReply = true, messageId = null } = {}) {
    const group = this.ensureGroup(groupId);
    if (!group.busy || group.processing?.kind !== "agent") throw new Error("No live Agent conversation is active");
    // An in-flight OneBot request may succeed just as the reply switch turns off.
    // Preserve that receipt even though later actions and final cleanup are blocked.
    const latestObserved = Math.min(
      Math.max(0, Math.floor(Number(observedSequence) || 0)),
      Number(group.pendingMessages.at(-1)?.sequence || 0)
    );
    const live = group.liveSession || { lastSentSequence: 0, lastReply: "", actions: [] };
    const confirmedMessageId = /^-?\d+$/u.test(String(messageId || "")) ? String(messageId) : null;
    if (chatReply) {
      live.lastSentSequence = Math.max(Number(live.lastSentSequence || 0), latestObserved);
      live.lastReply = String(summary || "").slice(0, 12000);
      live.lastReplyMessageId = confirmedMessageId;
    }
    live.lastSentAt = this.nowIso();
    live.actions = [...(live.actions || []), {
      kind: String(kind || "action"), summary: String(summary || "").slice(0, 500), at: live.lastSentAt,
      observedSequence: latestObserved, messageId: confirmedMessageId, chatReply: Boolean(chatReply)
    }].slice(-30);
    if (confirmedMessageId) group.sentMessages = [...group.sentMessages.filter((item) => item.messageId !== confirmedMessageId), {
      messageId: confirmedMessageId, kind: String(kind || "action"),
      sentAt: live.lastSentAt, recalledAt: null
    }].slice(-50);
    if (chatReply) this.recordOutgoingMessage(group, { summary, messageId: confirmedMessageId, kind, at: live.lastSentAt });
    group.liveSession = live;
    group.lastActivityAt = live.lastSentAt;
    await this.save();
    return structuredClone(live);
  }

  /** A scheduled Space turn may chat without consuming or acknowledging pending QQ input. */
  async recordStandaloneActionSent(groupId, { kind, summary = "", chatReply = true, messageId = null, confirmedDelivery = false } = {}) {
    const group = this.ensureGroup(groupId);
    if (!confirmedDelivery) this.assertReplyEnabled(groupId);
    const at = this.nowIso();
    const confirmedMessageId = /^-?\d+$/u.test(String(messageId || "")) ? String(messageId) : null;
    if (confirmedMessageId) group.sentMessages = [...group.sentMessages.filter((item) => item.messageId !== confirmedMessageId), {
      messageId: confirmedMessageId, kind: String(kind || "action"),
      sentAt: at, recalledAt: null
    }].slice(-50);
    if (chatReply) {
      group.lastReply = String(summary || "").slice(0, 12000);
      group.lastCompletedReply = { text: group.lastReply, completedAt: at, messageId: confirmedMessageId };
      this.recordOutgoingMessage(group, { summary, messageId: confirmedMessageId, kind, at });
    }
    group.lastActivityAt = at;
    await this.save();
    return { messageId: confirmedMessageId, completedAt: at };
  }

  async completeLiveConversation(groupId, {
    turnId, trigger, bootstrapComplete = true, bootstrapRevision = null,
    lastReadSequence = 0
  } = {}) {
    const group = this.ensureGroup(groupId);
    if (!group.busy || group.processing?.kind !== "agent") throw new Error("No live Agent conversation is active");
    this.assertReplyEnabled(groupId);
    const live = group.liveSession;
    const sentCutoff = Math.max(0, Number(live?.lastSentSequence || 0));
    // A successful model round consumes what it actually read, even if it
    // chose silence after its last send. Unread/new media and failed rounds stay.
    const cutoff = Math.max(sentCutoff, Math.max(0, Number(lastReadSequence || 0)));
    const processed = group.pendingMessages.filter((message) => message.readAt || Number(message.sequence) <= cutoff);
    for (const message of processed) recordRecentMediaMessage(group, message);
    group.pendingMessages = group.pendingMessages.filter((message) => !message.readAt && Number(message.sequence) > cutoff);
    group.outgoingMessages = group.outgoingMessages.filter((message) => !message.readAt);
    if (cutoff && group.pendingTrigger?.sequence != null && Number(group.pendingTrigger.sequence) <= cutoff) {
      group.pendingTrigger = null;
    }
    if (!group.pendingMessages.length && group.pendingTrigger?.reason !== "subscription_auto") group.pendingTrigger = null;
    if (live?.lastReply) {
      group.lastReply = live.lastReply;
      group.lastCompletedReply = { text: live.lastReply, completedAt: this.nowIso(), messageId: live.lastReplyMessageId || null };
    }
    group.deferredThroughSequence = Math.max(
      Number(group.deferredThroughSequence || 0), cutoff, Number(lastReadSequence || 0)
    );
    if (MESSAGE_WAKE_REASONS.has(group.pendingTrigger?.reason) && group.pendingTrigger?.sequence != null
      && Number(group.pendingTrigger.sequence) <= group.deferredThroughSequence) group.pendingTrigger = null;
    group.liveSession = null;
    group.busy = false;
    group.processing = null;
    group.failedDelivery = null;
    group.lastError = null;
    group.resumeError = null;
    group.lastActivityAt = this.nowIso();
    group.bootstrapComplete = Boolean(bootstrapComplete);
    if (bootstrapRevision != null) group.bootstrapRevision = Math.max(0, Math.floor(Number(bootstrapRevision) || 0));
    await this.save();
    return processed;
  }

  async applyStickerLabelResults(groupId, labels = [], { discardedIds = [] } = {}) {
    const group = this.ensureGroup(groupId);
    const labelById = new Map((labels || []).map((label) => [String(label?.id || ""), String(label?.usage || "")]));
    const outcomes = new Map((labels || []).map((label) => [String(label?.id || ""), label?.labelStatus]));
    const discarded = new Set((discardedIds || []).map(String));
    for (const message of group.pendingMessages) {
      for (const image of message.images || []) {
        const outcome = outcomes.get(String(image.stickerId || ""));
        if (outcome === "excluded" || outcome === "capacity_skipped") {
          image.stickerExcluded = outcome === "excluded";
          image.stickerLabel = outcome === "excluded" ? `已拉黑：${labelById.get(image.stickerId) || "无使用价值"}` : "表情库容量已满，未入库";
          image.stickerNeedsReview = false;
          image.stickerCandidate = false;
          continue;
        }
        if (discarded.has(String(image.stickerId || ""))) {
          image.stickerLabel = "识别失败，未收录";
          image.stickerNeedsReview = false;
          image.stickerCandidate = false;
          continue;
        }
        const usage = labelById.get(String(image.stickerId || ""));
        if (!usage) continue;
        image.stickerLabel = usage;
        image.stickerNeedsReview = false;
        image.stickerCandidate = false;
      }
    }
    group.lastActivityAt = this.nowIso();
    await this.save();
  }

  async prepareDeliveryWork(groupId, {
    reply, displayReply = null, turnId, trigger, files = [], images = [], faces = [], stickers = [], pokes = [],
    subscriptionConsumptions = [], bootstrapComplete = true, bootstrapRevision = null, replyToMessageId = null
  }) {
    const group = this.ensureGroup(groupId);
    const processing = group.processing;
    if (!processing || processing.kind !== "agent") throw new Error("No agent batch is active for delivery preparation");
    group.failedDelivery = normalizeDelivery({
      reply: String(reply || ""),
      displayReply: String(displayReply || reply || ""),
      turnId: turnId || null,
      trigger: trigger?.reason || trigger || processing.trigger?.reason || null,
      cutoffSequence: processing.cutoffSequence,
      processingUntilMessageId: processing.processingUntilMessageId,
      bootstrapComplete: Boolean(bootstrapComplete),
      bootstrapRevision: Math.max(0, Math.floor(Number(bootstrapRevision) || 0)),
      replyToMessageId,
      textSent: false,
      files,
      images,
      faces,
      stickers,
      pokes,
      subscriptionConsumptions,
      createdAt: this.nowIso(),
      failedAt: null
    });
    await this.save();
    return structuredClone(group.failedDelivery);
  }

  async markDeliveryTextSent(groupId) {
    const group = this.ensureGroup(groupId);
    if (!group.failedDelivery) throw new Error("No prepared delivery exists for this group");
    group.failedDelivery.textSent = true;
    await this.save();
    return structuredClone(group.failedDelivery);
  }

  async markDeliveryFileSent(groupId, index) {
    const group = this.ensureGroup(groupId);
    if (!group.failedDelivery) throw new Error("No prepared delivery exists for this group");
    const file = group.failedDelivery.files?.[Number(index)];
    if (!file) throw new Error(`Prepared QQ file ${index} does not exist`);
    file.delivered = true;
    await this.save();
    return structuredClone(group.failedDelivery);
  }

  async markDeliveryImageSent(groupId, index) {
    const group = this.ensureGroup(groupId);
    if (!group.failedDelivery) throw new Error("No prepared delivery exists for this group");
    const image = group.failedDelivery.images?.[Number(index)];
    if (!image) throw new Error(`Prepared QQ image ${index} does not exist`);
    image.delivered = true;
    await this.save();
    return structuredClone(group.failedDelivery);
  }

  async markDeliveryFaceSent(groupId, index) {
    const group = this.ensureGroup(groupId);
    if (!group.failedDelivery) throw new Error("No prepared delivery exists for this group");
    const face = group.failedDelivery.faces?.[Number(index)];
    if (!face) throw new Error(`Prepared QQ face ${index} does not exist`);
    face.delivered = true;
    await this.save();
    return structuredClone(group.failedDelivery);
  }

  async markDeliveryStickerSent(groupId, index) {
    const group = this.ensureGroup(groupId);
    if (!group.failedDelivery) throw new Error("No prepared delivery exists for this group");
    const sticker = group.failedDelivery.stickers?.[Number(index)];
    if (!sticker) throw new Error(`Prepared QQ sticker ${index} does not exist`);
    sticker.delivered = true;
    await this.save();
    return structuredClone(group.failedDelivery);
  }

  async markDeliveryPokeSent(groupId, index) {
    const group = this.ensureGroup(groupId);
    if (!group.failedDelivery) throw new Error("No prepared delivery exists for this group");
    const poke = group.failedDelivery.pokes?.[Number(index)];
    if (!poke) throw new Error(`Prepared QQ poke ${index} does not exist`);
    poke.delivered = true;
    await this.save();
    return structuredClone(group.failedDelivery);
  }

  async completeDeliveryWork(groupId) {
    const group = this.ensureGroup(groupId);
    const processing = group.processing;
    if (!processing || !["agent", "delivery"].includes(processing.kind)) {
      throw new Error("No prepared delivery is active for this group");
    }
    if (!group.failedDelivery) throw new Error("Prepared delivery state is missing");
    const bootstrapComplete = Boolean(group.failedDelivery?.bootstrapComplete);
    const bootstrapRevision = Math.max(0, Math.floor(Number(group.failedDelivery?.bootstrapRevision) || 0));
    const processed = group.pendingMessages.filter((message) => message.sequence <= processing.cutoffSequence);
    for (const message of processed) recordRecentMediaMessage(group, message);
    group.pendingMessages = group.pendingMessages.filter((message) => message.sequence > processing.cutoffSequence);
    if (group.failedDelivery) {
      const completedReply = group.failedDelivery.displayReply || group.failedDelivery.reply;
      if (completedReply) {
        group.lastReply = completedReply;
        group.lastCompletedReply = {
          text: completedReply,
          completedAt: this.nowIso()
        };
      }
    }
    group.failedDelivery = null;
    group.liveSession = null;
    group.deferredThroughSequence = 0;
    group.busy = false;
    group.processing = null;
    group.lastError = null;
    group.resumeError = null;
    group.lastActivityAt = this.nowIso();
    group.bootstrapComplete = bootstrapComplete;
    group.bootstrapRevision = bootstrapRevision;
    await this.save();
    return processed;
  }

  async completeControlWork(groupId, sequence, { reply = null } = {}) {
    const group = this.ensureGroup(groupId);
    const processed = group.pendingMessages.filter((message) => message.sequence === sequence);
    group.pendingMessages = group.pendingMessages.filter((message) => message.sequence !== sequence);
    group.busy = false;
    group.processing = null;
    group.lastError = null;
    if (reply) group.lastReply = String(reply);
    group.lastActivityAt = this.nowIso();
    await this.save();
    return processed;
  }

  async failWork(groupId, error, { delivery = null, rollbackReadAt = false } = {}) {
    const group = this.ensureGroup(groupId);
    const processing = group.processing;
    group.busy = false;
    group.processing = null;
    group.replyFollowup = null;
    const recalled = processing?.invalidatedByRecall === true || error?.code === "RECALLED_INPUT";
    const paused = group.replyEnabled === false || error?.code === "REPLY_DISABLED" || recalled;
    const cancelled = error?.code === "CANCELLED" || error?.name === "WorkBuddyTurnCancelledError";
    group.lastError = paused ? null : String(error?.message || error).slice(0, 2000);
    if (paused && !recalled && processing?.trigger && !group.pendingTrigger) {
      group.pendingTrigger = structuredClone(processing.trigger);
    }
    if (delivery && processing?.cutoffSequence != null) {
      group.failedDelivery = normalizeDelivery({
        ...group.failedDelivery,
        ...delivery,
        reply: String(delivery.reply ?? group.failedDelivery?.reply ?? ""),
        turnId: delivery.turnId || group.failedDelivery?.turnId || null,
        trigger: delivery.trigger || group.failedDelivery?.trigger || processing.trigger?.reason || null,
        cutoffSequence: processing.cutoffSequence,
        processingUntilMessageId: processing.processingUntilMessageId,
        bootstrapComplete: Boolean(delivery.bootstrapComplete ?? group.failedDelivery?.bootstrapComplete),
        bootstrapRevision: Math.max(0, Math.floor(Number(delivery.bootstrapRevision ?? group.failedDelivery?.bootstrapRevision) || 0)),
        failedAt: this.nowIso()
      });
    } else if (group.failedDelivery) {
      group.failedDelivery.failedAt = this.nowIso();
    } else if (!paused && !cancelled && !isAuthTurnError(error)
      && (rollbackReadAt === true || isBridgeOrTimeoutError(error))) {
      rollbackUnconfirmedTurnReads(group, processing);
    }
    await this.save();
  }

  async setThread(groupId, threadId, {
    createdAt = null, bootstrapComplete = false, bootstrapRevision = 0
  } = {}) {
    const group = this.ensureGroup(groupId);
    const nextThreadId = String(threadId || "") || null;
    if (group.threadId !== nextThreadId) {
      group.deferredThroughSequence = 0;
      group.periodicCheckedThroughSequence = 0;
      for (const message of group.pendingMessages) delete message.readAt;
      group.outgoingMessages = [];
    }
    group.threadId = nextThreadId;
    group.replyFollowup = null;
    group.threadCreatedAt = createdAt || this.nowIso();
    group.lastActivityAt = this.nowIso();
    group.bootstrapComplete = Boolean(bootstrapComplete);
    group.bootstrapRevision = Math.max(0, Math.floor(Number(bootstrapRevision) || 0));
    group.lastError = null;
    group.resumeError = null;
    await this.save();
  }

  async resetSessionState(groupId, {
    keepSequence = null, threadId = null, createdAt = null, bootstrapComplete = false, bootstrapRevision = 0
  } = {}) {
    const id = String(groupId);
    const group = this.ensureGroup(id);
    const hasKeep = keepSequence != null && Number.isFinite(Number(keepSequence));
    const keepSeq = hasKeep ? Number(keepSequence) : null;
    const discarded = group.pendingMessages.filter((message) => !hasKeep || Number(message.sequence) !== keepSeq);
    const discardedIds = new Set(discarded.map((message) => String(message.messageId || "")));
    for (const entry of group.recentMediaMessages || []) {
      if (entry?.messageId && !discardedIds.has(String(entry.messageId))) {
        discarded.push(entry);
        discardedIds.add(String(entry.messageId));
      }
    }
    group.pendingMessages = hasKeep
      ? group.pendingMessages.filter((message) => Number(message.sequence) === keepSeq)
      : [];
    for (const message of group.pendingMessages) delete message.readAt;
    group.outgoingMessages = [];
    group.sentMessages = [];
    group.recentMediaMessages = [];
    group.lastReply = "";
    group.lastCompletedReply = null;
    group.failedDelivery = null;
    group.liveSession = null;
    group.replyFollowup = null;
    group.pendingTrigger = null;
    group.deferredThroughSequence = 0;
    group.periodicCheckedThroughSequence = 0;
    group.lastError = null;
    group.resumeError = null;
    const nextThreadId = String(threadId || "") || null;
    group.threadId = nextThreadId;
    group.threadCreatedAt = nextThreadId ? (createdAt || this.nowIso()) : null;
    group.bootstrapComplete = Boolean(bootstrapComplete);
    group.bootstrapRevision = Math.max(0, Math.floor(Number(bootstrapRevision) || 0));
    group.lastActivityAt = this.nowIso();
    await this.save();
    this.messageEvents.emit(id);
    return discarded;
  }

  async clearConversationHistory(groupId) {
    const id = String(groupId);
    const group = this.ensureGroup(id);
    for (const message of group.pendingMessages) delete message.readAt;
    group.outgoingMessages = [];
    group.sentMessages = [];
    group.recentMediaMessages = [];
    group.lastReply = "";
    group.lastCompletedReply = null;
    group.failedDelivery = null;
    group.liveSession = null;
    group.replyFollowup = null;
    group.deferredThroughSequence = 0;
    group.periodicCheckedThroughSequence = 0;
    group.lastError = null;
    group.resumeError = null;
    group.lastActivityAt = this.nowIso();
    await this.save();
    this.messageEvents.emit(id);
  }

  async markBootstrapRequired(groupId) {
    const group = this.ensureGroup(groupId);
    group.bootstrapComplete = false;
    await this.save();
  }

  async markBootstrapComplete(groupId, revision) {
    const group = this.ensureGroup(groupId);
    group.bootstrapComplete = true;
    group.bootstrapRevision = Math.max(0, Math.floor(Number(revision) || 0));
    await this.save();
  }

  async setAgentConfig(groupId, config) {
    const group = this.ensureGroup(groupId);
    const previousModel = group.agentConfig.model;
    group.agentConfig = normalizeAgentConfig(config, this.defaultAgentConfig);
    if (previousModel !== group.agentConfig.model && this.rateLimitUntil(groupId)) group.lastError = null;
    await this.save();
    return structuredClone(group.agentConfig);
  }

  async setReplyEnabled(groupId, enabled) {
    if (typeof enabled !== "boolean") throw new Error("enabled must be a boolean");
    const group = this.ensureGroup(groupId);
    if (group.replyEnabled !== enabled) group.replyRevision++;
    group.replyEnabled = enabled;
    if (!enabled) group.replyFollowup = null;
    await this.save();
    this.messageEvents.emit(String(groupId));
    return enabled;
  }

  assertReplyEnabled(groupId) {
    const group = this.ensureGroup(groupId);
    if (group.processing?.invalidatedByRecall) {
      const error = new Error("本轮包含已撤回消息，停止发送并保留其余待处理消息");
      error.code = "RECALLED_INPUT";
      throw error;
    }
    const stale = group.processing?.replyRevision != null && group.processing.replyRevision !== group.replyRevision;
    if (group.replyEnabled !== false && !stale) return;
    const error = new Error("本会话回复已关闭，消息继续记录");
    error.code = "REPLY_DISABLED";
    throw error;
  }

  async resetReadCursor(groupId) {
    await this.setReadCursor(groupId, {});
  }

  async setReadCursor(groupId, cursor) {
    const group = this.ensureGroup(groupId);
    group.deferredThroughSequence = Math.max(0, Number(cursor.deferredThroughSequence) || 0);
    group.periodicCheckedThroughSequence = Math.max(0, Number(cursor.periodicCheckedThroughSequence) || 0);
    const acknowledgements = new Map([...(cursor.pendingMessages || []), ...(cursor.outgoingMessages || [])]
      .map((message) => [Number(message.sequence), message.readAt]));
    for (const message of [...group.pendingMessages, ...group.outgoingMessages]) {
      const readAt = acknowledgements.get(Number(message.sequence));
      if (readAt) message.readAt = readAt;
      else delete message.readAt;
    }
    await this.save();
  }

  async noteResumeError(groupId, error) {
    const group = this.ensureGroup(groupId);
    group.resumeError = String(error?.message || error).slice(0, 2000);
    group.lastError = `Agent thread resume failed: ${group.resumeError}`;
    await this.save();
  }

  async pruneExpiredMessages({ maxPendingPerGroup = 120, maxAgeMs = 72 * 60 * 60 * 1000 } = {}) {
    const cutoff = this.clock().getTime() - Math.max(60_000, Number(maxAgeMs) || 72 * 60 * 60 * 1000);
    const maxItems = Math.max(10, Math.floor(Number(maxPendingPerGroup) || 120));
    const removedMessages = [];
    let changed = false;

    for (const group of Object.values(this.state.groups)) {
      if (group.busy || group.processing) continue;

      const isFresh = (message) => {
        const ts = Date.parse(message?.receivedAt || message?.timestamp || "");
        return !Number.isFinite(ts) || ts >= cutoff;
      };

      const dropped = group.pendingMessages.filter((message) => !isFresh(message));
      let nextPending = group.pendingMessages.filter(isFresh);
      if (nextPending.length > maxItems) {
        const overflow = nextPending.length - maxItems;
        dropped.push(...nextPending.slice(0, overflow));
        nextPending = nextPending.slice(overflow);
      }
      if (dropped.length > 0) {
        removedMessages.push(...dropped);
        group.pendingMessages = nextPending;
        changed = true;
        if (group.pendingTrigger && !nextPending.some((message) => String(message.messageId) === String(group.pendingTrigger.messageId))) {
          group.pendingTrigger = null;
        }
      }

      const nextOutgoing = group.outgoingMessages.filter(isFresh).slice(-maxItems);
      if (nextOutgoing.length !== group.outgoingMessages.length) {
        group.outgoingMessages = nextOutgoing;
        changed = true;
      }
    }

    if (changed) await this.save();
    return { removedMessages };
  }

  async save() {
    this.state.updatedAt = this.nowIso();
    const body = JSON.stringify(this.state, null, 2);
    const tempPath = `${this.filePath}.tmp-${process.pid}`;
    this.saveChain = this.saveChain.then(async () => {
      await writeFile(tempPath, body, { mode: 0o600 });
      await rename(tempPath, this.filePath);
    });
    return this.saveChain;
  }

  nowIso() {
    return this.clock().toISOString();
  }
}

function createGroupState(groupId, defaultAgentConfig = null) {
  return {
    groupId,
    replyEnabled: true,
    replyRevision: 0,
    agentConfig: normalizeAgentConfig(defaultAgentConfig),
    threadId: null,
    threadCreatedAt: null,
    lastActivityAt: null,
    bootstrapComplete: false,
    bootstrapRevision: 0,
    migratedFromLegacy: false,
    pendingMessages: [],
    outgoingMessages: [],
    recalledMessageIds: [],
    sentMessages: [],
    recentMediaMessages: [],
    homeAssistantAttempts: [],
    busy: false,
    pendingTrigger: null,
    processing: null,
    liveSession: null,
    replyFollowup: null,
    deferredThroughSequence: 0,
    periodicCheckedThroughSequence: 0,
    failedDelivery: null,
    lastError: null,
    resumeError: null,
    lastReply: "",
    lastCompletedReply: null,
    recentTurns: []
  };
}

function normalizeState(value, defaultAgentConfig = null, nowMs = Date.now()) {
  const output = {
    version: 4,
    updatedAt: value.updatedAt || null,
    nextSequence: Math.max(1, Number(value.nextSequence || 1)),
    groups: {}
  };
  for (const [groupId, raw] of Object.entries(value.groups || {})) {
    const group = { ...createGroupState(groupId, defaultAgentConfig), ...raw, groupId };
    group.agentConfig = normalizeAgentConfig(raw.agentConfig, defaultAgentConfig);
    group.replyEnabled = raw.replyEnabled !== false;
    group.replyRevision = Math.max(0, Math.floor(Number(raw.replyRevision) || 0));
    const followup = raw.replyFollowup;
    const startedAt = Date.parse(followup?.startedAt);
    const expiresAt = Date.parse(followup?.expiresAt);
    group.replyFollowup = group.replyEnabled && Number.isFinite(startedAt) && Number.isFinite(expiresAt)
      && expiresAt > startedAt && expiresAt - startedAt <= REPLY_FOLLOWUP_MS
      ? { startedAt: new Date(startedAt).toISOString(), expiresAt: new Date(expiresAt).toISOString(), afterSequence: Math.max(0, Number(followup.afterSequence) || 0) }
      : null;
    group.bootstrapRevision = Math.max(0, Math.floor(Number(raw.bootstrapRevision) || 0));
    group.pendingMessages = Array.isArray(raw.pendingMessages) ? raw.pendingMessages : [];
    group.outgoingMessages = Array.isArray(raw.outgoingMessages)
      ? raw.outgoingMessages.filter((message) => message?.isSelf && Number.isSafeInteger(message.sequence) && message.sequence > 0) : [];
    group.recalledMessageIds = Array.isArray(raw.recalledMessageIds) ? raw.recalledMessageIds.map(String).slice(-512) : [];
    group.sentMessages = Array.isArray(raw.sentMessages) ? raw.sentMessages
      .filter((item) => /^-?\d+$/u.test(String(item?.messageId || ""))).slice(-50)
      .map(({ messageId, kind, sentAt, recalledAt }) => ({ messageId, kind, sentAt, recalledAt })) : [];
    group.recentMediaMessages = normalizeRecentMediaMessages(raw.recentMediaMessages, groupId, group.recalledMessageIds);
    group.homeAssistantAttempts = normalizeHomeAssistantAttempts(raw.homeAssistantAttempts, nowMs);
    // Only WorkBuddy owns the durable transcript; the gateway keeps its small
    // pending window and one panel reply, not another 50-turn chat history.
    group.recentTurns = [];
    group.failedDelivery = raw.failedDelivery ? normalizeDelivery(raw.failedDelivery) : null;
    group.liveSession = raw.liveSession && typeof raw.liveSession === "object" ? {
      lastSentSequence: Math.max(0, Number(raw.liveSession.lastSentSequence || 0)),
      lastReadSequence: Math.max(0, Number(raw.liveSession.lastReadSequence || 0)),
      lastReply: String(raw.liveSession.lastReply || "").slice(0, 12000),
      lastReplyMessageId: raw.liveSession.lastReplyMessageId || null,
      lastSentAt: raw.liveSession.lastSentAt || null,
      actions: Array.isArray(raw.liveSession.actions) ? raw.liveSession.actions.slice(-30) : []
    } : null;
    group.deferredThroughSequence = Math.max(0, Number(raw.deferredThroughSequence || 0));
    group.periodicCheckedThroughSequence = Math.max(0, Number(raw.periodicCheckedThroughSequence || 0));
    if (group.lastCompletedReply?.text === LEGACY_EMPTY_REPLY_PLACEHOLDER) group.lastCompletedReply = null;
    if (group.lastReply === LEGACY_EMPTY_REPLY_PLACEHOLDER) group.lastReply = "";
    if (group.lastError == null) group.resumeError = null;
    output.groups[groupId] = group;
    for (const message of [...group.pendingMessages, ...group.outgoingMessages]) {
      output.nextSequence = Math.max(output.nextSequence, Number(message.sequence || 0) + 1);
    }
  }
  return output;
}

function normalizeHomeAssistantAttempts(value, nowMs) {
  const entries = new Map();
  for (const entry of Array.isArray(value) ? value : []) {
    const at = Date.parse(entry?.at);
    if (typeof entry?.key !== "string" || !HOME_ASSISTANT_ACTION_KEY.test(entry.key)
      || !Number.isFinite(at) || at <= nowMs - HOME_ASSISTANT_ATTEMPT_TTL_MS) continue;
    // Do not trim unexpired claims to a capacity limit: that would permit replay.
    const previous = entries.get(entry.key);
    if (!previous || at > Date.parse(previous.at)) entries.set(entry.key, { key: entry.key, at: new Date(at).toISOString() });
  }
  return [...entries.values()];
}

function normalizeAgentConfig(value, fallback = null) {
  const source = value && typeof value === "object" ? value : {};
  const defaults = fallback && typeof fallback === "object" ? fallback : {};
  const rawLimit = source.contextTokenLimit ?? defaults.contextTokenLimit ?? null;
  const configuredLimit = Number(rawLimit ?? 0);
  const rawGreetings = Object.hasOwn(source, "speakerGreetings") ? source.speakerGreetings : defaults.speakerGreetings;
  return {
    model: String(source.model || defaults.model || "").trim() || null,
    reasoningEffort: String(source.reasoningEffort || defaults.reasoningEffort || "").trim() || null,
    contextTokenLimit: rawLimit === "auto"
      ? "auto"
      : (Number.isFinite(configuredLimit) && configuredLimit > 0 ? Math.floor(configuredLimit) : null),
    workingMode: "agent",
    permissionMode: ["readOnly", "workspaceWrite", "dangerFullAccess"].includes(String(source.permissionMode || defaults.permissionMode || "workspaceWrite"))
      ? String(source.permissionMode || defaults.permissionMode || "workspaceWrite")
      : "workspaceWrite",
    calendarRemindersEnabled: source.calendarRemindersEnabled ?? defaults.calendarRemindersEnabled ?? true,
    homeAssistantPermission: ["disabled", "owner", "group"].includes(source.homeAssistantPermission ?? defaults.homeAssistantPermission ?? "owner")
      ? (source.homeAssistantPermission ?? defaults.homeAssistantPermission ?? "owner")
      : "disabled",
    groupEssenceEnabled: Boolean(source.groupEssenceEnabled ?? defaults.groupEssenceEnabled ?? false),
    groupMuteEnabled: Boolean(source.groupMuteEnabled ?? defaults.groupMuteEnabled ?? false),
    speakerGreetings: normalizeSpeakerGreetings(rawGreetings)
  };
}

function normalizeDelivery(value) {
  return {
    reply: String(value?.reply || ""),
    displayReply: String(value?.displayReply || value?.reply || ""),
    turnId: value?.turnId || null,
    trigger: value?.trigger || null,
    cutoffSequence: Number(value?.cutoffSequence || 0),
    processingUntilMessageId: value?.processingUntilMessageId || null,
    bootstrapComplete: Boolean(value?.bootstrapComplete),
    bootstrapRevision: Math.max(0, Math.floor(Number(value?.bootstrapRevision) || 0)),
    replyToMessageId: value?.replyToMessageId || null,
    textSent: Boolean(value?.textSent),
    files: Array.isArray(value?.files)
      ? value.files.map((file) => ({
          sourcePath: String(file?.sourcePath || ""),
          name: String(file?.name || "file"),
          size: Number(file?.size || 0),
          delivered: Boolean(file?.delivered)
        }))
      : [],
    images: Array.isArray(value?.images)
      ? value.images.map((image) => ({
          sourcePath: String(image?.sourcePath || ""),
          name: String(image?.name || "image"),
          size: Number(image?.size || 0),
          mimeType: String(image?.mimeType || "application/octet-stream"),
          needsOptimization: Boolean(image?.needsOptimization),
          delivered: Boolean(image?.delivered)
        }))
      : [],
    faces: Array.isArray(value?.faces)
      ? value.faces.map((face) => ({
          id: Math.max(0, Math.floor(Number(face?.id) || 0)),
          name: String(face?.name || face?.id || "表情"),
          delivered: Boolean(face?.delivered)
        }))
      : [],
    stickers: Array.isArray(value?.stickers)
      ? value.stickers.map((sticker) => ({
          id: String(sticker?.id || ""),
          sourcePath: String(sticker?.sourcePath || ""),
          name: String(sticker?.name || "sticker"),
          size: Number(sticker?.size || 0),
          mimeType: String(sticker?.mimeType || "application/octet-stream"),
          usage: String(sticker?.usage || ""),
          marketEmojiId: sticker?.marketEmojiId ? String(sticker.marketEmojiId) : null,
          marketPackageId: Number(sticker?.marketPackageId || 0),
          marketKey: String(sticker?.marketKey || ""),
          qqSummary: String(sticker?.qqSummary || ""),
          delivered: Boolean(sticker?.delivered)
        })).filter((sticker) => sticker.id)
      : [],
    pokes: Array.isArray(value?.pokes)
      ? value.pokes.map((poke) => ({
          userId: String(poke?.userId || ""),
          delivered: Boolean(poke?.delivered)
        })).filter((poke) => /^\d{5,14}$/.test(poke.userId))
      : [],
    subscriptionConsumptions: Array.isArray(value?.subscriptionConsumptions)
      ? value.subscriptionConsumptions.map((context) => ({
          subscriptionId: String(context?.subscriptionId || ""),
          targetType: context?.targetType === "private" ? "private" : "group",
          targetId: String(context?.targetId || ""),
          sourceGroupId: String(context?.sourceGroupId || ""),
          collectionId: context?.collectionId || null,
          collectionIds: Array.isArray(context?.collectionIds) ? context.collectionIds.map(String) : [],
          notificationFingerprints: Array.isArray(context?.notificationFingerprints)
            ? context.notificationFingerprints.filter((fingerprint) => /^[a-f0-9]{64}$/.test(fingerprint)).slice(-256)
            : [],
          cutoffSequence: Number(context?.cutoffSequence || 0),
          messages: Array.isArray(context?.messages) ? context.messages.map(compactMessage) : []
        }))
      : [],
    createdAt: value?.createdAt || null,
    failedAt: value?.failedAt || null
  };
}

function makeTrigger(reason, meta, requestedAt) {
  return {
    reason, priority: TRIGGER_PRIORITY[reason] || 0, requestedAt,
    messageId: meta.messageId == null ? null : String(meta.messageId),
    sequence: Number.isFinite(Number(meta.sequence)) ? Number(meta.sequence) : null,
    senderId: meta.senderId == null ? null : String(meta.senderId),
    trust: meta.trust || null
  };
}

function strongerTrigger(current, candidate) {
  if (!current) return candidate;
  // Persisted triggers may have been written before priorities changed.
  // Compare by reason so an older, lower-priority AUTO does not get displaced.
  current = { ...current, priority: TRIGGER_PRIORITY[current.reason] || 0 };
  if (candidate.priority > current.priority) return candidate;
  if (candidate.priority < current.priority) return current;
  const currentSequence = Number(current.sequence || 0);
  const candidateSequence = Number(candidate.sequence || 0);
  return candidateSequence >= currentSequence ? candidate : current;
}

function compactMessage(message) {
  return {
    messageId: message.messageId,
    sequence: Number(message.sequence || 0),
    senderId: message.senderId,
    senderName: message.senderName,
    senderRole: message.senderRole || null,
    trust: message.trust,
    eventType: message.eventType || null,
    pokeTargetId: message.pokeTargetId || null,
    timestamp: message.timestamp,
    displayTime: message.displayTime || null,
    text: String(message.text || "").slice(0, 3000),
    links: (message.links || []).slice(0, 40),
    images: (message.images || []).map((image) => ({
      localPath: image.localPath || null,
      mimeType: image.mimeType,
      size: image.size,
      error: image.error || null,
      url: image.url || image.originalUrl || null,
      file: image.file || null,
      ...(image.gif ? { gif: image.gif } : {})
    })),
    attachments: (message.attachments || []).map((attachment) => ({
      type: attachment.type,
      ...(attachment.voiceTranscript ? { voiceTranscript: attachment.voiceTranscript } : {}),
      ...(attachment.voiceTranscriptSource === "local" ? { voiceTranscriptSource: "local" } : {}),
      name: attachment.name,
      fileId: attachment.fileId || null,
      busid: attachment.busid != null && Number.isFinite(Number(attachment.busid)) ? Number(attachment.busid) : null,
      url: attachment.url || attachment.originalUrl || null,
      file: attachment.file || null,
      localPath: attachment.localPath || null,
      mimeType: attachment.mimeType || null,
      size: Number(attachment.size || 0),
      error: attachment.error || null,
      ...(attachment.gif ? { gif: attachment.gif } : {})
    }))
  };
}

function hasSaveableMedia(message) {
  if (!message || typeof message !== "object") return false;
  const hasImages = Array.isArray(message.images) && message.images.some((image) => image && !image.qqFaceId);
  const hasImageRefs = Array.isArray(message.imageRefs) && message.imageRefs.some((ref) => ref && ref.kind !== "qq_face");
  const hasAttachments = Array.isArray(message.attachments)
    && message.attachments.some((attachment) => attachment && !["forward", "json"].includes(attachment.type));
  return hasImages || hasImageRefs || hasAttachments;
}

function compactRecentMediaImage(image) {
  if (!image || typeof image !== "object") return null;
  return {
    localPath: image.localPath || null,
    mimeType: image.mimeType || null,
    size: Number(image.size || 0),
    error: image.error || null,
    url: image.url || image.originalUrl || null,
    originalUrl: image.originalUrl || image.url || null,
    file: image.file || null,
    fileId: image.fileId || null,
    name: image.name || null,
    context: image.context || null,
    summary: image.summary || null,
    ...(image.qqFaceId ? { qqFaceId: String(image.qqFaceId) } : {}),
    ...(image.sourceMessageId ? { sourceMessageId: String(image.sourceMessageId) } : {}),
    ...(image.sourceGroupId ? { sourceGroupId: String(image.sourceGroupId) } : {}),
    ...(image.sourceIndex != null ? { sourceIndex: Number(image.sourceIndex) } : {}),
    ...(image.gif ? { gif: image.gif } : {})
  };
}

function compactRecentMediaImageRef(ref) {
  if (!ref || typeof ref !== "object") return null;
  return {
    ...(ref.kind ? { kind: String(ref.kind) } : {}),
    file: ref.file || null,
    fileId: ref.fileId || null,
    url: ref.url || null,
    summary: ref.summary || null,
    context: ref.context || null,
    ...(ref.localPath ? { localPath: ref.localPath } : {}),
    ...(ref.sourceMessageId ? { sourceMessageId: String(ref.sourceMessageId) } : {}),
    ...(ref.sourceGroupId ? { sourceGroupId: String(ref.sourceGroupId) } : {}),
    ...(ref.sourceIndex != null ? { sourceIndex: Number(ref.sourceIndex) } : {})
  };
}

function compactRecentMediaAttachment(attachment) {
  if (!attachment || typeof attachment !== "object") return null;
  return {
    type: attachment.type || "file",
    ...(attachment.voiceTranscript ? { voiceTranscript: attachment.voiceTranscript } : {}),
    ...(attachment.voiceTranscriptSource === "local" ? { voiceTranscriptSource: "local" } : {}),
    name: attachment.name || null,
    fileId: attachment.fileId || null,
    busid: attachment.busid != null && Number.isFinite(Number(attachment.busid)) ? Number(attachment.busid) : null,
    url: attachment.url || attachment.originalUrl || null,
    originalUrl: attachment.originalUrl || attachment.url || null,
    file: attachment.file || null,
    localPath: attachment.localPath || null,
    mimeType: attachment.mimeType || null,
    size: Number(attachment.size || 0),
    error: attachment.error || null,
    ...(attachment.gif ? { gif: attachment.gif } : {})
  };
}

function compactRecentMediaMessage(message, fallbackGroupId = null, previous = null) {
  const images = Array.isArray(message.images) && message.images.length
    ? message.images.map(compactRecentMediaImage).filter(Boolean)
    : (Array.isArray(previous?.images) ? previous.images : []);
  const imageRefs = Array.isArray(message.imageRefs) && message.imageRefs.length
    ? message.imageRefs.map(compactRecentMediaImageRef).filter(Boolean)
    : (Array.isArray(previous?.imageRefs) ? previous.imageRefs : []);
  const attachments = Array.isArray(message.attachments) && message.attachments.length
    ? message.attachments.map(compactRecentMediaAttachment).filter(Boolean)
    : (Array.isArray(previous?.attachments) ? previous.attachments : []);
  return {
    messageId: String(message.messageId),
    groupId: String(message.groupId || fallbackGroupId || previous?.groupId || ""),
    senderId: message.senderId == null ? (previous?.senderId ?? null) : String(message.senderId),
    senderName: message.senderName == null ? (previous?.senderName ?? null) : String(message.senderName).slice(0, 120),
    rawType: message.rawType || previous?.rawType || null,
    timestamp: message.timestamp || previous?.timestamp || message.receivedAt || null,
    receivedAt: message.receivedAt || previous?.receivedAt || message.timestamp || null,
    replyToMessageId: message.replyToMessageId == null ? (previous?.replyToMessageId ?? null) : String(message.replyToMessageId),
    text: String(message.text ?? previous?.text ?? "").slice(0, 300),
    images,
    imageRefs,
    attachments
  };
}

function recordRecentMediaMessage(group, message) {
  if (!group || !message || !message.messageId || !hasSaveableMedia(message)) return;
  const id = String(message.messageId);
  if ((group.recalledMessageIds || []).includes(id)) return;
  const list = Array.isArray(group.recentMediaMessages) ? group.recentMediaMessages : [];
  const existingIndex = list.findIndex((item) => String(item?.messageId || "") === id);
  const previous = existingIndex >= 0 ? list[existingIndex] : null;
  const entry = compactRecentMediaMessage(message, group.groupId, previous);
  const next = existingIndex >= 0
    ? [...list.slice(0, existingIndex), ...list.slice(existingIndex + 1), entry]
    : [...list, entry];
  group.recentMediaMessages = next.slice(-RECENT_MEDIA_MESSAGES_LIMIT);
}

function normalizeRecentMediaMessages(value, fallbackGroupId, recalledIds = []) {
  const recalled = new Set((recalledIds || []).map(String));
  const deduped = new Map();
  for (const item of Array.isArray(value) ? value : []) {
    if (!item || !item.messageId) continue;
    const id = String(item.messageId);
    if (recalled.has(id)) continue;
    const compacted = compactRecentMediaMessage(item, fallbackGroupId);
    if (!hasSaveableMedia(compacted)) continue;
    deduped.delete(id);
    deduped.set(id, compacted);
  }
  return [...deduped.values()].slice(-RECENT_MEDIA_MESSAGES_LIMIT);
}
