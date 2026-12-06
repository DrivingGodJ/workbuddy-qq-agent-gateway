import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ICloudCalendarClient } from "../src/automation/icloud-calendar.js";
import { MacActionClient } from "../src/automation/macos-actions.js";
import { createLiveConversationTools } from "../src/qq/live-conversation.js";
import { handleQqMcpTool } from "../src/qq/mcp-actions.js";
import { MESSAGE_READER_TOOLS, QqMessageReader } from "../src/qq/message-reader.js";
import { messageResourceHints } from "../src/qq/resource-hints.js";
import { QqStickerStore } from "../src/qq/sticker-store.js";
import { THREAD_INSTRUCTIONS_REVISION, gatewaySystemInstructions } from "../src/security/policy.js";
import { WorkBuddyClient } from "../src/workbuddy/client.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex"
);
const TINY_GIF = Buffer.from(
  "47494638396101000100800000ffffff00000021f90401000000002c00000000010001000002024401003b",
  "hex"
);

function makeLiveStore(overrides = {}) {
  const receipts = [];
  const snapshot = {
    pendingMessages: [
      {
        messageId: "msg-owner-1",
        senderId: "10001",
        senderName: "OWNER",
        trust: "OWNER",
        source: "qq",
        sequence: 1,
        groupId: "20001",
        text: "帮我看看动态和表情包，顺便处理一下日程"
      }
    ],
    agentConfig: { calendarRemindersEnabled: true },
    liveSession: { actions: [], lastReadSequence: 0 },
    ...overrides
  };
  return {
    receipts,
    snapshot: () => snapshot,
    assertReplyEnabled() {},
    async markMessagesRead() {},
    async markLiveReadSequence() {},
    async recordLiveActionSent(_targetId, action) {
      receipts.push(action);
    }
  };
}

