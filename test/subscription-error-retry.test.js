import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SubscriptionStore } from "../src/storage/subscription-store.js";

async function createTestStore(initialIso = "2026-12-01T10:00:00.000Z") {
  const dir = await mkdtemp(join(tmpdir(), "sub-error-retry-"));
  const filePath = join(dir, "subscriptions.json");
  let now = new Date(initialIso);
  const store = new SubscriptionStore({ filePath, clock: () => now });
  await store.init();
  return {
    dir,
    filePath,
    store,
    getNow: () => now,
    setNow: (isoOrDate) => {
      now = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    },
    advanceMs: (ms) => {
      now = new Date(now.getTime() + ms);
    }
  };
}

async function seedDueSubscription(ctx, {
  targetType = "group",
  targetId = "200001",
  sourceGroupId = "300001",
  messageId = "msg-1",
  text = "放假通知"
} = {}) {
  const { subscription } = await ctx.store.upsertSubscription({
    targetType,
    targetId,
    sourceGroupId,
    collectionDelayMinutes: 0.1
  });
  await ctx.store.appendSourceMessage({
    groupId: sourceGroupId,
    messageId,
    senderId: "100000003",
    senderName: "班长",
    senderRole: "admin",
    text,
    timestamp: ctx.getNow().toISOString()
  });
  ctx.advanceMs(10_000);
  return subscription;
}

test("failClaims sets lastError and lastErrorAt, exposes them publicly, and persists across reload", async () => {
  const ctx = await createTestStore("2026-12-01T10:00:00.000Z");
  try {
    const sub = await seedDueSubscription(ctx);
    const claims = await ctx.store.claimForTarget("group", "200001");
    assert.equal(claims.length, 1);

    ctx.setNow("2026-12-01T10:05:30.000Z");
    await ctx.store.failClaims(claims, new Error("模型调用超时"));

    const [listed] = ctx.store.listSubscriptions({ targetType: "group", targetId: "200001" });
    assert.equal(listed.id, sub.id);
    assert.equal(listed.state.lastError, "模型调用超时");
    assert.equal(listed.state.lastErrorAt, "2026-12-01T10:05:30.000Z");

    const sources = ctx.store.publicSources({}, {});
    assert.equal(sources["300001"].subscriberProgress[0].lastError, "模型调用超时");
    assert.equal(sources["300001"].subscriberProgress[0].lastErrorAt, "2026-12-01T10:05:30.000Z");

    // Reload from disk and confirm normalization preserves lastError + lastErrorAt
    const reloaded = new SubscriptionStore({ filePath: ctx.filePath, clock: () => ctx.getNow() });
    await reloaded.init();
    const [reloadedSub] = reloaded.listSubscriptions({ targetType: "group", targetId: "200001" });
    assert.equal(reloadedSub.state.lastError, "模型调用超时");
    assert.equal(reloadedSub.state.lastErrorAt, "2026-12-01T10:05:30.000Z");

    // Orphaned lastErrorAt without lastError normalizes to null on load
    const raw = JSON.parse(await readFile(ctx.filePath, "utf8"));
    raw.subscriptions[sub.id].state.lastError = null;
    raw.subscriptions[sub.id].state.lastErrorAt = "2026-12-01T10:05:30.000Z";
    await writeFile(ctx.filePath, JSON.stringify(raw, null, 2));
    const normalized = new SubscriptionStore({ filePath: ctx.filePath, clock: () => ctx.getNow() });
    await normalized.init();
    const [normalizedSub] = normalized.listSubscriptions({ targetType: "group", targetId: "200001" });
    assert.equal(normalizedSub.state.lastError, null);
    assert.equal(normalizedSub.state.lastErrorAt, null);
  } finally {
    await rm(ctx.dir, { recursive: true, force: true });
  }
});

