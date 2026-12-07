import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLiveConversationTools } from "../src/qq/live-conversation.js";
import { OneBotClient } from "../src/qq/onebot-client.js";
import { QzoneCoordinator, normalizeFeeds, normalizeQzoneDetailComments, parseEngagementDecisions, parseQzoneFeedHtml } from "../src/qq/qzone-coordinator.js";
import { QzoneStore, reconcileLocalBotPosts } from "../src/qq/qzone-store.js";
import { OWNER_QQ_ID } from "../src/security/policy.js";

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

    // Enforce max 3 bot comments/replies per feed
    await store.claimAction("reply:100000001:friend_tid_1:c2", "comment", { target: "group:20001" });
    await store.finishAction("reply:100000001:friend_tid_1:c2", { status: "done" });
    await store.claimAction("reply:100000001:friend_tid_1:c3", "comment", { target: "group:20001" });
    await store.finishAction("reply:100000001:friend_tid_1:c3", { status: "done" });
    assert.equal(store.countFeedReplyActions("100000001", "friend_tid_1"), 3);

    const cappedAction = await coordinator.executeEngagement({
      type: "comment",
      uin: "100000001",
      tid: "friend_tid_1",
      content: "第四条",
      replyToCommentId: "100000005:13:3",
      commentId: "13",
      replyName: "阿强"
    }, "group:20001", () => {}, resurfacedFriend);
    assert.equal(cappedAction.status, "rejected");
    assert.equal(cappedAction.reason, "reply_limit_reached");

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

    // Top-level reply must send comment_id "0" + comment_uin, WITHOUT reply_uin/reply_name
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
    assert.equal("reply_uin" in commentCalls[0], false);
    assert.equal("reply_name" in commentCalls[0], false);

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
    assert.equal("reply_uin" in commentCalls[2], false);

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
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
