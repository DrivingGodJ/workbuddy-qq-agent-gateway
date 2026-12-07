import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { SessionStore } from "../src/storage/session-store.js";
import { TriggerManager } from "../src/groups/trigger-manager.js";
import { GroupWorker } from "../src/groups/group-worker.js";
import { PrivateWorker } from "../src/qq/private-worker.js";
import { createLiveConversationTools } from "../src/qq/live-conversation.js";
import { compactMessageContext } from "../src/security/message-context.js";
import { WorkBuddyResumeError } from "../src/workbuddy/client.js";

async function until(check, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await pause(10);
  }
  throw new Error("Timed out waiting for expected condition");
}

function createNoopMediaManager() {
  return {
    async removeMessages() {},
    async enforceSizeCap() {}
  };
}

function createNoopFileManager() {
  return {
    async resolveRequests() { return []; },
    async resolveImageRequests() { return []; }
  };
}

test("SessionStore.failWork rolls back readAt and lastReadSequence when no delivery was sent on recoverable bridge/timeout errors", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-session-recovery-store-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const groupId = "1125703102";
  const store = new SessionStore({ filePath: join(root, "group-sessions.json") });
  await store.init({ allowedGroups: [groupId] });
  const trigger = new TriggerManager({ store, allowedGroups: [groupId] });

  const first = await store.appendMessage({
    groupId,
    messageId: "m-1",
    senderId: "100000001",
    senderName: "OWNER",
    trust: "OWNER",
    source: "qq",
    text: "261206.pdf"
  });
  const second = await store.appendMessage({
    groupId,
    messageId: "m-2",
    senderId: "100000001",
    senderName: "OWNER",
    trust: "OWNER",
    source: "qq",
    text: "老代，看下现在能读了吧",
    mentionedBot: true
  });

  // Simulate a scheduled periodic trigger followed by MCP read_messages, then bridge EPIPE failure.
  assert.equal((await store.requestPeriodicTrigger(groupId)).reason, "scheduled");
  assert.equal(store.snapshot(groupId).periodicCheckedThroughSequence, second.sequence);
  const work = await store.beginWork(groupId);
  assert.equal(work.kind, "agent");

  const context = createLiveConversationTools({
    store,
    targetId: groupId,
    targetType: "group",
    oneBot: {},
    security: {},
    trigger: work.trigger,
    triggerMessages: work.messages,
    initialImageSequence: second.sequence,
    renderMessages: (messages) => compactMessageContext(messages).join("\n")
  });
  await context.liveTool("read_messages", {}, { onDelta() {} });
  assert.ok(store.snapshot(groupId).pendingMessages.every((m) => Boolean(m.readAt)));
  assert.equal(store.snapshot(groupId).liveSession.lastReadSequence, second.sequence);

  const epipeErr = Object.assign(new Error("WorkBuddy bridge disconnected [thread/resume]: write EPIPE"), {
    code: "WORKBUDDY_BRIDGE_DISCONNECTED"
  });
  await store.failWork(groupId, epipeErr);

  const after = store.snapshot(groupId);
  assert.equal(after.pendingMessages.length, 2);
  assert.ok(after.pendingMessages.every((m) => m.readAt === undefined), "readAt must be rolled back");
  assert.equal(after.liveSession.lastReadSequence, 0, "lastReadSequence must reset to 0");
  assert.equal(after.periodicCheckedThroughSequence, 0, "periodicCheckedThroughSequence must roll back");
  assert.equal((await trigger.reconsiderPending(groupId)).sequence, second.sequence);

  // Clear pendingTrigger and verify periodic trigger also finds the unread message again.
  store.state.groups[groupId].pendingTrigger = null;
  await store.save();
  assert.equal((await store.requestPeriodicTrigger(groupId)).sequence, second.sequence);
  assert.equal(first.sequence < second.sequence, true);
});

