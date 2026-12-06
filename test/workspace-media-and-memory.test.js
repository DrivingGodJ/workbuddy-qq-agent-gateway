import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GroupMemberDirectory, GROUP_MEMBER_DIRECTORY_FILE } from "../src/qq/group-member-directory.js";
import { OneBotClient } from "../src/qq/onebot-client.js";
import {
  WORKSPACE_DOWNLOADS_DIR,
  WORKSPACE_MEMORY_FILE,
  ensureWorkspaceMemoryFile
} from "../src/qq/workspace-bootstrap.js";
import { WorkspaceMediaDownloader } from "../src/qq/workspace-media.js";
import { QqMediaManager } from "../src/qq/media-manager.js";
import { privatePermissionNotice } from "../src/security/policy.js";
import { notificationFingerprint } from "../src/security/subscription-input.js";
import { SessionStore } from "../src/storage/session-store.js";
import { TargetAllowlistSettings } from "../src/storage/target-allowlist-settings.js";
import {
  DEFAULT_WORKSPACE_MAX_BYTES,
  MAX_WORKSPACE_MAX_BYTES,
  MIN_WORKSPACE_MAX_BYTES,
  WorkspaceQuotaSettings,
  normalizeWorkspaceMaxBytes,
  validateWorkspaceMaxMb
} from "../src/storage/workspace-quota.js";

test("WorkspaceQuotaSettings validates bounds, honors env override, and merges disk settings without clobbering allowlist", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "workspace-quota-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.equal(normalizeWorkspaceMaxBytes(0), DEFAULT_WORKSPACE_MAX_BYTES);
  assert.equal(normalizeWorkspaceMaxBytes(1024), MIN_WORKSPACE_MAX_BYTES);
  assert.equal(normalizeWorkspaceMaxBytes(MAX_WORKSPACE_MAX_BYTES * 2), MAX_WORKSPACE_MAX_BYTES);

  assert.throws(() => validateWorkspaceMaxMb(511), /512–51200 MB/);
  assert.throws(() => validateWorkspaceMaxMb(51201), /512–51200 MB/);
  assert.throws(() => validateWorkspaceMaxMb(1024.5), /512–51200 MB/);
  assert.equal(validateWorkspaceMaxMb("1024"), 1024);

  const settingsPath = join(dir, "settings.json");
  await writeFile(settingsPath, JSON.stringify({ qq: { allowedGroups: ["100001"] } }, null, 2), "utf8");

  const allowlist = new TargetAllowlistSettings({
    filePath: settingsPath,
    settings: { qq: { allowedGroups: ["100001"] } }
  });
  const quota = new WorkspaceQuotaSettings({
    filePath: settingsPath,
    settings: { qq: { allowedGroups: ["100001"] } },
    envMaxBytes: 4096 * 1024 * 1024
  });

  assert.equal(quota.getMaxMb(), 4096);

  // Concurrent external edit to settings.json via TargetAllowlistSettings
  await allowlist.add("group", "200002");

  const updated = await quota.setMaxMb(1024);
  assert.deepEqual(updated, { maxMb: 1024, maxBytes: 1024 * 1024 * 1024 });
  assert.equal(quota.envMaxBytes, null);
  assert.equal(quota.getMaxMb(), 1024);

  const saved = JSON.parse(await readFile(settingsPath, "utf8"));
  assert.deepEqual(saved.qq.allowedGroups, ["100001", "200002"]);
  assert.equal(saved.qq.workspace.maxBytesPerWorkspace, 1024 * 1024 * 1024);
});

test("ensureWorkspaceMemoryFile creates Chinese MEMORY.md with wx and never overwrites existing edits", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "workspace-memory-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.equal(await ensureWorkspaceMemoryFile(null), null);

  const wsDir = join(dir, "group-100001");
  const memoryPath = await ensureWorkspaceMemoryFile(wsDir);
  assert.equal(memoryPath, join(wsDir, WORKSPACE_MEMORY_FILE));

  const template = await readFile(memoryPath, "utf8");
  assert.match(template, /密码|Token|API Key/);
  assert.match(template, /OWNER/);

  const customContent = "# 自定义记忆\n- 群主喜欢简洁回复\n";
  await writeFile(memoryPath, customContent, "utf8");
  await ensureWorkspaceMemoryFile(wsDir);
  assert.equal(await readFile(memoryPath, "utf8"), customContent);
});

