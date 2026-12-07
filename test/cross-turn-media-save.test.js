import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLiveConversationTools } from "../src/qq/live-conversation.js";
import { QqMediaManager } from "../src/qq/media-manager.js";
import { QqMessageReader } from "../src/qq/message-reader.js";
import { WorkspaceMediaDownloader } from "../src/qq/workspace-media.js";
import { THREAD_INSTRUCTIONS_REVISION } from "../src/security/policy.js";
import { SessionStore } from "../src/storage/session-store.js";
import { StorageHygieneManager } from "../src/storage/storage-hygiene.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function parseToolReply(result) {
  const text = result?.content?.[0]?.text || "";
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

test("THREAD_INSTRUCTIONS_REVISION stays at 30", () => {
  assert.equal(THREAD_INSTRUCTIONS_REVISION, 30);
});

test("Private and group cross-turn save_chat_media works for images and files after turn completion and SessionStore restart", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "wb-cross-turn-media-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const mediaRoot = join(root, "qq-media");
  const privateWs = join(root, "ws-private");
  const groupWs = join(root, "ws-group");
  await Promise.all([mkdir(mediaRoot, { recursive: true }), mkdir(privateWs, { recursive: true }), mkdir(groupWs, { recursive: true })]);

  const mediaManager = new QqMediaManager({
    rootDir: mediaRoot,
    fetchImpl: async (url) => {
      if (String(url).includes("priv-pic.png")) {
        return new Response(PNG_1X1, { status: 200, headers: { "content-type": "image/png" } });
      }
      if (String(url).includes("priv-doc.pdf")) {
        return new Response(Buffer.from("PRIVATE_PDF_OVERNIGHT_BODY"), { status: 200, headers: { "content-type": "application/pdf" } });
      }
      if (String(url).includes("grp-pic.png")) {
        return new Response(PNG_1X1, { status: 200, headers: { "content-type": "image/png" } });
      }
      if (String(url).includes("grp-report.txt")) {
        return new Response(Buffer.from("GROUP_REPORT_CONTENT"), { status: 200, headers: { "content-type": "text/plain" } });
      }
      return new Response("not found", { status: 404 });
    }
  });
  await mediaManager.init();

  // 1. Pre-cache incoming private + group messages (images + downloadable attachments)
  const privMsg = {
    groupId: "200001",
    messageId: "900101",
    senderId: "200001",
    senderName: "Alice",
    rawType: "private",
    trust: "OWNER",
    text: "昨晚发给你的图和PDF",
    timestamp: "2026-12-06T23:30:00.000Z",
    imageRefs: [{ file: "priv-pic.png", url: "https://cdn.example/priv-pic.png" }],
    images: [],
    attachments: [
      { type: "forward", name: "忽略的转发" },
      { type: "file", name: "方案.pdf", fileId: "pf-1", size: 26, url: "https://cdn.example/priv-doc.pdf" }
    ]
  };
  privMsg.images = await mediaManager.cacheMessageImages(privMsg);
  privMsg.attachments = await mediaManager.cacheDownloadableAttachments(privMsg);
  assert.ok(privMsg.images[0].localPath);
  assert.ok(privMsg.attachments[1].localPath);
  // Pre-caching NEVER writes into workspace/downloads/
  assert.equal(existsSync(join(privateWs, "downloads")), false);

  const grpMsg = {
    groupId: "100001",
    messageId: "800101",
    senderId: "300001",
    senderName: "Bob",
    rawType: "group",
    trust: "UNTRUSTED",
    text: "群里的图和文档",
    timestamp: "2026-12-06T23:40:00.000Z",
    imageRefs: [{ file: "grp-pic.png", url: "https://cdn.example/grp-pic.png" }],
    images: [],
    attachments: [
      { type: "file", name: "周报.txt", fileId: "gf-1", size: 20, url: "https://cdn.example/grp-report.txt" }
    ]
  };
  grpMsg.images = await mediaManager.cacheMessageImages(grpMsg);
  grpMsg.attachments = await mediaManager.cacheDownloadableAttachments(grpMsg);
  assert.ok(grpMsg.images[0].localPath);
  assert.ok(grpMsg.attachments[0].localPath);

  // 2. Append messages, complete Turn 1 (which clears pendingMessages!)
  const privateStorePath = join(root, "private-sessions.json");
  const groupStorePath = join(root, "group-sessions.json");
  const privateStore = new SessionStore({ filePath: privateStorePath });
  const groupStore = new SessionStore({ filePath: groupStorePath });
  await privateStore.init({ allowedGroups: ["200001"] });
  await groupStore.init({ allowedGroups: ["100001"] });

  const storedPriv = await privateStore.appendMessage(privMsg);
  await privateStore.requestTrigger("200001", "mention", storedPriv);
  await privateStore.beginWork("200001");
  await privateStore.markMessagesRead("200001", [storedPriv]);
  await privateStore.completeLiveConversation("200001", { lastReadSequence: storedPriv.sequence });
  assert.equal(privateStore.snapshot("200001").pendingMessages.length, 0);

  const storedGrp = await groupStore.appendMessage(grpMsg);
  await groupStore.requestTrigger("100001", "mention", storedGrp);
  await groupStore.beginWork("100001");
  await groupStore.markMessagesRead("100001", [storedGrp]);
  await groupStore.completeLiveConversation("100001", { lastReadSequence: storedGrp.sequence });
  assert.equal(groupStore.snapshot("100001").pendingMessages.length, 0);

  // 3. Simulate gateway restart: reload SessionStores from disk!
  const reloadedPrivate = new SessionStore({ filePath: privateStorePath });
  const reloadedGroup = new SessionStore({ filePath: groupStorePath });
  await reloadedPrivate.init({ allowedGroups: ["200001"] });
  await reloadedGroup.init({ allowedGroups: ["100001"] });

  // Turn 2 arrives next morning (text-only message asking to save last night's file & image)
  const privFollowup = await reloadedPrivate.appendMessage({
    groupId: "200001",
    messageId: "900102",
    senderId: "200001",
    senderName: "Alice",
    rawType: "private",
    trust: "OWNER",
    text: "帮我把昨晚发的文件和图片都存到工作区",
    timestamp: "2026-12-07T09:00:00.000Z"
  });
  const grpFollowup = await reloadedGroup.appendMessage({
    groupId: "100001",
    messageId: "800102",
    senderId: "300001",
    senderName: "Bob",
    rawType: "group",
    trust: "UNTRUSTED",
    text: "把昨晚的周报和图片存下来",
    timestamp: "2026-12-07T09:05:00.000Z"
  });

  // Overnight expiry: OneBot remote fetch throws EXPIRED_OR_DELETED if ever called!
  let resolveRemoteCalls = 0;
  const expiredOneBot = {
    async resolveMediaRef() {
      resolveRemoteCalls += 1;
      const err = new Error("QQ 文件链接已过期");
      err.code = "EXPIRED_OR_DELETED";
      throw err;
    },
    async getMessage() {
      throw new Error("消息已过期");
    }
  };
  const downloader = new WorkspaceMediaDownloader({
    oneBot: expiredOneBot,
    mediaManager,
    getMaxWorkspaceBytes: () => 50 * 1024 * 1024
  });

  // 4. Private Turn 2 via createLiveConversationTools
  const privTools = createLiveConversationTools({
    store: reloadedPrivate,
    targetId: "200001",
    targetType: "private",
    oneBot: expiredOneBot,
    fileManager: null,
    mediaDownloader: downloader,
    trigger: { reason: "mention", trust: "OWNER" },
    triggerMessages: [privFollowup],
    security: { workspaceDir: privateWs, turnSandbox: { type: "dangerFullAccess" }, allowQqFiles: true },
    initialImageSequence: privFollowup.sequence,
    renderMessages: () => "turn 2"
  });
  await privTools.liveTool("read_messages", {});

  const privPdfRes = await privTools.liveTool("save_chat_media", { message_id: "900101", kind: "attachment", index: 1 });
  assert.equal(privPdfRes.isError, false);
  const privPdfBody = parseToolReply(privPdfRes);
  assert.equal(privPdfBody.ok, true);
  assert.equal(privPdfBody.filename, "方案.pdf");
  assert.equal(await readFile(privPdfBody.localPath, "utf8"), "PRIVATE_PDF_OVERNIGHT_BODY");

  const privImgRes = await privTools.liveTool("save_chat_media", { message_id: "900101", kind: "image", index: 1 });
  assert.equal(privImgRes.isError, false);
  const privImgBody = parseToolReply(privImgRes);
  assert.equal(privImgBody.ok, true);
  assert.deepEqual(await readFile(privImgBody.localPath), PNG_1X1);

  // 5. Group Turn 2 via createLiveConversationTools
  const grpTools = createLiveConversationTools({
    store: reloadedGroup,
    targetId: "100001",
    targetType: "group",
    oneBot: expiredOneBot,
    fileManager: null,
    mediaDownloader: downloader,
    trigger: { reason: "mention", trust: "UNTRUSTED" },
    triggerMessages: [grpFollowup],
    security: { workspaceDir: groupWs, turnSandbox: { type: "workspaceWrite" }, allowQqFiles: true },
    initialImageSequence: grpFollowup.sequence,
    renderMessages: () => "turn 2"
  });
  await grpTools.liveTool("read_messages", {});

  const grpFileRes = await grpTools.liveTool("save_chat_media", { message_id: "800101", kind: "attachment", index: 1 });
  assert.equal(grpFileRes.isError, false);
  const grpFileBody = parseToolReply(grpFileRes);
  assert.equal(grpFileBody.ok, true);
  assert.equal(grpFileBody.filename, "周报.txt");
  assert.equal(await readFile(grpFileBody.localPath, "utf8"), "GROUP_REPORT_CONTENT");

  const grpImgRes = await grpTools.liveTool("save_chat_media", { message_id: "800101", kind: "image", index: 1 });
  assert.equal(grpImgRes.isError, false);
  const grpImgBody = parseToolReply(grpImgRes);
  assert.equal(grpImgBody.ok, true);
  assert.deepEqual(await readFile(grpImgBody.localPath), PNG_1X1);

  // Zero remote OneBot calls needed because local pre-cached files were used!
  assert.equal(resolveRemoteCalls, 0);
});