test("SessionStore.failWork preserves readAt and lastReadSequence when outgoing delivery or failedDelivery exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-session-recovery-replay-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const groupId = "892049221";
  const store = new SessionStore({ filePath: join(root, "group-sessions.json") });
  await store.init({ allowedGroups: [groupId] });

  const msg1 = await store.appendMessage({
    groupId, messageId: "m-10", senderId: "100000001", trust: "OWNER", source: "qq", text: "hi", mentionedBot: true
  });
  await store.requestTrigger(groupId, "mention", msg1);
  await store.beginWork(groupId);
  await store.markMessagesRead(groupId, [msg1]);
  await store.markLiveReadSequence(groupId, msg1.sequence);
  await store.recordLiveActionSent(groupId, {
    kind: "message",
    summary: "already sent",
    observedSequence: msg1.sequence,
    messageId: "701",
    chatReply: true
  });

  await store.failWork(groupId, Object.assign(new Error("WorkBuddy bridge disconnected"), {
    code: "WORKBUDDY_BRIDGE_DISCONNECTED"
  }));
  const snapAfterSent = store.snapshot(groupId);
  assert.ok(snapAfterSent.pendingMessages[0].readAt, "replay-safe: readAt kept when lastSentSequence > 0");
  assert.equal(snapAfterSent.liveSession.lastReadSequence, msg1.sequence);

  // Also test failedDelivery preservation on a fresh private SessionStore.
  const privStore = new SessionStore({ filePath: join(root, "private-sessions.json") });
  const userId = "2939936498";
  await privStore.init({ allowedGroups: [userId] });
  const pMsg = await privStore.appendMessage({
    groupId: userId, messageId: "p-1", senderId: userId, trust: "OWNER", source: "qq", text: "ping", mentionedBot: true
  });
  await privStore.requestTrigger(userId, "mention", pMsg);
  await privStore.beginWork(userId);
  await privStore.markMessagesRead(userId, [pMsg]);
  await privStore.markLiveReadSequence(userId, pMsg.sequence);
  await privStore.failWork(userId, new Error("HTTP 500"), {
    delivery: { reply: "partial reply" },
    rollbackReadAt: true
  });
  const privSnap = privStore.snapshot(userId);
  assert.ok(privSnap.pendingMessages[0].readAt, "replay-safe: readAt kept when delivery saved to failedDelivery");
  assert.ok(privSnap.failedDelivery);
});

test("SessionStore.failWork never rolls back readAt on REPLY_DISABLED, RECALLED_INPUT, CANCELLED, or auth errors", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-session-recovery-nonrecoverable-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new SessionStore({ filePath: join(root, "group-sessions.json") });
  await store.init({ allowedGroups: ["g1"] });

  const errors = [
    Object.assign(new Error("本会话回复已关闭"), { code: "REPLY_DISABLED" }),
    Object.assign(new Error("本轮包含已撤回消息"), { code: "RECALLED_INPUT" }),
    Object.assign(new Error("WorkBuddy turn was cancelled"), { code: "CANCELLED" }),
    Object.assign(new Error("WorkBuddy authentication failed: unauthorized"), { code: "WORKBUDDY_AUTH_ERROR" })
  ];
  for (let i = 0; i < errors.length; i += 1) {
    const gid = `g-${i}`;
    await store.addConversation(gid);
    const msg = await store.appendMessage({
      groupId: gid, messageId: `m-${i}`, senderId: "100000001", trust: "OWNER", source: "qq", text: "hi", mentionedBot: true
    });
    await store.requestTrigger(gid, "mention", msg);
    await store.beginWork(gid);
    await store.markMessagesRead(gid, [msg]);
    await store.markLiveReadSequence(gid, msg.sequence);
    await store.failWork(gid, errors[i], { rollbackReadAt: true });
    assert.ok(store.snapshot(gid).pendingMessages[0].readAt, `readAt preserved for ${errors[i].code}`);
  }
});

