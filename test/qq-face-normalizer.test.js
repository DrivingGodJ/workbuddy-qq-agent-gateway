import test from "node:test";
import assert from "node:assert/strict";
import { normalizeOneBotGroupMessage, normalizeOneBotPrivateMessage } from "../src/qq/message-normalizer.js";
import { formatQqFaceSegment, lookupQqFace } from "../src/qq/qq-faces.js";

test("normalizeOneBotGroupMessage renders QQ super big emojis instead of blank non-text placeholder", () => {
  const face = lookupQqFace("363");
  assert.deepEqual(face, { id: 363, name: "狗狗可怜", isSuper: true, pack: "汪汪" });

  const msg = normalizeOneBotGroupMessage({
    self_id: 10000,
    group_id: 20001,
    user_id: 30001,
    message_id: 101,
    sender: { nickname: "测试群友" },
    message: [{ type: "face", data: { id: "363" } }]
  });
  assert.equal(msg.text, "[QQ超级表情:狗狗可怜（汪汪）]");
  assert.notEqual(msg.text, "[非文字消息]");

  const mixed = normalizeOneBotPrivateMessage({
    self_id: 10000,
    user_id: 30001,
    message_id: 102,
    message: [
      { type: "text", data: { text: "哈哈" } },
      { type: "face", data: { id: 179 } }
    ]
  });
  assert.equal(mixed.text, "哈哈[QQ表情:doge]");
});

test("formatQqFaceSegment handles unknown IDs, raw metadata, dice/rps, and CQ:face fallbacks", () => {
  assert.equal(formatQqFaceSegment({ id: "9999" }), "[QQ表情 #9999]");
  assert.equal(
    formatQqFaceSegment({ id: 358, raw: { faceType: 3, faceText: "/骰子" }, resultId: "6", chainCount: 2 }),
    "[QQ超级表情:骰子（结果:6，连击×2）]"
  );

  const cqFallback = normalizeOneBotGroupMessage({
    self_id: 10000,
    group_id: 20001,
    user_id: 30001,
    message_id: 103,
    message: [],
    raw_message: "看看[CQ:face,id=363]"
  });
  assert.equal(cqFallback.text, "看看[QQ超级表情:狗狗可怜（汪汪）]");
});

test("normalizeOneBotGroupMessage preserves mface label text and resolves downloadable sticker image ref", () => {
  const emojiId = "0123456789abcdef0123456789abcdef";
  const msg = normalizeOneBotGroupMessage({
    self_id: 10000,
    group_id: 20001,
    user_id: 30001,
    message_id: 104,
    message: [{
      type: "mface",
      data: {
        emoji_id: emojiId,
        emoji_package_id: 42,
        key: "abc",
        summary: "[偷笑大表情]"
      }
    }]
  });
  assert.equal(msg.text, "[QQ大表情:偷笑大表情]");
  assert.equal(msg.imageRefs.length, 1);
  assert.equal(msg.imageRefs[0].isSticker, true);
  assert.equal(msg.imageRefs[0].emojiId, emojiId);
  assert.equal(msg.imageRefs[0].url, `https://gxh.vip.qq.com/club/item/parcel/item/01/${emojiId}/raw300.gif`);

  // mface without url or emojiId does not produce a broken download failure entry.
  const emptyMface = normalizeOneBotGroupMessage({
    self_id: 10000,
    group_id: 20001,
    user_id: 30001,
    message_id: 105,
    message: [{ type: "mface", data: { summary: "神秘大表情" } }]
  });
  assert.equal(emptyMface.text, "[QQ大表情:神秘大表情]");
  assert.equal(emptyMface.imageRefs.length, 0);
});