test("GroupMemberDirectory v2 upgrades v1, preserves AI notes from disk, recovers corrupt JSON, and supports private workspaces", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "member-dir-v2-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const groupRoot = join(dir, "groups");
  const privateRoot = join(dir, "privates");
  let tick = 1_800_000_000_000;
  const directory = new GroupMemberDirectory({
    rootDir: groupRoot,
    privateRootDir: privateRoot,
    clock: () => new Date(tick++)
  });

  // Seed v1 file on disk
  const group1Dir = join(groupRoot, "100001");
  await mkdir(group1Dir, { recursive: true });
  await writeFile(join(group1Dir, GROUP_MEMBER_DIRECTORY_FILE), JSON.stringify({
    version: 1,
    groupId: "100001",
    members: {
      "100000003": {
        qqId: "100000003",
        displayName: "老张",
        nickname: "老张",
        groupCard: null,
        knownNames: ["老张"],
        updatedAt: "2026-12-01T00:00:00.000Z"
      }
    }
  }, null, 2), "utf8");

  // Warm cache via load, then simulate AI editing note directly on disk
  await directory.load("100001");
  assert.deepEqual(directory.knownMemberIds("100001"), ["100000003"]);

  const diskData = JSON.parse(await readFile(join(group1Dir, GROUP_MEMBER_DIRECTORY_FILE), "utf8"));
  const longNote = "A".repeat(1200);
  diskData.version = 2;
  diskData.members["100000003"].note = longNote;
  await writeFile(join(group1Dir, GROUP_MEMBER_DIRECTORY_FILE), JSON.stringify(diskData, null, 2), "utf8");

  // record() for same or another member must read latest disk JSON and preserve AI's note (capped at 1000 chars)
  await directory.record({
    groupId: "100001",
    senderId: "100000003",
    senderName: "张哥",
    source: "qq",
    timestamp: "2026-12-03T10:00:00.000Z"
  }, { nickname: "张哥" });
  const afterRecord = JSON.parse(await readFile(join(group1Dir, GROUP_MEMBER_DIRECTORY_FILE), "utf8"));
  assert.equal(afterRecord.version, 2);
  assert.equal(afterRecord.members["100000003"].note.length, 1000);
  assert.equal(afterRecord.members["100000003"].displayName, "张哥");

  // Corrupt JSON recovery
  await writeFile(join(group1Dir, GROUP_MEMBER_DIRECTORY_FILE), "{ broken json !!!", "utf8");
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    const recovered = await directory.record({
      groupId: "100001",
      senderId: "100000004",
      senderName: "新群友",
      source: "qq",
      timestamp: "2026-12-03T10:05:00.000Z"
    });
    assert.equal(recovered, true);
  } finally {
    console.warn = origWarn;
  }
  const files = await readdir(group1Dir);
  assert.ok(files.some((name) => /^qq-members\.json\.corrupt-\d+\.bak$/.test(name)));
  assert.ok(warnings.some((w) => w.includes("Corrupt qq-members.json")));

  // Private workspace support
  assert.equal(await directory.initPrivate("200001", { displayName: "Alice" }), true);
  assert.equal(await directory.initPrivate("200001", { displayName: "Alice" }), false);
  await directory.recordPrivate({
    groupId: "200001",
    senderId: "200001",
    senderName: "Alice Updated",
    source: "qq",
    timestamp: "2026-12-03T10:10:00.000Z"
  }, { sender: { nickname: "Alice Updated" } });
  const privJson = JSON.parse(await readFile(join(privateRoot, "200001", GROUP_MEMBER_DIRECTORY_FILE), "utf8"));
  assert.equal(privJson.version, 2);
  assert.equal(privJson.members["200001"].displayName, "Alice Updated");

  // Shared context explicit workspaceDir
  await directory.recordPrivate({
    groupId: "200001",
    senderId: "200001",
    senderName: "Shared Private User",
    source: "qq",
    timestamp: "2026-12-03T10:15:00.000Z"
  }, { workspaceDir: group1Dir });
  const sharedJson = JSON.parse(await readFile(join(group1Dir, GROUP_MEMBER_DIRECTORY_FILE), "utf8"));
  assert.equal(sharedJson.groupId, "100001");
  assert.equal(sharedJson.members["200001"].displayName, "Shared Private User");

  await directory.resetPrivate("200001");
  const resetPriv = JSON.parse(await readFile(join(privateRoot, "200001", GROUP_MEMBER_DIRECTORY_FILE), "utf8"));
  assert.deepEqual(resetPriv.members, {});
  await directory.forgetPrivate("200001");
});

