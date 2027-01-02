import test from "node:test";
import { EventEmitter, once } from "node:events";
import { GroupWorker } from "../src/groups/group-worker.js";
import { PrivateWorker } from "../src/qq/private-worker.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { SessionStore } from "../src/storage/session-store.js";
import { TriggerManager } from "../src/groups/trigger-manager.js";
import { ConversationFollowup } from "../src/qq/conversation-followup.js";
import { createLiveConversationTools } from "../src/qq/live-conversation.js";
import { QqMessageReader } from "../src/qq/message-reader.js";
import { compactMessageContext } from "../src/security/message-context.js";
import {
  computeBurstDebounceMs,
  computeReplyDelayMs
} from "../src/qq/human-pacing.js";

const FAST_PACING = Object.freeze({
  shortDebounceMs: 40,
  quickDebounceMs: 20,
  maxDebounceMs: 75,
  groupFollowupDebounceMs: 65,
  groupFollowupMaxDebounceMs: 110,
  replyMinMs: 25,
  replyMaxMs: 55,
  replyPerCharMs: 1,
  reactionMinMs: 20,
  reactionMaxMs: 30
});

test("TriggerManager Item 1 & Item 4: merges rapid burst messages, caps wait, and keeps poke immediate", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-human-debounce-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new SessionStore({ filePath: join(root, "sessions.json") });
  await store.init({ allowedGroups: ["1001"] });

  const kicks = [];
  const trigger = new TriggerManager({
    store,
    allowedGroups: ["1001"],
    targetType: "group",
    humanPacing: true,
    pacingConfig: FAST_PACING,
    botNameResolver: () => "老代"
  });
  trigger.setWorker({ running: new Map(), kick: async (id) => { kicks.push(id); } });
  t.after(() => trigger.stop());

  const m1 = await store.appendMessage({ groupId: "1001", messageId: "1", senderId: "2001", text: "在吗", mentionedBot: true });
  await trigger.considerMessage(m1);
  await pause(15);
  const m2 = await store.appendMessage({ groupId: "1001", messageId: "2", senderId: "2001", text: "帮我看个事", mentionedBot: true });
  await trigger.considerMessage(m2);
  assert.equal(kicks.length, 0, "burst must wait before waking");
  await pause(65);
  assert.equal(kicks.length, 1, "burst should collapse into a single worker kick");

  // Group followup without @ or botName uses longer debounce (Item 4)
  const quiet = computeBurstDebounceMs({ text: "哈哈确实", mentionedBot: false }, {
    targetType: "group", reason: "followup", botName: "老代", config: FAST_PACING
  });
  const named = computeBurstDebounceMs({ text: "老代你觉得呢", mentionedBot: false }, {
    targetType: "group", reason: "followup", botName: "老代", config: FAST_PACING
  });
  assert.equal(quiet.delayMs, 65);
  assert.equal(named.delayMs, 40);

  // Poke trigger stays immediate
  const m3 = await store.appendMessage({ groupId: "1001", messageId: "3", senderId: "2001", eventType: "poke", mentionedBot: true, text: "poke" });
  await trigger.considerMessage(m3);
  await pause(5);
  assert.equal(kicks.length, 2, "poke should wake immediately without debounce");
});

