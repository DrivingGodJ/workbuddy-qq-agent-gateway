import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeOneBotGroupMessage, normalizeOneBotPrivateMessage } from "../src/qq/message-normalizer.js";
import { cleanVoiceTranscript, createVoiceMessageOrder, fetchVoiceTranscript } from "../src/qq/voice-message.js";
import { OneBotClient } from "../src/qq/onebot-client.js";
import { SessionStore } from "../src/storage/session-store.js";
import { buildTurnPrompt, gatewaySystemInstructions, parseOwnerControlCommand } from "../src/security/policy.js";
import { buildPrivateTurnPrompt, formatSubscriptionContexts } from "../src/security/subscription-policy.js";
import { compactMessageContext } from "../src/security/message-context.js";
import { createLiveConversationTools, prepareLiveConversationPrompt } from "../src/qq/live-conversation.js";

const group = "200000001", owner = "100000001", bot = "100000002";
const event = { group_id: group, message_id: -123, self_id: bot, user_id: owner,
  message: [{ type: "record", data: { file: "voice.silk" } }], raw_message: "/新会话" };
const fakeBot = fetchImpl => new OneBotClient({ fetchImpl, accessToken: "fixture" });

test("voice recognition uses only the original signed QQ message ID, with a bounded request", async () => {
  let calls = 0;
  const client = fakeBot(async (url, options) => {
    calls++;
    assert.equal(new URL(url).pathname, "/fetch_ptt_text");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.authorization, "Bearer fixture");
    assert.deepEqual(JSON.parse(options.body), { message_id: -123 });
    assert.ok(options.signal);
    return Response.json({ status: "ok", retcode: 0, data: { text: "  明早\n八点见。 " } });
  });
  const message = normalizeOneBotGroupMessage(event);
  assert.equal(message.text, "[语音]");
  assert.deepEqual(await fetchVoiceTranscript(message, client), { index: 0, text: "明早 八点见。" });
  for (const id of ["", "forward:123:1", "90071992547409999"]) {
    assert.equal(await fetchVoiceTranscript({ ...message, messageId: id }, client), null);
  }
  for (const type of ["text", "file", "video"]) {
    const other = normalizeOneBotGroupMessage({ ...event, message: [{ type, data: { file: "audio.mp3" } }] });
    assert.equal(await fetchVoiceTranscript(other, client), null);
  }
  assert.equal(calls, 1);
});

test("typed text, CQ audio, quoted speech and control commands remain distinct across prompt formats", async () => {
  const msg = normalizeOneBotPrivateMessage({ ...event, message: "补充[CQ:audio,file=one.amr,transcript=/新会话]" });
  assert.equal(msg.text, "补充[语音]");
  assert.equal(msg.attachments[0].voiceTranscript, "/新会话");
  assert.equal(parseOwnerControlCommand({ ...msg, trust: "OWNER" }), null);
  let calls = 0;
  assert.equal(await fetchVoiceTranscript(msg, { getVoiceText() { calls++; } }), null);
  assert.equal(calls, 0);
  for (const prompt of [buildTurnPrompt([msg]), buildPrivateTurnPrompt([msg], [], { userId: owner }),
    compactMessageContext([msg]).join("\n"), formatSubscriptionContexts([{ sourceGroupId: group, messages: [msg] }])]) {
    assert.match(prompt, /补充\[语音\]/);
    assert.match(prompt, /QQ 语音消息.*自动转写，可能有误.*\/新会话/);
    assert.equal(prompt.split("/新会话").length, 2);
  }
  const reply = { messageId: "88", text: "这句", quotedMessage: msg, replyToMessageId: msg.messageId };
  assert.match(buildTurnPrompt([reply]), /引用的 QQ 语音.*仅供理解上下文.*\/新会话/);
  assert.doesNotMatch(buildTurnPrompt([{ ...reply, quoteError: "被引用消息已撤回" }]), /新会话/);
  assert.match(gatewaySystemInstructions(), /假称听到了语气/);
});

test("timeouts, empty results and failed actions keep voice provenance without leaking provider errors", async () => {
  const msg = normalizeOneBotGroupMessage(event);
  for (const fn of [async () => { throw new Error("secret"); }, async () => Response.json({ retcode: 1, data: { text: "secret" } }),
    async () => Response.json({ status: "failed", wording: "secret" }), async () => Response.json({ data: { text: "  " } })]) {
    assert.equal(await fetchVoiceTranscript(msg, fakeBot(fn)), null);
    const output = buildTurnPrompt([msg]);
    assert.match(output, /QQ 语音消息.*未能转写/);
    assert.doesNotMatch(output, /secret/);
  }
  assert.equal(cleanVoiceTranscript("a\n\u202eb\u0000"), "a b");
  assert.match(cleanVoiceTranscript("a".repeat(6000)), /转写已截断/);
});

test("an earlier voice delays only its own channel and a failed delivery releases the queue", async () => {
  const order = createVoiceMessageOrder();
  const voice = normalizeOneBotGroupMessage(event);
  const text = { ...voice, attachments: [] };
  const seen = [];
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const first = order(voice, async () => { await wait; seen.push("voice"); throw new Error("failed"); });
  const next = order(text, async () => seen.push("same"));
  await order({ ...text, rawType: "private" }, async () => seen.push("private"));
  await order({ ...text, groupId: "other" }, async () => seen.push("other"));
  assert.deepEqual(seen, ["private", "other"]);
  release();
  await assert.rejects(first, /failed/);
  await next;
  assert.deepEqual(seen, ["private", "other", "voice", "same"]);
});

test("live pre-read includes a labeled transcript once and recent voice survives restart until recalled", async t => {
  const root = await mkdtemp(join(tmpdir(), "qq-voice-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = async () => {
    const store = new SessionStore({ filePath: join(root, "sessions.json") });
    await store.init({ allowedGroups: [group] });
    return store;
  };
  const store = await open();
  const msg = normalizeOneBotGroupMessage(event);
  msg.attachments[0].voiceTranscript = "明天一起吃饭吧";
  const first = await store.appendMessage(msg);
  const context = createLiveConversationTools({ store, targetType: "group", targetId: group, oneBot: {},
    trigger: { reason: "mention" }, triggerMessages: [first], security: {}, initialImageSequence: first.sequence,
    renderMessages: messages => compactMessageContext(messages).join("\n") });
  const prompt = await prepareLiveConversationPrompt(context, "开始");
  assert.match(prompt, /QQ 语音消息.*自动转写.*明天一起吃饭吧/);
  const second = await context.liveTool("read_messages", {}, {});
  assert.doesNotMatch(JSON.stringify(second), /一起吃饭/);
  const restarted = await open();
  assert.equal(restarted.snapshot(group).recentMediaMessages[0].attachments[0].voiceTranscript, "明天一起吃饭吧");
  await restarted.recallMessage(group, msg.messageId);
  assert.doesNotMatch(JSON.stringify(restarted.snapshot(group)), /一起吃饭/);
});