test("OneBotClient resolves fresh group/private/message media refs and classifies expired errors", async () => {
  const calls = [];
  const oneBot = new OneBotClient({
    baseUrl: "http://127.0.0.1:3000",
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname;
      const body = JSON.parse(init.body);
      calls.push({ path, body });
      if (path === "/get_group_file_url") {
        if (body.file_id === "expired-id") {
          return new Response(JSON.stringify({ status: "failed", wording: "文件不存在或已过期" }), { status: 404 });
        }
        if (body.file_id === "fallback-to-msg") {
          return new Response(JSON.stringify({ status: "failed", wording: "temporary error" }), { status: 500 });
        }
        return new Response(JSON.stringify({ status: "ok", data: { url: "https://fresh.example/group.pdf" } }), { status: 200 });
      }
      if (path === "/get_file") {
        return new Response(JSON.stringify({ status: "ok", data: { url: "https://fresh.example/private.zip" } }), { status: 200 });
      }
      if (path === "/get_msg") {
        if (body.message_id === 999) {
          return new Response(JSON.stringify({ status: "failed", wording: "消息不存在" }), { status: 404 });
        }
        return new Response(JSON.stringify({
          status: "ok",
          data: {
            message: [{ type: "file", data: { file_id: "fallback-to-msg", url: "https://msg.example/fresh.docx" } }]
          }
        }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }
  });

  // forceRefresh ignores stale ref.url
  const refreshed = await oneBot.resolveGroupFileRef("100001", { fileId: "f1", busid: 102, url: "https://stale.example/old.pdf" }, { forceRefresh: true });
  assert.equal(refreshed.url, "https://fresh.example/group.pdf");

  const priv = await oneBot.resolvePrivateFileRef("200001", { fileId: "pf1" });
  assert.equal(priv.url, "https://fresh.example/private.zip");

  const viaMsg = await oneBot.resolveMediaRef({
    targetType: "group",
    groupId: "100001",
    messageId: "123",
    ref: { type: "file", fileId: "fallback-to-msg", url: "https://stale.example/old.docx" },
    forceRefresh: true
  });
  assert.equal(viaMsg.url, "https://msg.example/fresh.docx");

  await assert.rejects(
    () => oneBot.resolveMediaRef({
      targetType: "group",
      groupId: "100001",
      messageId: "999",
      ref: { type: "file", fileId: "expired-id" },
      forceRefresh: true
    }),
    (err) => err.code === "EXPIRED_OR_DELETED"
  );
  assert.ok(calls.some((c) => c.path === "/get_group_file_url"));
  assert.ok(calls.some((c) => c.path === "/get_file"));
  assert.ok(calls.some((c) => c.path === "/get_msg"));
});

test("WorkspaceMediaDownloader handles group forceRefresh, image copy & fallback, collisions, containment, quota, and errors", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "workspace-media-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const wsDir = join(dir, "workspace");
  await mkdir(wsDir, { recursive: true });
  await writeFile(join(wsDir, WORKSPACE_MEMORY_FILE), "keep memory untouched", "utf8");
  await writeFile(join(wsDir, GROUP_MEMBER_DIRECTORY_FILE), "{\"version\":2}", "utf8");

  const tempImgDir = join(dir, "qq-media");
  await mkdir(tempImgDir, { recursive: true });
  const localImg = join(tempImgDir, "image-1.png");
  await writeFile(localImg, Buffer.from("PNG_DATA_12345"), "utf8");

  let maxBytes = 200;
  let resolveCalls = [];
  const oneBot = {
    async resolveMediaRef(args) {
      resolveCalls.push(args);
      if (args.ref.fileId === "missing-404") return { url: "https://cdn.example/missing-404" };
      if (args.ref.fileId === "forbidden-403") return { url: "https://cdn.example/forbidden-403" };
      if (args.ref.fileId === "stream-overflow") return { url: "https://cdn.example/stream-overflow" };
      if (args.kind === "image") return { url: "https://cdn.example/fallback-img.jpg" };
      return { url: "https://cdn.example/report.pdf" };
    }
  };

  const fetchImpl = async (url) => {
    if (url.endsWith("/missing-404")) return new Response("not found", { status: 404 });
    if (url.endsWith("/forbidden-403")) return new Response("forbidden", { status: 403 });
    if (url.endsWith("/stream-overflow")) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(120).fill(65));
          controller.enqueue(new Uint8Array(120).fill(66));
          controller.close();
        }
      });
      return new Response(stream, { status: 200, headers: { "content-type": "application/octet-stream" } });
    }
    if (url.endsWith("/fallback-img.jpg")) {
      return new Response(Buffer.from("JPG_FALLBACK"), { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    return new Response(Buffer.from("PDF_BODY_24_BYTES_123456"), { status: 200, headers: { "content-type": "application/pdf" } });
  };

  const downloader = new WorkspaceMediaDownloader({
    oneBot,
    getMaxWorkspaceBytes: () => maxBytes,
    maxFileBytes: 500,
    fetchImpl
  });

  // 1. Attachment forceRefresh + path containment + preserving real extension
  const msg = {
    groupId: "100001",
    messageId: "m1",
    images: [{ localPath: localImg, mimeType: "image/png", size: 14 }],
    attachments: [
      { type: "forward", name: "聊天记录" },
      { type: "file", name: "季度报告.pdf", fileId: "f-report", size: 24, url: "https://stale.example/old.pdf" },
      { type: "file", name: "expired.zip", fileId: "missing-404", size: 10 },
      { type: "file", name: "blocked.zip", fileId: "forbidden-403", size: 10 },
      { type: "file", name: "big-meta.bin", fileId: "f-big", size: 1000 },
      { type: "file", name: "stream.bin", fileId: "stream-overflow", size: 0 }
    ]
  };

  const att1 = await downloader.saveMedia({
    workspaceDir: wsDir,
    message: msg,
    kind: "attachment",
    index: 1,
    filename: "../../MEMORY.md"
  });
  assert.equal(att1.ok, true);
  assert.equal(att1.relativePath, `${WORKSPACE_DOWNLOADS_DIR}/_.._MEMORY.md`);
  assert.equal(resolveCalls[0].forceRefresh, true);
  assert.equal(await readFile(join(wsDir, WORKSPACE_MEMORY_FILE), "utf8"), "keep memory untouched");

  // Preserve real extension + collision suffixing
  const att2 = await downloader.saveMedia({ workspaceDir: wsDir, message: msg, kind: "attachment", index: 1, filename: "重命名" });
  const att3 = await downloader.saveMedia({ workspaceDir: wsDir, message: msg, kind: "attachment", index: 1, filename: "重命名" });
  assert.equal(att2.filename, "重命名.pdf");
  assert.equal(att3.filename, "重命名-2.pdf");

  // 2. Image copy from localPath (zero network call)
  const callsBeforeImg = resolveCalls.length;
  const img1 = await downloader.saveMedia({ workspaceDir: wsDir, message: msg, kind: "image", index: 1 });
  assert.equal(resolveCalls.length, callsBeforeImg);
  assert.equal(img1.kind, "image");
  assert.equal(await readFile(img1.localPath, "utf8"), "PNG_DATA_12345");

  // 3. Image fallback via resolveMediaRef when localPath is absent
  const imgFallback = await downloader.saveMedia({
    workspaceDir: wsDir,
    message: { groupId: "100001", messageId: "m2", images: [{ localPath: null, file: "abc.jpg" }] },
    kind: "image",
    index: 1
  });
  assert.equal(await readFile(imgFallback.localPath, "utf8"), "JPG_FALLBACK");

  // 4. RECALLED
  await assert.rejects(
    () => downloader.saveMedia({ workspaceDir: wsDir, message: msg, kind: "attachment", index: 1, isRecalled: () => true }),
    (err) => err.code === "RECALLED"
  );

  // 5. EXPIRED_OR_DELETED (404 / 403)
  await assert.rejects(
    () => downloader.saveMedia({ workspaceDir: wsDir, message: msg, kind: "attachment", index: 2 }),
    (err) => err.code === "EXPIRED_OR_DELETED"
  );
  await assert.rejects(
    () => downloader.saveMedia({ workspaceDir: wsDir, message: msg, kind: "attachment", index: 3 }),
    (err) => err.code === "EXPIRED_OR_DELETED"
  );

  // 6. WORKSPACE_QUOTA_EXCEEDED pre-check and FILE_TOO_LARGE
  await assert.rejects(
    () => downloader.saveMedia({ workspaceDir: wsDir, message: msg, kind: "attachment", index: 4 }),
    (err) => err.code === "FILE_TOO_LARGE"
  );

  maxBytes = att1.workspaceUsedBytes + 100;
  // Metadata size triggers quota exceeded
  await assert.rejects(
    () => downloader.saveMedia({
      workspaceDir: wsDir,
      message: { groupId: "100001", messageId: "m3", attachments: [{ type: "file", name: "huge.bin", fileId: "x", size: 150 }] },
      kind: "attachment",
      index: 1
    }),
    (err) => err.code === "WORKSPACE_QUOTA_EXCEEDED"
  );

  // Streaming abort triggers quota exceeded and leaves zero .partial files
  await assert.rejects(
    () => downloader.saveMedia({ workspaceDir: wsDir, message: msg, kind: "attachment", index: 5 }),
    (err) => err.code === "WORKSPACE_QUOTA_EXCEEDED"
  );
  const downloadEntries = await readdir(join(wsDir, WORKSPACE_DOWNLOADS_DIR));
  assert.equal(downloadEntries.some((name) => name.endsWith(".partial")), false);
  assert.equal(existsSync(join(wsDir, WORKSPACE_MEMORY_FILE)), true);
});