test("createLiveConversationTools Item 2: paces 2nd+ sends, interrupts on new message, and emits hint", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-human-reply-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new SessionStore({ filePath: join(root, "sessions.json") });
  await store.init({ allowedGroups: ["1001"] });

  const first = await store.appendMessage({ groupId: "1001", messageId: "101", senderId: "2001", text: "在吗？" });
  await store.requestTrigger("1001", "mention", first);
  await store.beginWork("1001");

  const sent = [];
  const oneBot = {
    async sendPrivateMessage(_targetId, text) {
      sent.push({ text, at: Date.now() });
      return { ok: true, body: { data: { message_id: String(sent.length) } } };
    }
  };
  const context = createLiveConversationTools({
    store,
    targetId: "1001",
    targetType: "private",
    oneBot,
    security: {},
    trigger: { reason: "mention" },
    triggerMessages: [first],
    initialImageSequence: first.sequence,
    messageReader: new QqMessageReader({ oneBot }),
    renderMessages: (messages) => compactMessageContext(messages).join("\n"),
    humanPacing: true,
    pacingConfig: { ...FAST_PACING, replyMinMs: 70, replyMaxMs: 70, replyPerCharMs: 0 },
    pacingRandom: () => 0.5
  });
  await context.liveTool("read_messages", {}, { onDelta() {} });

  const r1 = await context.liveTool("send_message", { text: "在的" }, { onDelta() {} });
  assert.equal(r1.isError, false);
  assert.match(r1.content[0].text, /消息 ID：1.*直接结束/);
  assert.doesNotMatch(r1.content[0].text, /在的|end_conversation/);
  assert.equal(context.lastSentText, "在的");
  assert.equal(context.displayedActions[0], "在的");
  assert.equal(sent[0].text, "在的");

  // Freeze the 70 ms delay and the cancellation poll. Only the incoming
  // message can wake this send, regardless of CI load or disk latency.
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sending = context.liveTool("send_message", { text: "啥事呀" }, { onDelta() {} });
  t.mock.timers.tick(20);
  assert.equal(sent.length, 1);
  assert.equal(store.messageEvents.listenerCount("1001"), 1);
  await store.appendMessage({ groupId: "1001", messageId: "102", senderId: "2001", text: "算了先别管" });
  const r2 = await sending;
  assert.equal(r2.isError, false);
  assert.equal(sent.length, 2);
  assert.equal(store.messageEvents.listenerCount("1001"), 0);
  assert.match(r2.content[0].text, /对方又发来新消息/);
  assert.match(r2.content[0].text, /read_messages/);
  assert.doesNotMatch(r2.content[0].text, /直接结束|end_conversation/);

  const deterministic = computeReplyDelayMs({ kind: "message", text: "一二三四五六七八九十" }, { random: () => 0.5 });
  assert.ok(deterministic >= 600 && deterministic <= 2200);
});

// Use the actual worker loop and storage. Only the clock, model and QQ transport
// are synthetic. A new participant need not mention the bot during follow-up.
for (const [targetType, Worker] of [["group", GroupWorker], ["private", PrivateWorker]]) {
  test(`${targetType}: each new message starts another two-minute window, even after a silent turn`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "qq-rolling-followup-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const id = "100000003";
    let now = Date.now();
    const store = new SessionStore({ filePath: join(root, "sessions.json"), clock: () => new Date(now) });
    await store.init({ allowedGroups: [id] });
    await store.setThread(id, "thread-1", { bootstrapComplete: true });
    const triggers = new TriggerManager({ store, targetType });
    const seen = [];
    const sent = [];
    const send = async (_, text) => {
      sent.push(text);
      return { ok: true, body: { data: { message_id: 900 + sent.length } } };
    };
    const agent = {
      supportsQqMcp: true, supportsSystemPrompt: true,
      setSystemPrompt() {},
      async resumeThread() {},
      async runTurn({ qqToolContext: context }) {
        const tool = (name, args = {}) => context.liveTool(name, args, { onDelta() {} });
        await tool("read_messages");
        seen.push(context.lastReadMessages.map((m) => m.text));
        if (seen.length === 1) {
          now += 4000;
          await tool("send_message", { text: "收到了" });
        } else if (seen.length === 2) {
          now += 3000;
          await tool("end_conversation");
          now += 1000; // Normal worker completion must not move the same deadline again.
        } else {
          now += 2000; // Silent inference does not count as a new chat message.
        }
        return { turnId: String(seen.length), text: seen.length > 1 ? "NO_REPLY" : "" };
      }
    };
    const events = new EventEmitter();
    const worker = new Worker({
      store, agent, triggerManager: triggers, humanPacing: true,
      oneBot: { sendGroupMessage: send, sendPrivateMessage: send },
      pacingConfig: { shortDebounceMs: 0, groupFollowupDebounceMs: 0 },
      onEvent: (event) => events.emit(event.type, event)
    });
    triggers.setWorker(worker);
    const messages = ["嗯嗯", "晚安", "不用回了", "还有一件事"];
    const append = (i) => store.appendMessage({
      groupId: id, messageId: String(i + 1), source: "qq", text: messages[i] ?? "再聊",
      senderId: targetType === "private" ? id : String(100000004 + i),
      mentionedBot: i === 0 || targetType === "private"
    });
    let run;
    try {
      for (const [i, text] of messages.entries()) {
        const arrived = now;
        const waiting = once(events, "conversation-waiting", { signal: AbortSignal.timeout(5000) });
        const message = await append(i);
        if (i === 0) {
          await store.requestTrigger(id, "mention", message);
          run = worker.kick(id);
        } else {
          assert.equal(message.followupWake, true);
          await triggers.considerMessage(message);
        }
        const event = await Promise.race([waiting.then(([event]) => event), run.then(() => null)]);
        assert.ok(event, `worker stopped after "${text}" instead of waiting`);
        const deadline = (i === 0 ? now : arrived) + 120_000;
        assert.equal(Date.parse(event.waitUntil), deadline);
        assert.equal(worker.live.get(id).status, "waiting");
        assert.deepEqual(seen[i], [text]);
        now = deadline - 1;
        await store.expireReplyFollowups();
        assert.ok(store.snapshot(id).replyFollowup);
      }
      now += 1;
      await store.expireReplyFollowups();
      await run;
      assert.equal(store.snapshot(id).replyFollowup, null);
      assert.equal(worker.live.get(id).status, "completed");
      assert.equal((await append(messages.length)).followupWake, false);
      assert.equal(store.snapshot(id).pendingTrigger, null);
      assert.equal(store.messageEvents.listenerCount(id), 0);
      assert.equal(seen.length, messages.length);
      assert.deepEqual(sent, ["收到了"]);
    } finally {
      triggers.stop();
      if (worker.running.has(id)) await worker.followup.cancel(id);
      await run;
    }
  });
}