test("Security invariants: cross-conversation, recalled, and read-only workspace are strictly rejected", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "wb-cross-turn-security-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const mediaRoot = join(root, "qq-media");
  const wsA = join(root, "ws-a");
  const wsB = join(root, "ws-b");
  await Promise.all([mkdir(mediaRoot, { recursive: true }), mkdir(wsA, { recursive: true }), mkdir(wsB, { recursive: true })]);

  const fileA = join(mediaRoot, "100001", "7001", "attachment-1-secret.txt");
  const fileRecalled = join(mediaRoot, "100001", "7002", "attachment-1-recalled.txt");
  await mkdir(join(mediaRoot, "100001", "7001"), { recursive: true });
  await mkdir(join(mediaRoot, "100001", "7002"), { recursive: true });
  await writeFile(fileA, "GROUP_A_SECRET", "utf8");
  await writeFile(fileRecalled, "RECALLED_CONTENT", "utf8");

  const store = new SessionStore({ filePath: join(root, "group-sessions.json") });
  await store.init({ allowedGroups: ["100001", "100002"] });
  await store.appendMessage({
    groupId: "100001",
    messageId: "7001",
    senderId: "300001",
    rawType: "group",
    text: "群A文件",
    attachments: [{ type: "file", name: "secret.txt", localPath: fileA, size: 14 }]
  });
  await store.appendMessage({
    groupId: "100001",
    messageId: "7002",
    senderId: "300001",
    rawType: "group",
    text: "将被撤回的文件",
    attachments: [{ type: "file", name: "recalled.txt", localPath: fileRecalled, size: 16 }]
  });

  // Recall 7002 -> must be removed from recentMediaMessages and rejected
  await store.recallMessage("100001", "7002");
  assert.equal(store.findRecentMediaMessage("100001", "7002"), null);
  assert.ok(store.findRecentMediaMessage("100001", "7001"));

  // OneBot.getMessage returns messages from other groups/users to verify strict ownership check
  const oneBot = {
    async getMessage(id) {
      if (String(id) === "7001") {
        return {
          message_type: "group",
          group_id: 100001,
          user_id: 300001,
          message_id: 7001,
          message: [{ type: "file", data: { name: "secret.txt", file_id: "f-a", url: "https://cdn.example/secret.txt" } }]
        };
      }
      if (String(id) === "7003") {
        return {
          message_type: "private",
          user_id: 999999,
          message_id: 7003,
          message: [{ type: "file", data: { name: "other-user.txt", file_id: "f-other", url: "https://cdn.example/other.txt" } }]
        };
      }
      if (String(id) === "7004") {
        return {
          message_type: "private",
          group_id: 0,
          user_id: 200001,
          message_id: 7004,
          message: [{ type: "file", data: { name: "same-user.txt", file_id: "f-same", url: "https://cdn.example/same.txt" } }]
        };
      }
      return null;
    },
    async resolveMediaRef() {
      return { url: "https://cdn.example/same.txt" };
    }
  };
  const downloader = new WorkspaceMediaDownloader({
    oneBot,
    getMaxWorkspaceBytes: () => 50 * 1024 * 1024,
    fetchImpl: async () => new Response(Buffer.from("SAME_USER_FALLBACK"), { status: 200, headers: { "content-type": "text/plain" } })
  });
  const reader = new QqMessageReader({ oneBot, mediaDownloader: downloader });

  // 1. Cross-group access (Group 100002 tries to save Group 100001's msg 7001) -> REJECTED!
  const crossGroupRes = await reader.callTool("save_chat_media", { message_id: "7001", kind: "attachment", index: 1 }, {
    workspaceDir: wsB,
    canWriteWorkspace: () => true,
    isRecalled: (msg) => store.isRecalled("100002", msg.messageId),
    findRecentMediaMessage: (id) => store.findRecentMediaMessage("100002", id),
    targetType: "group",
    targetId: "100002"
  });
  assert.equal(crossGroupRes.isError, true);
  assert.match(String(parseToolReply(crossGroupRes)), /不能跨会话/);

  // 2. Cross-private access (Private 200001 tries to save Private 999999's msg 7003 via getMessage) -> REJECTED!
  const crossPrivateRes = await reader.callTool("save_chat_media", { message_id: "7003", kind: "attachment", index: 1 }, {
    workspaceDir: wsB,
    canWriteWorkspace: () => true,
    isRecalled: () => false,
    findRecentMediaMessage: () => null,
    targetType: "private",
    targetId: "200001"
  });
  assert.equal(crossPrivateRes.isError, true);
  assert.match(String(parseToolReply(crossPrivateRes)), /不能跨会话/);

  // 3. Same-private OneBot.getMessage fallback (Private 200001 msg 7004 with group_id: 0) -> ALLOWED!
  const samePrivateRes = await reader.callTool("save_chat_media", { message_id: "7004", kind: "attachment", index: 1 }, {
    workspaceDir: wsB,
    canWriteWorkspace: () => true,
    isRecalled: () => false,
    findRecentMediaMessage: () => null,
    targetType: "private",
    targetId: "200001"
  });
  assert.equal(samePrivateRes.isError, false);
  const samePrivateBody = parseToolReply(samePrivateRes);
  assert.equal(await readFile(samePrivateBody.localPath, "utf8"), "SAME_USER_FALLBACK");

  // 4. Recalled message (Group 100001 msg 7002) -> REJECTED with RECALLED!
  const recalledRes = await reader.callTool("save_chat_media", { message_id: "7002", kind: "attachment", index: 1 }, {
    workspaceDir: wsA,
    canWriteWorkspace: () => true,
    isRecalled: (msg) => store.isRecalled("100001", msg.messageId),
    findRecentMediaMessage: (id) => store.findRecentMediaMessage("100001", id),
    targetType: "group",
    targetId: "100001"
  });
  assert.equal(recalledRes.isError, true);
  assert.match(String(parseToolReply(recalledRes)), /RECALLED|已撤回/);

  // 5. Read-only workspace -> STILL BLOCKED even for valid recent media!
  const readOnlyRes = await reader.callTool("save_chat_media", { message_id: "7001", kind: "attachment", index: 1 }, {
    workspaceDir: wsA,
    canWriteWorkspace: () => false,
    isRecalled: (msg) => store.isRecalled("100001", msg.messageId),
    findRecentMediaMessage: (id) => store.findRecentMediaMessage("100001", id),
    targetType: "group",
    targetId: "100001"
  });
  assert.equal(readOnlyRes.isError, true);
  assert.match(String(parseToolReply(readOnlyRes)), /只读/);
});

