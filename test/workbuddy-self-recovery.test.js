import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { WorkBuddyClient } from "../src/workbuddy/client.js";
import { conversationStatus } from "../modules/web-console/public/client-status.js";

const reason = "WorkBuddy 长时间无进展；已中断本轮，待处理消息仍保留";
async function until(check) {
  for (let i = 0; i < 200; i++) { const value = check(); if (value) return value; await pause(5); }
  throw new Error("Test did not reach expected state");
}
function fixture({ tracking = true, context = {}, delay = 20 } = {}) {
  const client = new WorkBuddyClient({ recoveryDelayMs: delay, idleTimeoutMs: 10_000 });
  const starts = [];
  client.ensureProcess = async () => {};
  client.request = async (method, params) => {
    if (method === "turn/start") { starts.push(params); return { turn: { id: `turn-${starts.length}`, toolTracking: tracking } }; }
    assert.equal(method, "turn/interrupt");
    // A late interrupt event cannot reject the model promise before cleanup ACK.
    client.handleMessage({ method: "turn/completed", params: { threadId: params.threadId,
      turn: { id: params.turnId, status: "interrupted" } } });
    await pause(2);
    return { ok: true, toolAttempts: [] };
  };
  const request = { groupId: "offline-group", threadId: "offline-thread", prompt: "offline test",
    prefetchQqMessages: false, qqToolContext: { actionCount: 0, readCalled: true, ...context } };
  return { client, starts, request };
}
function complete(client, id) {
  client.handleMessage({ method: "turn/completed", params: { threadId: "offline-thread",
    turn: { id, status: "completed", items: [{ type: "agentMessage", text: "complete" }] } } });
}

test("one safe timeout resumes the same queued job and preserves the persistent thread", async () => {
  const { client, starts, request } = fixture();
  const result = client.runTurn(request);
  const first = await until(() => client.activeByTurn.get("turn-1"));
  await client.timeoutTurn(first, reason);
  await until(() => client.recoveries.has(request.threadId));
  assert.deepEqual(client.activeGroups(), [request.groupId]);
  assert.equal(client.diagnostics.snapshot(request.threadId).stage, "recovering");
  await assert.rejects(client.runTurn(request), /queued recovery/);
  await until(() => client.activeByTurn.get("turn-2"));
  assert.equal(starts[1].threadId, starts[0].threadId);
  assert.equal(starts[1].refreshClientBeforeTurn, true);
  complete(client, "turn-2");
  assert.equal((await result).text, "complete");
  assert.equal(starts.length, 2);
  assert.equal(client.recoveries.size, 0);
});

test("a second timeout cannot start a third model turn", async () => {
  const { client, starts, request } = fixture();
  const result = client.runTurn(request).catch((e) => e);
  await client.timeoutTurn(await until(() => client.activeByTurn.get("turn-1")), reason);
  await client.timeoutTurn(await until(() => client.activeByTurn.get("turn-2")), reason);
  assert.equal((await result).code, "WORKBUDDY_IDLE_TIMEOUT");
  assert.equal(starts.length, 2);
});

for (const name of ["Bash", "Write", "Agent", "mcp__qq_gateway__send_message", "mcp__qq_gateway__control_home_device", "mcp__personal__edit", "unknown"]) {
  test(`a possibly side-effecting tool attempt (${name}) forbids replay`, async () => {
    const { client, starts, request } = fixture();
    const result = client.runTurn(request).catch((e) => e);
    const active = await until(() => client.activeByTurn.get("turn-1"));
    client.handleMessage({ method: "turn/toolAttempt", params: { threadId: request.threadId, turnId: active.turnId, name } });
    await client.timeoutTurn(active, reason);
    assert.equal((await result).safeToRetry, false);
    assert.equal(starts.length, 1);
  });
}