test("GroupWorker rolls back readAt on bridge EPIPE and re-wakes unread messages (including late arrivals) with bounded backoff", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-group-worker-recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const groupId = "1125703102";
  const store = new SessionStore({ filePath: join(root, "group-sessions.json") });
  await store.init({ allowedGroups: [groupId] });
  await store.setThread(groupId, "thread-1", { bootstrapComplete: true });
  const triggerManager = new TriggerManager({ store, allowedGroups: [groupId], humanPacing: false });

  const sent = [];
  const seenTexts = [];
  let attempt = 0;
  const agent = {
    supportsQqMcp: true,
    supportsSystemPrompt: true,
    setSystemPrompt() {},
    async resumeThread() { return "thread-1"; },
    async runTurn(request) {
      attempt += 1;
      // Simulate read_messages happening during the turn before failure.
      await request.qqToolContext.liveTool("read_messages", {}, { onDelta() {} });
      if (attempt === 1) {
        // Arrive a non-@ message while the turn is stuck before bridge EPIPE hits.
        await store.appendMessage({
          groupId,
          messageId: "m-stuck-arrival",
          senderId: "100000001",
          senderName: "OWNER",
          trust: "OWNER",
          source: "qq",
          text: "5小时额度用完了",
          mentionedBot: false
        });
        throw Object.assign(new Error("WorkBuddy bridge disconnected [turn/start]: write EPIPE"), {
          code: "WORKBUDDY_BRIDGE_DISCONNECTED"
        });
      }
      seenTexts.push(...request.qqToolContext.lastReadMessages.map((m) => m.text));
      await request.qqToolContext.liveTool("send_message", { text: "已读到消息并恢复" }, { onDelta() {} });
      await request.qqToolContext.liveTool("end_conversation", {}, { onDelta() {} });
      return { turnId: "turn-ok", text: "", compacted: false };
    }
  };

  const oneBot = {
    async sendGroupMessage(_id, text) {
      sent.push(text);
      return { ok: true, body: { data: { message_id: 901 } } };
    }
  };

  const worker = new GroupWorker({
    store,
    agent,
    oneBot,
    mediaManager: createNoopMediaManager(),
    fileManager: createNoopFileManager(),
    triggerManager,
    followupDurationMs: 0,
    humanPacing: false,
    retryBaseDelayMs: 15,
    retryMaxDelayMs: 30,
    maxFailureRetries: 3
  });
  triggerManager.setWorker(worker);

  const initial = await store.appendMessage({
    groupId,
    messageId: "m-initial",
    senderId: "100000001",
    senderName: "OWNER",
    trust: "OWNER",
    source: "qq",
    text: "老代，看下现在能读了吧",
    mentionedBot: true
  });
  await triggerManager.considerMessage(initial);

  await until(() => sent.length === 1 && !worker.running.has(groupId));
  assert.equal(attempt, 2);
  assert.deepEqual(sent, ["已读到消息并恢复"]);
  assert.ok(seenTexts.includes("老代，看下现在能读了吧"), "rolled-back initial message must be re-read");
  assert.ok(seenTexts.includes("5小时额度用完了"), "late message arrived while stuck must be read on retry");
  assert.equal(store.snapshot(groupId).pendingMessages.length, 0);
  assert.equal(worker.failureRetries.counts.size, 0, "retry count resets after recovery success");
});