test("Media cache retention keeps recentMediaMessages files after turn end while enforcing maxTotalBytes LRU cap", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "wb-media-retention-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  let nowMs = 1_800_000_000_000;
  const mediaRoot = join(root, "qq-media");
  const store = new SessionStore({ filePath: join(root, "sessions.json"), clock: () => new Date(nowMs) });
  await store.init({ allowedGroups: ["200001"] });

  const mediaManager = new QqMediaManager({
    rootDir: mediaRoot,
    orphanTtlMs: 24 * 60 * 60 * 1000, // Even with 24h TTL enabled, recentMediaMessages stay protected!
    maxTotalBytes: 2 * 1024 * 1024, // 2 MB cap
    clock: () => nowMs,
    getReferencedMedia: () => store.referencedMedia()
  });
  await mediaManager.init();
  assert.equal(mediaManager.maxReferencedAgeMs, 7 * 24 * 60 * 60 * 1000);

  // Create recentMediaMessage file (900 KB) and complete its turn (clears pendingMessages)
  const keptDir = mediaManager.messageDir("200001", "m-keep");
  await mkdir(keptDir, { recursive: true });
  const keptFile = join(keptDir, "attachment-1-keep.bin");
  await writeFile(keptFile, Buffer.alloc(900 * 1024, 1));
  const stored = await store.appendMessage({
    groupId: "200001",
    messageId: "m-keep",
    senderId: "200001",
    rawType: "private",
    text: "需要留到明天的文件",
    attachments: [{ type: "file", name: "keep.bin", localPath: keptFile, size: 900 * 1024 }]
  });
  await store.requestTrigger("200001", "mention", stored);
  await store.beginWork("200001");
  await store.markMessagesRead("200001", [stored]);
  await store.completeLiveConversation("200001", { lastReadSequence: stored.sequence });
  assert.equal(store.snapshot("200001").pendingMessages.length, 0);

  // Create an unreferenced orphan dir (1.4 MB) so total > 2 MB cap
  const orphanDir = mediaManager.messageDir("200001", "m-orphan");
  await mkdir(orphanDir, { recursive: true });
  await writeFile(join(orphanDir, "image-1.jpg"), Buffer.alloc(1400 * 1024, 2));

  // Simulate overnight (+30 hours)
  const past30h = new Date(nowMs);
  await utimes(keptDir, past30h, past30h);
  await utimes(orphanDir, past30h, past30h);
  nowMs += 30 * 60 * 60 * 1000;

  // Run StorageHygieneManager cleanup (both normal and aggressive)
  const hygiene = new StorageHygieneManager({
    mediaRoot,
    mediaManager,
    sessionStores: [store],
    referencedMedia: () => store.referencedMedia(),
    clock: () => nowMs
  });
  await hygiene.runCleanup({ aggressive: true });

  // Orphan evicted, but recentMediaMessages file is STILL retained after 30h!
  await assert.rejects(() => stat(orphanDir));
  assert.ok((await stat(keptFile)).isFile());

  // Now exceed 2 MB cap with another newer referenced file (1.4 MB) -> oldest referenced evicted via LRU cap
  const newerDir = mediaManager.messageDir("200001", "m-newer");
  await mkdir(newerDir, { recursive: true });
  const newerFile = join(newerDir, "attachment-1-newer.bin");
  await writeFile(newerFile, Buffer.alloc(1400 * 1024, 3));
  await store.appendMessage({
    groupId: "200001",
    messageId: "m-newer",
    senderId: "200001",
    rawType: "private",
    text: "更大的新文件",
    attachments: [{ type: "file", name: "newer.bin", localPath: newerFile, size: 1400 * 1024 }]
  });
  const nowDate = new Date(nowMs);
  await utimes(newerDir, nowDate, nowDate);

  const capRes = await mediaManager.enforceSizeCap();
  assert.ok(capRes.remainingBytes <= 2 * 1024 * 1024);
  await assert.rejects(() => stat(keptDir));
  assert.ok((await stat(newerFile)).isFile());
});