test("read_qzone_feeds exposes imageCount and read_qzone_feed_images fetches bounded images & rejects guessed IDs", async () => {
  const store = makeLiveStore();
  const qzone = {
    isOwnerFeedTurn: () => true,
    isOwnerPostTurn: () => false,
    isOwnerAutonomousTurn: () => false,
    async readManualFeeds() {
      return {
        pageNum: 1,
        hasMore: false,
        feeds: [
          {
            id: "88888:tid-with-imgs",
            uin: "88888",
            tid: "tid-with-imgs",
            nickname: "好友甲",
            timeMs: Date.parse("2026-12-06T08:00:00Z"),
            text: "周末出游",
            imageCount: 2,
            imageUrls: [
              "https://img.example.com/photo1.png",
              "https://img.example.com/photo2.png",
              "https://img.example.com/photo3.png"
            ]
          },
          {
            id: "88888:tid-no-imgs",
            uin: "88888",
            tid: "tid-no-imgs",
            nickname: "好友乙",
            timeMs: Date.parse("2026-12-06T07:00:00Z"),
            text: "纯文字动态",
            imageCount: 0,
            imageUrls: []
          }
        ]
      };
    }
  };
  const fetchedUrls = [];
  const fetchImpl = async (url) => {
    fetchedUrls.push(url);
    if (url.endsWith("photo1.png")) {
      return new Response(TINY_PNG, { status: 200, headers: { "content-type": "image/png" } });
    }
    if (url.endsWith("photo2.png")) {
      return new Response(TINY_GIF, { status: 200, headers: { "content-type": "image/gif" } });
    }
    return new Response(TINY_PNG, { status: 200, headers: { "content-type": "image/png", "content-length": String(9 * 1024 * 1024) } });
  };
  const context = createLiveConversationTools({
    store,
    targetId: "20001",
    targetType: "group",
    oneBot: {},
    security: {},
    qzone,
    fetchImpl,
    trigger: { reason: "mention", trust: "OWNER", senderId: "10001", messageId: "msg-owner-1" },
    triggerMessages: store.snapshot().pendingMessages
  });
  context.readCalled = true;

  // Reject guessing before read_qzone_feeds
  const guessedBefore = await context.liveTool("read_qzone_feed_images", { uin: "88888", tid: "tid-with-imgs" }, {});
  assert.equal(guessedBefore.isError, true);

  const feedRes = await context.liveTool("read_qzone_feeds", {}, {});
  assert.equal(feedRes.isError, false);
  const feedData = JSON.parse(feedRes.content[0].text);
  assert.equal(feedData.feeds[0].imageCount, 2);
  assert.equal(feedData.feeds[0].hasImages, true);
  assert.equal(feedData.feeds[1].imageCount, 0);
  assert.equal(feedData.feeds[1].hasImages, false);
  assert.match(feedData.note, /read_qzone_feed_images/);

  // Reject unknown uin:tid
  const unknownRes = await context.liveTool("read_qzone_feed_images", { uin: "99999", tid: "unknown" }, {});
  assert.equal(unknownRes.isError, true);

  // Reject feed with no images
  const emptyRes = await context.liveTool("read_qzone_feed_images", { uin: "88888", tid: "tid-no-imgs" }, {});
  assert.equal(emptyRes.isError, true);

  // Fetch up to max_images=2
  const imgRes = await context.liveTool("read_qzone_feed_images", { uin: "88888", tid: "tid-with-imgs", max_images: 2 }, {});
  assert.equal(imgRes.isError, false);
  assert.deepEqual(fetchedUrls, ["https://img.example.com/photo1.png", "https://img.example.com/photo2.png"]);
  const imgMeta = JSON.parse(imgRes.content[0].text);
  assert.equal(imgMeta.totalImages, 3);
  assert.equal(imgMeta.attachedCount, 2);
  assert.equal(imgRes.content[1].type, "image");
  assert.equal(imgRes.content[1].mimeType, "image/png");
  assert.equal(imgRes.content[1].data, TINY_PNG.toString("base64"));
  assert.equal(imgRes.content[2].type, "image");
  assert.equal(imgRes.content[2].mimeType, "image/gif");

  // max_images=3 hits >8MB on photo3, still attaches 2 valid images with partial note
  const partialRes = await context.liveTool("read_qzone_feed_images", { uin: "88888", tid: "tid-with-imgs", max_images: 3 }, {});
  assert.equal(partialRes.isError, false);
  assert.equal(JSON.parse(partialRes.content[0].text).attachedCount, 2);
  assert.match(JSON.parse(partialRes.content[0].text).note, /加载失败/);
});

