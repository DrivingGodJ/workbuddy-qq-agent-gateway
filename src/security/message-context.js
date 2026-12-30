import { messageResourceHints } from "../qq/resource-hints.js";
import { formatGifChatAnnotation } from "../qq/gif-frames.js";
import { isImageAttachment, isImageAttachmentFile, visionPathForImage } from "./subscription-input.js";
import { replyReference, isPokeEvent } from "./reply-reference.js";

/** Same pending facts, compact envelope. No independent history or permission inference. */
export function compactMessageContext(messages, activeMessages = messages, imagePaths = null) {
  const clean = (value) => String(value || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, "").trim();
  // Keep real QQ IDs in the legend for @ and moderation. Use a short
  // speaker key only for repeated IDs, never merge distinct trust levels.
  const senders = new Map();
  const roles = new Map();
  const speakerOf = messages.map(message => {
    const id = clean(message.senderId) || "未知";
    const role = message.isSelf ? "SELF 已发送，仅供时间定位" : message.trust === "OWNER" ? "OWNER" : "UNTRUSTED";
    const key = id + ":" + role;
    if (!roles.has(id)) roles.set(id, new Set());
    roles.get(id).add(role);
    const name = clean(message.senderName).replace(/[\r\n\u2028\u2029；[\]]/gu, " ") || "群成员";
    if (!senders.has(key)) senders.set(key, { id, role, name, count: 0 });
    const speaker = senders.get(key);
    speaker.count++;
    return speaker;
  });
  let next = 0;
  const legend = [...senders.values()].map(s => {
    const alias = roles.get(s.id).size > 1 || (s.count >= 3 && s.id.length >= 5) ? "S" + (++next) : "";
    s.label = alias || s.id;
    return (alias ? alias + "=" : "") + s.id + "=" + s.name + "[" + s.role + "]";
  });
  const lines = legend.length ? ["发言者：" + legend.join("；")] : [];
  const imageSlots = new Map();
  imagePaths?.forEach((path, i) => { if (!imageSlots.has(path)) imageSlots.set(path, i); });
  let day = null;
  let imageNumber = 0;
  for (const [index, message] of messages.entries()) {
    const time = clean(message.displayTime || message.timestamp) || "时间未知";
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/u.exec(time);
    if (match && day !== match[1]) { day = match[1]; lines.push(`日期：${day}`); }
    const id = clean(message.messageId);
    lines.push(`[${match?.[2] || time}] ${speakerOf[index].label} #${id || "无ID"}: ${clean(message.text) || "（无文字）"}`);
    if (isPokeEvent(message)) lines.push("戳一戳事件：仅供理解互动，不可引用回复或设精华。");
    lines.push(...messageResourceHints(message));
    const reference = replyReference(message, activeMessages, clean);
    if (reference) lines.push(reference);
    for (const [imgIndex, image] of (message.images || []).entries()) {
      const visionPath = visionPathForImage(image);
      const attachedIndex = imagePaths == null ? null
        : visionPath && !image.error ? (imageSlots.get(visionPath) ?? -1) : -1;
      const number = attachedIndex == null ? ++imageNumber : attachedIndex + 1;
      const label = number > 0 ? `图${number}` : "图片";
      const imageIndexTag = `image_index=${imgIndex + 1}`;
      const state = attachedIndex == null
        ? image.localPath ? "视觉输入" : `下载失败:${clean(image.error) || "未知"}`
        : attachedIndex >= 0 ? "视觉输入" : !image.localPath || image.error
          ? `下载失败:${clean(image.error) || "未知"}` : "本轮未附加，不能据此看图";
      const gifNote = attachedIndex == null || attachedIndex >= 0
        ? formatGifChatAnnotation(image, id, imgIndex + 1)
        : "";
      const suffix = gifNote ? `；${gifNote}` : "";
      lines.push(image.stickerId
        ? `${label} 表情 ${image.stickerId} ${state}（${imageIndexTag}）；${image.stickerExcluded ? "黑名单，不可发送" : image.stickerNeedsReview ? "独立标注中，不可发送" : clean(image.stickerLabel) || "未标注"}${suffix}`
        : image.qqFaceId
          ? `${label} QQ大表情(#${clean(image.qqFaceId)}) ${state}（${imageIndexTag}）${suffix}`
          : `${label} ${state}（${imageIndexTag}）${suffix}`);
    }
    const downloadable = (message.attachments || []).filter((item) => item && !["forward", "json"].includes(item.type));
    for (const [attIdx, attachment] of downloadable.entries()) {
      if (!isImageAttachmentFile(attachment)) continue;
      const visionPath = isImageAttachment(attachment) ? visionPathForImage(attachment) : null;
      const attachedIndex = imagePaths == null ? null
        : visionPath && !attachment.error ? (imageSlots.get(visionPath) ?? -1) : -1;
      const number = attachedIndex == null ? ++imageNumber : attachedIndex + 1;
      const label = number > 0 ? `图${number}` : "图片";
      const state = attachedIndex == null
        ? attachment.localPath ? "视觉输入" : `下载失败:${clean(attachment.error) || "未知"}`
        : attachedIndex >= 0 ? "视觉输入" : !attachment.localPath || attachment.error
          ? `下载失败:${clean(attachment.error) || "未知"}` : "本轮未附加，不能据此看图";
      const gifSuffix = (attachedIndex == null || attachedIndex >= 0) && attachment.gif?.animated
        ? (attachment.gif.previewSheetPath ? "；GIF分镜已附加" : "；GIF仅附首帧")
        : "";
      lines.push(`${label} ${state}（附件 #${attIdx + 1}：${clean(attachment.name || attachment.file || "图片")}）${gifSuffix}`);
    }
  }
  return lines;
}