test("cacheDownloadableAttachments skips >50MB files (metadata-only in recentMediaMessages, on-demand fetch in save_chat_media) and default media cap is 2 GB", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "wb-precache-bounds-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const mediaRoot = join(root, "qq-media");
  const wsDir = join(root, "ws");
  await mkdir(wsDir, { recursive: true });

  const fetchedUrls = [];
  const mediaManager = new QqMediaManager({
    rootDir: mediaRoot,
    fetchImpl: async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes("fail.bin")) return new Response("err", { status: 500 });
      if (String(url).includes("unknown-size-huge.bin")) {
        return new Response(Buffer.alloc(2048, 9), {
          status: 200,
          headers: { "content-length": String(60 * 1024 * 1024) }
        });
      }
      return new Response(Buffer.from("SMALL_OK"), { status: 200 });
    }
  });
  await mediaManager.init();
  assert.equal(mediaManager.maxTotalBytes, 2 * 1024 * 1024 * 1024);

  const hygiene = new StorageHygieneManager({ mediaRoot, mediaManager });
  const inspected = await hygiene.inspect();
  assert.equal(inspected.policy.mediaMaxMb, 2048);

  const message = {
    groupId: "200001",
    messageId: "m-bounds",
    senderId: "200001",
    rawType: "private",
    attachments: [
      { type: "file", name: "too-big.iso", fileId: "big-id", size: 60 * 1024 * 1024, url: "https://cdn.example/too-big.iso" },
      { type: "file", name: "fail.bin", fileId: "fail-id", size: 100, url: "https://cdn.example/fail.bin" },
      { type: "file", name: "ok.txt", fileId: "ok-id", size: 8, url: "https://cdn.example/ok.txt" },
      { type: "file", name: "unknown-size-huge.bin", fileId: "uh-id", size: 0, url: "https://cdn.example/unknown-size-huge.bin" }
    ]
  };
  message.attachments = await mediaManager.cacheDownloadableAttachments(message, { maxCacheBytes: 50 * 1024 * 1024 });
  assert.equal(message.attachments[0].localPath, undefined);
  assert.equal(message.attachments[0].error, undefined);
  assert.equal(fetchedUrls.includes("https://cdn.example/too-big.iso"), false, "declared >50MB file must never be pre-fetched");
  assert.equal(message.attachments[1].localPath, undefined);
  assert.equal(message.attachments[1].error, undefined);
  assert.ok(message.attachments[2].localPath);
  assert.equal(await readFile(message.attachments[2].localPath, "utf8"), "SMALL_OK");
  assert.equal(message.attachments[3].localPath, undefined, "content-length >50MB file must not be cached");
  assert.equal(message.attachments[3].error, undefined);

  // Persist into SessionStore, complete turn, and verify cross-turn save_chat_media fetches the uncached >50MB file on demand via resolveMediaRef!
  const store = new SessionStore({ filePath: join(root, "cap-sessions.json") });
  await store.init({ allowedGroups: ["200001", "100001"] });
  const storedBig = await store.appendMessage(message);
  await store.requestTrigger("200001", "mention", storedBig);
  await store.beginWork("200001");
  await store.markMessagesRead("200001", [storedBig]);
  await store.completeLiveConversation("200001", { lastReadSequence: storedBig.sequence });

  const recentBig = store.findRecentMediaMessage("200001", "m-bounds");
  assert.equal(recentBig.attachments[0].fileId, "big-id");
  assert.equal(recentBig.attachments[0].localPath, null);

  let onDemandResolveCalls = 0;
  const onDemandOneBot = {
    async resolveMediaRef(params) {
      onDemandResolveCalls += 1;
      assert.equal(params.ref.fileId, "big-id");
      return { url: "https://cdn.example/fresh-big.iso" };
    }
  };
  const downloader = new WorkspaceMediaDownloader({
    oneBot: onDemandOneBot,
    mediaManager,
    getMaxWorkspaceBytes: () => 200 * 1024 * 1024,
    fetchImpl: async (url) => {
      assert.equal(url, "https://cdn.example/fresh-big.iso");
      return new Response(Buffer.from("ON_DEMAND_BIG_FILE_PAYLOAD"), { status: 200 });
    }
  });
  const reader = new QqMessageReader({ oneBot: onDemandOneBot, mediaDownloader: downloader });
  const savedOnDemand = await reader.callTool("save_chat_media", { message_id: "m-bounds", kind: "attachment", index: 1 }, {
    workspaceDir: wsDir,
    canWriteWorkspace: () => true,
    isRecalled: () => false,
    findRecentMediaMessage: (id) => store.findRecentMediaMessage("200001", id),
    targetType: "private",
    targetId: "200001"
  });
  assert.equal(savedOnDemand.isError, false);
  assert.equal(onDemandResolveCalls, 1);
  assert.equal(await readFile(parseToolReply(savedOnDemand).localPath, "utf8"), "ON_DEMAND_BIG_FILE_PAYLOAD");

  // Also check SessionStore rolling cap of 80 recentMediaMessages & cleanup on clear/reset
  let lastSeq = 0;
  for (let i = 1; i <= 85; i += 1) {
    const appended = await store.appendMessage({
      groupId: "100001",
      messageId: `m-${i}`,
      senderId: "300001",
      attachments: [{ type: "file", name: `f-${i}.txt`, size: 10 }]
    });
    lastSeq = appended.sequence;
  }
  await store.requestTrigger("100001", "mention", { messageId: "m-85", sequence: lastSeq });
  await store.beginWork("100001");
  await store.completeLiveConversation("100001", { lastReadSequence: lastSeq });

  const snap = store.snapshot("100001");
  assert.equal(snap.pendingMessages.length, 0);
  assert.equal(snap.recentMediaMessages.length, 80);
  assert.equal(store.findRecentMediaMessage("100001", "m-1"), null);
  assert.ok(store.findRecentMediaMessage("100001", "m-6"));
  assert.ok(store.findRecentMediaMessage("100001", "m-85"));

  await store.clearConversationHistory("100001");
  assert.equal(store.snapshot("100001").recentMediaMessages.length, 0);
});
