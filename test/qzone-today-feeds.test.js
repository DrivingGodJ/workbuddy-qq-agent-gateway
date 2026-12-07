import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLiveConversationTools } from "../src/qq/live-conversation.js";
import { OneBotClient } from "../src/qq/onebot-client.js";
import { QzoneCoordinator, normalizeFeeds, normalizeQzoneDetailComments, parseEngagementDecisions, parseQzoneFeedHtml } from "../src/qq/qzone-coordinator.js";
import { QzoneStore, reconcileLocalBotPosts } from "../src/qq/qzone-store.js";
import { OWNER_QQ_ID, THREAD_INSTRUCTIONS_REVISION, currentPermissionNotice, gatewaySystemInstructions, isOwnerAuthorizedTrigger, sandboxForTrigger } from "../src/security/policy.js";
import { HomeAssistantClient, homeAssistantRequest } from "../src/automation/home-assistant.js";
import { SessionStore } from "../src/storage/session-store.js";
import { normalizeOneBotGroupPoke } from "../src/qq/message-normalizer.js";
import { QqMessageReader } from "../src/qq/message-reader.js";

test("parseQzoneFeedHtml & normalizeFeeds extract text, images, likes, friend & bot comments, and drop ads", () => {
  const sampleHtml = `
    <div class="f-info">今天天气不错<br/>晚上去操场散步</div>
    <div class="f-ct">
      <div class="img-box"><img src="https://photo.store.qq.com/pic1.jpg" /><img src="https://qzonestyle.gtimg.cn/qzone/em/e1.gif" /></div>
    </div>
    <div class="f-like-list f-like _likeInfo" likeinfo="3">
      <a data-islike="1" data-likecnt="3"></a>
      <div class="user-list"><a class="item q_namecard" link="nameCard_100000002 des_100000002">老代</a></div>
    </div>
    <div class="mod-comments">
      <ul>
        <li class="comments-item bor3" data-type="commentroot" data-tid="1" data-uin="100000003" data-nick="小明">
          <div class="comments-item-bd"><div class="comments-content"><a class="nickname">小明</a>&nbsp; : 一起啊<div class="comments-op"><span class="state">18:10</span></div></div></div>
        </li>
        <li class="comments-item bor3" data-type="commentroot" data-tid="2" data-uin="100000002" data-nick="老代">
          <div class="comments-item-bd"><div class="comments-content"><a class="nickname">老代</a>&nbsp; : 顺路捎杯柠檬茶<div class="comments-op"><span class="state">18:15</span></div></div></div>
        </li>
      </ul>
    </div>
  `;

  const parsed = parseQzoneFeedHtml(sampleHtml, { agentQqId: "100000002" });
  assert.equal(parsed.bodyText, "今天天气不错 晚上去操场散步");
  assert.equal(parsed.likeCount, 3);
  assert.equal(parsed.botLiked, true);
  assert.equal(parsed.imageCount, 1);
  assert.deepEqual(parsed.imageUrls, ["https://photo.store.qq.com/pic1.jpg"]);
  assert.equal(parsed.comments.length, 2);
  assert.equal(parsed.comments[0].isBot, false);
  assert.equal(parsed.comments[0].content, "一起啊");
  assert.equal(parsed.comments[0].timeText, "18:10");
  assert.equal(parsed.comments[1].isBot, true);
  assert.equal(parsed.comments[1].content, "顺路捎杯柠檬茶");
  assert.equal(parsed.comments[1].timeText, "18:15");

  const normalized = normalizeFeeds([
    { uin: 0, key: "advertisement_outlink_0", time: 1_795_514_000, html: '<div class="f-info">广告</div>' },
    { uin: 100000001, key: "feed_1", nickname: "好友A", time: 1_795_514_400, html: sampleHtml }
  ], { agentQqId: "100000002" });

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].id, "100000001:feed_1");
  assert.equal(normalized[0].comments.length, 2);
  assert.equal(normalized[0].botLiked, true);
});