test("failClaims keeps lastError and lastErrorAt null on transient turn collision and sets backoff", async () => {
  const ctx = await createTestStore("2026-12-01T10:00:00.000Z");
  try {
    const sub = await seedDueSubscription(ctx);
    const claims = await ctx.store.claimForTarget("group", "200001");
    assert.equal(claims.length, 1);

    await ctx.store.failClaims(claims, new Error("目标 200001 已有进行中的轮次"));
    const [listed] = ctx.store.listSubscriptions({ targetType: "group", targetId: "200001" });
    assert.equal(listed.state.lastError, null);
    assert.equal(listed.state.lastErrorAt, null);
    assert.deepEqual(ctx.store.dueAutoTargets(), []);

    // retrySubscription clears the in-memory transient retry backoff immediately
    const retried = await ctx.store.retrySubscription(sub.id);
    assert.equal(retried.hadError, false);
    assert.equal(retried.subscription.state.lastError, null);
    assert.equal(retried.subscription.state.lastErrorAt, null);
    assert.deepEqual(ctx.store.dueAutoTargets(), ["group:200001"]);
  } finally {
    await rm(ctx.dir, { recursive: true, force: true });
  }
});

test("completeClaims, retryFailedForTarget, retryRateLimitedForTarget, retrySubscription, and resetSubscriptionAt clear lastError and lastErrorAt", async () => {
  const ctx = await createTestStore("2026-12-01T10:00:00.000Z");
  try {
    // 1. retryFailedForTarget clears both
    const sub1 = await seedDueSubscription(ctx, { targetId: "200001", sourceGroupId: "300001", messageId: "m-1" });
    let claims = await ctx.store.claimForTarget("group", "200001");
    ctx.setNow("2026-12-01T10:02:00.000Z");
    await ctx.store.failClaims(claims, new Error("上游网络断开"));
    assert.equal(ctx.store.listSubscriptions({ targetId: "200001" })[0].state.lastErrorAt, "2026-12-01T10:02:00.000Z");

    const count = await ctx.store.retryFailedForTarget("group", "200001");
    assert.equal(count, 1);
    let [afterTargetRetry] = ctx.store.listSubscriptions({ targetId: "200001" });
    assert.equal(afterTargetRetry.state.lastError, null);
    assert.equal(afterTargetRetry.state.lastErrorAt, null);

    // 2. completeClaims clears both
    claims = await ctx.store.claimForTarget("group", "200001");
    ctx.store.state.subscriptions[sub1.id].state.lastError = "临时错误";
    ctx.store.state.subscriptions[sub1.id].state.lastErrorAt = "2026-12-01T10:03:00.000Z";
    await ctx.store.completeClaims(claims);
    const [afterComplete] = ctx.store.listSubscriptions({ targetId: "200001" });
    assert.equal(afterComplete.state.lastError, null);
    assert.equal(afterComplete.state.lastErrorAt, null);

    // 3. retryRateLimitedForTarget clears both
    const sub2 = await seedDueSubscription(ctx, { targetId: "200002", sourceGroupId: "300002", messageId: "m-2" });
    claims = await ctx.store.claimForTarget("group", "200002");
    await ctx.store.failClaims(claims, new Error("HTTP 429 rate limit until 2026-12-01 18:10:00 UTC+8"));
    assert.ok(ctx.store.listSubscriptions({ targetId: "200002" })[0].state.lastErrorAt);
    const rateLimitedCount = await ctx.store.retryRateLimitedForTarget("group", "200002");
    assert.equal(rateLimitedCount, 1);
    assert.equal(ctx.store.listSubscriptions({ targetId: "200002" })[0].state.lastError, null);
    assert.equal(ctx.store.listSubscriptions({ targetId: "200002" })[0].state.lastErrorAt, null);

    // 4. resetSubscriptionAt (via disabling subscription) clears both
    claims = await ctx.store.claimForTarget("group", "200002");
    await ctx.store.failClaims(claims, new Error("再次失败"));
    assert.ok(ctx.store.listSubscriptions({ targetId: "200002" })[0].state.lastErrorAt);
    await ctx.store.upsertSubscription({
      id: sub2.id,
      targetType: "group",
      targetId: "200002",
      sourceGroupId: "300002",
      enabled: false
    });
    const [afterReset] = ctx.store.listSubscriptions({ targetId: "200002" });
    assert.equal(afterReset.state.lastError, null);
    assert.equal(afterReset.state.lastErrorAt, null);
  } finally {
    await rm(ctx.dir, { recursive: true, force: true });
  }
});