test("SessionStore compactMessage preserves attachment busid/url/file and notificationFingerprint works without attachment.localPath", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "session-compact-fp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const storePath = join(dir, "group-sessions.json");
  const store = new SessionStore({ filePath: storePath });
  await store.init({ allowedGroups: ["100001"] });

  const subMsg = {
    messageId: "m-sub-1",
    sequence: 10,
    senderId: "100000001",
    senderName: "管理员",
    senderRole: "admin",
    trust: "UNTRUSTED",
    timestamp: "2026-12-03T10:00:00.000Z",
    text: "请查收本季度项目文件与说明文档，勿漏看",
    images: [{ localPath: "/tmp/img1.jpg", mimeType: "image/jpeg", size: 100, url: "https://img.example/1.jpg", file: "img1.jpg" }],
    attachments: [{
      type: "file",
      name: "plan.pdf",
      fileId: "fid-123",
      busid: 102,
      url: "https://file.example/plan.pdf",
      file: "plan.pdf",
      localPath: null,
      size: 2048
    }]
  };

  store.state.groups["100001"].subscriptionConsumptions = [{
    subscriptionId: "sub-1",
    targetType: "group",
    targetId: "100001",
    sourceGroupId: "900001",
    cutoffSequence: 10,
    messages: [subMsg]
  }];
  await store.save();

  const reloaded = new SessionStore({ filePath: storePath });
  await reloaded.init({ allowedGroups: ["100001"] });
  const compacted = reloaded.state.groups["100001"].subscriptionConsumptions[0].messages[0];
  assert.equal(compacted.attachments[0].busid, 102);
  assert.equal(compacted.attachments[0].url, "https://file.example/plan.pdf");
  assert.equal(compacted.attachments[0].file, "plan.pdf");
  assert.equal(compacted.images[0].url, "https://img.example/1.jpg");
  assert.equal(compacted.images[0].file, "img1.jpg");

  // notificationFingerprint works when attachment has no localPath
  const fp = notificationFingerprint({
    senderId: "100000001",
    senderRole: "admin",
    timestamp: "2026-12-03T10:00:00.000Z",
    text: "请查收本季度项目文件与说明文档，勿漏看",
    images: [],
    attachments: [{ type: "file", name: "plan.pdf", fileId: "fid-123", localPath: null, size: 2048 }]
  }, "900001");
  assert.match(fp, /^[a-f0-9]{64}$/);

  const fpErr = notificationFingerprint({
    senderId: "100000001",
    senderRole: "admin",
    timestamp: "2026-12-03T10:00:00.000Z",
    text: "请查收本季度项目文件与说明文档，勿漏看",
    images: [],
    attachments: [{ type: "file", name: "plan.pdf", fileId: "fid-123", localPath: null, size: 2048, error: "expired" }]
  }, "900001");
  assert.equal(fpErr, null);
});

