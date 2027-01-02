export const DEFAULT_HUMAN_PACING = Object.freeze({
  shortDebounceMs: 2200,
  quickDebounceMs: 1000,
  maxDebounceMs: 5500,
  groupFollowupDebounceMs: 3500,
  groupFollowupMaxDebounceMs: 7000,
  replyMinMs: 600,
  replyMaxMs: 2200,
  replyPerCharMs: 35,
  reactionMinMs: 450,
  reactionMaxMs: 900
});

const IMMEDIATE_TRIGGER_REASONS = new Set(["control", "retry", "subscription_auto", "poke"]);

export function computeBurstDebounceMs(message, {
  targetType = "group",
  reason = "mention",
  botName = "",
  config = DEFAULT_HUMAN_PACING
} = {}) {
  if (IMMEDIATE_TRIGGER_REASONS.has(reason)) {
    return { delayMs: 0, maxWaitMs: 0 };
  }
  const text = String(message?.text || "").trim();
  const hasMedia = (message?.images?.length || 0) > 0 || (message?.attachments?.length || 0) > 0;
  const cleanName = String(botName || "").trim();
  const mentionsBotName = Boolean(cleanName && text.includes(cleanName));

  if (targetType === "group" && reason === "followup" && !message?.mentionedBot && !mentionsBotName) {
    return {
      delayMs: Math.max(0, Number(config.groupFollowupDebounceMs ?? DEFAULT_HUMAN_PACING.groupFollowupDebounceMs)),
      maxWaitMs: Math.max(0, Number(config.groupFollowupMaxDebounceMs ?? DEFAULT_HUMAN_PACING.groupFollowupMaxDebounceMs))
    };
  }

  const maxWaitMs = Math.max(0, Number(config.maxDebounceMs ?? DEFAULT_HUMAN_PACING.maxDebounceMs));
  if (hasMedia || text.length >= 40 || /[？?！!]$/.test(text)) {
    return {
      delayMs: Math.max(0, Number(config.quickDebounceMs ?? DEFAULT_HUMAN_PACING.quickDebounceMs)),
      maxWaitMs
    };
  }
  return {
    delayMs: Math.max(0, Number(config.shortDebounceMs ?? DEFAULT_HUMAN_PACING.shortDebounceMs)),
    maxWaitMs
  };
}

export function computeReplyDelayMs({ kind = "message", text = "" } = {}, {
  random = Math.random,
  config = DEFAULT_HUMAN_PACING
} = {}) {
  const rand = typeof random === "function" ? random() : 0.5;
  if (kind === "message") {
    const len = String(text || "").trim().length;
    const minMs = Math.max(0, Number(config.replyMinMs ?? DEFAULT_HUMAN_PACING.replyMinMs));
    const maxMs = Math.max(minMs, Number(config.replyMaxMs ?? DEFAULT_HUMAN_PACING.replyMaxMs));
    const perChar = Math.max(0, Number(config.replyPerCharMs ?? DEFAULT_HUMAN_PACING.replyPerCharMs));
    const base = Math.min(maxMs, minMs + len * perChar);
    const jitter = 0.85 + rand * 0.30;
    return Math.max(Math.min(400, minMs), Math.round(base * jitter));
  }
  if (["face", "sticker", "poke", "image", "file"].includes(kind)) {
    const minMs = Math.max(0, Number(config.reactionMinMs ?? DEFAULT_HUMAN_PACING.reactionMinMs));
    const maxMs = Math.max(minMs, Number(config.reactionMaxMs ?? DEFAULT_HUMAN_PACING.reactionMaxMs));
    return Math.round(minMs + rand * (maxMs - minMs));
  }
  return 0;
}

export async function waitForBurstSettle({
  store,
  targetId,
  targetType = "group",
  reason = "followup",
  botName = "",
  shouldStop = () => false,
  config = DEFAULT_HUMAN_PACING,
  clock = () => new Date()
} = {}) {
  if (!store || typeof store.waitForNewMessages !== "function") return;
  const readLatestUnread = () => {
    const snap = store.snapshot(targetId);
    const unread = (snap.pendingMessages || []).filter((message) => !message.readAt && !message.isSelf);
    return { snap, latest: unread.at(-1) || null };
  };
  let { snap, latest } = readLatestUnread();
  if (!latest || shouldStop()) return;

  let activeReason = snap.pendingTrigger?.reason || reason;
  let timing = computeBurstDebounceMs(latest, { targetType, reason: activeReason, botName, config });
  if (timing.delayMs <= 0) return;

  const firstAt = clock().getTime();
  const maxWaitMs = timing.maxWaitMs;
  let latestSequence = Number(latest.sequence || 0);

  while (!shouldStop()) {
    const elapsed = clock().getTime() - firstAt;
    const remainingCap = Math.max(0, maxWaitMs - elapsed);
    const waitMs = Math.min(timing.delayMs, remainingCap);
    if (waitMs <= 0) break;

    await store.waitForNewMessages(targetId, {
      afterSequence: latestSequence,
      timeoutMs: waitMs,
      shouldStop
    });
    if (shouldStop()) break;

    ({ snap, latest } = readLatestUnread());
    activeReason = snap.pendingTrigger?.reason || reason;
    if (IMMEDIATE_TRIGGER_REASONS.has(activeReason)) break;
    const nextSequence = Number(latest?.sequence || 0);
    if (nextSequence <= latestSequence) break;

    latestSequence = nextSequence;
    timing = computeBurstDebounceMs(latest, { targetType, reason: activeReason, botName, config });
    if (timing.delayMs <= 0) break;
  }
}