test("a silent subscription preserves the chat deadline, and a manual stop clears it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-followup-auto-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = Date.now();
  const id = "10001";
  const store = new SessionStore({ filePath: join(root, "sessions.json"), clock: () => new Date(now) });
  await store.init();
  const followup = new ConversationFollowup({
    store, targetType: "group", humanPacing: true,
    canRun: () => true, blocked: () => false, setLive() {}, onEvent() {}
  });
  const first = await store.appendMessage({ groupId: id, messageId: "1", text: "晚安" });
  await store.requestTrigger(id, "scheduled", first);
  await store.beginWork(id);
  await store.markMessagesRead(id, [first]);
  const read = { lastReadSequence: first.sequence };
  await followup.arm(id, read);
  await store.completeLiveConversation(id, read);
  const deadline = now + 120_000;
  assert.equal(Date.parse(store.snapshot(id).replyFollowup.expiresAt), deadline);

  now += 40_000;
  await store.requestTrigger(id, "subscription_auto");
  await store.beginWork(id);
  await followup.arm(id, read);
  await store.completeLiveConversation(id, read);
  assert.equal(Date.parse(store.snapshot(id).replyFollowup.expiresAt), deadline);
  const wait = followup.wait(id);
  await store.appendMessage({ groupId: id, messageId: "2", isSelf: true });
  assert.equal(store.isAwaitingReply(id), true);
  assert.equal(Date.parse(store.snapshot(id).replyFollowup.expiresAt), deadline);
  await followup.cancel(id);
  assert.equal(await wait, false);
  assert.equal(store.snapshot(id).replyFollowup, null);
  assert.equal(store.messageEvents.listenerCount(id), 0);
});

test("late unread input is queued once and the next wait expires at exactly 120 s", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-followup-late-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = "10001";
  let now = Date.now();
  const opts = { filePath: join(root, "sessions.json"), clock: () => new Date(now) };
  const store = new SessionStore(opts);
  await store.init();
  const append = (n) => store.appendMessage({ groupId: id, messageId: String(n), text: "嗯" });
  const first = await append(1);
  await store.requestTrigger(id, "mention", first);
  await store.beginWork(id);
  await store.markMessagesRead(id, [first]);
  now += 5000;
  const second = await append(2);
  await store.armReplyFollowup(id, { afterSequence: first.sequence });
  await store.completeLiveConversation(id, { lastReadSequence: first.sequence });
  assert.equal(store.snapshot(id).pendingTrigger.messageId, second.messageId);
  assert.equal(store.snapshot(id).replyFollowup, null);
  const work = await store.beginWork(id);
  assert.equal(work.trigger.reason, "followup");
  now += 2000;
  const last = await append(3);
  await store.markMessagesRead(id, [second, last]);
  await store.armReplyFollowup(id, { afterSequence: last.sequence });
  await store.completeLiveConversation(id, { lastReadSequence: last.sequence });
  now += 119_999;
  const reloaded = new SessionStore(opts);
  await reloaded.init();
  assert.equal(reloaded.isAwaitingReply(id), true);
  now += 1;
  const boundary = await reloaded.appendMessage({ groupId: id, messageId: "4", text: "刚好两分钟" });
  assert.equal(boundary.followupWake, false);
  assert.equal(reloaded.snapshot(id).pendingTrigger, null);
  assert.equal(reloaded.snapshot(id).replyFollowup, null);
});
