import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QqStickerStore } from "../src/qq/sticker-store.js";
import { StickerOptimizer } from "../src/qq/sticker-optimizer.js";
import { StickerFavoriteSyncCoordinator } from "../src/qq/sticker-favorite-sync.js";
import { OneBotClient } from "../src/qq/onebot-client.js";
import { QqFileManager } from "../src/qq/file-manager.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex"
);
const TINY_GIF = Buffer.from(
  "47494638396101000100800000ffffff00000021f90401000000002c00000000010001000002024401003b",
  "hex"
);

function md5Hex(buf) {
  return createHash("md5").update(buf).digest("hex");
}

async function createDeferredFixture(t, storeOverrides = {}, coordinatorOverrides = {}) {
  const root = await mkdtemp(join(tmpdir(), "qq-sticker-sync-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  let nowMs = Date.parse("2026-12-07T08:00:00.000Z");
  const clock = () => new Date(nowMs);
  const advanceMs = (delta) => { nowMs += delta; };

  const faces = [];
  const added = [];
  const deleted = [];
  const modified = [];
  let online = true;
  let addError = null;
  let deleteErrorsForIds = new Set();

  const oneBot = {
    async loginStatus() {
      return { ok: online, login: online ? { user_id: 100000002 } : null };
    },
    async fetchCustomFaceDetails() {
      return structuredClone(faces);
    },
    async deleteCustomFace(emojiId) {
      if (deleteErrorsForIds.has(emojiId)) {
        throw new Error(`delete failed for ${emojiId}`);
      }
      deleted.push(emojiId);
      const index = faces.findIndex((item) => item.emoji_id === emojiId);
      if (index >= 0) faces.splice(index, 1);
      return { ok: true };
    },
    async modifyCustomFace(emojiId, desc) {
      modified.push({ emojiId, desc });
      return { ok: true };
    }
  };

  const fileManager = {
    async addCustomFace(target) {
      if (addError) throw addError;
      const path = target?.filePath || target?.localPath || target?.sourcePath;
      const bytes = await readFile(path);
      const md5 = md5Hex(bytes);
      const emojiId = `fav-${added.length + 1}-${md5.slice(0, 8)}`;
      added.push({ path, md5, emojiId });
      faces.push({ emoji_id: emojiId, md5 });
      return { emojiId };
    }
  };

  let coordinator = null;
  const store = new QqStickerStore({
    filePath: join(root, "stickers.json"),
    libraryDir: join(root, "library"),
    oneBot,
    fileManager,
    clock,
    deferFavoriteSync: true,
    trashOnDelete: true,
    onSyncNeeded: (reason) => coordinator?.notify(reason),
    ...storeOverrides
  });
  await store.init();

  coordinator = new StickerFavoriteSyncCoordinator({
    store,
    oneBot,
    fileManager,
    clock,
    readyDebounceMs: 0,
    ...coordinatorOverrides
  });
  t.after(() => coordinator.stop());

  let seq = 0;
  const admitSticker = async (bytes = TINY_PNG, { ext = ".png", usage = "适合表示无语", marketEmojiId = null } = {}) => {
    seq += 1;
    const incomingPath = join(root, `incoming-${seq}${ext}`);
    await writeFile(incomingPath, bytes);
    const mimeType = ext === ".gif" ? "image/gif" : ext === ".jpg" ? "image/jpeg" : "image/png";
    const [candidate] = await store.collectFromMessage({
      groupId: "20001",
      senderId: "10001",
      messageId: `msg-${seq}`,
      images: [{
        isSticker: true,
        mimeType,
        localPath: incomingPath,
        ...(marketEmojiId ? { emojiId: marketEmojiId } : {})
      }]
    });
    const [admitted] = await store.applyLabels([{ id: candidate.id, usage }]);
    return admitted;
  };

  return {
    root,
    store,
    coordinator,
    oneBot,
    fileManager,
    faces,
    added,
    deleted,
    modified,
    clock,
    advanceMs,
    admitSticker,
    setOnline: (value) => { online = value; },
    setAddError: (err) => { addError = err; },
    setDeleteErrors: (ids) => { deleteErrorsForIds = new Set(ids); }
  };
}

test("deferFavoriteSync keeps enqueue non-blocking while OneBot network I/O is blocked", async (t) => {
  let releaseAdd;
  const addBlocked = new Promise((resolve) => { releaseAdd = resolve; });
  const f = await createDeferredFixture(t, {}, {
    optimizer: new StickerOptimizer()
  });

  f.fileManager.addCustomFace = async (target) => {
    await addBlocked;
    const bytes = await readFile(target.localPath || target.filePath);
    const md5 = md5Hex(bytes);
    const emojiId = "fav-slow-1";
    f.faces.push({ emoji_id: emojiId, md5 });
    return { emojiId };
  };

  const incomingPath = join(f.root, "fast.png");
  await writeFile(incomingPath, TINY_PNG);
  const [candidate] = await f.store.collectFromMessage({
    groupId: "20001",
    senderId: "10001",
    messageId: "m-fast",
    images: [{ isSticker: true, mimeType: "image/png", localPath: incomingPath }]
  });

  const t0 = Date.now();
  const [admitted] = await f.store.applyLabels([{ id: candidate.id, usage: "适合表示开心" }]);
  const applyElapsed = Date.now() - t0;
  assert.ok(applyElapsed < 150, `applyLabels should not wait on network I/O (took ${applyElapsed}ms)`);
  assert.equal(admitted.favoriteStatus, "pending");

  // Trigger background upload (which will pause on addBlocked)
  const flushPromise = f.coordinator.flushQueue("test-slow");
  await new Promise((r) => setTimeout(r, 25));

  // While addCustomFace is blocked, updateUsage and collectFromMessage must return immediately
  const t1 = Date.now();
  const updated = await f.store.updateUsage(admitted.id, "适合表示非常开心");
  const updateElapsed = Date.now() - t1;
  assert.ok(updateElapsed < 150, `updateUsage should not wait on blocked OneBot (took ${updateElapsed}ms)`);
  assert.equal(updated.usage, "适合表示非常开心");

  const incoming2 = join(f.root, "fast2.gif");
  await writeFile(incoming2, TINY_GIF);
  const t2 = Date.now();
  const [collected2] = await f.store.collectFromMessage({
    groupId: "20001",
    senderId: "10001",
    messageId: "m-fast-2",
    images: [{ isSticker: true, mimeType: "image/gif", localPath: incoming2 }]
  });
  assert.ok(Date.now() - t2 < 150);
  assert.ok(collected2.id);

  releaseAdd();
  await flushPromise;
  const state = f.store.publicState();
  const item = state.items.find((x) => x.id === admitted.id);
  assert.equal(item.favoriteStatus, "added");
  assert.equal(item.favoriteEmojiId, "fav-slow-1");
});

test("reconcile protects active stickers (including favoriteOptimizedMd5), candidates, ambiguous IDs, and triggers circuit breakers", async (t) => {
  const f = await createDeferredFixture(t);
  const st1 = await f.admitSticker(Buffer.concat([TINY_PNG, Buffer.from("one")]), { usage: "适合表示惊讶" });
  const optMd5 = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4";
  // Simulate st1 uploaded via compressed copy
  await f.store.completeFavoriteTask(st1.id, {
    status: "added",
    emojiId: "fav-opt-1",
    optimizedMd5: optMd5,
    optimizedSize: 1234,
    descSyncedUsage: "适合表示惊讶"
  });

  // Add a candidate not yet admitted
  const candPath = join(f.root, "cand.png");
  await writeFile(candPath, Buffer.concat([TINY_PNG, Buffer.from("cand")]));
  const [cand] = await f.store.collectFromMessage({
    groupId: "20001",
    senderId: "10001",
    messageId: "m-cand",
    images: [{ isSticker: true, mimeType: "image/png", localPath: candPath }]
  });

  const wildMd5 = "11111111111111111111111111111111";
  const ambigMd5a = "22222222222222222222222222222222";
  const ambigMd5b = "33333333333333333333333333333333";
  f.faces.push(
    { emoji_id: "fav-opt-1", md5: optMd5 },
    { emoji_id: "fav-cand", md5: cand.md5 },
    { emoji_id: "fav-wild-1", md5: wildMd5 },
    { emoji_id: "fav-ambig", md5: ambigMd5a },
    { emoji_id: "fav-ambig", md5: ambigMd5b }
  );

  // 1. Invalid remote list aborts cleanly
  const origFetch = f.oneBot.fetchCustomFaceDetails;
  f.oneBot.fetchCustomFaceDetails = async () => [{ emoji_id: "bad-only", md5: "not-hex" }];
  const invalidRes = await f.coordinator.reconcile("bad-list");
  assert.equal(invalidRes.aborted, true);
  assert.equal(f.deleted.length, 0);
  f.oneBot.fetchCustomFaceDetails = origFetch;

  // 2. Normal reconcile deletes ONLY unregistered wild face; protects optMd5, cand, and ambiguous ID
  const res = await f.coordinator.reconcile("normal");
  assert.equal(res.ok, true);
  assert.equal(res.prunedUnregistered, 1);
  assert.equal(res.skippedAmbiguous, 1);
  assert.deepEqual(f.deleted, ["fav-wild-1"]);
  assert.ok(f.faces.some((x) => x.emoji_id === "fav-opt-1"));
  assert.ok(f.faces.some((x) => x.emoji_id === "fav-cand"));
  assert.equal(f.faces.filter((x) => x.emoji_id === "fav-ambig").length, 2);

  // 3. Remote empty anomaly circuit breaker (when local has added stickers and remote returns 0)
  const savedFaces = f.faces.splice(0, f.faces.length);
  const remoteEmptyRes = await f.coordinator.reconcile("remote-empty");
  assert.equal(remoteEmptyRes.circuitBroken, true);
  assert.equal(remoteEmptyRes.reason, "remote_empty_anomaly");
  assert.equal(f.store.publicState().items[0].favoriteStatus, "added");
  assert.equal(f.store.publicState().favoriteSync.circuitBroken, true);
  f.faces.push(...savedFaces);

  // 4. Local empty circuit breaker (stickers wiped unexpectedly while lastKnownLibraryCount > 0)
  f.store.state.stickers = {};
  const localEmptyRes = await f.coordinator.reconcile("local-empty");
  assert.equal(localEmptyRes.circuitBroken, true);
  assert.equal(localEmptyRes.reason, "local_empty_circuit_breaker");
  assert.equal(f.deleted.length, 1); // still only fav-wild-1
});

test("reconcile claims existing remote faces, heals QQ-side deletions, and skips break on delete failure", async (t) => {
  const f = await createDeferredFixture(t);
  const stKeep = await f.admitSticker(Buffer.concat([TINY_PNG, Buffer.from("keep")]), { usage: "适合表示赞同" });
  const stHeal = await f.admitSticker(Buffer.concat([TINY_PNG, Buffer.from("heal")]), { usage: "适合表示震惊" });
  await f.coordinator.flushQueue("initial");

  assert.equal(f.store.publicState().items.filter((i) => i.favoriteStatus === "added").length, 2);

  // Simulate user deleting stHeal inside QQ client, while stKeep stays in QQ + two extra wild faces exist (one errors on delete)
  const healItem = f.store.publicState().items.find((i) => i.id === stHeal.id);
  const idx = f.faces.findIndex((face) => face.emoji_id === healItem.favoriteEmojiId);
  f.faces.splice(idx, 1);
  f.faces.push(
    { emoji_id: "fav-err-1", md5: "44444444444444444444444444444444" },
    { emoji_id: "fav-ok-2", md5: "55555555555555555555555555555555" }
  );
  f.setDeleteErrors(["fav-err-1"]);

  const res = await f.coordinator.reconcile("heal-check");
  assert.equal(res.ok, true);
  assert.equal(res.healed, 1);
  assert.equal(res.failed, 1);
  assert.equal(res.prunedUnregistered, 1);
  // fav-ok-2 was deleted even though fav-err-1 failed (no break)
  assert.ok(f.deleted.includes("fav-ok-2"));
  assert.ok(!f.deleted.includes("fav-err-1"));

  // stHeal was automatically re-uploaded in post-reconcile flush and favoriteAutoHealCount incremented
  const healedAfter = f.store.publicState().items.find((i) => i.id === stHeal.id);
  assert.equal(healedAfter.favoriteStatus, "added");
  assert.equal(healedAfter.favoriteAutoHealCount, 1);
});

test("StickerOptimizer compresses oversized GIF/PNG into temp copy without altering original, cleans temp files, and marks uncompressible as skipped_unsupported", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-sticker-opt-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const bigGif = Buffer.concat([TINY_GIF, Buffer.alloc(6000, 0x20)]);
  const bigPath = join(root, "big.gif");
  await writeFile(bigPath, bigGif);

  let tempDirSeen = null;
  const optimizer = new StickerOptimizer({
    maxBytes: 2048,
    execFileImpl: async (_cmd, args) => {
      const outPath = args.at(-1);
      tempDirSeen = join(outPath, "..");
      await writeFile(outPath, Buffer.concat([TINY_GIF, Buffer.alloc(512, 0x41)]));
      return { stdout: "", stderr: "" };
    }
  });

  const prepared = await optimizer.prepareForFavorite({ localPath: bigPath, mimeType: "image/gif" });
  assert.equal(prepared.uploadable, true);
  assert.equal(prepared.compressed, true);
  assert.ok(prepared.size <= 2048);
  assert.notEqual(prepared.filePath, bigPath);
  assert.equal(existsSync(prepared.filePath), true);
  // Original untouched
  assert.equal((await readFile(bigPath)).length, bigGif.length);

  await prepared.cleanup();
  assert.equal(existsSync(tempDirSeen), false, "temporary compression directory must be cleaned up");

  // Uncompressible oversized file returns uploadable: false, unsupported: true
  const uncompressible = new StickerOptimizer({
    maxBytes: 100,
    execFileImpl: async () => { throw new Error("tool failed"); },
    sharpLoader: async () => null
  });
  const failPrep = await uncompressible.prepareForFavorite({ localPath: bigPath, mimeType: "image/gif" });
  assert.equal(failPrep.uploadable, false);
  assert.equal(failPrep.unsupported, true);
  assert.equal(failPrep.errorCode, "FILE_TOO_LARGE");

  // Coordinator marks uncompressible item as skipped_unsupported and never retries
  const f = await createDeferredFixture(t, {}, { optimizer: uncompressible });
  const admitted = await f.admitSticker(bigGif, { ext: ".gif", usage: "适合表示爆笑" });
  await f.coordinator.flushQueue("opt-fail");
  const item = f.store.publicState().items.find((x) => x.id === admitted.id);
  assert.equal(item.favoriteStatus, "skipped_unsupported");
  assert.equal(item.favoriteErrorCode, "FILE_TOO_LARGE");
  assert.equal(f.added.length, 0);

  // Zero-length deterministic OneBot error also marks skipped_unsupported
  const f2 = await createDeferredFixture(t);
  f2.setAddError(new Error("custom face length is zero"));
  const stZero = await f2.admitSticker(TINY_PNG, { usage: "适合表示崩溃" });
  await f2.coordinator.flushQueue("zero-len");
  assert.equal(f2.store.publicState().items.find((x) => x.id === stZero.id).favoriteStatus, "skipped_unsupported");
});

test("backoff retry, offline suspension, persistent failed status across reload, and manual retry", async (t) => {
  const f = await createDeferredFixture(t, {}, {
    maxRetries: 2,
    retryDelaysMs: [1000, 5000]
  });

  const st = await f.admitSticker(TINY_PNG, { usage: "适合表示委屈" });

  // 1. Offline does not burn retryCount
  f.setOnline(false);
  const offlineRes = await f.coordinator.flushQueue("offline-check");
  assert.equal(offlineRes.skipped, true);
  assert.equal(f.store.publicState().items[0].favoriteStatus, "pending");
  assert.equal(f.store.publicState().items[0].favoriteRetryCount, 0);

  // 2. First transient error -> retry_wait
  f.setOnline(true);
  f.setAddError(new Error("OneBot temporary 502"));
  await f.coordinator.flushQueue("err-1");
  let item = f.store.publicState().items[0];
  assert.equal(item.favoriteStatus, "retry_wait");
  assert.equal(item.favoriteRetryCount, 1);
  assert.ok(item.favoriteNextRetryAt);

  // 3. Before nextRetryAt, flushQueue skips it
  await f.coordinator.flushQueue("not-due");
  assert.equal(f.store.publicState().items[0].favoriteRetryCount, 1);

  // 4. Advance clock past delay -> second transient error hits maxRetries -> failed
  f.advanceMs(2000);
  await f.coordinator.flushQueue("err-2");
  item = f.store.publicState().items[0];
  assert.equal(item.favoriteStatus, "failed");
  assert.equal(item.favoriteRetryCount, 2);

  // 5. Reloading from disk preserves "failed" (does NOT wash back to pending)
  const reloaded = new QqStickerStore({
    filePath: join(f.root, "stickers.json"),
    libraryDir: join(f.root, "library"),
    oneBot: f.oneBot,
    fileManager: f.fileManager,
    deferFavoriteSync: true,
    trashOnDelete: true
  });
  await reloaded.init();
  assert.equal(reloaded.publicState().items[0].favoriteStatus, "failed");
  assert.match(reloaded.publicState().items[0].favoriteError, /502/);

  // 6. Manual retry clears error/retryCount and succeeds once OneBot recovers
  f.setAddError(null);
  await f.store.retryFavorite(st.id);
  await f.coordinator.flushQueue("manual-retry");
  assert.equal(f.store.publicState().items[0].favoriteStatus, "added");
  assert.equal(f.store.publicState().items[0].favoriteRetryCount, 0);
});

test("7-day trash soft-delete, restore, purge, empty, expiration, and 30-day blacklist preview cleanup", async (t) => {
  const f = await createDeferredFixture(t, {
    trashRetentionMs: 7 * 24 * 60 * 60 * 1000,
    blacklistPreviewRetentionMs: 30 * 24 * 60 * 60 * 1000
  });

  const st1 = await f.admitSticker(Buffer.concat([TINY_PNG, Buffer.from("t1")]), { usage: "适合表示期待" });
  const st2 = await f.admitSticker(Buffer.concat([TINY_PNG, Buffer.from("t2")]), { usage: "适合表示躺平" });
  const st3 = await f.admitSticker(Buffer.concat([TINY_PNG, Buffer.from("t3")]), { usage: "适合表示摸鱼" });
  await f.coordinator.flushQueue("seed");

  const st1Path = f.store.state.stickers[st1.id].localPath;
  const st2Path = f.store.state.stickers[st2.id].localPath;
  const st3Path = f.store.state.stickers[st3.id].localPath;

  // Move st1 and st2 to 7-day trash
  await f.store.trashSticker(st1.id);
  await f.store.trashSticker(st2.id);
  assert.equal(f.store.publicState().total, 1);
  assert.equal(f.store.publicState().trashCount, 2);
  assert.ok(f.store.imageAsset(st1.id), "trashed sticker preview remains accessible");

  // Reconcile deletes trashed items from QQ favorites
  const recRes = await f.coordinator.reconcile("after-trash");
  assert.equal(recRes.prunedExcluded, 2);
  assert.equal(f.faces.length, 1);

  // Restore st1 from trash within 7 days -> back to stickers & re-uploaded to QQ
  const restored = await f.store.restoreTrashedSticker(st1.id);
  assert.equal(restored.restored, true);
  assert.equal(f.store.publicState().total, 2);
  assert.equal(f.store.publicState().trashCount, 1);
  await f.coordinator.flushQueue("after-restore");
  assert.equal(f.store.publicState().items.find((x) => x.id === st1.id).favoriteStatus, "added");
  assert.equal(f.faces.length, 2);

  // Advance 8 days -> purgeExpiredTrash deletes st2 permanently from disk & state
  f.advanceMs(8 * 24 * 60 * 60 * 1000);
  const expired = await f.store.purgeExpiredTrash();
  assert.equal(expired.purgedCount, 1);
  assert.equal(f.store.publicState().trashCount, 0);
  assert.equal(existsSync(st2Path), false);
  assert.equal(existsSync(st1Path), true);

  // Blacklist st3 and reconcile so favoriteCleanupStatus becomes "deleted"
  await f.store.blacklistSticker(st3.id, "manual");
  await f.coordinator.reconcile("after-blacklist");
  const blkItem = f.store.publicState().excludedItems[0];
  assert.equal(blkItem.favoriteCleanupStatus, "deleted");
  assert.equal(blkItem.hasPreview, true);

  // Before 30 days, automatic TTL cleanup preserves preview
  const earlyClean = await f.store.cleanExpiredBlacklistFiles({ forceAll: false });
  assert.equal(earlyClean.cleanedCount, 0);
  assert.equal(existsSync(f.store.state.excluded[st3.id].archivedSticker.localPath), true);

  // Advance 31 days -> automatic TTL cleanup deletes preview file while retaining blacklist fingerprint
  f.advanceMs(31 * 24 * 60 * 60 * 1000);
  const lateClean = await f.store.cleanExpiredBlacklistFiles({ forceAll: false });
  assert.equal(lateClean.cleanedCount, 1);
  assert.equal(existsSync(st3Path), false);
  assert.equal(f.store.publicState().excludedCount, 1);
  assert.equal(f.store.publicState().excludedItems[0].hasPreview, false);
  assert.equal(f.store.publicState().excludedItems[0].usage, "适合表示摸鱼");
});

test("marketEmojiId stickers default to market_native without custom face upload", async (t) => {
  const f = await createDeferredFixture(t);
  const marketId = "abcdef1234567890abcdef1234567890";
  const st = await f.admitSticker(TINY_PNG, { usage: "适合表示点赞", marketEmojiId: marketId });
  assert.equal(st.favoriteStatus, "market_native");
  await f.coordinator.flushQueue("market-skip");
  assert.equal(f.added.length, 0);
  assert.equal(f.store.publicState().favoriteSync.marketNative, 1);
});

test("OneBotClient.addCustomFace uses longRunning transport with 45s timeout", async () => {
  let capturedOptions = null;
  const client = new OneBotClient({
    baseUrl: "http://127.0.0.1:3000",
    longRequestImpl: async (_url, opts) => {
      capturedOptions = opts;
      return { ok: true, status: 200, body: { status: "ok", retcode: 0, data: { emoji_id: "face-45s" } } };
    }
  });
  const res = await client.addCustomFace("/tmp/workbuddy-qq-files/a/payload.gif");
  assert.equal(res.emojiId, "face-45s");
  assert.equal(capturedOptions.timeoutMs, 45_000);
});

test("QqFileManager.addCustomFace accepts buffer and custom filePath", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-fm-face-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stagedFiles = [];
  const fm = new QqFileManager({
    oneBot: {
      async addCustomFace(containerPath) {
        stagedFiles.push(containerPath);
        return { emojiId: "e-buf-1" };
      }
    },
    execFileImpl: async (_cmd, args) => {
      if (args.includes("cp")) {
        const src = args[args.indexOf("cp") + 1];
        assert.ok(existsSync(src), "staged source file must exist during docker cp");
      }
      return { stdout: "", stderr: "" };
    }
  });

  const r1 = await fm.addCustomFace({ buffer: TINY_PNG, name: "test.png" });
  assert.equal(r1.emojiId, "e-buf-1");

  const fp = join(root, "opt.gif");
  await writeFile(fp, TINY_GIF);
  const r2 = await fm.addCustomFace({ filePath: fp, ext: ".gif" });
  assert.equal(r2.emojiId, "e-buf-1");
  assert.equal(stagedFiles.length, 2);
});