test("PrivateWorker recovers automatically after WorkBuddyResumeError timeout and respects retry cap without looping", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-private-worker-recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const userId = "2939936498";
  const store = new SessionStore({ filePath: join(root, "private-sessions.json") });
  await store.init({ allowedGroups: [userId] });
  await store.setThread(userId, "priv-thread-1", { bootstrapComplete: true });
  const triggerManager = new TriggerManager({ store, allowedGroups: null, targetType: "private", humanPacing: false });

  const sent = [];
  let resumeCalls = 0;
  let failUntil = 2;
  const agent = {
    supportsQqMcp: true,
    supportsSystemPrompt: true,
    setSystemPrompt() {},
    async resumeThread(threadId) {
      resumeCalls += 1;
      if (resumeCalls <= failUntil) {
        throw new WorkBuddyResumeError(threadId, new Error("WorkBuddy bridge request timed out: thread/resume"));
      }
      return threadId;
    },
    async runTurn(request) {
      await request.qqToolContext.liveTool("read_messages", {}, { onDelta() {} });
      await request.qqToolContext.liveTool("send_message", { text: "私聊已恢复" }, { onDelta() {} });
      await request.qqToolContext.liveTool("end_conversation", {}, { onDelta() {} });
      return { turnId: "priv-turn-1", text: "", compacted: false };
    }
  };
  const oneBot = {
    async sendPrivateMessage(_id, text) {
      sent.push(text);
      return { ok: true, body: { data: { message_id: 902 } } };
    }
  };

  const worker = new PrivateWorker({
    store,
    agent,
    oneBot,
    mediaManager: createNoopMediaManager(),
    fileManager: createNoopFileManager(),
    triggerManager,
    followupDurationMs: 0,
    humanPacing: false,
    retryBaseDelayMs: 15,
    retryMaxDelayMs: 30,
    maxFailureRetries: 3
  });
  triggerManager.setWorker(worker);

  const msg = await store.appendMessage({
    groupId: userId,
    messageId: "pm-1",
    senderId: userId,
    senderName: "OWNER",
    trust: "OWNER",
    source: "qq",
    text: "老代还活着吗",
    mentionedBot: true
  });
  await triggerManager.request(userId, "mention", msg);

  await until(() => sent.length === 1 && !worker.running.has(userId));
  assert.equal(resumeCalls, 3, "failed twice, succeeded on 3rd attempt (within maxFailureRetries=3)");
  assert.deepEqual(sent, ["私聊已恢复"]);
  assert.equal(store.snapshot(userId).resumeError, null);
  assert.equal(worker.failureRetries.counts.size, 0);

  // Now test bounded cap: when failures exceed maxFailureRetries (2), worker stops auto-retrying.
  const capUser = "2939936499";
  await store.addConversation(capUser);
  await store.setThread(capUser, "priv-thread-2", { bootstrapComplete: true });
  let capCalls = 0;
  const alwaysFailAgent = {
    supportsQqMcp: true,
    supportsSystemPrompt: true,
    setSystemPrompt() {},
    async resumeThread(threadId) {
      capCalls += 1;
      throw new WorkBuddyResumeError(threadId, new Error("WorkBuddy bridge request timed out: thread/resume"));
    }
  };
  const cappedWorker = new PrivateWorker({
    store,
    agent: alwaysFailAgent,
    oneBot,
    mediaManager: createNoopMediaManager(),
    fileManager: createNoopFileManager(),
    triggerManager,
    followupDurationMs: 0,
    humanPacing: false,
    retryBaseDelayMs: 10,
    retryMaxDelayMs: 20,
    maxFailureRetries: 2
  });
  triggerManager.setWorker(cappedWorker);
  const capMsg = await store.appendMessage({
    groupId: capUser,
    messageId: "pm-cap",
    senderId: capUser,
    senderName: "OWNER",
    trust: "OWNER",
    source: "qq",
    text: "在吗",
    mentionedBot: false
  });
  await triggerManager.request(capUser, "mention", capMsg);
  await until(() => capCalls === 3 && !cappedWorker.running.has(capUser));
  await pause(80);
  assert.equal(capCalls, 3, "1 initial turn + 2 bounded retries = 3 total attempts, no tight infinite loop");
});

test("GroupWorker and PrivateWorker do not schedule post-failure retry on REPLY_DISABLED, recall, auth error, or rate limit", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-worker-no-retry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new SessionStore({ filePath: join(root, "private-sessions.json") });
  await store.init({ allowedGroups: ["u-auth", "u-429", "u-disabled"] });
  const triggerManager = new TriggerManager({ store, allowedGroups: null, targetType: "private", humanPacing: false });

  let calls = 0;
  const agent = {
    supportsQqMcp: true,
    supportsSystemPrompt: true,
    setSystemPrompt() {},
    async startThread() { return "t-1"; },
    async runTurn(req) {
      calls += 1;
      if (req.groupId === "private:u-auth") {
        throw Object.assign(new Error("WorkBuddy authentication failed: unauthorized"), { code: "WORKBUDDY_AUTH_ERROR" });
      }
      if (req.groupId === "private:u-429") {
        throw new Error("HTTP 429 rate limit until 2099-12-31 23:59:59 UTC+8");
      }
      throw Object.assign(new Error("WorkBuddy bridge disconnected"), { code: "WORKBUDDY_BRIDGE_DISCONNECTED" });
    }
  };
  const worker = new PrivateWorker({
    store,
    agent,
    oneBot: {},
    mediaManager: createNoopMediaManager(),
    fileManager: createNoopFileManager(),
    triggerManager,
    followupDurationMs: 0,
    humanPacing: false,
    retryBaseDelayMs: 10,
    retryMaxDelayMs: 20,
    maxFailureRetries: 3
  });
  triggerManager.setWorker(worker);

  for (const uid of ["u-auth", "u-429"]) {
    const msg = await store.appendMessage({
      groupId: uid, messageId: `m-${uid}`, senderId: uid, trust: "OWNER", source: "qq", text: "test"
    });
    await triggerManager.request(uid, "mention", msg);
  }
  await store.setReplyEnabled("u-disabled", false);
  await store.appendMessage({
    groupId: "u-disabled", messageId: "m-dis", senderId: "u-disabled", trust: "OWNER", source: "qq", text: "test"
  });
  await triggerManager.request("u-disabled", "mention", store.snapshot("u-disabled").pendingMessages[0]);

  await until(() => calls === 2 && worker.running.size === 0);
  await pause(60);
  assert.equal(calls, 2);
  assert.equal(worker.failureRetries.timers.size, 0);
});