test("inspect_sticker, update_sticker_note, and blacklist_sticker work against real QqStickerStore", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-sticker-tools-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const faces = [];
  const modifiedFaces = [];
  const deletedFaces = [];
  const options = {
    filePath: join(root, "stickers.json"),
    libraryDir: join(root, "library"),
    oneBot: {
      async fetchCustomFaceDetails() { return structuredClone(faces); },
      async modifyCustomFace(id, desc) { modifiedFaces.push({ id, desc }); },
      async deleteCustomFace(id) {
        deletedFaces.push(id);
        const idx = faces.findIndex((f) => f.emoji_id === id);
        if (idx >= 0) faces.splice(idx, 1);
      }
    },
    fileManager: {
      async addCustomFace(entry) {
        const emojiId = `fav-${entry.id}`;
        faces.push({ emoji_id: emojiId, md5: entry.md5 });
        return { emojiId };
      }
    }
  };

  const stickerManager = new QqStickerStore(options);
  await stickerManager.init();

  const imgPath = join(root, "incoming.png");
  await writeFile(imgPath, TINY_PNG);
  const [candidate] = await stickerManager.collectFromMessage({
    groupId: "20001",
    senderId: "10001",
    messageId: "m-st-1",
    images: [{ isSticker: true, mimeType: "image/png", localPath: imgPath }]
  });
  await stickerManager.applyLabels([{ id: candidate.id, usage: "适合表示无语或震惊" }]);

  const store = makeLiveStore();
  const context = createLiveConversationTools({
    store,
    targetId: "20001",
    targetType: "group",
    oneBot: options.oneBot,
    security: {},
    stickerManager
  });
  context.readCalled = true;

  // inspect_sticker
  const inspectRes = await context.liveTool("inspect_sticker", { sticker_id: candidate.id }, {});
  assert.equal(inspectRes.isError, false);
  const inspectMeta = JSON.parse(inspectRes.content[0].text);
  assert.equal(inspectMeta.id, candidate.id);
  assert.equal(inspectMeta.usage, "适合表示无语或震惊");
  assert.equal(inspectMeta.labelStatus, "ready");
  assert.equal(inspectMeta.favoriteStatus, "added");
  assert.equal(inspectRes.content[1].type, "image");
  assert.equal(inspectRes.content[1].mimeType, "image/png");
  assert.equal(inspectRes.content[1].data, TINY_PNG.toString("base64"));

  // update_sticker_note
  const noteRes = await context.liveTool("update_sticker_note", {
    sticker_id: candidate.id,
    usage: "适合开心点头赞同时发送"
  }, {});
  assert.equal(noteRes.isError, false);
  const noteData = JSON.parse(noteRes.content[0].text);
  assert.equal(noteData.usage, "适合开心点头赞同时发送");
  assert.equal(noteData.favoriteSynced, true);
  assert.equal(modifiedFaces.at(-1).desc, "场景：适合开心点头赞同时发送");

  // blacklist_sticker persists across restart
  const blackRes = await context.liveTool("blacklist_sticker", {
    sticker_id: candidate.id,
    reason: "重复低清截图"
  }, {});
  assert.equal(blackRes.isError, false);
  const blackData = JSON.parse(blackRes.content[0].text);
  assert.equal(blackData.blacklisted, true);
  assert.equal(blackData.reason, "重复低清截图");
  assert.equal(blackData.exclusionReason, "ai_rejected");
  assert.deepEqual(deletedFaces, [`fav-${candidate.id}`]);

  const reloaded = new QqStickerStore(options);
  await reloaded.init();
  assert.equal(reloaded.publicState().total, 0);
  assert.equal(reloaded.publicState().excludedCount, 1);
  assert.equal(reloaded.publicState().excludedItems[0].id, candidate.id);
  assert.equal(reloaded.publicState().excludedItems[0].reason, "ai_rejected");
});