test("retrySubscription handles missing/disabled IDs and isolates single-subscription retry", async () => {
  const ctx = await createTestStore("2026-12-01T10:00:00.000Z");
  try {
    // Missing ID returns null
    assert.equal(await ctx.store.retrySubscription("non-existent-id"), null);

    // Two failed subscriptions on the same target
    const subA = await seedDueSubscription(ctx, {
      targetType: "private",
      targetId: "100000001",
      sourceGroupId: "300011",
      messageId: "m-a"
    });
    const claimA = await ctx.store.claimForTarget("private", "100000001");
    await ctx.store.failClaims(claimA, new Error("源群 A 失败"));

    const subB = await seedDueSubscription(ctx, {
      targetType: "private",
      targetId: "100000001",
      sourceGroupId: "300012",
      messageId: "m-b"
    });
    const claimB = await ctx.store.claimForTarget("private", "100000001");
    assert.equal(claimB.length, 1);
    assert.equal(claimB[0].subscriptionId, subB.id);
    await ctx.store.failClaims(claimB, new Error("源群 B 失败"));

    // Neither is due while both have lastError
    assert.deepEqual(ctx.store.dueAutoTargets(), []);

    // Retry ONLY subB
    const retryResult = await ctx.store.retrySubscription(subB.id);
    assert.equal(retryResult.hadError, true);
    assert.equal(retryResult.subscription.id, subB.id);
    assert.equal(retryResult.subscription.state.lastError, null);
    assert.equal(retryResult.subscription.state.lastErrorAt, null);

    // Target is now due, and claimForTarget claims ONLY subB (leaving subA failed)
    assert.deepEqual(ctx.store.dueAutoTargets(), ["private:100000001"]);
    const nextClaim = await ctx.store.claimForTarget("private", "100000001");
    assert.equal(nextClaim.length, 1);
    assert.equal(nextClaim[0].subscriptionId, subB.id);

    const subAState = ctx.store.listSubscriptions({ targetType: "private", targetId: "100000001" })
      .find((item) => item.id === subA.id)?.state;
    assert.equal(subAState.lastError, "源群 A 失败");
    assert.ok(subAState.lastErrorAt);

    // Disabled subscription rejects with 409
    await ctx.store.releaseClaims(nextClaim);
    await ctx.store.upsertSubscription({
      id: subB.id,
      targetType: "private",
      targetId: "100000001",
      sourceGroupId: "300012",
      enabled: false
    });
    await assert.rejects(
      () => ctx.store.retrySubscription(subB.id),
      (error) => error?.statusCode === 409 && error?.code === "SUBSCRIPTION_DISABLED"
    );
  } finally {
    await rm(ctx.dir, { recursive: true, force: true });
  }
});

test("server.js exposes single-subscription retry endpoint and emits SSE event on subscription retries", async () => {
  const serverSource = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  assert.ok(serverSource.includes("/^\\/api\\/qq\\/subscriptions\\/([^/]+)\\/retry$/"));
  assert.match(serverSource, /subscriptionStore\.retrySubscription\(id\)/u);
  const eventMatches = serverSource.match(/type:\s*"subscription-retry-requested"/gu) || [];
  assert.ok(eventMatches.length >= 2, "Expected subscription-retry-requested event in both target and subscription retry routes");
});