test("an uncertain MCP send is marked before dispatch, not only after success", async () => {
  const { client, starts, request } = fixture({ context: { liveMode: true,
    liveTool: async () => { throw new Error("offline uncertain delivery"); } } });
  const result = client.runTurn(request).catch((e) => e);
  const active = await until(() => client.activeByTurn.get("turn-1"));
  await client.ensureMcpGateway();
  try {
    const r = await fetch(client.mcpEndpoint, { method: "POST", headers: {
      "content-type": "application/json", "x-qq-mcp-secret": client.mcpSecret
    }, body: JSON.stringify({ threadId: request.threadId, name: "send_message", arguments: { text: "offline" } }) });
    assert.equal(r.status, 400);
    assert.equal(active.sideEffectsPossible, true);
    await client.timeoutTurn(active, reason);
    assert.equal((await result).safeToRetry, false);
    assert.equal(starts.length, 1);
  } finally { await client.close(); }
});

test("manual cancellation cancels the recovery wait and retains the message context", async () => {
  const { client, starts, request } = fixture({ delay: 1000 });
  const result = client.runTurn(request).catch((e) => e);
  await client.timeoutTurn(await until(() => client.activeByTurn.get("turn-1")), reason);
  await until(() => client.recoveries.has(request.threadId));
  assert.equal(await client.interruptGroup(request.groupId), true);
  assert.equal((await result).code, "CANCELLED");
  assert.equal(starts.length, 1);
  assert.equal(request.qqToolContext.readCalled, true);
});

test("disabling replies during recovery stops the second attempt", async () => {
  let enabled = true;
  const { client, starts, request } = fixture({ context: { canRead: () => enabled } });
  const result = client.runTurn(request).catch((e) => e);
  await client.timeoutTurn(await until(() => client.activeByTurn.get("turn-1")), reason);
  await until(() => client.recoveries.has(request.threadId));
  enabled = false;
  assert.equal((await result).code, "CANCELLED");
  assert.equal(starts.length, 1);
});

test("missing native-tool tracking fails closed instead of replaying", async () => {
  const { client, starts, request } = fixture({ tracking: false });
  const result = client.runTurn(request).catch((e) => e);
  await client.timeoutTurn(await until(() => client.activeByTurn.get("turn-1")), reason);
  assert.equal((await result).safeToRetry, false);
  assert.equal(starts.length, 1);
});

test("interrupt audit blocks replay even when the live tool notification was lost", async () => {
  const { client, starts, request } = fixture();
  const originalRequest = client.request;
  client.request = async (method, params) => method === "turn/interrupt"
    ? { ok: true, toolAttempts: ["Bash"] } : originalRequest(method, params);
  const result = client.runTurn(request).catch((e) => e);
  await client.timeoutTurn(await until(() => client.activeByTurn.get("turn-1")), reason);
  assert.equal((await result).safeToRetry, false);
  assert.equal(starts.length, 1);
});

test("compaction keeps its independent deadline and is not blindly replayed", async () => {
  const { client, starts, request } = fixture();
  const result = client.runTurn(request).catch((e) => e);
  const active = await until(() => client.activeByTurn.get("turn-1"));
  client.handleMessage({ method: "thread/compacting", params: { threadId: request.threadId } });
  const deadline = active.compactionDeadlineAt;
  client.handleMessage({ method: "turn/progress", params: { threadId: request.threadId, turnId: active.turnId, stage: "response" } });
  assert.equal(active.compactionDeadlineAt, deadline);
  await client.timeoutTurn(active, "WorkBuddy 上下文压缩超时");
  assert.equal((await result).code, "WORKBUDDY_COMPACTION_TIMEOUT");
  assert.equal(starts.length, 1);
});

test("status labels distinguish real preprocessing, model waiting, and one recovery", () => {
  for (const [stage, label] of [["preparing_images", "处理图片"], ["prompt_sent", "等模型"], ["waiting_model", "等模型"], ["recovering", "恢复中"]]) {
    assert.equal(conversationStatus({ activeReply: { running: true }, diagnostics: { stage, finishedAtMs: null } }).short, label);
  }
  const qzone = conversationStatus({ activeReply: { running: true }, qzoneActivity: { kind: "feed", stage: "running" },
    diagnostics: { stage: "prompt_sent", finishedAtMs: null } });
  assert.equal(qzone.short, "看动态");
  assert.match(qzone.detail, /等待模型输出/);
});

