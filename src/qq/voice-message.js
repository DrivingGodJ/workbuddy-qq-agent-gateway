export const isVoice = item => item?.type === "record" || item?.type === "audio";

export function cleanVoiceTranscript(value) {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\s\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/gu, " ").trim();
  if (!text || /^\[(?:QQ)?语音(?:消息)?\]$/u.test(text)) return "";
  return text.length > 3000 ? text.slice(0, 3000) + "…（转写已截断）" : text;
}

// SnowLuma resolves only the first record of a message. Never copy its
// transcript to other clips, even if their filenames happen to match.
export async function fetchVoiceTranscript(message, oneBot) {
  const items = message.attachments || [];
  let index = items.findIndex(item => item?.type === "record");
  if (index < 0) index = items.findIndex(isVoice);
  if (index < 0 || items[index].voiceTranscript) return null;
  try {
    const text = cleanVoiceTranscript(await oneBot.getVoiceText(message.messageId));
    return text ? { index, text } : null;
  } catch {
    // Unsupported bridge, expired voice, recall and timeouts must not drop the original message.
    return null;
  }
}

// The bridge can only identify the first clip. The cache, however, has a
// separate file for each attachment. Never replace sender or bridge text.
export async function completeVoiceTranscripts(message, native, recognize) {
  if (native) message.attachments[native.index].voiceTranscript = native.text;
  for (const item of message.attachments || []) {
    if (!isVoice(item) || item.voiceTranscript || !item.localPath) continue;
    try {
      const text = cleanVoiceTranscript(await recognize(item.localPath));
      if (!text) continue;
      item.voiceTranscript = text;
      item.voiceTranscriptSource = "local";
    } catch {
      // A decoder failure must not interrupt handling of the original message.
      console.warn("Local QQ voice transcription unavailable");
    }
  }
}

// Only put a barrier behind a voice message. A fast follow-up must not reach
// the Agent ahead of that voice. Other chats and recall notices stay independent.
export function createVoiceMessageOrder() {
  const tails = new Map();
  return (message, deliver) => {
    const key = message.rawType + ":" + message.groupId;
    const previous = tails.get(key);
    if (!previous && !message.attachments?.some(isVoice)) return deliver();
    const current = (previous || Promise.resolve()).then(deliver);
    const done = () => { if (tails.get(key) === tail) tails.delete(key); };
    const tail = current.then(done, done);
    tails.set(key, tail);
    return current;
  };
}
