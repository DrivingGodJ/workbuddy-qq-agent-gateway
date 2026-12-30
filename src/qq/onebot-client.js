import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { decodeCqEntities, parseCqCodeSegments } from "./message-normalizer.js";

const DEFAULT_FILE_UPLOAD_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const MAX_ONEBOT_RESPONSE_BYTES = 4 * 1024 * 1024;

export class OneBotClient {
  constructor({
    verifyContainer,
    baseUrl,
    accessToken = "",
    fetchImpl = fetch,
    longRequestImpl = requestJsonOverNodeHttp,
    fileUploadTimeoutMs = DEFAULT_FILE_UPLOAD_TIMEOUT_MS,
    readOnlyGroupIds = [],
    canReply = () => true
  } = {}) {
    this.verifyContainer = verifyContainer;
    this.baseUrl = String(baseUrl || "http://127.0.0.1:3000").replace(/\/$/, "");
    this.accessToken = String(accessToken || "");
    this.fetchImpl = fetchImpl;
    this.longRequestImpl = longRequestImpl;
    this.fileUploadTimeoutMs = normalizeTimeout(fileUploadTimeoutMs, DEFAULT_FILE_UPLOAD_TIMEOUT_MS);
    this.readOnlyGroupIds = new Set((readOnlyGroupIds || []).map(String));
    this.canReply = canReply;
  }

  setReadOnlyGroupIds(groupIds = []) {
    this.readOnlyGroupIds = new Set(groupIds.map(String));
  }

  async getLoginInfo() {
    return this.request("/get_login_info", null, { method: "GET", timeoutMs: 3000 });
  }

  async getStatus() {
    return this.request("/get_status", null, { method: "GET", timeoutMs: 3000 });
  }

  async loginStatus() {
    try {
      const [account, runtime] = await Promise.all([this.getLoginInfo(), this.getStatus()]);
      const userId = Number(account.data?.user_id);
      const status = runtime.data ?? null;
      const ok = Number.isSafeInteger(userId) && userId > 0 && status?.online !== false;
      return {
        ok,
        login: ok ? { user_id: userId, nickname: account.data?.nickname ?? null } : null,
        status,
        error: ok ? null : "QQ 尚未登录"
      };
    } catch (error) {
      return { ok: false, login: null, status: null, error: error.message };
    }
  }

  async getGroupInfo(groupId) {
    const result = await this.request("/get_group_info", {
      group_id: Number(groupId),
      no_cache: false
    });
    return result.data || null;
  }

  async getGroupList() {
    const result = await this.request("/get_group_list", { no_cache: false });
    return Array.isArray(result.data) ? result.data : [];
  }

  async getGroupMemberInfo(groupId, userId, { noCache = false } = {}) {
    const result = await this.request("/get_group_member_info", {
      group_id: Number(groupId),
      user_id: Number(userId),
      no_cache: Boolean(noCache)
    }, { timeoutMs: 6000 });
    return result.data || null;
  }

  async getStrangerInfo(userId) {
    const result = await this.request("/get_stranger_info", {
      user_id: Number(userId),
      no_cache: false
    });
    return result.data || null;
  }

  async getFriendList() {
    const result = await this.request("/get_friend_list", { no_cache: false }, { timeoutMs: 8000 });
    return Array.isArray(result.data) ? result.data : [];
  }

  async getMessage(messageId) {
    const result = await this.request("/get_msg", { message_id: Number(messageId) });
    return result.data || null;
  }

  async getVoiceText(messageId) {
    const id = String(messageId ?? "");
    if (!/^-?\d+$/u.test(id) || !Number.isSafeInteger(Number(id))) return "";
    // QQ may resolve asynchronously. SnowLuma waits up to 20 seconds for its result push.
    const result = await this.request("/fetch_ptt_text", { message_id: Number(id) }, { timeoutMs: 22_000 });
    if (result.body?.retcode != null && Number(result.body.retcode) !== 0) return "";
    return typeof result.data === "string" ? result.data : result.data?.text;
  }

  async deleteMessage(messageId) {
    const id = String(messageId || "").trim();
    if (!/^-?\d+$/u.test(id)) throw new Error("无效的 QQ 消息 ID");
    const result = await this.request("/delete_msg", { message_id: Number(id) });
    if (result.body?.retcode != null && Number(result.body.retcode) !== 0) {
      throw new Error(result.body?.wording || `QQ 撤回失败：${result.body.retcode}`);
    }
    return { ok: true, status: result.status, body: result.body };
  }