test("server.js end-to-end HTTP endpoints for trash, retry, reconcile, and blacklist", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-server-stickers-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const runtimeDir = join(root, "runtime");
  const dataDir = join(runtimeDir, "qq-only-data");
  const libraryDir = join(runtimeDir, "qq-stickers");
  await import("node:fs/promises").then(async ({ mkdir }) => {
    await mkdir(dataDir, { recursive: true });
    await mkdir(libraryDir, { recursive: true });
  });

  const bytes1 = Buffer.concat([TINY_PNG, Buffer.from("e2e-1")]);
  const bytes2 = Buffer.concat([TINY_PNG, Buffer.from("e2e-2")]);
  const sha1 = createHash("sha256").update(bytes1).digest("hex");
  const md51 = md5Hex(bytes1);
  const id1 = `st_${sha1.slice(0, 12)}`;
  const sha2 = createHash("sha256").update(bytes2).digest("hex");
  const md52 = md5Hex(bytes2);
  const id2 = `st_${sha2.slice(0, 12)}`;
  const file1 = join(libraryDir, `${id1}.png`);
  const file2 = join(libraryDir, `${id2}.png`);
  await writeFile(file1, bytes1);
  await writeFile(file2, bytes2);

  await writeFile(join(dataDir, "stickers.json"), JSON.stringify({
    version: 4,
    stickers: {
      [id1]: {
        id: id1,
        sha256: sha1,
        md5: md51,
        localPath: file1,
        mimeType: "image/png",
        size: bytes1.length,
        usage: "适合表示惊讶",
        labelStatus: "ready",
        favoriteStatus: "failed",
        favoriteError: "network blip"
      },
      [id2]: {
        id: id2,
        sha256: sha2,
        md5: md52,
        localPath: file2,
        mimeType: "image/png",
        size: bytes2.length,
        usage: "适合表示赞同",
        labelStatus: "ready",
        favoriteStatus: "added",
        favoriteEmojiId: "fav-e2e-2"
      }
    },
    candidates: {},
    excluded: {}
  }));

  const remoteFaces = [
    { emoji_id: "fav-e2e-2", md5: md52 },
    { emoji_id: "fav-wild-e2e", md5: "99999999999999999999999999999999" }
  ];
  const deletedIds = [];
  const oneBotServer = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      const send = (payload) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (path === "/get_login_info") return send({ status: "ok", retcode: 0, data: { user_id: 100000002, nickname: "Bot" } });
      if (path === "/get_status") return send({ status: "ok", retcode: 0, data: { online: true } });
      if (path === "/get_group_list") return send({ status: "ok", retcode: 0, data: [] });
      if (path === "/get_friend_list") return send({ status: "ok", retcode: 0, data: [] });
      if (path === "/fetch_custom_face_detail") return send({ status: "ok", retcode: 0, data: remoteFaces });
      if (path === "/delete_custom_face") {
        const parsed = JSON.parse(body || "{}");
        deletedIds.push(parsed.emoji_id);
        const idx = remoteFaces.findIndex((f) => f.emoji_id === parsed.emoji_id);
        if (idx >= 0) remoteFaces.splice(idx, 1);
        return send({ status: "ok", retcode: 0, data: null });
      }
      if (path === "/modify_custom_face") return send({ status: "ok", retcode: 0, data: null });
      return send({ status: "ok", retcode: 0, data: {} });
    });
  });

  await new Promise((resolve) => oneBotServer.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    oneBotServer.closeAllConnections?.();
    await new Promise((resolve) => oneBotServer.close(() => resolve()));
  });
  const oneBotPort = oneBotServer.address().port;

  // Reserve a free port for server.js
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const hubPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      WORKBUDDY_QQ_RUNTIME_DIR: runtimeDir,
      WORKBUDDY_QQ_HOST: "127.0.0.1",
      WORKBUDDY_QQ_PORT: String(hubPort),
      WORKBUDDY_QQ_DISABLE_AUTH: "1",
      WORKBUDDY_QQ_DISABLE_BONJOUR: "1",
      WORKBUDDY_QQ_OWNER_QQ_ID: "100000001",
      WORKBUDDY_QQ_BOT_QQ_ID: "100000002",
      WORKBUDDY_QQ_AGENT_GROUPS: "100000003",
      WORKBUDDY_QQ_WB_PYTHON: join(root, "nonexistent-python.exe"),
      WORKBUDDY_QQ_BRIDGE_PATH: join(root, "nonexistent-bridge.py"),
      ONEBOT_API_BASE: `http://127.0.0.1:${oneBotPort}`,
      ONEBOT_ACCESS_TOKEN: "test-token"
    },
    stdio: "ignore"
  });
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      if (process.platform === "win32" && child.pid) {
        try { spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 3000 }); } catch {}
      }
      if (child.exitCode == null && child.signalCode == null) {
        try { child.kill("SIGTERM"); } catch {}
      }
      if (child.exitCode == null && child.signalCode == null) {
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
      }
      if (child.exitCode == null && child.signalCode == null) {
        try { child.kill("SIGKILL"); } catch {}
      }
    }
  });

  const baseUrl = `http://127.0.0.1:${hubPort}`;
  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode != null) break;
    try {
      const resp = await fetch(`${baseUrl}/api/health`, {
        signal: AbortSignal.timeout(2000),
        headers: { connection: "close" }
      });
      if (resp.ok) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(ready, true, "server.js should start and answer /api/health");

  const api = async (path, method = "GET", body = undefined) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      signal: AbortSignal.timeout(5000),
      headers: {
        connection: "close",
        ...(body !== undefined ? { "content-type": "application/json" } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    return { status: res.status, json: await res.json() };
  };

  // 1. GET /api/qq/stickers preserves persisted "failed" status
  let st = await api("/api/qq/stickers");
  assert.equal(st.status, 200);
  assert.equal(st.json.total, 2);
  assert.equal(st.json.favoriteSync.failed, 1);
  assert.equal(st.json.items.find((x) => x.id === id1).favoriteStatus, "failed");

  // 2. POST /api/qq/stickers/:id/retry-favorite
  const retryOne = await api(`/api/qq/stickers/${id1}/retry-favorite`, "POST", {});
  assert.equal(retryOne.status, 200);
  assert.equal(retryOne.json.stickers.items.find((x) => x.id === id1).favoriteStatus, "pending");

  // 3. POST /api/qq/stickers/favorite/reconcile prunes unregistered wild face
  const reconcileRes = await api("/api/qq/stickers/favorite/reconcile", "POST", {});
  assert.equal(reconcileRes.status, 200);
  assert.equal(reconcileRes.json.result.prunedUnregistered, 1);
  assert.ok(deletedIds.includes("fav-wild-e2e"));

  // 4. POST /api/qq/stickers/:id/delete moves to 7-day trash
  const delRes = await api(`/api/qq/stickers/${id2}/delete`, "POST", {});
  assert.equal(delRes.status, 200);
  assert.equal(delRes.json.stickers.total, 1);
  assert.equal(delRes.json.stickers.trashCount, 1);
  assert.equal(delRes.json.stickers.trash[0].id, id2);
  assert.ok(delRes.json.stickers.trash[0].purgeAt);

  // 5. POST /api/qq/stickers/trash/:id/restore restores from trash
  const restoreRes = await api(`/api/qq/stickers/trash/${id2}/restore`, "POST", {});
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.json.stickers.total, 2);
  assert.equal(restoreRes.json.stickers.trashCount, 0);

  // 6. Trash again -> purge via /trash/:id/purge
  await api(`/api/qq/stickers/${id2}/delete`, "POST", {});
  const purgeRes = await api(`/api/qq/stickers/trash/${id2}/purge`, "POST", {});
  assert.equal(purgeRes.status, 200);
  assert.equal(purgeRes.json.stickers.trashCount, 0);
  assert.equal(existsSync(file2), false);

  // 7. Blacklist id1 -> clean files with forceAll: false (skip <30d) -> clean with forceAll: true
  const blkRes = await api(`/api/qq/stickers/${id1}/blacklist`, "POST", {});
  assert.equal(blkRes.status, 200);
  assert.equal(blkRes.json.stickers.excludedCount, 1);

  const cleanTtl = await api("/api/qq/stickers/blacklist/clean-files", "POST", { forceAll: false });
  assert.equal(cleanTtl.status, 200);
  assert.equal(cleanTtl.json.result.cleanedCount, 0);

  const cleanForce = await api("/api/qq/stickers/blacklist/clean-files", "POST", { forceAll: true });
  assert.equal(cleanForce.status, 200);
  assert.equal(cleanForce.json.result.cleanedCount, 1);
  assert.equal(existsSync(file1), false);

  // 8. POST /api/qq/stickers/favorite/retry-failed and /api/qq/stickers/trash/empty
  const retryAll = await api("/api/qq/stickers/favorite/retry-failed", "POST", {});
  assert.equal(retryAll.status, 200);
  const emptyTrash = await api("/api/qq/stickers/trash/empty", "POST", {});
  assert.equal(emptyTrash.status, 200);

  // Verify no stray state assertions
  const finalState = await api("/api/qq/stickers");
  assert.equal(finalState.status, 200);
  assert.ok(await stat(runtimeDir));
});
