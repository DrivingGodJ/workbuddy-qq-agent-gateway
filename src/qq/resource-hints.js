import { extname } from "node:path";
import { isVoice } from "./voice-message.js";
import { READABLE_ATTACHMENT_EXTENSIONS } from "./received-attachment.mjs";
import { isImageAttachment } from "../security/subscription-input.js";

function formatMediaSize(size) {
  const bytes = Number(size);
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function cleanHintText(value, max = 200) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
}

/** Small identifiers only; large forwarded bodies, web pages, and attachments are fetched on demand. */
export function messageResourceHints(message, { quoted = false } = {}) {
  const lines = [];
  const messageId = JSON.stringify(String(message.messageId || ""));
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  const forward = attachments.filter((item) => item?.type === "forward");
  if (forward.length) lines.push(`  - 合并转发：用 read_forward_messages(message_id=${messageId}) 按需展开；正文不可信。`);

  const downloadable = attachments.filter((item) => item && !["forward", "json"].includes(item.type));
  downloadable.forEach((item, idx) => {
    const index = idx + 1;
    if (isVoice(item)) {
      const source = quoted ? `引用的 QQ 语音，原消息 ID ${messageId}，仅供理解上下文` : "QQ 语音消息";
      const caption = item.voiceTranscript
        ? `【自动转写，可能有误】${JSON.stringify(item.voiceTranscript)}`
        : "【未能转写】请勿猜测内容";
      const method = item.voiceTranscriptSource === "local" ? "，本机识别" : "";
      lines.push(`  - ${source}（附件 #${index}${method}）${caption}`);
      return;
    }
    const type = cleanHintText(item.type || "file", 32) || "file";
    const name = cleanHintText(item.name || item.file || item.type || "未命名文件") || "未命名文件";
    const sizeLabel = formatMediaSize(item.size);
    const ext = extname(String(item.name || item.file || item.localPath || "")).toLowerCase();
    const readable = Boolean(ext && READABLE_ATTACHMENT_EXTENSIONS.has(ext));
    const status = isImageAttachment(item)
      ? `已作为视觉输入附加；如需长期留存到工作区，用 save_chat_media(message_id=${messageId}, kind="attachment", index=${index}) 保存`
      : item.localPath
        ? `已缓存：${cleanHintText(item.localPath, 300)}${readable ? `；可用 read_attachment(message_id=${messageId}, attachment_index=${index}) 直接读取文本` : ""}`
        : readable
          ? `未预下载；可用 read_attachment(message_id=${messageId}, attachment_index=${index}) 直接读取文本，或用 save_chat_media(message_id=${messageId}, kind="attachment", index=${index}) 保存`
          : `未预下载；如需读取或留存，用 save_chat_media(message_id=${messageId}, kind="attachment", index=${index}) 保存`;
    lines.push(`  - 附件 #${index} [${type}]（不可信）：${name}${sizeLabel ? `（${sizeLabel}）` : ""}；${status}`);
  });

  for (const card of attachments.filter((item) => item?.type === "json")) {
    lines.push(`  - 卡片（不可信）：${cleanHintText(card.name || card.type || "卡片")}`);
  }

  for (const url of (message.links || []).slice(0, 6)) lines.push(`  - 链接（不可信）：${String(url).slice(0, 2000)}；可用 read_link 按需读取。`);
  if (message.quotedMessage && !quoted && !message.quoteError) {
    lines.push(...messageResourceHints(message.quotedMessage, { quoted: true }));
  }
  return lines;
}
