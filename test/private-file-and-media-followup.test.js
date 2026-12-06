import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationFollowup } from "../src/qq/conversation-followup.js";
import { QqFileManager } from "../src/qq/file-manager.js";
import { QqMediaManager } from "../src/qq/media-manager.js";
import { OneBotClient } from "../src/qq/onebot-client.js";
import { OWNER_QQ_ID, constrainConversationSecurity } from "../src/security/policy.js";
import { privateSandbox } from "../src/security/subscription-policy.js";
import { SessionStore } from "../src/storage/session-store.js";

test("privateSandbox scopes non-OWNER to workspaceWrite when workspaceDir is set and keeps readOnly fallback without it", () => {
  const ws = join(tmpdir(), "wb-private-ws");

  const nonOwnerWs = privateSandbox("999999999", { reason: "mention" }, { workspaceDir: ws });
  assert.equal(nonOwnerWs.turnSandbox.type, "workspaceWrite");
  assert.deepEqual(nonOwnerWs.turnSandbox.writableRoots, [ws]);
  assert.equal(nonOwnerWs.cwd, ws);
  assert.equal(nonOwnerWs.workspaceDir, ws);
  assert.equal(nonOwnerWs.allowSessionFullAccess, false);
  assert.equal(nonOwnerWs.allowQqFiles, true);
  assert.deepEqual(nonOwnerWs.allowedFileRoots, [ws]);

  // Even if session panel asks for dangerFullAccess, non-OWNER cannot elevate beyond workspaceWrite
  const constrained = constrainConversationSecurity(nonOwnerWs, { permissionMode: "dangerFullAccess" });
  assert.equal(constrained.turnSandbox.type, "workspaceWrite");
  assert.equal(constrained.allowQqFiles, true);
  assert.deepEqual(constrained.allowedFileRoots, [ws]);

  const nonOwnerNoWs = privateSandbox("999999999", { reason: "mention" });
  assert.equal(nonOwnerNoWs.turnSandbox.type, "readOnly");
  assert.equal(nonOwnerNoWs.allowQqFiles, false);
  assert.deepEqual(nonOwnerNoWs.allowedFileRoots, []);

  if (OWNER_QQ_ID) {
    for (const reason of ["mention", "followup", "subscription_auto"]) {
      const ownerBox = privateSandbox(OWNER_QQ_ID, { reason }, { workspaceDir: ws });
      assert.equal(ownerBox.turnSandbox.type, "dangerFullAccess");
      assert.equal(ownerBox.threadSandbox, "danger-full-access");
      assert.equal(ownerBox.workspaceDir, ws);
      assert.equal(ownerBox.cwd, ws);
      assert.equal(ownerBox.allowQqFiles, true);
      assert.equal(ownerBox.allowedFileRoots, null);
    }
  }
});

test("OneBotClient.uploadPrivateFile and QqFileManager.upload support private and default group targets", async () => {
  const requests = [];
  const client = new OneBotClient({
    baseUrl: "http://127.0.0.1:3000",
    longRequestImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        status: 200,
        body: { status: "ok", retcode: 0, data: { file_id: "priv-file-42" } }
      };
    }
  });

  const privRes = await client.uploadPrivateFile("123456", "/tmp/workbuddy-qq-files/a/payload", "notes.pdf");
  assert.equal(privRes.ok, true);
  assert.equal(privRes.fileId, "priv-file-42");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://127.0.0.1:3000/upload_private_file");
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    user_id: 123456,
    file: "/tmp/workbuddy-qq-files/a/payload",
    name: "notes.pdf",
    upload_file: true
  });

  const uploadCalls = [];
  const fileManager = new QqFileManager({
    oneBot: {
      async uploadPrivateFile(userId, containerPath, name) {
        uploadCalls.push({ kind: "private", userId, containerPath, name });
        return { ok: true, status: 200, fileId: "p-1" };
      },
      async uploadGroupFile(groupId, containerPath, name) {
        uploadCalls.push({ kind: "group", groupId, containerPath, name });
        return { ok: true, status: 200, fileId: "g-1" };
      }
    },
    execFileImpl: async () => ({ stdout: "", stderr: "" })
  });

  await fileManager.upload("987654", { sourcePath: "/ws/a.txt", name: "a.txt" }, { targetType: "private" });
  await fileManager.upload("555666", { sourcePath: "/ws/b.txt", name: "b.txt" });

  assert.equal(uploadCalls.length, 2);
  assert.equal(uploadCalls[0].kind, "private");
  assert.equal(uploadCalls[0].userId, "987654");
  assert.equal(uploadCalls[0].name, "a.txt");
  assert.equal(uploadCalls[1].kind, "group");
  assert.equal(uploadCalls[1].groupId, "555666");
  assert.equal(uploadCalls[1].name, "b.txt");
});

test("ConversationFollowup.arm forwards deferredImageAfterSequence when deferredNewMedia is set", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "wbqq-followup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new SessionStore({ filePath: join(dir, "sessions.json") });
  await store.init();

  const groupId = "10001";
  const firstMsg = await store.appendMessage({
    groupId,
    messageId: "m-1",
    senderId: "20001",
    senderName: "Alice",
    trust: "UNTRUSTED",
    text: "hi"
  });
  await store.requestTrigger(groupId, "mention", firstMsg);
  await store.beginWork(groupId);

  // Mid-turn image arrives after firstMsg.sequence
  await store.appendMessage({
    groupId,
    messageId: "m-2",
    senderId: "20001",
    senderName: "Alice",
    trust: "UNTRUSTED",
    text: "",
    images: [{ localPath: join(dir, "pic.jpg"), mimeType: "image/jpeg", size: 123 }]
  });

  const followup = new ConversationFollowup({
    store,
    canRun: () => true,
    blocked: () => false,
    setLive: () => {},
    onEvent: () => {},
    targetType: "group"
  });

  await followup.arm(groupId, {
    lastReadSequence: firstMsg.sequence,
    deferredNewMedia: true
  });

  const snap = store.snapshot(groupId);
  assert.equal(snap.pendingTrigger?.reason, "followup");
  assert.equal(snap.pendingTrigger?.messageId, "m-2");
});

test("QqMediaManager defaults maxImageBytes to 50 MiB", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "wbqq-media-cap-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manager = new QqMediaManager({ rootDir: dir });
  assert.equal(manager.maxImageBytes, 50 * 1024 * 1024);
});
