import assert from "node:assert/strict";
import { test } from "node:test";
import { collectTargetErrors, conversationStatus, failedSubscriptionsForTarget } from "../modules/web-console/public/client-status.js";

test("sticker maintenance queue remains visible without daily style state", () => {
  const status = conversationStatus({ pendingTrigger: { reason: "mention" }, pendingCount: 2 }, {
    taskGate: { blocked: true },
    qq: { stickers: { curation: { status: "running" } } }
  });
  assert.equal(status.short, "排队中");
  assert.match(status.detail, /等待表情筛选/u);
  assert.doesNotMatch(status.detail, /人格总结/u);
});

test("an unblocked pending trigger is not shown as maintenance work", () => {
  const status = conversationStatus({ pendingTrigger: { reason: "mention" }, pendingCount: 2 }, {
    taskGate: { blocked: false }
  });
  assert.equal(status.short, "2");
});

test("failedSubscriptionsForTarget returns enabled subscriptions with non-empty lastError", () => {
  const failed = failedSubscriptionsForTarget({
    subscriptions: [
      { id: "sub-1", sourceGroupName: "教务通知群", enabled: true, state: { lastError: "模型超时" } },
      { id: "sub-2", sourceGroupName: "社团群", enabled: true, state: { lastError: "   " } },
      { id: "sub-3", sourceGroupName: "停用群", enabled: false, state: { lastError: "旧错误" } },
      { id: "sub-4", sourceGroupName: "默认启用群", state: { lastError: "限流", lastErrorAt: "2026-12-01T16:00:00.000Z" } },
      { id: "sub-5", sourceGroupName: "正常群", enabled: true, state: { lastError: null } }
    ]
  });
  assert.deepEqual(failed.map((sub) => sub.id), ["sub-1", "sub-4"]);
});

test("conversationStatus surfaces subscription-only failures instead of idle", () => {
  const status = conversationStatus({
    pendingCount: 0,
    lastError: null,
    subscriptions: [
      { id: "sub-1", sourceGroupId: "10001", sourceGroupName: "年级通知群", enabled: true, state: { pendingCount: 3, lastError: "请求超时" } }
    ]
  });
  assert.equal(status.tone, "error");
  assert.equal(status.short, "订阅失败");
  assert.match(status.detail, /年级通知群/u);

  const multi = conversationStatus({
    pendingCount: 0,
    subscriptions: [
      { id: "sub-1", sourceGroupId: "10001", sourceGroupName: "通知群A", enabled: true, state: { lastError: "错误A" } },
      { id: "sub-2", sourceGroupId: "10002", sourceGroupName: "通知群B", enabled: true, state: { lastError: "错误B" } }
    ]
  });
  assert.equal(multi.tone, "error");
  assert.equal(multi.short, "订阅失败");
  assert.match(multi.detail, /2 个订阅/u);

  const mirrored = conversationStatus({
    pendingCount: 0,
    lastError: "模型限流",
    subscriptions: [
      { id: "sub-1", sourceGroupId: "10001", sourceGroupName: "年级通知群", enabled: true, state: { lastError: "模型限流" } }
    ]
  });
  assert.equal(mirrored.tone, "error");
  assert.equal(mirrored.short, "订阅失败");
  assert.match(mirrored.detail, /年级通知群/u);

  const distinct = conversationStatus({
    pendingCount: 0,
    lastError: "普通回复失败",
    subscriptions: [
      { id: "sub-1", sourceGroupId: "10001", sourceGroupName: "年级通知群", enabled: true, state: { lastError: "模型限流" } }
    ]
  });
  assert.equal(distinct.tone, "error");
  assert.equal(distinct.short, "失败");
  assert.match(distinct.detail, /本轮及 1 个订阅失败/u);
});

test("conversationStatus flags failedDelivery and lets active running override stale errors", () => {
  const deliveryFailed = conversationStatus({
    pendingCount: 0,
    lastError: null,
    failedDelivery: { failedAt: "2026-12-01T16:00:00.000Z", trigger: "subscription_auto" }
  });
  assert.equal(deliveryFailed.tone, "error");
  assert.equal(deliveryFailed.short, "发送失败");

  const running = conversationStatus({
    activeReply: { running: true, trigger: "subscription_auto" },
    subscriptions: [{ id: "sub-1", sourceGroupName: "通知群", enabled: true, state: { lastError: "旧错误" } }]
  });
  assert.equal(running.tone, "running");
  assert.equal(running.short, "生成中");
});

test("collectTargetErrors deduplicates conversation lastError identical to subscription error", () => {
  const sameError = collectTargetErrors({
    lastError: "模型限流",
    subscriptions: [
      { id: "sub-1", sourceGroupName: "通知群", enabled: true, state: { lastError: "模型限流" } }
    ]
  });
  assert.equal(sameError.hasErrors, true);
  assert.equal(sameError.failedSubscriptions.length, 1);
  assert.equal(sameError.conversationError, "");

  const distinctError = collectTargetErrors({
    lastError: "QQ 发送失败",
    failedDelivery: { failedAt: "2026-12-01T16:00:00.000Z" },
    subscriptions: [
      { id: "sub-1", sourceGroupName: "通知群", enabled: true, state: { lastError: "模型限流" } }
    ]
  });
  assert.equal(distinctError.hasErrors, true);
  assert.equal(distinctError.failedSubscriptions.length, 1);
  assert.equal(distinctError.conversationError, "QQ 发送失败");
  assert.ok(distinctError.failedDelivery);
});