test("TriggerManager private periodic sweep recovers unread private chats with resumeError without spamming idle chats", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-private-trigger-manager-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new SessionStore({ filePath: join(root, "private-sessions.json") });
  const stuckUser = "2939936498";
  const idleUser = "100000009";
  const pausedUser = "100000010";
  await store.init({ allowedGroups: [stuckUser, idleUser, pausedUser] });

  const stuckMsg = await store.appendMessage({
    groupId: stuckUser,
    messageId: "pm-57",
    senderId: stuckUser,
    trust: "OWNER",
    source: "qq",
    text: "在吗",
    mentionedBot: false
  });
  await store.noteResumeError(stuckUser, new Error("WorkBuddy bridge request timed out: thread/resume"));

  await store.setReplyEnabled(pausedUser, false);
  await store.appendMessage({
    groupId: pausedUser,
    messageId: "pm-paused",
    senderId: pausedUser,
    trust: "OWNER",
    source: "qq",
    text: "paused msg",
    mentionedBot: false
  });

  let now = new Date("2026-12-07T00:00:00.000Z");
  const kicked = [];
  const triggerManager = new TriggerManager({
    store,
    allowedGroups: null,
    targetType: "private",
    periodicMinutes: 10,
    clock: () => now,
    humanPacing: false
  });
  triggerManager.setWorker({
    running: new Map(),
    async kick(id) { kicked.push(id); }
  });

  // reconsiderPending should wake private chats even when mentionedBot is false.
  const reconsidered = await triggerManager.reconsiderPending(stuckUser);
  assert.equal(reconsidered.sequence, stuckMsg.sequence);
  assert.equal(reconsidered.reason, "mention");
  await pause(5);
  assert.deepEqual(kicked, [stuckUser]);

  // Clear pendingTrigger and advance past periodicMs to verify checkPeriodic recovers stuck private chat
  // without touching idle or reply-disabled private chats.
  store.state.groups[stuckUser].pendingTrigger = null;
  await store.save();
  kicked.length = 0;
  now = new Date("2026-12-07T00:11:00.000Z");
  await triggerManager.checkPeriodic();
  await pause(5);
  assert.deepEqual(kicked, [stuckUser]);
  assert.equal(store.snapshot(idleUser).pendingTrigger, null);
  assert.equal(store.snapshot(pausedUser).pendingTrigger, null);
});

test("server.js starts privateTriggerManager, recovers transient resumeError at startup, and routes high-frequency events via incremental target-update", async () => {
  const serverSource = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(serverSource, /triggerManager\.start\(\);\s*privateTriggerManager\.start\(\);/u);
  assert.match(serverSource, /privateTriggerManager\s*=\s*new TriggerManager\(\{[\s\S]*?periodicMinutes:\s*periodicTriggerMinutes/u);
  assert.match(serverSource, /function recoverConversation\(conversation, manager\)[\s\S]*?conversation\.resumeError/u);
  assert.match(serverSource, /TARGET_UPDATE_EVENTS\s*=\s*new Set\(/u);
  for (const eventName of [
    "message",
    "private-message",
    "turn-started",
    "turn-completed",
    "turn-failed",
    "private-turn-started",
    "private-turn-completed",
    "private-turn-failed",
    "agent-recovering"
  ]) {
    assert.ok(serverSource.includes(`"${eventName}"`), `TARGET_UPDATE_EVENTS must include ${eventName}`);
  }
  assert.match(serverSource, /function publishTargetUpdate\(keys\)[\s\S]*?publicTargetView\(/u);
  assert.doesNotMatch(serverSource, /function publishTargetUpdate\(keys\)\s*\{\s*const snapshot = publicState\(\);/u);
  assert.match(serverSource, /isNewTarget:\s*!known/u);
});