function fakeBridgeChild({ failWriteCode = null } = {}) {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.kill = () => { child.killed = true; };
  const stdin = new EventEmitter();
  stdin.writable = true;
  stdin.destroyed = false;
  stdin.writableEnded = false;
  stdin.write = (payload, cb) => {
    const parsed = JSON.parse(String(payload).trim());
    if (failWriteCode) {
      queueMicrotask(() => {
        const err = Object.assign(new Error(`write ${failWriteCode}`), { code: failWriteCode });
        stdin.writable = false;
        stdin.destroyed = true;
        stdin.emit("error", err);
        cb?.(err);
      });
      return false;
    }
    cb?.();
    queueMicrotask(() => {
      if (parsed.method === "model/list") {
        child.emit("mock-response", { id: parsed.id, result: { data: [{ model: "hy4std" }], source: "live" } });
      }
    });
    return true;
  };
  child.stdin = stdin;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

test("WorkBuddyClient survives async EPIPE on child.stdin, cleans up stale bridge, and restarts once cleanly", async () => {
  const client = new WorkBuddyClient({ recoveryDelayMs: 5, idleTimeoutMs: 10_000 });
  const staleChild = fakeBridgeChild({ failWriteCode: "EPIPE" });
  const freshChild = fakeBridgeChild();
  freshChild.on("mock-response", (msg) => client.handleMessage(msg));

  let startCount = 0;
  client.child = staleChild;
  client.attachChildListeners(staleChild);
  client.initialized = true;
  client.ensureProcess = async () => {
    if (client.isChildAlive()) return;
    startCount += 1;
    client.child = freshChild;
    client.attachChildListeners(freshChild);
    client.initialized = true;
  };

  // Direct request fails fast with WORKBUDDY_BRIDGE_DISCONNECTED and clears stale child without crashing.
  await assert.rejects(
    client.request("engine/status", {}, 5000),
    (err) => err?.code === "WORKBUDDY_BRIDGE_DISCONNECTED"
  );
  assert.equal(client.child, null);
  assert.equal(client.initialized, false);
  assert.equal(client.pendingRequests.size, 0);

  // Delayed close event from an already-replaced stale child must not clobber freshChild.
  client.child = freshChild;
  client.initialized = true;
  staleChild.emit("close", 1, "SIGPIPE");
  assert.equal(client.child, freshChild);
  assert.equal(client.initialized, true);

  // When a live write hits EPIPE on first attempt, requestWithAutoRestart spawns freshChild once and succeeds.
  const brokenSecondChild = fakeBridgeChild({ failWriteCode: "EPIPE" });
  client.child = brokenSecondChild;
  client.attachChildListeners(brokenSecondChild);
  client.initialized = true;
  startCount = 0;
  const catalog = await client.listModelsCatalog({ force: true });
  assert.equal(startCount, 1);
  assert.deepEqual(catalog.data, [{ model: "hy4std" }]);
  assert.equal(client.child, freshChild);
});

test("requestWithAutoRestart retires hung bridge and retries once on idempotent control RPC timeout", async () => {
  for (const method of ["thread/resume", "model/list", "thread/loaded/list", "engine/status"]) {
    const client = new WorkBuddyClient({ recoveryDelayMs: 5, idleTimeoutMs: 10_000 });
    const hungChild = fakeBridgeChild();
    const freshChild = fakeBridgeChild();
    let startCount = 0;
    let calls = 0;

    client.child = hungChild;
    client.initialized = true;
    client.ensureProcess = async () => {
      if (client.isChildAlive()) return;
      startCount += 1;
      client.child = freshChild;
      client.initialized = true;
    };
    client.request = async (reqMethod) => {
      calls += 1;
      if (calls === 1) {
        const err = new Error(`WorkBuddy bridge request timed out: ${reqMethod}`);
        err.code = "WORKBUDDY_BRIDGE_TIMEOUT";
        throw err;
      }
      return { ok: true, method: reqMethod };
    };

    const result = await client.requestWithAutoRestart(method, { threadId: "t1" }, 50);
    assert.equal(result.ok, true);
    assert.equal(calls, 2);
    assert.equal(startCount, 1);
    assert.equal(hungChild.killed, true);
    assert.equal(client.child, freshChild);
  }

  // Non-idempotent turn/start timeouts must NOT be blindly retried.
  const client = new WorkBuddyClient({ recoveryDelayMs: 5, idleTimeoutMs: 10_000 });
  const hungChild = fakeBridgeChild();
  let startCount = 0;
  let calls = 0;
  client.child = hungChild;
  client.initialized = true;
  client.ensureProcess = async () => {
    if (client.isChildAlive()) return;
    startCount += 1;
  };
  client.request = async (reqMethod) => {
    calls += 1;
    const err = new Error(`WorkBuddy bridge request timed out: ${reqMethod}`);
    err.code = "WORKBUDDY_BRIDGE_TIMEOUT";
    throw err;
  };
  await assert.rejects(
    client.requestWithAutoRestart("turn/start", { threadId: "t1" }, 50),
    /timed out/
  );
  assert.equal(calls, 1);
  assert.equal(startCount, 0);
});

test("timeoutTurn retires this.child before killing so concurrent requests fail fast without EPIPE clobbering IDLE_TIMEOUT", async () => {
  const client = new WorkBuddyClient({ recoveryDelayMs: 5, idleTimeoutMs: 10_000 });
  const hungChild = fakeBridgeChild();
  let childAtKillTime = "not-called";
  let initializedAtKillTime = "not-called";
  let stdinWritesAfterInterrupt = 0;
  const origWrite = hungChild.stdin.write;
  let interruptSent = false;

  hungChild.stdin.write = (payload, cb) => {
    const parsed = JSON.parse(String(payload).trim());
    if (parsed.method === "turn/start") {
      cb?.();
      queueMicrotask(() => {
        client.handleMessage({ id: parsed.id, result: { turn: { id: "turn-hung", toolTracking: true } } });
      });
      return true;
    }
    if (parsed.method === "turn/interrupt") {
      interruptSent = true;
      // Simulate hung bridge ignoring turn/interrupt until timeout/rejection.
      queueMicrotask(() => {
        const pending = [...client.pendingRequests.values()][0];
        if (pending) {
          client.pendingRequests.clear();
          clearTimeout(pending.timeout);
          const err = new Error("WorkBuddy bridge request timed out: turn/interrupt");
          err.code = "WORKBUDDY_BRIDGE_TIMEOUT";
          pending.reject(err);
        }
      });
      return true;
    }
    if (interruptSent) stdinWritesAfterInterrupt += 1;
    return origWrite(payload, cb);
  };
  hungChild.kill = () => {
    childAtKillTime = client.child;
    initializedAtKillTime = client.initialized;
    hungChild.killed = true;
    setTimeout(() => hungChild.emit("close", null, "SIGTERM"), 15);
  };

  client.child = hungChild;
  client.attachChildListeners(hungChild);
  client.initialized = true;
  client.ensureProcess = async () => {};

  const turnPromise = client.runTurn({
    groupId: "group-hung",
    threadId: "thread-hung",
    prompt: "test",
    prefetchQqMessages: false,
    qqToolContext: { actionCount: 0, readCalled: true },
  }).catch((e) => e);

  const active = await until(() => client.activeByTurn.get("turn-hung"));
  const timeoutPromise = client.timeoutTurn(active, reason);

  // Concurrent control request while hungChild is retiring must NOT write to dying stdin.
  await until(() => hungChild.killed);
  assert.equal(childAtKillTime, null);
  assert.equal(initializedAtKillTime, false);
  await assert.rejects(
    client.request("thread/resume", { threadId: "other-thread" }, 1000),
    (err) => err?.code === "WORKBUDDY_BRIDGE_DISCONNECTED"
  );
  assert.equal(stdinWritesAfterInterrupt, 0);

  await timeoutPromise;
  const turnError = await turnPromise;
  assert.equal(turnError.code, "WORKBUDDY_IDLE_TIMEOUT");
  assert.equal(turnError.safeToRetry, false);
});