test("QzoneStore keeps today-only feeds & bot comments, dedupes re-scans, and prunes next day", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qzone-today-test-"));
  let currentNow = new Date("2026-11-24T13:05:00+08:00");
  try {
    const store = new QzoneStore({
      filePath: join(dir, "qzone.json"),
      clock: () => currentNow,
      agentQqId: "100000002",
      agentNameProvider: () => "老代"
    });
    await store.init();

    await store.recordScannedFeeds([
      {
        id: "100000001:tid_today",
        uin: "100000001",
        tid: "tid_today",
        nickname: "好友A",
        timeMs: Date.parse("2026-11-24T12:15:00+08:00"),
        text: "午饭真香",
        likeCount: 2,
        botLiked: false,
        imageCount: 1,
        imageUrls: ["https://photo.store.qq.com/lunch.jpg"],
        comments: []
      },
      {
        id: "100000001:tid_old",
        uin: "100000001",
        tid: "tid_old",
        nickname: "好友A",
        timeMs: Date.parse("2026-11-22T10:00:00+08:00"),
        text: "前天的动态",
        comments: []
      }
    ], { markScannedToday: false });

    await store.recordBotEngagement({
      uin: "100000001",
      tid: "tid_today",
      type: "comment",
      content: "看起来确实不错"
    });
    await store.recordBotEngagement({
      uin: "100000001",
      tid: "tid_today",
      type: "like"
    });
    await store.recordBotPost({ content: "我也刚发了一条测试动态", imageCount: 0 });

    // Re-scan where HTML now includes the bot comment — must deduplicate cleanly
    await store.recordScannedFeeds([
      {
        id: "100000001:tid_today",
        uin: "100000001",
        tid: "tid_today",
        nickname: "好友A",
        timeMs: Date.parse("2026-11-24T12:15:00+08:00"),
        text: "午饭真香",
        likeCount: 3,
        botLiked: true,
        comments: [
          { id: "c:1", uin: "100000002", nickname: "老代", content: "看起来确实不错", timeText: "13:05", isBot: true }
        ]
      }
    ], { markScannedToday: false });

    const todayState = store.publicState();
    assert.equal(todayState.todayDate, "2026-11-24");
    assert.equal(todayState.todayFeeds.length, 2);
    const commentedFeed = todayState.todayFeeds.find((item) => item.tid === "tid_today");
    assert.equal(commentedFeed.botLiked, true);
    assert.equal(commentedFeed.comments.length, 1);
    assert.equal(commentedFeed.comments[0].isBot, true);

    // Roll clock to next day in Asia/Shanghai -> stale entries auto-pruned
    currentNow = new Date("2026-11-25T00:05:00+08:00");
    await store.pruneExpired();
    const nextDayState = store.publicState();
    assert.equal(nextDayState.todayDate, "2026-11-25");
    assert.equal(nextDayState.todayFeeds.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("QzoneCoordinator.refreshTodayFeeds pulls today items and filters previous days", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qzone-coord-today-"));
  const fixedNow = new Date("2026-11-24T15:00:00+08:00");
  try {
    const store = new QzoneStore({
      filePath: join(dir, "qzone.json"),
      clock: () => fixedNow,
      agentQqId: "100000002",
      agentNameProvider: () => "老代"
    });
    await store.init();
    const oneBot = new OneBotClient({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          retcode: 0,
          data: {
            has_more: false,
            feeds: [
              {
                uin: 100000001,
                key: "today_feed_1",
                nickname: "Owner",
                time: Math.floor(Date.parse("2026-11-24T10:30:00+08:00") / 1000),
                html: '<div class="f-info">今日第一条</div>'
              },
              {
                uin: 100000001,
                key: "yesterday_feed_1",
                nickname: "Owner",
                time: Math.floor(Date.parse("2026-11-23T23:50:00+08:00") / 1000),
                html: '<div class="f-info">昨天的动态</div>'
              }
            ]
          }
        })
      })
    });

    const coordinator = new QzoneCoordinator({
      store,
      oneBot,
      clock: () => fixedNow
    });
    const refreshed = await coordinator.refreshTodayFeeds();
    assert.equal(refreshed.todayFeeds.length, 1);
    assert.equal(refreshed.todayFeeds[0].tid, "today_feed_1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parseQzoneFeedHtml & normalizeFeeds keep pure-image / no-text feeds clean without chrome leakage", () => {
  const emptyInfoHtml = `
    <div class="f-single">
      <div class="f-single-top"><div class="f-user-info"><a class="f-name">好友A</a><span>12:00</span></div></div>
      <div class="f-info"></div>
      <div class="f-ct"><div class="img-box"><img src="https://photo.store.qq.com/pure1.jpg" /></div></div>
      <div class="f-op-wrap"><a href="javascript:;">赞</a><a href="javascript:;">评论</a><a href="javascript:;">转发</a></div>
      <div class="f-like-list f-like _likeInfo" likeinfo="2"><div class="user-list">张三、李四 等觉得很赞</div></div>
      <div class="mod-comments"><ul><li class="comments-item" data-type="commentroot" data-tid="1" data-uin="100000003"><div class="comments-content"><a class="nickname">小明</a> : 好看</div></li></ul></div>
    </div>
  `;
  const parsedWithEmptyInfo = parseQzoneFeedHtml(emptyInfoHtml, { agentQqId: "100000002" });
  assert.equal(parsedWithEmptyInfo.hasHtmlCard, true);
  assert.equal(parsedWithEmptyInfo.bodyText, "");
  assert.equal(parsedWithEmptyInfo.imageCount, 1);
  assert.deepEqual(parsedWithEmptyInfo.imageUrls, ["https://photo.store.qq.com/pure1.jpg"]);

  const noInfoHtml = `
    <div class="f-single">
      <div class="f-single-top"><div class="f-user-info"><a class="f-name">好友B</a><span>13:00</span></div></div>
      <div class="f-ct"><div class="img-box"><img src="https://photo.store.qq.com/pure2.jpg" /></div></div>
      <div class="f-detail"><a href="javascript:;">来自 iPhone</a></div>
      <div class="f-op-wrap"><a href="javascript:;">赞</a><a href="javascript:;">评论</a><a href="javascript:;">转发</a></div>
      <div class="f-like-list f-like"><div class="user-list">王五、赵六 等觉得很赞</div></div>
    </div>
  `;
  const parsedNoInfo = parseQzoneFeedHtml(noInfoHtml, { agentQqId: "100000002" });
  assert.equal(parsedNoInfo.hasHtmlCard, true);
  assert.equal(parsedNoInfo.bodyText, "");
  assert.equal(parsedNoInfo.imageCount, 1);

  const normalized = normalizeFeeds([
    { uin: 100000001, key: "pure_1", nickname: "好友A", time: 1_795_514_400, html: emptyInfoHtml },
    { uin: 100000003, key: "pure_2", nickname: "好友B", time: 1_795_514_500, html: noInfoHtml },
    { uin: 100000004, key: "plain_1", nickname: "好友C", time: 1_795_514_600, content: "纯文本内容 <b>加粗</b>" }
  ], { agentQqId: "100000002" });
  assert.equal(normalized[0].text, "");
  assert.equal(normalized[1].text, "");
  assert.equal(normalized[2].text, "纯文本内容 加粗");
});

test("QzoneCoordinator.publish uses server tid when available and QzoneStore reconciles local_* duplicates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qzone-reconcile-"));
  let currentNow = new Date("2026-11-24T12:00:00+08:00");
  try {
    const filePath = join(dir, "qzone.json");
    const store = new QzoneStore({
      filePath,
      clock: () => currentNow,
      agentQqId: "100000002",
      agentNameProvider: () => "老代"
    });
    await store.init();

    // 1. Server returns real tid -> no local_* duplicate created
    const oneBotWithTid = new OneBotClient({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ status: "ok", retcode: 0, data: { tid: "real_tid_100" } })
      })
    });
    const coordinator = new QzoneCoordinator({ store, oneBot: oneBotWithTid, clock: () => currentNow });
    await coordinator.publish({ content: "带真实tid的说说", images: [] });
    let state = store.publicState();
    assert.equal(state.todayFeeds.length, 1);
    assert.equal(state.todayFeeds[0].tid, "real_tid_100");

    // 2. Fallback local_* bot post reconciles with scanned real bot post (whitespace/[图片]/truncated prefix)
    await store.recordBotPost({ content: "今天在校园拍到超好看的晚霞\n心情很好", imageCount: 1 });
    currentNow = new Date("2026-11-24T12:01:00+08:00");
    // Rapid duplicate local_* within 2 minutes collapses cleanly
    await store.recordBotPost({ content: "今天在校园拍到超好看的晚霞 心情很好", imageCount: 1 });
    assert.equal(store.publicState().todayFeeds.filter((f) => f.tid.startsWith("local_")).length, 1);

    await store.recordScannedFeeds([
      {
        id: "100000002:real_tid_200",
        uin: "100000002",
        tid: "real_tid_200",
        nickname: "老代",
        timeMs: Date.parse("2026-11-24T12:02:00+08:00"),
        text: "今天在校园拍到超好看的晚霞... [图片]",
        imageCount: 1,
        imageUrls: ["https://photo.store.qq.com/sunset.jpg"],
        likeCount: 5,
        isBotPost: true,
        comments: [{ id: "100000003:1:0", uin: "100000003", nickname: "小明", content: "真好看", isBot: false }]
      }
    ]);
    state = store.publicState();
    assert.equal(state.todayFeeds.length, 2);
    const merged = state.todayFeeds.find((f) => f.tid === "real_tid_200");
    assert.ok(merged);
    assert.equal(merged.likeCount, 5);
    assert.deepEqual(merged.imageUrls, ["https://photo.store.qq.com/sunset.jpg"]);
    assert.equal(merged.comments.length, 1);
    assert.equal(merged.text, "今天在校园拍到超好看的晚霞\n心情很好");
    assert.equal(state.todayFeeds.some((f) => f.tid.startsWith("local_")), false);

    // 3. init() also reconciles stale local_* entries persisted on disk
    const rawOnDisk = JSON.parse(await readFile(filePath, "utf8"));
    rawOnDisk.todayFeeds.push({
      id: "100000002:local_99999",
      uin: "100000002",
      tid: "local_99999",
      nickname: "老代",
      timeMs: Date.parse("2026-11-24T12:00:30+08:00"),
      text: "带真实tid的说说",
      isBotPost: true,
      dayKey: "2026-11-24",
      comments: [{ id: "c:local", uin: "100000005", nickname: "小红", content: "赞", isBot: false }]
    });
    await writeFile(filePath, JSON.stringify(rawOnDisk, null, 2));
    const reloadedStore = new QzoneStore({ filePath, clock: () => currentNow, agentQqId: "100000002" });
    await reloadedStore.init();
    const reloaded = reloadedStore.publicState();
    assert.equal(reloaded.todayFeeds.filter((f) => f.tid.startsWith("local_")).length, 0);
    assert.equal(reloaded.todayFeeds.find((f) => f.tid === "real_tid_100").comments.length, 1);
    assert.equal(reconcileLocalBotPosts([], "100000002").length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parseQzoneFeedHtml detects replies to bot comments, readUnseenFeeds restricts replies to page 1, and replies obey cap & -10004 fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qzone-replies-"));
  const fixedNow = new Date("2026-11-24T18:30:00+08:00");
  try {
    const friendFeedHtml = `
      <div class="f-info">周末去爬山</div>
      <div class="f-ct"><div class="img-box"><img src="https://photo.store.qq.com/hill.jpg" /></div></div>
      <div class="mod-comments"><ul>
        <li class="comments-item bor3" data-type="commentroot" data-tid="10" data-uin="100000002" data-nick="老代">
          <div class="comments-item-bd"><div class="comments-content"><a class="nickname">老代</a> : 注意防晒<div class="comments-op"><span class="state">18:00</span></div></div></div>
          <div class="mod-comments-sub"><ul>
            <li class="comments-item bor3" data-type="replyroot" data-tid="11" data-uin="100000003" data-nick="小明">
              <div class="comments-item-bd"><div class="comments-content"><a class="nickname">小明</a> 回复 <a href="https://user.qzone.qq.com/100000002" link="nameCard_100000002">老代</a> : 收到啦<div class="comments-op"><span class="state">18:05</span></div></div></div>
            </li>
            <li class="comments-item bor3" data-type="replyroot" data-tid="12" data-uin="100000004" data-nick="小红">
              <div class="comments-item-bd"><div class="comments-content"><a class="nickname">小红</a> 回复 <a href="https://user.qzone.qq.com/100000003" link="nameCard_100000003">小明</a> : 我也去<div class="comments-op"><span class="state">18:06</span></div></div></div>
            </li>
            <li class="comments-item bor3" data-type="replyroot" data-tid="13" data-uin="100000005" data-nick="阿强">
              <div class="comments-item-bd"><div class="comments-content"><a class="nickname">阿强</a> : 没写回复前缀但在bot楼下<div class="comments-op"><span class="state">18:07</span></div></div></div>
            </li>
          </ul></div>
        </li>
      </ul></div>
    `;
    const parsed = parseQzoneFeedHtml(friendFeedHtml, { agentQqId: "100000002" });
    assert.equal(parsed.comments.length, 4);
    assert.equal(parsed.comments[0].isBot, true);
    assert.equal(parsed.comments[0].commentTid, "10");
    assert.equal(parsed.comments[1].repliesToBot, true);
    assert.equal(parsed.comments[1].replyToUin, "100000002");
    assert.equal(parsed.comments[1].parentCommentId, parsed.comments[0].id);
    assert.equal(parsed.comments[2].repliesToBot, false);
    assert.equal(parsed.comments[2].replyToUin, "100000003");
    assert.equal(parsed.comments[3].repliesToBot, true);

    const botPostHtml = `
      <div class="f-info">今天发个自拍</div>
      <div class="mod-comments"><ul>
        <li class="comments-item bor3" data-type="commentroot" data-tid="20" data-uin="100000003" data-nick="小明">
          <div class="comments-item-bd"><div class="comments-content"><a class="nickname">小明</a> : 帅气<div class="comments-op"><span class="state">18:10</span></div></div></div>
        </li>
      </ul></div>
    `;

    const store = new QzoneStore({
      filePath: join(dir, "qzone.json"),
      clock: () => fixedNow,
      agentQqId: "100000002",
      agentNameProvider: () => "老代"
    });
    await store.init();
    // Mark checkpoint before feed times, and mark friendFeed already seen (timeMs older than since to also test seen older feed!)
    const sinceMs = Date.parse("2026-11-24T18:20:00+08:00");
    await store.markFeeds(["100000001:friend_tid_1"], { newestFeed: { id: "100000001:friend_tid_1", timeMs: sinceMs } });

    const commentCalls = [];
    const oneBot = new OneBotClient({
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body);
        if (url.endsWith("/get_qzone_feeds")) {
          if (body.page_num === 1) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                retcode: 0,
                data: {
                  has_more: true,
                  feeds: [
                    { uin: 100000002, key: "bot_tid_1", nickname: "老代", time: Math.floor(Date.parse("2026-11-24T18:25:00+08:00") / 1000), html: botPostHtml },
                    { uin: 100000001, key: "friend_tid_1", nickname: "好友A", time: Math.floor(Date.parse("2026-11-24T18:22:00+08:00") / 1000), html: friendFeedHtml }
                  ]
                }
              })
            };
          }
          // Page 2 contains a reply-to-bot comment that MUST NOT emit newRepliesToBot
          return {
            ok: true,
            status: 200,
            json: async () => ({
              retcode: 0,
              data: {
                has_more: false,
                feeds: [
                  { uin: 100000001, key: "friend_page2_seen", nickname: "好友P2", time: Math.floor(Date.parse("2026-11-24T17:00:00+08:00") / 1000), html: friendFeedHtml }
                ]
              }
            })
          };
        }
        if (url.endsWith("/comment_qzone")) {
          commentCalls.push(body);
          if (body.comment_id) {
            return { ok: false, status: 400, json: async () => ({ status: "failed", retcode: -10004, wording: "参数错误" }) };
          }
          return { ok: true, status: 200, json: async () => ({ status: "ok", retcode: 0 }) };
        }
        return { ok: true, status: 200, json: async () => ({ status: "ok", retcode: 0 }) };
      }
    });

    const coordinator = new QzoneCoordinator({ store, oneBot, clock: () => fixedNow });
    const scanResult = await coordinator.readUnseenFeeds();
    assert.equal(scanResult.fresh.length, 2);
    const resurfacedFriend = scanResult.fresh.find((f) => f.tid === "friend_tid_1");
    const resurfacedBotPost = scanResult.fresh.find((f) => f.tid === "bot_tid_1");
    assert.equal(resurfacedFriend.reviewReason, "reply_to_bot");
    assert.equal(resurfacedFriend.newRepliesToBot.length, 2);
    assert.equal(resurfacedFriend.imageCount, 1);
    assert.equal(resurfacedBotPost.reviewReason, "reply_to_bot");
    assert.equal(resurfacedBotPost.isBotPost, true);
    assert.equal(resurfacedBotPost.newRepliesToBot.length, 1);
    // Page 2 feed must not emit newRepliesToBot or observedReplyKeys
    assert.equal(scanResult.fresh.some((f) => f.tid === "friend_page2_seen"), false);
    assert.equal(scanResult.observedReplyKeys.some((k) => k.includes("friend_page2_seen")), false);

    // live-conversation read_qzone_feeds exposes full feed + newRepliesToBot and preserves qzoneFeeds for image fetch
    const liveStore = {
      snapshot: () => ({ pendingMessages: [], agentConfig: { calendarRemindersEnabled: false } }),
      assertReplyEnabled() {}
    };
    const scheduledTools = createLiveConversationTools({
      store: liveStore,
      targetId: "20001",
      targetType: "group",
      oneBot,
      qzone: coordinator,
      qzoneActions: {
        readFeeds: async () => ({ pageNum: 1, hasMore: false, feeds: scanResult.fresh }),
        engageFeed: async ({ feed, type, content, replyToCommentId }) => {
          const parsedActions = parseEngagementDecisions(JSON.stringify({
            actions: [{ type, uin: feed.uin, tid: feed.tid, content, ...(replyToCommentId ? { replyToCommentId } : {}) }]
          }), [feed]);
          return coordinator.executeEngagement(parsedActions[0], "group:20001", () => {}, feed);
        }
      },
      scheduledTask: true,
      fetchImpl: async () => new Response(Buffer.from("iVBORw0KGgo=", "base64"), { status: 200, headers: { "content-type": "image/png" } }),
      security: {}
    });

    const readRes = await scheduledTools.liveTool("read_qzone_feeds", {}, {});
    const readData = JSON.parse(readRes.content[0].text);
    assert.match(readData.note, /newRepliesToBot/);
    assert.match(readData.note, /reply_to_comment_id/);
    const friendItem = readData.feeds.find((f) => f.tid === "friend_tid_1");
    assert.equal(friendItem.text, "周末去爬山");
    assert.equal(friendItem.imageCount, 1);
    assert.equal(friendItem.hasImages, true);
    assert.equal(friendItem.newRepliesToBot.length, 2);

    // read_qzone_feed_images works on the re-surfaced feed!
    const imgRes = await scheduledTools.liveTool("read_qzone_feed_images", { uin: "100000001", tid: "friend_tid_1" }, {});
    assert.equal(imgRes.isError, false);

    // engage_qzone_feed with reply_to_comment_id tries comment_id then falls back ONCE to "回复 小明：..."
    const replyRes = await scheduledTools.liveTool("engage_qzone_feed", {
      type: "comment",
      uin: "100000001",
      tid: "friend_tid_1",
      content: "一起爬呀",
      reply_to_comment_id: resurfacedFriend.newRepliesToBot[0].id
    }, {});
    assert.equal(replyRes.isError, false);
    assert.equal(commentCalls.length, 2);
    assert.equal(commentCalls[0].comment_id, "10");
    assert.equal(commentCalls[0].reply_uin, 100000003);
    assert.equal(commentCalls[0].reply_name, "小明");
    assert.equal(commentCalls[1].comment_id, undefined);
    assert.equal(commentCalls[1].content, "回复 小明：一起爬呀");

    // Re-scan after marking seen replies must not re-surface the same replies
    await store.markSeenReplies(scanResult.observedReplyKeys);
    const secondScan = await coordinator.readUnseenFeeds();
    assert.equal(secondScan.fresh.length, 0);

    // Reliable-region feeds are not restricted by a 3-reply cap
    await store.claimAction("reply:100000001:friend_tid_1:c2", "comment", { target: "group:20001" });
    await store.finishAction("reply:100000001:friend_tid_1:c2", { status: "done" });
    await store.claimAction("reply:100000001:friend_tid_1:c3", "comment", { target: "group:20001" });
    await store.finishAction("reply:100000001:friend_tid_1:c3", { status: "done" });
    assert.equal(store.countFeedReplyActions("100000001", "friend_tid_1"), 3);

    const fourthReply = await coordinator.executeEngagement({
      type: "comment",
      uin: "100000001",
      tid: "friend_tid_1",
      content: "第四条",
      replyToCommentId: "100000005:13:3",
      commentId: "13",
      replyName: "阿强"
    }, "group:20001", () => {}, resurfacedFriend);
    assert.equal(fourthReply.status, "done");

    // Verify qq-mcp-stdio.mjs schema exposes reply_to_comment_id
    const stdioSource = await readFile(new URL("../modules/workbuddy-agent/qq-mcp-stdio.mjs", import.meta.url), "utf8");
    assert.match(stdioSource, /reply_to_comment_id/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("get_qzone_msg_detail enrichment & JIT lookup enable top-level (with comment_id '0') and nested thread replies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qzone-detail-"));
  const fixedNow = new Date("2026-11-24T19:00:00+08:00");
  try {
    // 1. Unit test normalizeQzoneDetailComments with comment_id "0" and @{uin:...} mention
    const detailData = {
      tid: "feed_tid_detail",
      comment_num: 2,
      comments: [
        {
          comment_id: "0",
          uin: "100000003",
          name: "小明",
          time: Math.floor(Date.parse("2026-11-24T18:40:00+08:00") / 1000),
          content: "晚饭吃的啥",
          replies: [
            {
              comment_id: "5",
              uin: "100000002",
              name: "老代",
              time: Math.floor(Date.parse("2026-11-24T18:42:00+08:00") / 1000),
              content: "@{uin:100000003,nick:小明,auto:1} 吃的牛肉面",
              parent_comment_id: "0",
              parent_comment_uin: "100000003"
            },
            {
              comment_id: "6",
              uin: "100000004",
              name: "小红",
              time: Math.floor(Date.parse("2026-11-24T18:45:00+08:00") / 1000),
              content: "@{uin:100000002,nick:老代,auto:1} 加个卤蛋没",
              parent_comment_id: "0",
              parent_comment_uin: "100000003"
            }
          ]
        }
      ]
    };
    const normalizedDetail = normalizeQzoneDetailComments(detailData, { agentQqId: "100000002" });
    assert.equal(normalizedDetail.length, 3);
    assert.equal(normalizedDetail[0].commentTid, "0");
    assert.equal(normalizedDetail[0].isReply, false);
    assert.equal(normalizedDetail[1].isBot, true);
    assert.equal(normalizedDetail[2].commentTid, "6");
    assert.equal(normalizedDetail[2].isReply, true);
    assert.equal(normalizedDetail[2].parentCommentTid, "0");
    assert.equal(normalizedDetail[2].parentUin, "100000003");
    assert.equal(normalizedDetail[2].repliesToBot, true);
    assert.equal(normalizedDetail[2].content, "回复 老代：加个卤蛋没");

    // 2. Manual read page 1 enriches HTML missing data-tid via /get_qzone_msg_detail
    const htmlWithoutTid = `
      <div class="f-info">分享晚霞</div>
      <div class="mod-comments"><ul>
        <li class="comments-item bor3" data-uin="100000003" data-nick="小明">
          <div class="comments-item-bd"><div class="comments-content"><a class="nickname">小明</a> : 晚饭吃的啥</div></div>
        </li>
      </ul></div>
    `;
    const commentCalls = [];
    const detailCalls = [];
    const oneBot = new OneBotClient({
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body);
        if (url.endsWith("/get_qzone_feeds")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              retcode: 0,
              data: {
                has_more: false,
                feeds: [
                  {
                    uin: 100000001,
                    key: "feed_tid_detail",
                    nickname: "好友A",
                    time: Math.floor(Date.parse("2026-11-24T18:30:00+08:00") / 1000),
                    html: htmlWithoutTid
                  }
                ]
              }
            })
          };
        }
        if (url.endsWith("/get_qzone_msg_detail")) {
          detailCalls.push(body);
          return { ok: true, status: 200, json: async () => ({ retcode: 0, data: detailData }) };
        }
        if (url.endsWith("/comment_qzone")) {
          commentCalls.push(body);
          return { ok: true, status: 200, json: async () => ({ retcode: 0 }) };
        }
        return { ok: true, status: 200, json: async () => ({ retcode: 0 }) };
      }
    });

    const store = new QzoneStore({
      filePath: join(dir, "qzone.json"),
      clock: () => fixedNow,
      agentQqId: "100000002",
      agentNameProvider: () => "老代"
    });
    await store.init();
    const coordinator = new QzoneCoordinator({
      store,
      oneBot,
      clock: () => fixedNow,
      privateStore: { listGroups: () => [{ groupId: "100000001", replyEnabled: true }] }
    });
    const ownerMessages = [{ messageId: "m1", senderId: OWNER_QQ_ID, text: "看看空间动态" }];
    const ownerTrigger = { reason: "mention", trust: "OWNER", messageId: "m1" };

    const page1 = await coordinator.readManualFeeds({
      targetType: "private",
      targetId: "100000001",
      messages: ownerMessages,
      trigger: ownerTrigger,
      pageNum: 1
    });
    assert.equal(detailCalls.length, 1);
    assert.equal(detailCalls[0].tid, "feed_tid_detail");
    const feed = page1.feeds[0];
    assert.equal(feed.comments.length, 3);
    assert.equal(feed.comments[0].fromDetail, true);

    // Top-level reply must send comment_id "0" + comment_uin, AND reply_uin/reply_name
    const topActionRes = await coordinator.engageManualFeed({
      targetType: "private",
      targetId: "100000001",
      messages: ownerMessages,
      trigger: ownerTrigger,
      feed,
      type: "comment",
      content: "香喷喷",
      replyToCommentId: feed.comments[0].id
    });
    assert.equal(topActionRes.status, "done");
    assert.equal(commentCalls.length, 1);
    assert.equal(commentCalls[0].comment_id, "0");
    assert.equal(commentCalls[0].comment_uin, 100000003);
    assert.equal(commentCalls[0].reply_uin, 100000003);
    assert.equal(commentCalls[0].reply_name, "小明");

    // Nested reply must send parent's comment_id/comment_uin + reply_uin/reply_name
    const nestedActionRes = await coordinator.engageManualFeed({
      targetType: "private",
      targetId: "100000001",
      messages: ownerMessages,
      trigger: ownerTrigger,
      feed,
      type: "comment",
      content: "必须加",
      replyToCommentId: feed.comments[2].id
    });
    assert.equal(nestedActionRes.status, "done");
    assert.equal(commentCalls.length, 2);
    assert.equal(commentCalls[1].comment_id, "0");
    assert.equal(commentCalls[1].comment_uin, 100000003);
    assert.equal(commentCalls[1].reply_uin, 100000004);
    assert.equal(commentCalls[1].reply_name, "小红");

    // 3. JIT detail resolution in executeEngagement when feed came from HTML without detail (e.g. page >= 2)
    const htmlOnlyFeed = normalizeFeeds([{
      uin: 100000001,
      key: "feed_tid_detail",
      nickname: "好友A",
      time: Math.floor(Date.parse("2026-11-24T18:30:00+08:00") / 1000),
      html: htmlWithoutTid
    }], { agentQqId: "100000002" })[0];
    assert.equal(Boolean(htmlOnlyFeed.comments[0].fromDetail), false);
    const [jitDecision] = parseEngagementDecisions(JSON.stringify({
      actions: [{ type: "comment", uin: "100000001", tid: "feed_tid_detail", content: "JIT补全测试", replyToCommentId: htmlOnlyFeed.comments[0].id }]
    }), [htmlOnlyFeed]);
    // Simulate first-time action on a fresh key by resetting claim via a unique replyToCommentId lookup or direct commentQzone fallback check
    jitDecision.replyToCommentId = `${htmlOnlyFeed.comments[0].id}:jit`;
    const origComment = htmlOnlyFeed.comments[0];
    htmlOnlyFeed.comments[0] = { ...origComment, id: jitDecision.replyToCommentId };
    const jitRes = await coordinator.executeEngagement(jitDecision, "group:20001", () => {}, htmlOnlyFeed);
    assert.equal(jitRes.status, "done");
    assert.equal(commentCalls.length, 3);
    assert.equal(commentCalls[2].comment_id, "0");
    assert.equal(commentCalls[2].comment_uin, 100000003);
    assert.equal(commentCalls[2].reply_uin, 100000003);
    assert.equal(commentCalls[2].reply_name, "小明");

    // 4. Unpaired comment_id (without valid comment_uin) avoids -10004 and formats clean fallback
    await oneBot.commentQzone({
      uin: "100000001",
      tid: "feed_tid_detail",
      content: "兜底测试",
      commentId: "9",
      commentUin: "",
      targetNickname: "小明"
    });
    assert.equal(commentCalls.length, 4);
    assert.equal(commentCalls[3].comment_id, undefined);
    assert.equal(commentCalls[3].content, "回复 小明：兜底测试");

    // 5. Redundant leading prefix stripping when sending reply_uin + reply_name (non-empty remainder only)
    await oneBot.commentQzone({
      uin: "100000001",
      tid: "feed_tid_detail",
      content: "回复 小明：确实好吃",
      commentId: "0",
      commentUin: "100000003",
      replyUin: "100000003",
      replyName: "小明"
    });
    await oneBot.commentQzone({
      uin: "100000001",
      tid: "feed_tid_detail",
      content: "@小明 你说得对",
      commentId: "0",
      commentUin: "100000003",
      replyUin: "100000003",
      replyName: "小明"
    });
    await oneBot.commentQzone({
      uin: "100000001",
      tid: "feed_tid_detail",
      content: "回复 小明：",
      commentId: "0",
      commentUin: "100000003",
      replyUin: "100000003",
      replyName: "小明"
    });
    assert.equal(commentCalls.length, 7);
    assert.equal(commentCalls[4].reply_uin, 100000003);
    assert.equal(commentCalls[4].reply_name, "小明");
    assert.equal(commentCalls[4].content, "确实好吃");
    assert.equal(commentCalls[5].content, "你说得对");
    assert.equal(commentCalls[6].content, "回复 小明：");

    // 6. normalizeQzoneDetailComments decodes percent-encoded nick and avoids duplicating "回复 <nick>："
    const encodedDetail = normalizeQzoneDetailComments({
      tid: "feed_tid_encoded",
      comments: [
        {
          comment_id: "0",
          uin: "100000003",
          name: "小明,100%}",
          content: "原评论",
          replies: [
            {
              comment_id: "7",
              uin: "100000004",
              name: "小红",
              content: "@{uin:100000003,nick:小明%2C100%25%7D,auto:1} 收到",
              parent_comment_id: "0",
              parent_comment_uin: "100000003"
            },
            {
              comment_id: "8",
              uin: "100000005",
              name: "小刚",
              content: "@{uin:100000003,nick:小明%2C100%25%7D,auto:1} 回复 小明,100%}：不重复",
              parent_comment_id: "0",
              parent_comment_uin: "100000003"
            },
            {
              comment_id: "9",
              uin: "100000006",
              name: "小李",
              content: "@{uin:100000003,nick:坏%ZZ编码,auto:1} 容错",
              parent_comment_id: "0",
              parent_comment_uin: "100000003"
            }
          ]
        }
      ]
    }, { agentQqId: "100000002" });
    assert.equal(encodedDetail[1].replyToNickname, "小明,100%}");
    assert.equal(encodedDetail[1].content, "回复 小明,100%}：收到");
    assert.equal(encodedDetail[2].content, "回复 小明,100%}：不重复");
    assert.equal(encodedDetail[3].replyToNickname, "坏%ZZ编码");
    assert.equal(encodedDetail[3].content, "回复 坏%ZZ编码：容错");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("panel + prompt governance: qzone tools, HA optional request_message_id, sandboxForTrigger, and policy revision 30", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qzone-perm-live-"));
  const fixedNow = new Date("2026-11-24T20:00:00+08:00");
  try {
    const qzoneStore = new QzoneStore({
      filePath: join(dir, "qzone.json"),
      clock: () => fixedNow,
      agentQqId: "100000002",
      agentNameProvider: () => "老代"
    });
    await qzoneStore.init();

    const groupStore = new SessionStore({ filePath: join(dir, "groups.json") });
    await groupStore.init({ allowedGroups: ["20001"] });
    const privateStore = new SessionStore({ filePath: join(dir, "privates.json") });
    await privateStore.init({ allowedGroups: [OWNER_QQ_ID] });

    const feedHtml = `
      <div class="f-info">晚风很舒服</div>
      <div class="mod-comments"><ul>
        <li class="comments-item bor3" data-type="commentroot" data-tid="31" data-uin="100000003" data-nick="小明">
          <div class="comments-item-bd"><div class="comments-content"><a class="nickname">小明</a> : 真好</div></div>
        </li>
      </ul></div>
    `;
    const commentCalls = [];
    const postCalls = [];
    const oneBot = new OneBotClient({
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body);
        if (url.endsWith("/get_qzone_feeds")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              retcode: 0,
              data: {
                has_more: false,
                feeds: [
                  { uin: 100000003, key: "feed_perm_1", nickname: "小明", time: Math.floor(fixedNow.getTime() / 1000), html: feedHtml }
                ]
              }
            })
          };
        }
        if (url.endsWith("/comment_qzone")) {
          commentCalls.push(body);
          return { ok: true, status: 200, json: async () => ({ retcode: 0 }) };
        }
        if (url.endsWith("/publish_qzone") || url.endsWith("/send_qzone")) {
          postCalls.push(body);
          return { ok: true, status: 200, json: async () => ({ retcode: 0, data: { tid: "new_tid_1" } }) };
        }
        return { ok: true, status: 200, json: async () => ({ retcode: 0 }) };
      }
    });

    const coordinator = new QzoneCoordinator({
      store: qzoneStore,
      oneBot,
      groupStore,
      privateStore,
      clock: () => fixedNow
    });

    // 1. isOwnerAuthorizedTrigger unlocks OWNER_AUTHORIZED for all non-subscription OWNER triggers
    assert.equal(THREAD_INSTRUCTIONS_REVISION, 30);
    for (const reason of ["mention", "poke", "followup", "control", "retry"]) {
      assert.equal(isOwnerAuthorizedTrigger({ reason, trust: "OWNER" }), true);
      assert.equal(sandboxForTrigger({ reason, trust: "OWNER" }, { workspaceDir: dir }).mode, "OWNER_AUTHORIZED");
    }
    assert.equal(isOwnerAuthorizedTrigger({ reason: "subscription_auto", trust: "OWNER" }), false);
    assert.equal(isOwnerAuthorizedTrigger({ reason: "mention", trust: "UNTRUSTED" }), false);

    // 2. When qzone is provided, allowQzoneFeed & allowQzonePost stay unlocked across poke, followup, and ordinary turns,
    //    and SHARED_AGENT_RISK_SCOPED emits the non-blocking permission guidance in read_messages.
    const pokeMsg = await groupStore.appendMessage(normalizeOneBotGroupPoke({
      post_type: "notice", notice_type: "notify", sub_type: "poke", self_id: "100000002",
      group_id: "20001", user_id: OWNER_QQ_ID, target_id: "100000002", notice_id: "8801"
    }));
    await groupStore.requestTrigger("20001", "poke", pokeMsg);
    await groupStore.beginWork("20001");
    const untrustedSecurity = sandboxForTrigger({ reason: "followup", trust: "UNTRUSTED" }, { workspaceDir: dir });
    assert.equal(untrustedSecurity.mode, "SHARED_AGENT_RISK_SCOPED");
    assert.match(currentPermissionNotice(untrustedSecurity), /不限制 QQ 空间、群管理、智能家居与日历/);
    assert.match(gatewaySystemInstructions(), /不按单轮关键词或消息 ID 卡死权限/);

    const tools = createLiveConversationTools({
      store: groupStore,
      targetId: "20001",
      targetType: "group",
      oneBot,
      qzone: coordinator,
      trigger: { reason: "followup", trust: "UNTRUSTED", senderId: "100000099", messageId: "m-other" },
      triggerMessages: [pokeMsg],
      security: untrustedSecurity,
      initialImageSequence: pokeMsg.sequence,
      renderMessages: (msgs) => msgs.map((m) => m.text).join("\n")
    });
    assert.equal(tools.allowQzoneFeed, true);
    assert.equal(tools.allowQzonePost, true);
    const readRes = await tools.liveTool("read_messages", {}, {});
    const readText = readRes.content.map((c) => c.text).join("\n");
    assert.match(readText, /【权限把关说明】/);
    assert.match(readText, /SHARED_AGENT_RISK_SCOPED/);

    const fPage = await tools.liveTool("read_qzone_feeds", {}, {});
    assert.equal(fPage.isError, false);
    const feedItem = JSON.parse(fPage.content[0].text).feeds[0];
    const engageRes = await tools.liveTool("engage_qzone_feed", {
      type: "comment",
      uin: feedItem.uin,
      tid: feedItem.tid,
      content: "确实挺好",
      reply_to_comment_id: feedItem.comments[0].id
    }, {});
    assert.equal(engageRes.isError, false);
    assert.equal(commentCalls.length, 1);

    // 3. When qzone is omitted, allowQzoneFeed & allowQzonePost stay false (shared-context isolation preserved)
    const noQzoneTools = createLiveConversationTools({
      store: groupStore,
      targetId: "20001",
      targetType: "group",
      oneBot,
      trigger: {},
      triggerMessages: [],
      security: untrustedSecurity,
      initialImageSequence: 0,
      renderMessages: (msgs) => msgs.map((m) => m.text).join("\n")
    });
    assert.equal(noQzoneTools.allowQzoneFeed, false);
    assert.equal(noQzoneTools.allowQzonePost, false);

    // 4. Reply-disabled target or canRun() === false still blocks readManualFeeds / engageManualFeed / executeManual
    await groupStore.setReplyEnabled("20001", false);
    await assert.rejects(
      coordinator.readManualFeeds({ targetType: "group", targetId: "20001" }),
      (err) => err.code === "QZONE_DENIED"
    );
    const disabledPost = await coordinator.executeManual({
      targetType: "group", targetId: "20001", turnId: "t-disabled", text: '[[qq_zone_post:{"content":"关闭后不发"}]]'
    });
    assert.match(disabledPost.notices[0], /关闭/);
    await groupStore.setReplyEnabled("20001", true);

    // 5. Home Assistant: request_message_id is optional in qq-mcp-stdio.mjs & homeAssistantRequest,
    //    while off / scheduledTask / fromSubscriptionSource / recalled remain blocked
    const stdioSource = await readFile(new URL("../modules/workbuddy-agent/qq-mcp-stdio.mjs", import.meta.url), "utf8");
    assert.doesNotMatch(stdioSource, /name:\s*"read_home_devices"[\s\S]*?required:\s*\["request_message_id"\]/);
    assert.match(stdioSource, /name:\s*"control_home_device"[\s\S]*?required:\s*\["entity_id",\s*"service"\]/);
    assert.match(stdioSource, /name:\s*"speak_home_speaker"[\s\S]*?required:\s*\["entity_id",\s*"text"\]/);

    const haReader = new QqMessageReader({ oneBot });
    haReader.capture([{ messageId: "src-901", groupId: "99999", senderId: OWNER_QQ_ID, trust: "OWNER", source: "qq", text: "开灯" }], { fromSubscriptionSource: true });
    haReader.capture([{ messageId: "m-old", groupId: "20001", senderId: "100000099", trust: "UNTRUSTED", source: "qq", text: "帮我关灯", sequence: 1, receivedAt: "2020-01-01T00:00:00Z" }]);
    const haStore = {
      snapshot: () => ({ agentConfig: { homeAssistantPermission: "owner" }, pendingMessages: [] }),
      isRecalled: (_gid, id) => id === "m-recalled"
    };
    assert.deepEqual(homeAssistantRequest({ store: haStore, messageReader: haReader, targetId: "20001", targetType: "group", ownerId: OWNER_QQ_ID }),
      { messageId: "conversation-approved", text: "" });
    assert.equal(homeAssistantRequest({ store: haStore, messageReader: haReader, targetId: "20001", targetType: "group", ownerId: OWNER_QQ_ID, messageId: "m-old" }).messageId, "m-old");
    assert.throws(() => homeAssistantRequest({ store: haStore, messageReader: haReader, targetId: "20001", targetType: "group", ownerId: OWNER_QQ_ID, messageId: "src-901" }), /HOME_ASSISTANT_PERMISSION_DENIED|订阅来源/);
    assert.throws(() => homeAssistantRequest({ store: haStore, messageReader: haReader, targetId: "20001", targetType: "group", ownerId: OWNER_QQ_ID, messageId: "m-recalled" }), /已撤回/);
    assert.throws(() => homeAssistantRequest({ store: haStore, messageReader: haReader, targetId: "20001", targetType: "group", ownerId: OWNER_QQ_ID, scheduledTask: true }), /HOME_ASSISTANT_PERMISSION_DENIED|定时任务/);

    const haCalls = [];
    const haClient = new HomeAssistantClient({
      enabled: true,
      baseUrl: "http://ha.test",
      token: "tok",
      fetchImpl: async (url, init = {}) => {
        const path = new URL(url).pathname;
        if (init.method === "POST") {
          haCalls.push({ path, body: JSON.parse(init.body) });
          return Response.json([]);
        }
        if (path === "/api/services") return Response.json([{ domain: "light", services: { turn_on: {}, turn_off: {} } }]);
        return Response.json({ entity_id: "light.desk", state: "off", attributes: { friendly_name: "台灯", supported_color_modes: ["onoff"] } });
      }
    });
    // Non-keyword ownerText / empty ownerText does not fail regex gate
    const ctrlRes = await haClient.control({ entity_id: "light.desk", service: "turn_on" }, { ownerText: "" });
    assert.equal(ctrlRes.accepted, true);
    assert.equal(haCalls.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("engageManualFeed allows repeat replies on same replyToCommentId, retries after failure, and exceeds 3 replies while patrol keeps cap & dedupe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qzone-manual-cap-"));
  const fixedNow = new Date("2026-11-24T21:00:00+08:00");
  try {
    const store = new QzoneStore({
      filePath: join(dir, "qzone.json"),
      clock: () => fixedNow,
      agentQqId: "100000002",
      agentNameProvider: () => "老代"
    });
    await store.init();

    const groupStore = new SessionStore({ filePath: join(dir, "groups.json") });
    await groupStore.init({ allowedGroups: ["20001"] });
    await store.configure({ targetType: "group", targetId: "20001", autoPostEnabled: true, autoEngageEnabled: true });

    let failLike = true;
    let failCommentOnce = false;
    const likeCalls = [];
    const commentCalls = [];
    const oneBot = new OneBotClient({
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body);
        if (url.endsWith("/like_qzone")) {
          likeCalls.push(body);
          if (failLike) return { ok: false, status: 500, json: async () => ({ status: "failed", retcode: -1, wording: "temporary error" }) };
          return { ok: true, status: 200, json: async () => ({ retcode: 0 }) };
        }
        if (url.endsWith("/comment_qzone")) {
          commentCalls.push(body);
          if (failCommentOnce) {
            failCommentOnce = false;
            return { ok: false, status: 500, json: async () => ({ status: "failed", retcode: -1, wording: "temporary error" }) };
          }
          return { ok: true, status: 200, json: async () => ({ retcode: 0 }) };
        }
        return { ok: true, status: 200, json: async () => ({ retcode: 0 }) };
      }
    });

    const coordinator = new QzoneCoordinator({ store, oneBot, groupStore, clock: () => fixedNow });
    const ownerMessages = [{ messageId: "m-1", groupId: "20001", senderId: OWNER_QQ_ID, trust: "OWNER", source: "qq", text: "去回复一下", sequence: 1 }];
    const ownerTrigger = { reason: "followup", trust: "OWNER", senderId: OWNER_QQ_ID, messageId: "m-1" };
    const feed = {
      id: "100000003:tid_repeat",
      uin: "100000003",
      tid: "tid_repeat",
      timeMs: fixedNow.getTime(),
      text: "周末聚餐",
      comments: [
        { id: "100000004:50:0", commentTid: "50", uin: "100000004", nickname: "小红", content: "几点集合", isBot: false, fromDetail: true }
      ]
    };

    // 1. Failed manual like can be retried after failure; patrol like on a failed key stays blocked
    await assert.rejects(
      coordinator.engageManualFeed({ targetType: "group", targetId: "20001", messages: ownerMessages, trigger: ownerTrigger, feed, type: "like" })
    );
    assert.equal(store.snapshot().actions["like:100000003:tid_repeat"].status, "failed");

    const patrolLikeAfterFail = await coordinator.executeEngagement(
      { type: "like", uin: "100000003", tid: "tid_repeat", abstime: Math.floor(fixedNow.getTime() / 1000) },
      "group:20001", () => {}, feed
    );
    assert.equal(patrolLikeAfterFail.status, "already_attempted");

    failLike = false;
    const retryManualLike = await coordinator.engageManualFeed({
      targetType: "group", targetId: "20001", messages: ownerMessages, trigger: ownerTrigger, feed, type: "like"
    });
    assert.equal(retryManualLike.status, "done");
    assert.equal(likeCalls.length, 2);

    // 2. Manual comment retry after prior failure & repeating replies on same replyToCommentId & exceeding 3 replies
    failCommentOnce = true;
    await assert.rejects(
      coordinator.engageManualFeed({
        targetType: "group", targetId: "20001", messages: ownerMessages, trigger: ownerTrigger,
        feed, type: "comment", content: "第一句", replyToCommentId: "100000004:50:0"
      })
    );
    for (const content of ["第一句", "第二句", "第三句", "第四句"]) {
      const res = await coordinator.engageManualFeed({
        targetType: "group", targetId: "20001", messages: ownerMessages, trigger: ownerTrigger,
        feed, type: "comment", content, replyToCommentId: "100000004:50:0"
      });
      assert.equal(res.status, "done");
    }
    assert.equal(commentCalls.length, 5);
    assert.ok((store.countFeedReplyActions("100000003", "tid_repeat")) >= 3);

    // 3. Scheduled patrol (manual: false) is no longer capped at 3 replies on reliable feeds, while keeping key dedupe
    const patrolFourthReply = await coordinator.executeEngagement({
      type: "comment",
      uin: "100000003",
      tid: "tid_repeat",
      content: "巡检第四条自由回复",
      replyToCommentId: "100000004:51:0",
      commentId: "51",
      commentUin: "100000004"
    }, "group:20001", () => {}, feed);
    assert.equal(patrolFourthReply.status, "done");
    const patrolDupKey = await coordinator.executeEngagement({
      type: "comment",
      uin: "100000003",
      tid: "tid_repeat",
      content: "重复巡检键",
      replyToCommentId: "100000004:51:0",
      commentId: "51",
      commentUin: "100000004"
    }, "group:20001", () => {}, feed);
    assert.equal(patrolDupKey.status, "already_attempted");

    // 4. liveTool allows free comments/replies within reliable page 1 without artificial blocking
    const liveTools = createLiveConversationTools({
      store: { snapshot: () => ({ pendingMessages: [], agentConfig: {} }), assertReplyEnabled() {}, isRecalled: () => false, recordLiveActionSent: async () => {} },
      targetId: "20001",
      targetType: "group",
      oneBot,
      qzone: {
        ...coordinator,
        isOwnerFeedTurn: () => true,
        isOwnerPostTurn: () => false,
        isOwnerAutonomousTurn: () => false,
        readManualFeeds: async () => ({ pageNum: 1, hasMore: false, feeds: [feed] }),
        engageManualFeed: (args) => coordinator.engageManualFeed({ ...args, messages: ownerMessages, trigger: ownerTrigger })
      },
      trigger: ownerTrigger,
      triggerMessages: ownerMessages,
      security: sandboxForTrigger(ownerTrigger, { workspaceDir: dir }),
      initialImageSequence: 1,
      renderMessages: (msgs) => msgs.map((m) => m.text).join("\n")
    });
    liveTools.readCalled = true;
    await liveTools.liveTool("read_qzone_feeds", {}, {});
    const firstTurnReply = await liveTools.liveTool("engage_qzone_feed", {
      type: "comment", uin: "100000003", tid: "tid_repeat", content: "同轮回复", reply_to_comment_id: "100000004:50:0"
    }, {});
    assert.equal(firstTurnReply.isError, false);
    const secondSameContentReply = await liveTools.liveTool("engage_qzone_feed", {
      type: "comment", uin: "100000003", tid: "tid_repeat", content: "同轮回复", reply_to_comment_id: "100000004:50:0"
    }, {});
    assert.equal(secondSameContentReply.isError, false);
    assert.equal(commentCalls.length, 8);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reliable-region page 1 restriction blocks page 2+ across manual, scheduled, liveTool, refreshTodayFeeds, and readUnseenFeeds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qzone-page1-only-"));
  const fixedNow = new Date("2026-11-24T22:00:00+08:00");
  try {
    const store = new QzoneStore({
      filePath: join(dir, "qzone.json"),
      clock: () => fixedNow,
      agentQqId: "100000002",
      agentNameProvider: () => "老代"
    });
    await store.init();

    const groupStore = new SessionStore({ filePath: join(dir, "groups.json") });
    await groupStore.init({ allowedGroups: ["20001"] });
    await store.configure({ targetType: "group", targetId: "20001", autoPostEnabled: true, autoEngageEnabled: true });

    // Seed 3 prior replies on friend_seen_1 to prove readUnseenFeeds no longer suppresses unseen replies due to count >= 3
    for (let i = 1; i <= 3; i += 1) {
      await store.claimAction(`reply:100000001:friend_seen_1:old_${i}`, "comment", { target: "group:20001" });
      await store.finishAction(`reply:100000001:friend_seen_1:old_${i}`, { status: "done" });
    }
    const sinceMs = Date.parse("2026-11-24T21:30:00+08:00");
    await store.markFeeds(["100000001:friend_seen_1", "100000001:friend_seen_no_reply"], {
      newestFeed: { id: "100000001:friend_seen_1", timeMs: sinceMs }
    });

    const pageRequests = [];
    const friendReplyHtml = `
      <div class="f-info">已看过的老动态</div>
      <div class="mod-comments"><ul>
        <li class="comments-item bor3" data-type="commentroot" data-tid="10" data-uin="100000002" data-nick="老代">
          <div class="comments-item-bd"><div class="comments-content"><a class="nickname">老代</a> : 早上好</div></div>
          <div class="mod-comments-sub"><ul>
            <li class="comments-item bor3" data-type="replyroot" data-tid="11" data-uin="100000003" data-nick="小明">
              <div class="comments-item-bd"><div class="comments-content"><a class="nickname">小明</a> 回复 <a link="nameCard_100000002">老代</a> : 晚上好</div></div>
            </li>
          </ul></div>
        </li>
      </ul></div>
    `;
    const botPostHtml = `
      <div class="f-info">机器人自己的动态</div>
      <div class="mod-comments"><ul>
        <li class="comments-item bor3" data-type="commentroot" data-tid="20" data-uin="100000004" data-nick="小红">
          <div class="comments-item-bd"><div class="comments-content"><a class="nickname">小红</a> : 哈哈</div></div>
        </li>
      </ul></div>
    `;
    const oneBot = new OneBotClient({
      fetchImpl: async (url, request) => {
        const body = JSON.parse(request.body);
        if (url.endsWith("/get_qzone_feeds")) {
          pageRequests.push(body.page_num);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              retcode: 0,
              data: {
                has_more: true,
                feeds: [
                  { uin: 100000005, key: "friend_new_1", nickname: "小李", time: Math.floor(Date.parse("2026-11-24T21:45:00+08:00") / 1000), html: '<div class="f-info">刚发的新动态</div>' },
                  { uin: 100000002, key: "bot_post_1", nickname: "老代", time: Math.floor(Date.parse("2026-11-24T21:40:00+08:00") / 1000), html: botPostHtml },
                  { uin: 100000001, key: "friend_seen_1", nickname: "好友A", time: Math.floor(Date.parse("2026-11-24T21:35:00+08:00") / 1000), html: friendReplyHtml },
                  { uin: 100000001, key: "friend_seen_no_reply", nickname: "好友B", time: Math.floor(Date.parse("2026-11-24T21:34:00+08:00") / 1000), html: '<div class="f-info">已看无新回复</div>' },
                  { uin: 100000002, key: "bot_post_no_comment", nickname: "老代", time: Math.floor(Date.parse("2026-11-24T21:33:00+08:00") / 1000), html: '<div class="f-info">机器人无评论说说</div>' }
                ]
              }
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({ retcode: 0 }) };
      }
    });

    const coordinator = new QzoneCoordinator({ store, oneBot, groupStore, clock: () => fixedNow });
    const target = { type: "group", id: "20001" };

    // 1. readManualFeeds & readScheduledFeeds reject pageNum !== 1 and force hasMore: false on page 1
    await assert.rejects(
      coordinator.readManualFeeds({ targetType: "group", targetId: "20001", pageNum: 2 }),
      (err) => err.code === "QZONE_DENIED" && /仅第 1 页可靠/.test(err.message)
    );
    await assert.rejects(
      coordinator.readScheduledFeeds(target, { pageNum: 2 }),
      (err) => err.code === "QZONE_DENIED" && /仅第 1 页可靠/.test(err.message)
    );
    const manualPage1 = await coordinator.readManualFeeds({ targetType: "group", targetId: "20001", pageNum: 1 });
    assert.equal(manualPage1.pageNum, 1);
    assert.equal(manualPage1.hasMore, false);
    const schedPage1 = await coordinator.readScheduledFeeds(target, { pageNum: 1 });
    assert.equal(schedPage1.pageNum, 1);
    assert.equal(schedPage1.hasMore, false);

    // 2. liveTool("read_qzone_feeds", { page_num: 2 }) rejects; page_num: 1 returns hasMore: false and reliable note
    const liveTools = createLiveConversationTools({
      store: groupStore,
      targetId: "20001",
      targetType: "group",
      oneBot,
      qzone: coordinator,
      trigger: { reason: "mention", trust: "OWNER", senderId: OWNER_QQ_ID },
      triggerMessages: [],
      security: sandboxForTrigger({ reason: "mention", trust: "OWNER" }, { workspaceDir: dir }),
      initialImageSequence: 0,
      renderMessages: (msgs) => msgs.map((m) => m.text).join("\n")
    });
    liveTools.readCalled = true;
    const livePage2 = await liveTools.liveTool("read_qzone_feeds", { page_num: 2 }, {});
    assert.equal(livePage2.isError, true);
    assert.match(livePage2.content[0].text, /仅第 1 页可靠/);
    const livePage1 = await liveTools.liveTool("read_qzone_feeds", { page_num: 1 }, {});
    assert.equal(livePage1.isError, false);
    const liveData = JSON.parse(livePage1.content[0].text);
    assert.equal(liveData.pageNum, 1);
    assert.equal(liveData.hasMore, false);
    assert.match(liveData.note, /仅返回第 1 页可靠区域动态/);

    // 3. refreshTodayFeeds({ maxPages: 2 }) caps at page 1, and readUnseenFeeds never requests page 2
    await coordinator.refreshTodayFeeds({ maxPages: 2 });
    const unseen = await coordinator.readUnseenFeeds();
    assert.ok(pageRequests.length >= 4);
    assert.equal(pageRequests.every((num) => num === 1), true);
    assert.deepEqual(unseen.fresh.map((f) => f.tid).sort(), ["bot_post_1", "friend_new_1", "friend_seen_1"]);
    assert.equal(unseen.fresh.find((f) => f.tid === "friend_new_1").reviewReason, "new_feed");
    assert.equal(unseen.fresh.find((f) => f.tid === "bot_post_1").reviewReason, "reply_to_bot");
    assert.equal(unseen.fresh.find((f) => f.tid === "friend_seen_1").reviewReason, "reply_to_bot");

    // 4. qq-mcp-stdio.mjs restricts page_num schema to 1..1
    const stdioSource = await readFile(new URL("../modules/workbuddy-agent/qq-mcp-stdio.mjs", import.meta.url), "utf8");
    assert.match(stdioSource, /name:\s*"read_qzone_feeds"[\s\S]*?minimum:\s*1,\s*maximum:\s*1/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