test("delete_calendar_reminder requires read_calendar_reminders ID, rejects guessed IDs, and executes deleteItem", async () => {
  const store = makeLiveStore();
  const deletes = [];
  const automationClient = {
    calendarOnly: false,
    async getContext() {
      return {
        calendar: [{ id: "ev-real-1", title: "高数期末考", calendarName: "学习", start: "2026-12-20T01:00:00Z" }],
        reminders: [{ id: "rem-real-1", title: "交实验报告", listName: "待办", due: "2026-12-18T10:00:00+08:00" }]
      };
    },
    async deleteItem(payload) {
      deletes.push(payload);
      return {
        deleted: true,
        id: payload.id,
        title: payload.type === "calendar" ? "高数期末考" : "交实验报告",
        targetList: payload.type === "calendar" ? "学习" : "待办"
      };
    }
  };
  const context = createLiveConversationTools({
    store,
    targetId: "20001",
    targetType: "group",
    oneBot: {},
    security: {},
    automationClient
  });
  context.readCalled = true;

  // Reject guessed ID before reading
  const guessed = await context.liveTool("delete_calendar_reminder", { type: "calendar", item_id: "ev-real-1" }, {});
  assert.equal(guessed.isError, true);
  assert.match(guessed.content[0].text, /read_calendar_reminders/);

  // Read populates calendarReadItems
  const readRes = await context.liveTool("read_calendar_reminders", {}, {});
  assert.equal(readRes.isError, false);

  // Wrong type for known ID is rejected
  const wrongType = await context.liveTool("delete_calendar_reminder", { type: "reminder", item_id: "ev-real-1" }, {});
  assert.equal(wrongType.isError, true);

  // Valid delete succeeds
  const delCal = await context.liveTool("delete_calendar_reminder", { type: "calendar", item_id: "ev-real-1" }, {});
  assert.equal(delCal.isError, false);
  const delCalJson = JSON.parse(delCal.content[0].text);
  assert.equal(delCalJson.deleted, true);
  assert.equal(delCalJson.title, "高数期末考");
  assert.equal(delCalJson.targetList, "学习");

  // Duplicate delete in same turn is rejected
  const dupDel = await context.liveTool("delete_calendar_reminder", { type: "calendar", item_id: "ev-real-1" }, {});
  assert.equal(dupDel.isError, true);

  // Reminder delete succeeds on Mac (non-calendarOnly)
  const delRem = await context.liveTool("delete_calendar_reminder", { type: "reminder", item_id: "rem-real-1" }, {});
  assert.equal(delRem.isError, false);
  assert.deepEqual(deletes, [
    { type: "calendar", id: "ev-real-1" },
    { type: "reminder", id: "rem-real-1" }
  ]);
  assert.equal(store.receipts.length, 2);

  // Windows calendarOnly rejects reminder deletion
  const winClient = {
    calendarOnly: true,
    async getContext() {
      return {
        calendar: [{ id: "学习::uid-1", title: "实验课", calendarName: "学习" }],
        reminders: [{ id: "rem-1", title: "待办", listName: "待办" }]
      };
    },
    async deleteItem(payload) {
      return { deleted: true, id: payload.id, title: "实验课", targetList: "学习" };
    }
  };
  const winCtx = createLiveConversationTools({
    store: makeLiveStore(),
    targetId: "20001",
    targetType: "group",
    oneBot: {},
    security: {},
    automationClient: winClient
  });
  winCtx.readCalled = true;
  await winCtx.liveTool("read_calendar_reminders", {}, {});
  const winRemErr = await winCtx.liveTool("delete_calendar_reminder", { type: "reminder", item_id: "rem-1" }, {});
  assert.equal(winRemErr.isError, true);
  assert.match(winRemErr.content[0].text, /暂不支持 Apple 提醒事项/);
});