test("OneBotClient.resolveMediaRef and WorkspaceMediaDownloader recover from container-only paths, stale URLs, and quoted disk cache", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "media-fallback-recover-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const cacheRoot = join(dir, "qq-media");
  const wsDir = join(dir, "workspace");
  await mkdir(wsDir, { recursive: true });
  const mediaManager = new QqMediaManager({ rootDir: cacheRoot });
  await mediaManager.init();

  // 1. Seed a cached image for older quoted message 888 in group 100001
  const oldMsgDir = mediaManager.messageDir("100001", "888");
  await mkdir(oldMsgDir, { recursive: true });
  await writeFile(join(oldMsgDir, "image-1.png"), Buffer.from("CACHED_OLD_IMAGE"), "utf8");

  // 2. Test OneBotClient.resolveMediaRef for kind="image" with container-only /app/... path falling back to get_msg URL with &amp;
  const oneBot = new OneBotClient({
    baseUrl: "http://onebot.local",
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname;
      const body = JSON.parse(init?.body || "{}");
      if (path === "/get_image") {
        return new Response(JSON.stringify({ status: "ok", data: { file: "/app/.config/QQ/temp/missing.png" } }), { status: 200 });
      }
      if (path === "/get_msg" && Number(body.message_id) === 900) {
        return new Response(JSON.stringify({
          status: "ok",
          data: {
            message: [{ type: "image", data: { file: "pic.png", url: "https://cdn.example/fresh.png?a=1&amp;b=2" } }]
          }
        }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }
  });

  const resolvedImg = await oneBot.resolveMediaRef({
    targetType: "group",
    groupId: "100001",
    messageId: "900",
    kind: "image",
    ref: { file: "pic.png", url: "https://cdn.example/stale.png" },
    forceRefresh: true
  });
  assert.equal(resolvedImg.url, "https://cdn.example/fresh.png?a=1&b=2");

  // 3. Downloader saves older quoted image directly from mediaManager cache when localPath is absent on message
  const resolveForceFlags = [];
  const downloader = new WorkspaceMediaDownloader({
    oneBot: {
      async resolveMediaRef(args) {
        assert.equal(args.messageId, "900");
        resolveForceFlags.push(Boolean(args.forceRefresh));
        return args.forceRefresh
          ? { url: "https://cdn.example/fresh.png?a=1&b=2" }
          : { url: "https://cdn.example/stale.png" };
      }
    },
    mediaManager,
    fetchImpl: async (url) => {
      if (url.includes("/stale.png")) return new Response("expired", { status: 403 });
      if (url === "https://cdn.example/fresh.png?a=1&b=2") return new Response(Buffer.from("FRESH_DOWNLOAD"), { status: 200, headers: { "content-type": "image/png" } });
      return new Response("not found", { status: 404 });
    }
  });

  const fromCache = await downloader.saveMedia({
    workspaceDir: wsDir,
    message: {
      groupId: "100001",
      messageId: "901",
      images: [{ localPath: null, sourceGroupId: "100001", sourceMessageId: "888", sourceIndex: 1, context: "quoted" }]
    },
    kind: "image",
    index: 1
  });
  assert.equal(resolveForceFlags.length, 0);
  assert.equal(await readFile(fromCache.localPath, "utf8"), "CACHED_OLD_IMAGE");

  // 4. Stale URL HTTP 403 triggers forceRefresh=true retry against sourceMessageId="900"
  const recovered = await downloader.saveMedia({
    workspaceDir: wsDir,
    message: {
      groupId: "100001",
      messageId: "902",
      images: [{ localPath: null, url: "https://cdn.example/stale.png", sourceMessageId: "900", context: "quoted" }]
    },
    kind: "image",
    index: 1
  });
  assert.deepEqual(resolveForceFlags, [false, true]);
  assert.equal(await readFile(recovered.localPath, "utf8"), "FRESH_DOWNLOAD");

  // 5. privatePermissionNotice distinguishes workspaceWrite vs dangerFullAccess vs readOnly
  assert.match(privatePermissionNotice({ turnSandbox: { type: "workspaceWrite" }, cwd: wsDir, mode: "WORKSPACE_WRITE" }), /运行脚本或代码/);
  assert.match(privatePermissionNotice({ turnSandbox: { type: "dangerFullAccess" } }), /完整 Agent/);
  assert.match(privatePermissionNotice({ turnSandbox: { type: "readOnly" } }), /只读/);
});
