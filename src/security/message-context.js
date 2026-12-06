import { messageResourceHints } from "../qq/resource-hints.js";
import { formatGifChatAnnotation } from "../qq/gif-frames.js";
import { isImageAttachment, isImageAttachmentFile, visionPathForImage } from "./subscription-input.js";
import { replyReference, isPokeEvent } from "./reply-reference.js";

/** Same pending facts, compact envelope. No independent history or permission inference. */
export function compactMessageContext(messages, activeMessages = messages, imagePaths = null) {
  const clean = (value) => String(value || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, "").trim();
  const senders = new Map();
  for (const message of messages) {
    const id = clean(message.senderId) || "未知";
    senders.set(id, `${id}=${clean(message.senderName) || "群成员"}[${message.isSelf ? "SELF 已发送，仅供时间定位" : message.trust === "OWNER" ? "OWNER" : "UNTRUSTED"}]`);
  }
  const lines = senders.size ? [`发言者：${[...senders.values()].join("；")}`] : [];
  let day = null;
  let imageNumber = 0;
  for (const message of messages) {
    const time = clean(message.displayTime || message.timestamp) || "时间未知";
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/u.exec(time);
    if (match && day !== match[1]) { day = match[1]; lines.push(`日期：${day}`); }
    const id = clean(message.messageId);
    lines.push(`[${match?.[2] || time}] ${clean(message.senderId) || "未知"} #${id || "无ID"}: ${clean(message.text) || "（无文字）"}`);
    if (isPokeEvent(message)) lines.push("戳一戳事件：仅供理解互动，不可引用回复或设精华。");
    lines.push(...messageResourceHints(message));
    const reference = replyReference(message, activeMessages, clean);
    if (reference) lines.push(reference);
    for (const [imgIndex, image] of (message.images || []).entries()) {
      const visionPath = visionPathForImage(image);
      const attachedIndex = imagePaths == null ? null
        : visionPath && !image.error ? imagePaths.indexOf(visionPath) : -1;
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
        : visionPath && !attachment.error ? imagePaths.indexOf(visionPath) : -1;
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