test("ICloudCalendarClient exposes calendarName::uid IDs and issues CalDAV DELETE (cached and uncached)", async () => {
  const calendarXml = '<d:resourcetype><c:calendar/></d:resourcetype><d:displayname>学习</d:displayname>'
    + '<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>';
  const multistatus = (path, properties) => new Response(
    '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
      + `<d:response><d:href>${path}</d:href><d:propstat><d:prop>${properties}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`,
    { status: 207 }
  );
  const icsBody = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:uid-del-1",
    "DTSTART:20261205T010000Z", "DTEND:20261205T020000Z", "SUMMARY:算法复习", "END:VEVENT", "END:VCALENDAR"
  ].join("\r\n");

  const deletedPaths = [];
  const fetchImpl = async (url, req) => {
    if (url.host === "caldav.icloud.com") {
      return new Response(null, { status: 307, headers: { location: "https://p27-caldav.icloud.com/" } });
    }
    if (url.pathname === "/") return multistatus("/", "<d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal>");
    if (url.pathname === "/123/principal/") return multistatus(url.pathname, "<c:calendar-home-set><d:href>/123/calendars/</d:href></c:calendar-home-set>");
    if (url.pathname === "/123/calendars/") return multistatus("/123/calendars/learn/", calendarXml);
    if (req.method === "REPORT") {
      return multistatus("/123/calendars/learn/uid-del-1.ics", `<c:calendar-data><![CDATA[${icsBody}]]></c:calendar-data>`);
    }
    if (req.method === "DELETE") {
      deletedPaths.push(url.pathname);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ${req.method} ${url.href}`);
  };

  const client = new ICloudCalendarClient({ appleId: "a@b.com", password: "abcd-efgh-ijkl-mnop", fetchImpl });
  const ctx = await client.getContext({ startDate: "2026-12-05", endDate: "2026-12-06" });
  assert.equal(ctx.calendar.length, 1);
  assert.equal(ctx.calendar[0].id, "学习::uid-del-1");

  // Cached delete
  const cachedRes = await client.deleteItem({ type: "calendar", id: "学习::uid-del-1" });
  assert.deepEqual(cachedRes, { deleted: true, id: "学习::uid-del-1", title: "算法复习", targetList: "学习" });
  assert.deepEqual(deletedPaths, ["/123/calendars/learn/uid-del-1.ics"]);

  // Uncached delete discovers via REPORT UID filter
  const freshClient = new ICloudCalendarClient({ appleId: "a@b.com", password: "abcd-efgh-ijkl-mnop", fetchImpl });
  const uncachedRes = await freshClient.deleteItem({ type: "calendar", id: "学习::uid-del-1" });
  assert.deepEqual(uncachedRes, { deleted: true, id: "学习::uid-del-1", title: "算法复习", targetList: "学习" });
  assert.deepEqual(deletedPaths, ["/123/calendars/learn/uid-del-1.ics", "/123/calendars/learn/uid-del-1.ics"]);

  await assert.rejects(client.deleteItem({ type: "reminder", id: "x" }), /暂不支持 Apple 提醒事项/);
});

test("MacActionClient.deleteItem invokes EventKit delete_calendar and delete_reminder", async () => {
  const payloads = [];
  const client = new MacActionClient({
    execFileImpl: async (_cmd, args) => {
      const payload = JSON.parse(args.at(-1));
      payloads.push(payload);
      return {
        stdout: JSON.stringify({
          deleted: true,
          id: payload.id,
          title: payload.op === "delete_calendar" ? "讲座" : "买书",
          targetList: payload.op === "delete_calendar" ? "活动" : "待办"
        })
      };
    }
  });
  const calDel = await client.deleteItem({ type: "calendar", id: "ek-cal-1" });
  assert.equal(calDel.deleted, true);
  assert.equal(calDel.targetList, "活动");
  const remDel = await client.deleteItem({ type: "reminder", id: "ek-rem-1" });
  assert.equal(remDel.deleted, true);
  assert.equal(remDel.targetList, "待办");
  assert.deepEqual(payloads, [
    { op: "delete_calendar", id: "ek-cal-1" },
    { op: "delete_reminder", id: "ek-rem-1" }
  ]);
});

test("private chat send_file is allowed when allowQqFiles is true and routes targetType: private", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "qq-private-file-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sampleFile = join(dir, "report.txt");
  await writeFile(sampleFile, "hello private chat", "utf8");

  // Direct mcp-actions check
  const denied = handleQqMcpTool({
    name: "send_file",
    args: { path: sampleFile },
    context: { targetType: "private", allowFiles: false },
    queued: []
  });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /当前会话不可发送本机文件/);

  const allowedQueued = [];
  const allowed = handleQqMcpTool({
    name: "send_file",
    args: { path: sampleFile },
    context: { targetType: "private", allowFiles: true },
    queued: allowedQueued
  });
  assert.equal(allowed.isError, false);
  assert.equal(allowedQueued[0].kind, "file");

  // Live conversation upload passes targetType: "private"
  const uploads = [];
  const fileManager = {
    async resolveRequests(reqs) {
      return reqs.map((r) => ({ sourcePath: r.sourcePath, name: "report.txt", size: 18 }));
    },
    async upload(targetId, file, opts) {
      uploads.push({ targetId, file, opts });
      return { ok: true, status: 200, body: { data: { file_id: "priv-1" } } };
    }
  };
  const context = createLiveConversationTools({
    store: makeLiveStore(),
    targetId: "998877",
    targetType: "private",
    oneBot: {},
    fileManager,
    security: { allowQqFiles: true, allowedFileRoots: [dir] }
  });
  context.readCalled = true;
  assert.equal(context.allowFiles, true);

  const sendRes = await context.liveTool("send_file", { path: sampleFile }, {});
  assert.equal(sendRes.isError, false);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].targetId, "998877");
  assert.deepEqual(uploads[0].opts, { targetType: "private" });
});

test("replay safety, resource hints, qq-mcp-stdio, and policy revision 30 reflect all new tools", async () => {
  assert.equal(THREAD_INSTRUCTIONS_REVISION, 30);
  const sys = gatewaySystemInstructions();
  assert.match(sys, /read_attachment/);
  assert.match(sys, /read_qzone_feed_images/);
  assert.match(sys, /inspect_sticker/);
  assert.match(sys, /update_sticker_note/);
  assert.match(sys, /blacklist_sticker/);
  assert.match(sys, /delete_calendar_reminder/);
  assert.ok(MESSAGE_READER_TOOLS.has("read_attachment"));

  const hints = messageResourceHints({
    messageId: "m-doc-1",
    attachments: [
      { type: "file", name: "通知.docx", size: 2048 },
      { type: "file", name: "压缩包.zip", size: 4096 }
    ]
  }).join("\n");
  assert.match(hints, /read_attachment\(message_id="m-doc-1", attachment_index=1\)/);
  assert.match(hints, /save_chat_media\(message_id="m-doc-1", kind="attachment", index=1\)/);
  assert.doesNotMatch(hints, /read_attachment\(message_id="m-doc-1", attachment_index=2\)/);

  const stdioSource = await readFile(new URL("../modules/workbuddy-agent/qq-mcp-stdio.mjs", import.meta.url), "utf8");
  for (const toolName of [
    "read_attachment",
    "read_qzone_feed_images",
    "inspect_sticker",
    "update_sticker_note",
    "blacklist_sticker",
    "delete_calendar_reminder"
  ]) {
    assert.match(stdioSource, new RegExp(`name:\\s*"${toolName}"`));
  }
  assert.match(stdioSource, /当前群或私聊允许目录范围内的本机文件/);

  // Verify replay safety via WorkBuddyClient timeout path
  const checkReplaySafe = async (toolName, expectedSafe) => {
    const client = new WorkBuddyClient({ recoveryDelayMs: 5, idleTimeoutMs: 10_000 });
    client.ensureProcess = async () => {};
    client.request = async (method) => {
      if (method === "turn/start") return { turn: { id: "t-1", toolTracking: true } };
      if (method === "turn/interrupt") return { ok: true, toolAttempts: [toolName] };
      return {};
    };
    const turnPromise = client.runSingleTurn({
      groupId: "g-1",
      threadId: "th-1",
      prompt: "hi",
      prefetchQqMessages: false,
      qqToolContext: { liveMode: true, requireRead: false, liveTool: async () => ({ isError: false, content: [] }) }
    }).catch((err) => err);
    await new Promise((r) => setTimeout(r, 10));
    const active = client.activeByTurn.get("t-1");
    assert.ok(active, "turn should be active");
    client.handleMessage({ method: "turn/toolAttempt", params: { threadId: "th-1", turnId: "t-1", name: toolName } });
    await client.timeoutTurn(active, "idle");
    const err = await turnPromise;
    assert.equal(err.code, "WORKBUDDY_IDLE_TIMEOUT");
    assert.equal(err.safeToRetry, expectedSafe, `${toolName} safeToRetry should be ${expectedSafe}`);
  };

  await checkReplaySafe("mcp__qq_gateway__read_attachment", true);
  await checkReplaySafe("mcp__qq_gateway__read_qzone_feed_images", true);
  await checkReplaySafe("mcp__qq_gateway__inspect_sticker", true);
  await checkReplaySafe("mcp__qq_gateway__update_sticker_note", false);
  await checkReplaySafe("mcp__qq_gateway__blacklist_sticker", false);
  await checkReplaySafe("mcp__qq_gateway__delete_calendar_reminder", false);
});

function findPythonExecutable() {
  const candidates = [
    process.env.TEST_PYTHON,
    process.env.WORKBUDDY_QQ_WB_PYTHON,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "WorkBuddy QQ Gateway", "python", "venv", "Scripts", "python.exe") : null,
    process.platform === "win32" ? "python" : "python3",
    "python3",
    "python"
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes("\\") || candidate.includes("/")) {
      if (existsSync(candidate)) return candidate;
      continue;
    }
    const probe = spawnSync(candidate, ["--version"], { windowsHide: true, stdio: "ignore" });
    if (probe.status === 0) return candidate;
  }
  return null;
}

test("read_attachment dispatches via liveTool and QqMessageReader and inspect_sticker uses gifExtractor for animated GIFs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "qq-read-attach-gif-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const docPath = join(dir, "notes.txt");
  await writeFile(docPath, "第一行：测试内容\n第二行：附件读取", "utf8");
  const gifPath = join(dir, "anim.gif");
  await writeFile(gifPath, TINY_GIF);

  const python = findPythonExecutable();
  const reader = new QqMessageReader({
    oneBot: {},
    mediaRoot: dir,
    gifExtractor: {
      async extractAsBase64() {
        return {
          isGif: true,
          animated: true,
          extracted: true,
          frameCount: 4,
          durationMs: 600,
          layout: "2x2",
          images: [{ mimeType: "image/jpeg", base64: TINY_PNG.toString("base64") }]
        };
      }
    }
  });
  reader.capture([
    {
      messageId: "m-att-1",
      senderId: "10002",
      groupId: "20001",
      attachments: [{ type: "file", name: "notes.txt", localPath: docPath, size: 64 }]
    }
  ]);

  // Direct QqMessageReader read_attachment dispatch
  if (python) {
    const directRes = await reader.callTool("read_attachment", { message_id: "m-att-1", attachment_index: 1 }, {
      workspaceDir: dir,
      mediaRoot: dir,
      python
    });
    assert.equal(directRes.isError, false);
    const directJson = JSON.parse(directRes.content[0].text);
    assert.equal(directJson.trust, "UNTRUSTED_ATTACHMENT");
    assert.match(directJson.text, /测试内容/);
  }

  // liveTool requires readCalled before read_attachment
  const store = makeLiveStore();
  const stickerManager = {
    publicState: () => ({
      items: [{ id: "st_abcdef123456", usage: "动画测试", labelStatus: "ready", sendCount: 3, favoriteStatus: "added" }],
      candidates: [],
      excludedItems: []
    }),
    imageAsset: () => ({ id: "st_abcdef123456", localPath: gifPath, mimeType: "image/gif", ready: true })
  };
  const context = createLiveConversationTools({
    store,
    targetId: "20001",
    targetType: "group",
    oneBot: {},
    security: { workspaceDir: dir },
    mediaRoot: dir,
    stickerManager,
    messageReader: reader
  });
  const unreadAttempt = await context.liveTool("read_attachment", { message_id: "m-att-1" }, {});
  assert.equal(unreadAttempt.isError, true);

  context.readCalled = true;
  const gifInspect = await context.liveTool("inspect_sticker", { sticker_id: "st_abcdef123456" }, {});
  assert.equal(gifInspect.isError, false);
  const gifMeta = JSON.parse(gifInspect.content[0].text);
  assert.equal(gifMeta.animated, true);
  assert.equal(gifMeta.frameCount, 4);
  assert.equal(gifInspect.content[1].mimeType, "image/jpeg");
});