  async getForwardMessages({ forwardId = null, messageId = null } = {}) {
    const body = forwardId ? { id: String(forwardId) } : { message_id: String(messageId || "") };
    const result = await this.request("/get_forward_msg", body, { timeoutMs: 10_000 });
    const messages = Array.isArray(result.data) ? result.data : result.data?.messages;
    if (!Array.isArray(messages)) throw new Error("QQ 未返回有效的合并转发记录");
    return messages;
  }

  async resolveImageRef(ref, { forceRefresh = false, messageId = null } = {}) {
    const cleanUrl = ref?.url ? decodeCqEntities(ref.url) : "";
    if (!forceRefresh && cleanUrl) return { url: cleanUrl };
    const fileRef = ref?.file || ref?.fileId || "";
    let lastError = null;
    let fromGetImage = null;
    if (fileRef) {
      try {
        const result = await this.request("/get_image", { file: String(fileRef) });
        if (result?.data?.url || result?.data?.file || result?.data?.base64) {
          fromGetImage = result.data;
          const gotUrl = decodeCqEntities(fromGetImage.url || (/^https?:\/\//i.test(String(fromGetImage.file || "")) ? fromGetImage.file : ""));
          if (gotUrl || fromGetImage.base64) {
            return { ...fromGetImage, ...(gotUrl ? { url: gotUrl } : {}) };
          }
        }
      } catch (error) {
        lastError = classifyOneBotMediaError(error);
      }
    }
    if (messageId != null) {
      const fromMessage = await this.resolveMediaFromMessage(messageId, ref, "image").catch((error) => {
        lastError ||= classifyOneBotMediaError(error);
        return null;
      });
      if (fromMessage) {
        const merged = { ...(fromGetImage || {}), ...fromMessage };
        if (merged.url) merged.url = decodeCqEntities(merged.url);
        return merged;
      }
    }
    if (fromGetImage) return fromGetImage;
    if (lastError?.code === "EXPIRED_OR_DELETED") throw lastError;
    if (!forceRefresh && cleanUrl) return { url: cleanUrl };
    if (lastError) throw lastError;
    return null;
  }

  async resolveGroupFileRef(groupId, ref, { forceRefresh = false } = {}) {
    if (!forceRefresh && ref?.url) return { url: ref.url };
    if (!ref?.fileId) return ref?.url ? { url: ref.url } : null;
    try {
      const result = await this.request("/get_group_file_url", {
        group_id: Number(groupId),
        file_id: String(ref.fileId),
        ...(ref.busid != null && Number.isFinite(Number(ref.busid)) ? { busid: Number(ref.busid) } : {})
      });
      return result?.data || null;
    } catch (error) {
      throw classifyOneBotMediaError(error);
    }
  }

  async resolvePrivateFileRef(_userId, ref, { forceRefresh = false } = {}) {
    if (!forceRefresh && ref?.url) return { url: ref.url };
    if (!ref?.fileId && !ref?.file) return ref?.url ? { url: ref.url } : null;
    try {
      const result = await this.request("/get_file", {
        ...(ref.file ? { file: String(ref.file) } : {}),
        ...(ref.fileId ? { file_id: String(ref.fileId) } : {})
      });
      return result?.data || null;
    } catch (error) {
      throw classifyOneBotMediaError(error);
    }
  }

  async resolveMediaRef({ targetType = "group", groupId = null, messageId = null, ref = null, kind = null, forceRefresh = false } = {}) {
    if (!ref) return null;
    const initialUrl = ref.url ? decodeCqEntities(ref.url) : "";
    if (!forceRefresh && initialUrl) {
      return { url: initialUrl, ...(ref.file ? { file: ref.file } : {}) };
    }

    const effectiveKind = String(kind || ref.type || (ref.emojiId || ref.subType != null ? "image" : "file"));
    let lastError = null;

    if (targetType === "group" && effectiveKind === "file" && groupId) {
      if (ref.fileId) {
        try {
          const data = await this.resolveGroupFileRef(groupId, ref, { forceRefresh: true });
          if (data?.url || data?.file) return data;
        } catch (error) {
          lastError = classifyOneBotMediaError(error);
        }
      }
      if (messageId != null) {
        const fromMessage = await this.resolveMediaFromMessage(messageId, ref, "file").catch((error) => {
          lastError ||= classifyOneBotMediaError(error);
          return null;
        });
        if (fromMessage) return fromMessage;
      }
      if (lastError?.code === "EXPIRED_OR_DELETED") throw lastError;
      if (initialUrl) return { url: initialUrl };
      if (lastError) throw lastError;
      return null;
    }

    if (effectiveKind === "image") {
      let fromGetImage = null;
      const imageRef = ref.file || ref.fileId || "";
      if (imageRef) {
        try {
          const result = await this.request("/get_image", { file: String(imageRef) });
          if (result?.data?.url || result?.data?.file || result?.data?.base64) {
            fromGetImage = { ...result.data };
            if (fromGetImage.url) fromGetImage.url = decodeCqEntities(fromGetImage.url);
            const gotUrl = decodeCqEntities(fromGetImage.url || (/^https?:\/\//i.test(String(fromGetImage.file || "")) ? fromGetImage.file : ""));
            if (gotUrl || fromGetImage.base64) {
              return { ...fromGetImage, ...(gotUrl ? { url: gotUrl } : {}) };
            }
          }
        } catch (error) {
          lastError = classifyOneBotMediaError(error);
        }
      }
      if (messageId != null) {
        const fromMessage = await this.resolveMediaFromMessage(messageId, ref, "image").catch((error) => {
          lastError ||= classifyOneBotMediaError(error);
          return null;
        });
        if (fromMessage) {
          const merged = { ...(fromGetImage || {}), ...fromMessage };
          if (merged.url) merged.url = decodeCqEntities(merged.url);
          return merged;
        }
      }
      if (lastError?.code === "EXPIRED_OR_DELETED") throw lastError;
      const fallbackUrl = initialUrl || (ref.originalUrl ? decodeCqEntities(ref.originalUrl) : "");
      if (fallbackUrl) return { url: fallbackUrl };
      if (fromGetImage) return fromGetImage;
      if (ref.file) return { file: ref.file };
      if (lastError) throw lastError;
      return null;
    }

    if (ref.fileId || ref.file) {
      try {
        const result = await this.request("/get_file", {
          ...(ref.file ? { file: String(ref.file) } : {}),
          ...(ref.fileId ? { file_id: String(ref.fileId) } : {})
        });
        if (result?.data?.url || result?.data?.file) return result.data;
      } catch (error) {
        lastError = classifyOneBotMediaError(error);
      }
    }
    if (messageId != null) {
      const fromMessage = await this.resolveMediaFromMessage(messageId, ref, effectiveKind).catch((error) => {
        lastError ||= classifyOneBotMediaError(error);
        return null;
      });
      if (fromMessage) return fromMessage;
    }
    if (lastError?.code === "EXPIRED_OR_DELETED") throw lastError;
    if (ref.url) return { url: ref.url };
    if (lastError) throw lastError;
    return null;
  }

  async resolveMediaFromMessage(messageId, ref, effectiveKind) {
    const message = await this.getMessage(messageId);
    const segments = Array.isArray(message?.message)
      ? message.message
      : typeof message?.message === "string" && message.message.includes("[CQ:")
        ? parseCqCodeSegments(message.message)
        : typeof message?.raw_message === "string" && message.raw_message.includes("[CQ:")
          ? parseCqCodeSegments(message.raw_message)
          : [];
    if (segments.length === 0) return null;

    if (effectiveKind === "image") {
      const imageSegments = segments.filter((seg) => seg?.type === "image" || seg?.type === "mface");
      const matched = imageSegments.find((seg) =>
        (ref.file && seg.data?.file === ref.file)
        || (ref.fileId && (seg.data?.file_id === ref.fileId || seg.data?.fileId === ref.fileId || seg.data?.file === ref.fileId))
        || (ref.emojiId && seg.data?.emoji_id === ref.emojiId)
      ) || (Number.isInteger(ref.index) ? imageSegments[ref.index] : null)
        || (imageSegments.length === 1 ? imageSegments[0] : null);
      const url = decodeCqEntities(matched?.data?.url || matched?.data?.src || matched?.data?.imageUrl || matched?.data?.image_url || "");
      const file = String(matched?.data?.file || matched?.data?.file_id || "");
      const base64 = matched?.data?.base64 || "";
      return url || file || base64
        ? { ...(url ? { url } : {}), ...(file ? { file } : {}), ...(base64 ? { base64 } : {}) }
        : null;
    }

    const allowedTypes = effectiveKind === "record" || effectiveKind === "audio"
      ? new Set(["record", "audio", "file"])
      : effectiveKind === "video"
        ? new Set(["video", "file"])
        : new Set(["file"]);
    const mediaSegments = segments.filter((seg) => allowedTypes.has(seg?.type));
    const matched = mediaSegments.find((seg) =>
      (ref.fileId && (String(seg.data?.file_id || seg.data?.id || "") === String(ref.fileId)))
      || (ref.file && seg.data?.file === ref.file)
      || (ref.name && seg.data?.name === ref.name)
    ) || (mediaSegments.length === 1 ? mediaSegments[0] : null);
    const url = matched?.data?.url || "";
    const file = matched?.data?.file || "";
    return url || file ? { ...(url ? { url } : {}), ...(file ? { file } : {}) } : null;
  }

  async sendGroupMessage(groupId, text, { replyToMessageId = null } = {}) {
    const message = [];
    if (replyToMessageId != null && !String(replyToMessageId).startsWith("gateway-ui-")) {
      message.push({ type: "reply", data: { id: String(replyToMessageId) } });
    }
    message.push({ type: "text", data: { text: String(text || "") } });
    return this.sendGroupSegments(groupId, message);
  }

  async sendGroupImage(groupId, file) {
    return this.sendGroupSegments(groupId, [
      { type: "image", data: { file: String(file) } }
    ]);
  }

  async sendGroupSticker(groupId, file, { summary = "[动画表情]" } = {}) {
    return this.sendGroupSegments(groupId, [
      { type: "image", data: { file: String(file), sub_type: 1, summary: String(summary || "[动画表情]") } }
    ]);
  }

  async sendGroupMarketFace(groupId, { emojiId, emojiPackageId = 0, key = "", summary = "表情" } = {}) {
    return this.sendGroupSegments(groupId, [
      {
        type: "mface",
        data: {
          emoji_id: String(emojiId || ""),
          emoji_package_id: Number(emojiPackageId || 0),
          key: String(key || ""),
          summary: String(summary || "表情")
        }
      }
    ]);
  }

  async sendGroupFace(groupId, faceId) {
    return this.sendGroupSegments(groupId, [
      { type: "face", data: { id: Number(faceId) } }
    ]);
  }

  async sendGroupPoke(groupId, userId) {
    this.assertWritableGroup(groupId);
    const normalizedGroupId = requireNumericQqId(groupId, "group id");
    const normalizedUserId = requireNumericQqId(userId, "user id");
    const result = await this.request("/group_poke", {
      group_id: normalizedGroupId,
      user_id: normalizedUserId
    });
    return {
      ok: result.ok && (result.body?.status == null || result.body.status === "ok"),
      status: result.status,
      body: result.body
    };
  }

  async sendGroupSegments(groupId, message) {
    this.assertWritableGroup(groupId);
    const result = await this.request("/send_group_msg", {
      group_id: Number(groupId),
      message
    });
    return {
      ok: result.ok && (result.body?.status == null || result.body.status === "ok"),
      status: result.status,
      body: result.body
    };
  }

  async sendPrivateMessage(userId, text, { replyToMessageId = null } = {}) {
    return this.sendPrivateSegments(userId, [
      ...(replyToMessageId == null ? [] : [{ type: "reply", data: { id: String(replyToMessageId) } }]),
      { type: "text", data: { text: String(text || "") } }
    ]);
  }

  async sendPrivateImage(userId, file) {
    return this.sendPrivateSegments(userId, [
      { type: "image", data: { file: String(file) } }
    ]);
  }

  async sendPrivateSticker(userId, file, { summary = "[动画表情]" } = {}) {
    return this.sendPrivateSegments(userId, [
      { type: "image", data: { file: String(file), sub_type: 1, summary: String(summary || "[动画表情]") } }
    ]);
  }

  async sendPrivateMarketFace(userId, { emojiId, emojiPackageId = 0, key = "", summary = "表情" } = {}) {
    return this.sendPrivateSegments(userId, [
      {
        type: "mface",
        data: {
          emoji_id: String(emojiId || ""),
          emoji_package_id: Number(emojiPackageId || 0),
          key: String(key || ""),
          summary: String(summary || "表情")
        }
      }
    ]);
  }

  async sendPrivateFace(userId, faceId) {
    return this.sendPrivateSegments(userId, [
      { type: "face", data: { id: Number(faceId) } }
    ]);
  }

  async sendPrivateSegments(userId, message) {
    this.assertReplyEnabled("private", userId);
    const result = await this.request("/send_private_msg", {
      user_id: Number(userId),
      message
    });
    return {
      ok: result.ok && (result.body?.status == null || result.body.status === "ok"),
      status: result.status,
      body: result.body
    };
  }

  async uploadGroupFile(groupId, file, name) {
    this.assertWritableGroup(groupId);
    const result = await this.request("/upload_group_file", {
      group_id: Number(groupId),
      file: String(file),
      name: String(name || "file"),
      upload_file: true
    }, {
      // SnowLuma keeps this HTTP request open until QQ's chunked Highway upload
      // is complete. Node's built-in fetch gives up waiting for response headers
      // after roughly five minutes, even though SnowLuma can still finish and
      // publish the file later. Use the native HTTP path with an explicit long
      // timeout so a slow but successful upload is not recorded as failed.
      longRunning: true,
      timeoutMs: this.fileUploadTimeoutMs
    });
    return {
      ok: result.ok && (result.body?.status == null || result.body.status === "ok"),
      status: result.status,
      body: result.body,
      fileId: result.data?.file_id || null
    };
  }

  async uploadPrivateFile(userId, file, name) {
    this.assertReplyEnabled("private", userId);
    const result = await this.request("/upload_private_file", {
      user_id: Number(userId),
      file: String(file),
      name: String(name || "file"),
      upload_file: true
    }, {
      longRunning: true,
      timeoutMs: this.fileUploadTimeoutMs
    });
    return {
      ok: result.ok && (result.body?.status == null || result.body.status === "ok"),
      status: result.status,
      body: result.body,
      fileId: result.data?.file_id || null
    };
  }

  async fetchCustomFaceDetails(count = 1000) {
    const result = await this.request("/fetch_custom_face_detail", {
      count: Math.max(0, Math.floor(Number(count) || 0))
    });
    if (result.body?.status !== "ok" || Number(result.body?.retcode) !== 0 || result.body?.retcode == null || !Array.isArray(result.data)) {
      throw new Error("QQ 收藏列表未返回明确成功与有效数据，不能据此确认已删除");
    }
    return result.data;
  }

  async addCustomFace(file) {
    const result = await this.request("/add_custom_face", { file: String(file) }, {
      longRunning: true,
      timeoutMs: 45_000
    });
    return {
      emojiId: String(result.data?.emoji_id || result.data || "").trim() || null,
      body: result.body
    };
  }

  async deleteCustomFace(emojiId) {
    const id = String(emojiId || "").trim();
    if (!id) throw new Error("无效的 QQ 收藏表情 ID");
    const result = await this.request("/delete_custom_face", { emoji_id: id }, { timeoutMs: 15_000 });
    if (result.body?.status !== "ok" || result.body?.retcode == null || Number(result.body.retcode) !== 0) {
      throw new Error(result.body?.wording || result.body?.message || "QQ 收藏表情删除结果不确定");
    }
    return { ok: true };
  }

  async modifyCustomFace(emojiId, description) {
    const result = await this.request("/modify_custom_face", {
      emoji_id: String(emojiId),
      desc: String(description || "").slice(0, 80)
    });
    return { ok: result.ok, status: result.status, body: result.body };
  }

  async getQzoneFeeds(count = 30) {
    return (await this.getQzoneFeedPage(1, count)).feeds;
  }

  async getQzoneFeedPage(pageNum = 1, count = 50) {
    const result = await this.requestQzone("/get_qzone_feeds", {
      page_num: Math.max(1, Math.floor(Number(pageNum) || 1)),
      count: Math.max(1, Math.min(50, Math.floor(Number(count) || 30)))
    });
    return {
      feeds: Array.isArray(result.data?.feeds) ? result.data.feeds : [],
      hasMore: typeof result.data?.has_more === "boolean" ? result.data.has_more : null
    };
  }

  async publishQzone(content, { images = [] } = {}) {
    return this.requestQzone("/send_qzone_msg", {
      content: String(content || ""),
      images: images.map(String),
      ugc_right: 1
    });
  }

  async likeQzone({ uin, tid, abstime = 0 }) {
    return this.requestQzone("/like_qzone", {
      target_uin: requireNumericQqId(uin, "user id"),
      tid: String(tid || ""),
      abstime: Math.max(0, Math.floor(Number(abstime) || 0))
    });
  }

  async getQzoneMsgDetail({ uin = "", tid, pos = 0, num = 20 } = {}) {
    const feedTid = String(tid || "").trim();
    if (!feedTid) throw new Error("Qzone tid is required");
    const payload = {
      tid: feedTid,
      pos: Math.max(0, Math.floor(Number(pos) || 0)),
      num: Math.max(1, Math.min(50, Math.floor(Number(num) || 20)))
    };
    const targetUin = String(uin || "").trim();
    if (/^\d{5,14}$/.test(targetUin)) payload.target_uin = targetUin;
    const result = await this.requestQzone("/get_qzone_msg_detail", payload);
    return result.data && typeof result.data === "object" ? result.data : {};
  }

  async commentQzone({ uin, tid, content, commentId = "", commentUin = "", replyUin = "", replyName = "", targetNickname = "" }) {
    const targetUin = requireNumericQqId(uin, "user id");
    const feedTid = String(tid || "");
    const text = String(content || "");
    const replyCommentId = String(commentId ?? "").trim();
    const normalizedCommentUin = String(commentUin ?? "").trim();
    const normalizedReplyUin = String(replyUin ?? "").trim();
    const normalizedReplyName = String(replyName ?? "").trim();
    const fallbackTargetName = String(targetNickname || normalizedReplyName || "").trim();
    const fallbackContent = fallbackTargetName ? `回复 ${fallbackTargetName}：${text}` : text;

    if (!replyCommentId) {
      return this.requestQzone("/comment_qzone", {
        target_uin: targetUin,
        tid: feedTid,
        content: text
      });
    }
    if (!/^\d{5,14}$/.test(normalizedCommentUin)) {
      return this.requestQzone("/comment_qzone", {
        target_uin: targetUin,
        tid: feedTid,
        content: fallbackContent
      });
    }

    const payload = {
      target_uin: targetUin,
      tid: feedTid,
      content: text,
      comment_id: replyCommentId,
      comment_uin: Number(normalizedCommentUin)
    };
    const includeReplyTarget = /^\d{5,14}$/.test(normalizedReplyUin) && Boolean(normalizedReplyName);
    if (includeReplyTarget) {
      payload.reply_uin = Number(normalizedReplyUin);
      payload.reply_name = normalizedReplyName;
      const escapedReplyName = normalizedReplyName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      const redundantPrefixRe = new RegExp(
        `^(?:回复\\s*${escapedReplyName}\\s*[：:]|@${escapedReplyName}(?:\\s*[：:,，]|\\s+))\\s*`,
        "u"
      );
      const trimmedLeading = text.trimStart();
      const prefixMatch = trimmedLeading.match(redundantPrefixRe);
      if (prefixMatch) {
        const stripped = trimmedLeading.slice(prefixMatch[0].length).trim();
        if (stripped) payload.content = stripped;
      }
    }

    try {
      return await this.requestQzone("/comment_qzone", payload);
    } catch (error) {
      if (!isQzoneCommentParamError(error)) throw error;
      return this.requestQzone("/comment_qzone", {
        target_uin: targetUin,
        tid: feedTid,
        content: fallbackContent
      });
    }
  }

  async requestQzone(path, body) {
    const result = await this.request(path, body);
    if (result.body?.retcode != null && Number(result.body.retcode) !== 0) {
      const error = new Error(result.body?.wording || result.body?.message || `QQ 空间请求失败 (${result.body.retcode})`);
      error.code = "QZONE_ACTION_FAILED";
      error.status = result.status;
      error.body = result.body;
      error.retcode = result.body.retcode;
      throw error;
    }
    return result;
  }

  assertWritableGroup(groupId) {
    if (this.readOnlyGroupIds.has(String(groupId))) {
      const error = new Error(`QQ group ${groupId} is a READ_ONLY_SOURCE_GROUP`);
      error.code = "READ_ONLY_SOURCE_GROUP";
      throw error;
    }
    this.assertReplyEnabled("group", groupId);
  }

  assertReplyEnabled(targetType, targetId) {
    if (this.canReply(targetType, String(targetId))) return;
    const error = new Error("本会话回复已关闭，消息继续记录");
    error.code = "REPLY_DISABLED";
    throw error;
  }

  async request(path, body = null, { method = "POST", longRunning = false, timeoutMs = null } = {}) {
    await this.verifyContainer?.();
    const url = `${this.baseUrl}${path}`;
    const headers = {
      ...(body == null ? {} : { "content-type": "application/json" }),
      ...(this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {})
    };
    const payload = body == null ? null : JSON.stringify(body);
    const response = longRunning
      ? await this.longRequestImpl(url, { method, headers, body: payload, timeoutMs })
      : await this.fetchImpl(url, {
          method,
          headers,
          ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
          ...(payload == null ? {} : { body: payload })
        });
    const parsed = longRunning
      ? (response.body && typeof response.body === "object" ? response.body : {})
      : await response.json().catch(() => ({}));
    if (!response.ok || parsed?.status === "failed") {
      const error = new Error(parsed?.wording || parsed?.message || `OneBot ${path} returned HTTP ${response.status}`);
      error.status = response.status;
      error.body = parsed;
      throw error;
    }
    return { ok: response.ok, status: response.status, body: parsed, data: parsed?.data };
  }
}

function requireNumericQqId(value, label) {
  const normalized = String(value ?? "").trim();
  if (!/^\d{5,14}$/.test(normalized)) throw new Error(`Invalid QQ ${label}`);
  return Number(normalized);
}

function requestJsonOverNodeHttp(url, { method = "POST", headers = {}, body = null, timeoutMs = DEFAULT_FILE_UPLOAD_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const requestImpl = target.protocol === "https:" ? httpsRequest : httpRequest;
    const requestHeaders = {
      ...headers,
      ...(body == null ? {} : { "content-length": Buffer.byteLength(body) })
    };
    const request = requestImpl(target, { method, headers: requestHeaders }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_ONEBOT_RESPONSE_BYTES) {
          const error = new Error("OneBot response exceeded the configured size limit");
          error.code = "ONEBOT_RESPONSE_TOO_LARGE";
          response.destroy(error);
          return;
        }
        chunks.push(chunk);
      });
      response.once("error", reject);
      response.once("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        let parsed = {};
        if (raw) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = {};
          }
        }
        const status = Number(response.statusCode || 0);
        resolve({ ok: status >= 200 && status < 300, status, body: parsed });
      });
    });
    request.once("error", reject);
    if (Number(timeoutMs) > 0) {
      request.setTimeout(Number(timeoutMs), () => {
        const error = new Error(`OneBot file upload timed out after ${Number(timeoutMs)} ms`);
        error.code = "ONEBOT_FILE_UPLOAD_TIMEOUT";
        request.destroy(error);
      });
    }
    if (body != null) request.write(body);
    request.end();
  });
}

function normalizeTimeout(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function isQzoneCommentParamError(error) {
  if (!error) return false;
  if (Number(error.status) === 400) return true;
  if (Number(error.retcode ?? error.body?.retcode) === -10004) return true;
  const detail = [error.message, error.body?.wording, error.body?.message].filter(Boolean).join(" ");
  return /-10004|参数错误|invalid param|bad request/iu.test(detail);
}

const EXPIRED_ONEBOT_PATTERN = /expired|not.?found|deleted|no such|不存在|已过期|过期|失效|已删除|已撤回|无法找到/iu;

function classifyOneBotMediaError(error) {
  if (!error) return error;
  if (error.code === "EXPIRED_OR_DELETED") return error;
  const status = Number(error.status || 0);
  const text = `${error.message || ""} ${error.body?.wording || ""} ${error.body?.message || ""}`;
  if ([403, 404, 410].includes(status) || EXPIRED_ONEBOT_PATTERN.test(text)) {
    error.code = "EXPIRED_OR_DELETED";
  }
  return error;
}
