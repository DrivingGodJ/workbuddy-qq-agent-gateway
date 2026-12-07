import { createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { DEFAULT_WORKSPACE_MAX_BYTES } from "../storage/workspace-quota.js";
import { WORKSPACE_DOWNLOADS_DIR } from "./workspace-bootstrap.js";

const EXT_BY_MIME = new Map([
  ["image/jpeg", ".jpg"],
  ["image/jpg", ".jpg"],
  ["image/png", ".png"],
  ["image/gif", ".gif"],
  ["image/webp", ".webp"],
  ["image/bmp", ".bmp"],
  ["image/heic", ".heic"],
  ["image/heif", ".heif"],
  ["image/tiff", ".tiff"],
  ["application/pdf", ".pdf"],
  ["application/zip", ".zip"],
  ["application/json", ".json"],
  ["text/plain", ".txt"],
  ["video/mp4", ".mp4"],
  ["audio/mpeg", ".mp3"]
]);

const MIME_BY_EXT = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".bmp", "image/bmp"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
  [".tiff", "image/tiff"],
  [".tif", "image/tiff"],
  [".pdf", "application/pdf"],
  [".zip", "application/zip"],
  [".json", "application/json"],
  [".txt", "text/plain"],
  [".md", "text/markdown"],
  [".csv", "text/csv"],
  [".mp4", "video/mp4"],
  [".mp3", "audio/mpeg"]
]);

const EXPIRED_ERROR_PATTERN = /expired|not.?found|deleted|no such|不存在|已过期|过期|失效|已删除|已撤回|无法找到/iu;

export class WorkspaceMediaDownloader {
  constructor({
    oneBot,
    mediaManager = null,
    getMaxWorkspaceBytes = () => DEFAULT_WORKSPACE_MAX_BYTES,
    maxFileBytes = null,
    fetchImpl = fetch,
    requestTimeoutMs = 120_000
  } = {}) {
    this.oneBot = oneBot;
    this.mediaManager = mediaManager;
    this.getMaxWorkspaceBytes = typeof getMaxWorkspaceBytes === "function"
      ? getMaxWorkspaceBytes
      : () => DEFAULT_WORKSPACE_MAX_BYTES;
    this.maxFileBytes = Number.isFinite(Number(maxFileBytes)) && Number(maxFileBytes) > 0
      ? Math.floor(Number(maxFileBytes))
      : null;
    this.fetchImpl = fetchImpl;
    this.requestTimeoutMs = Math.max(1000, Number(requestTimeoutMs) || 120_000);
  }

  async saveMedia({
    workspaceDir,
    message,
    kind,
    index = 1,
    filename = null,
    isRecalled = () => false,
    sourceTargetType = "group",
    sourceGroupId = null,
    shouldStop = () => false
  } = {}) {
    if (!workspaceDir || typeof workspaceDir !== "string") {
      throw makeError("UNSUPPORTED_SOURCE", "工作区目录无效");
    }
    if (kind !== "attachment" && kind !== "image") {
      throw makeError("UNSUPPORTED_SOURCE", `不支持的媒体类型：${String(kind || "")}`);
    }
    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 1 || idx > 20) {
      throw makeError("NOT_FOUND", "媒体序号须为 1–20 之间的整数");
    }

    if (await shouldStop()) {
      throw makeError("NETWORK_ERROR", "任务已中止，取消保存文件");
    }
    if (await isRecalled(message)) {
      throw makeError("RECALLED", "原消息已被撤回，无法保存到工作区");
    }

    const resolvedWorkspace = resolve(workspaceDir);
    const downloadsDir = join(resolvedWorkspace, WORKSPACE_DOWNLOADS_DIR);
    await mkdir(downloadsDir, { recursive: true });

    const maxBytes = resolveMaxBytes(this.getMaxWorkspaceBytes());
    const usedBytes = await measureDirectoryBytes(resolvedWorkspace);

    if (kind === "image") {
      return this.saveImage({
        resolvedWorkspace,
        downloadsDir,
        message,
        index: idx,
        filename,
        usedBytes,
        maxBytes,
        sourceTargetType,
        sourceGroupId,
        shouldStop
      });
    }

    return this.saveAttachment({
      resolvedWorkspace,
      downloadsDir,
      message,
      index: idx,
      filename,
      usedBytes,
      maxBytes,
      sourceTargetType,
      sourceGroupId,
      shouldStop
    });
  }

  async saveImage({
    resolvedWorkspace,
    downloadsDir,
    message,
    index,
    filename,
    usedBytes,
    maxBytes,
    sourceTargetType,
    sourceGroupId,
    shouldStop
  }) {
    const selected = selectImageItem(message, index);
    if (!selected) {
      throw makeError("NOT_FOUND", `消息中不存在第 ${index} 张图片`);
    }

    const lookupGroupId = selected.sourceGroupId || sourceGroupId || message?.groupId || null;
    const lookupMessageId = selected.sourceMessageId || message?.messageId || null;
    const lookupIndex = selected.sourceIndex || index;

    let candidateLocalPath = selected.localPath || null;
    if (candidateLocalPath) {
      const info = await stat(candidateLocalPath).catch(() => null);
      if (!info?.isFile()) candidateLocalPath = null;
    }
    if (!candidateLocalPath && this.mediaManager?.findCachedImageFile && lookupGroupId && lookupMessageId) {
      const hit = await this.mediaManager.findCachedImageFile(lookupGroupId, lookupMessageId, lookupIndex).catch(() => null);
      if (hit?.localPath) candidateLocalPath = hit.localPath;
    }

    if (candidateLocalPath) {
      const info = await stat(candidateLocalPath).catch(() => null);
      if (info?.isFile()) {
        this.assertWithinLimits(info.size, usedBytes, maxBytes);
        const realExt = inferExtension(candidateLocalPath, selected.mimeType, selected.url || selected.originalUrl || selected.file);
        const { targetPath, finalFilename } = await resolveSafeDownloadPath(
          downloadsDir,
          filename,
          selected.name || basename(candidateLocalPath) || `image-${index}`,
          realExt || ".jpg"
        );
        const partialPath = `${targetPath}.partial`;
        try {
          await copyFile(candidateLocalPath, partialPath);
          await rename(partialPath, targetPath);
        } finally {
          await rm(partialPath, { force: true }).catch(() => {});
        }
        const workspaceUsedBytes = await measureDirectoryBytes(resolvedWorkspace);
        return {
          ok: true,
          localPath: targetPath,
          relativePath: toRelativePosix(resolvedWorkspace, targetPath),
          filename: finalFilename,
          size: info.size,
          kind: "image",
          mimeType: normalizeMime(selected.mimeType) || mimeFromExtension(extname(targetPath)),
          workspaceUsedBytes,
          workspaceMaxBytes: maxBytes
        };
      }
    }

    const hasInitialUrl = Boolean(decodeHtmlAmp(selected.url || selected.originalUrl || ""));
    let resolvedRef = await this.resolveViaOneBot({
      targetType: sourceTargetType,
      groupId: lookupGroupId,
      messageId: lookupMessageId,
      ref: selected,
      kind: "image",
      forceRefresh: !hasInitialUrl
    });
    let source = chooseSource(resolvedRef, selected);
    if (!source) {
      throw makeError("UNSUPPORTED_SOURCE", "图片缺少可用的下载地址或本地路径");
    }

    const saveResolvedSource = async (activeSource) => {
      const realExt = inferExtension(
        activeSource.kind === "file" ? activeSource.path : activeSource.url || "",
        selected.mimeType,
        selected.name || selected.file
      );
      const { targetPath, finalFilename } = await resolveSafeDownloadPath(
        downloadsDir,
        filename,
        selected.name || selected.file || `image-${index}`,
        realExt || ".jpg"
      );
      const transferred = await this.transferSource({
        source: activeSource,
        targetPath,
        usedBytes,
        maxBytes,
        shouldStop
      });
      return { targetPath, finalFilename, downloaded: transferred };
    };

    let saved;
    try {
      saved = await saveResolvedSource(source);
    } catch (error) {
      if (error?.code === "EXPIRED_OR_DELETED" && hasInitialUrl) {
        resolvedRef = await this.resolveViaOneBot({
          targetType: sourceTargetType,
          groupId: lookupGroupId,
          messageId: lookupMessageId,
          ref: { ...selected, url: "", originalUrl: "" },
          kind: "image",
          forceRefresh: true
        });
        source = chooseSource(resolvedRef, {
          ...selected,
          url: "",
          originalUrl: "",
          file: resolvedRef?.url || resolvedRef?.base64 ? "" : selected.file
        });
        if (!source) throw error;
        saved = await saveResolvedSource(source);
      } else {
        throw error;
      }
    }

    const workspaceUsedBytes = await measureDirectoryBytes(resolvedWorkspace);
    return {
      ok: true,
      localPath: saved.targetPath,
      relativePath: toRelativePosix(resolvedWorkspace, saved.targetPath),
      filename: saved.finalFilename,
      size: saved.downloaded.size,
      kind: "image",
      mimeType: saved.downloaded.mimeType || normalizeMime(selected.mimeType) || mimeFromExtension(extname(saved.targetPath)),
      workspaceUsedBytes,
      workspaceMaxBytes: maxBytes
    };
  }

  async saveAttachment({
    resolvedWorkspace,
    downloadsDir,
    message,
    index,
    filename,
    usedBytes,
    maxBytes,
    sourceTargetType,
    sourceGroupId,
    shouldStop
  }) {
    const downloadable = (Array.isArray(message?.attachments) ? message.attachments : [])
      .filter((item) => item && !["forward", "json"].includes(item.type));
    const attachment = downloadable[index - 1];
    if (!attachment) {
      throw makeError("NOT_FOUND", `消息中不存在第 ${index} 个可下载附件`);
    }

    const metaSize = Number(attachment.size || 0);
    if (Number.isFinite(metaSize) && metaSize > 0) {
      this.assertWithinLimits(metaSize, usedBytes, maxBytes);
    } else if (usedBytes >= maxBytes) {
      throw makeQuotaExceededError(usedBytes, maxBytes, 0);
    }

    const lookupGroupId = sourceGroupId || message?.groupId || null;
    const lookupMessageId = message?.messageId || null;
    let candidateLocalPath = attachment.localPath || null;
    if (candidateLocalPath) {
      const info = await stat(candidateLocalPath).catch(() => null);
      if (!info?.isFile()) candidateLocalPath = null;
    }
    if (!candidateLocalPath && this.mediaManager?.findCachedAttachmentFile && lookupGroupId && lookupMessageId) {
      const hit = await this.mediaManager.findCachedAttachmentFile(lookupGroupId, lookupMessageId, {
        index,
        name: attachment.name || attachment.file || null
      }).catch(() => null);
      if (hit?.localPath) candidateLocalPath = hit.localPath;
    }

    if (candidateLocalPath) {
      const info = await stat(candidateLocalPath).catch(() => null);
      if (info?.isFile()) {
        this.assertWithinLimits(info.size, usedBytes, maxBytes);
        const realExt = inferExtension(
          attachment.name || attachment.file || candidateLocalPath,
          attachment.mimeType,
          candidateLocalPath
        );
        const { targetPath, finalFilename } = await resolveSafeDownloadPath(
          downloadsDir,
          filename,
          attachment.name || attachment.file || basename(candidateLocalPath) || `attachment-${index}`,
          realExt
        );
        const partialPath = `${targetPath}.partial`;
        try {
          await copyFile(candidateLocalPath, partialPath);
          await rename(partialPath, targetPath);
        } finally {
          await rm(partialPath, { force: true }).catch(() => {});
        }
        const workspaceUsedBytes = await measureDirectoryBytes(resolvedWorkspace);
        return {
          ok: true,
          localPath: targetPath,
          relativePath: toRelativePosix(resolvedWorkspace, targetPath),
          filename: finalFilename,
          size: info.size,
          kind: "attachment",
          mimeType: normalizeMime(attachment.mimeType) || mimeFromExtension(extname(targetPath)),
          workspaceUsedBytes,
          workspaceMaxBytes: maxBytes
        };
      }
    }

    if (!attachment.fileId && !attachment.url && !attachment.originalUrl && !attachment.file && !attachment.localPath) {
      throw makeError("UNSUPPORTED_SOURCE", "附件缺少可解析的文件标识或下载地址");
    }

    const resolvedRef = await this.resolveViaOneBot({
      targetType: sourceTargetType,
      groupId: lookupGroupId,
      messageId: lookupMessageId,
      ref: attachment,
      kind: attachment.type || "file",
      forceRefresh: true
    });

    const source = chooseSource(resolvedRef, attachment);
    if (!source) {
      throw makeError("UNSUPPORTED_SOURCE", "无法获取附件的有效下载地址");
    }

    const realExt = inferExtension(
      attachment.name || attachment.file || "",
      attachment.mimeType,
      source.kind === "file" ? source.path : source.url
    );
    const { targetPath, finalFilename } = await resolveSafeDownloadPath(
      downloadsDir,
      filename,
      attachment.name || attachment.file || `attachment-${index}`,
      realExt
    );

    const downloaded = await this.transferSource({
      source,
      targetPath,
      usedBytes,
      maxBytes,
      shouldStop
    });

    const workspaceUsedBytes = await measureDirectoryBytes(resolvedWorkspace);
    return {
      ok: true,
      localPath: targetPath,
      relativePath: toRelativePosix(resolvedWorkspace, targetPath),
      filename: finalFilename,
      size: downloaded.size,
      kind: "attachment",
      mimeType: downloaded.mimeType || normalizeMime(attachment.mimeType) || mimeFromExtension(extname(targetPath)),
      workspaceUsedBytes,
      workspaceMaxBytes: maxBytes
    };
  }

  assertWithinLimits(fileBytes, usedBytes, maxBytes) {
    if (this.maxFileBytes && fileBytes > this.maxFileBytes) {
      throw makeError("FILE_TOO_LARGE", `文件大小 (${fileBytes} B) 超过单文件限制 (${this.maxFileBytes} B)`, {
        fileBytes,
        maxFileBytes: this.maxFileBytes
      });
    }
    if (usedBytes + fileBytes > maxBytes) {
      throw makeQuotaExceededError(usedBytes, maxBytes, fileBytes);
    }
  }

  async resolveViaOneBot(params) {
    if (!this.oneBot || typeof this.oneBot.resolveMediaRef !== "function") return null;
    try {
      return await this.oneBot.resolveMediaRef(params);
    } catch (error) {
      throw classifyDownloadError(error);
    }
  }

  async transferSource({ source, targetPath, usedBytes, maxBytes, shouldStop }) {
    const partialPath = `${targetPath}.partial`;
    if (source.kind === "base64") {
      const cleaned = String(source.data || "").replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
      const bytes = Buffer.from(cleaned, "base64");
      if (!bytes.length) throw makeError("EXPIRED_OR_DELETED", "Base64 图片内容为空");
      this.assertWithinLimits(bytes.length, usedBytes, maxBytes);
      try {
        await writeFile(partialPath, bytes, { mode: 0o600 });
        await rename(partialPath, targetPath);
        return { size: bytes.length, mimeType: mimeFromExtension(extname(targetPath)) };
      } finally {
        await rm(partialPath, { force: true }).catch(() => {});
      }
    }
    if (source.kind === "file") {
      const info = await stat(source.path).catch((error) => {
        if (error.code === "ENOENT") throw makeError("EXPIRED_OR_DELETED", "源文件不存在或已清理");
        throw makeError("NETWORK_ERROR", error.message || "读取源文件失败");
      });
      if (!info.isFile()) {
        throw makeError("UNSUPPORTED_SOURCE", "目标路径不是普通文件");
      }
      this.assertWithinLimits(info.size, usedBytes, maxBytes);
      try {
        await copyFile(source.path, partialPath);
        await rename(partialPath, targetPath);
        return { size: info.size, mimeType: mimeFromExtension(extname(targetPath)) };
      } finally {
        await rm(partialPath, { force: true }).catch(() => {});
      }
    }

    const controller = new AbortController();
    let timedOut = false;
    let stopped = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.requestTimeoutMs);

    try {
      let response;
      try {
        response = await this.fetchImpl(source.url, { signal: controller.signal, redirect: "follow" });
      } catch (error) {
        if (timedOut || error?.name === "TimeoutError" || error?.code === "ETIMEDOUT") {
          throw makeError("TIMEOUT", "下载媒体文件超时");
        }
        if (stopped || error?.name === "AbortError") {
          throw makeError("TIMEOUT", "下载媒体文件已中止或超时");
        }
        throw makeError("NETWORK_ERROR", `下载失败：${error?.message || error}`);
      }

      if (!response.ok) {
        if ([403, 404, 410].includes(response.status)) {
          throw makeError("EXPIRED_OR_DELETED", `媒体文件已过期或不可访问 (HTTP ${response.status})`, {
            status: response.status
          });
        }
        throw makeError("NETWORK_ERROR", `媒体下载返回 HTTP ${response.status}`, {
          status: response.status
        });
      }

      const declaredLength = Number(response.headers?.get?.("content-length") || 0);
      if (Number.isFinite(declaredLength) && declaredLength > 0) {
        if (this.maxFileBytes && declaredLength > this.maxFileBytes) {
          await response.body?.cancel?.().catch(() => {});
          throw makeError("FILE_TOO_LARGE", `文件大小 (${declaredLength} B) 超过单文件限制 (${this.maxFileBytes} B)`, {
            fileBytes: declaredLength,
            maxFileBytes: this.maxFileBytes
          });
        }
        if (usedBytes + declaredLength > maxBytes) {
          await response.body?.cancel?.().catch(() => {});
          throw makeQuotaExceededError(usedBytes, maxBytes, declaredLength);
        }
      }

      let received = 0;
      const limiter = new Transform({
        transform: (chunk, _encoding, callback) => {
          Promise.resolve(shouldStop()).then((stopNow) => {
            if (stopNow) {
              stopped = true;
              controller.abort();
              callback(makeError("NETWORK_ERROR", "任务已中止，取消下载"));
              return;
            }
            received += chunk.length;
            if (this.maxFileBytes && received > this.maxFileBytes) {
              controller.abort();
              callback(makeError("FILE_TOO_LARGE", `文件超过单文件限制 (${this.maxFileBytes} B)`, {
                fileBytes: received,
                maxFileBytes: this.maxFileBytes
              }));
              return;
            }
            if (usedBytes + received > maxBytes) {
              controller.abort();
              callback(makeQuotaExceededError(usedBytes, maxBytes, received));
              return;
            }
            callback(null, chunk);
          }).catch((err) => callback(err));
        }
      });

      const readable = await toNodeReadable(response);
      await pipeline(readable, limiter, createWriteStream(partialPath, { mode: 0o600 }));
      await rename(partialPath, targetPath);

      const contentType = normalizeMime(response.headers?.get?.("content-type"));
      return {
        size: received,
        mimeType: contentType && contentType !== "application/octet-stream"
          ? contentType
          : mimeFromExtension(extname(targetPath))
      };
    } catch (error) {
      if (error?.code) throw error;
      if (timedOut || error?.name === "TimeoutError") throw makeError("TIMEOUT", "下载媒体文件超时");
      throw makeError("NETWORK_ERROR", error?.message || "下载媒体文件失败");
    } finally {
      clearTimeout(timeout);
      await rm(partialPath, { force: true }).catch(() => {});
    }
  }
}

function selectImageItem(message, index) {
  const images = Array.isArray(message?.images) ? message.images : [];
  const refs = Array.isArray(message?.imageRefs) ? message.imageRefs : [];
  const img = images[index - 1];
  const ref = refs[index - 1];
  if (!img && !ref) return null;
  return { ...(ref || {}), ...(img || {}) };
}

function resolveMaxBytes(raw) {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_WORKSPACE_MAX_BYTES;
}

function makeError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

function makeQuotaExceededError(usedBytes, maxBytes, fileBytes) {
  return makeError(
    "WORKSPACE_QUOTA_EXCEEDED",
    `工作区空间不足（已用 ${usedBytes} B，上限 ${maxBytes} B，文件 ${fileBytes} B）`,
    { usedBytes, maxBytes, fileBytes }
  );
}

function classifyDownloadError(error) {
  if (!error) return makeError("NETWORK_ERROR", "未知媒体解析错误");
  if (error.code && [
    "RECALLED",
    "EXPIRED_OR_DELETED",
    "WORKSPACE_QUOTA_EXCEEDED",
    "FILE_TOO_LARGE",
    "UNSUPPORTED_SOURCE",
    "TIMEOUT",
    "NETWORK_ERROR",
    "NOT_FOUND"
  ].includes(error.code)) {
    return error;
  }
  const status = Number(error.status || 0);
  const text = `${error.message || ""} ${error.body?.wording || ""} ${error.body?.message || ""}`;
  if ([403, 404, 410].includes(status) || EXPIRED_ERROR_PATTERN.test(text)) {
    return makeError("EXPIRED_OR_DELETED", error.message || "媒体文件已过期或已被删除", { status });
  }
  if (error.name === "TimeoutError" || error.name === "AbortError" || error.code === "ETIMEDOUT") {
    return makeError("TIMEOUT", error.message || "请求 OneBot 超时");
  }
  return makeError("NETWORK_ERROR", error.message || "解析媒体下载地址失败", { status });
}

function decodeHtmlAmp(value) {
  return String(value || "").replace(/&amp;/gi, "&").trim();
}

function chooseSource(...refs) {
  const candidates = [];
  for (const ref of refs) {
    if (!ref) continue;
    for (const raw of [ref.url, ref.originalUrl, ref.file, ref.localPath]) {
      const cleaned = decodeHtmlAmp(raw);
      if (cleaned) candidates.push(cleaned);
    }
  }
  for (const candidate of candidates) {
    if (/^https?:\/\//i.test(candidate)) return { kind: "url", url: candidate };
  }
  const base64Candidates = refs.map((ref) => ref?.base64).filter(Boolean).map(String);
  for (const candidate of candidates) {
    if (/^base64:\/\//i.test(candidate)) base64Candidates.push(candidate.slice("base64://".length));
  }
  for (const rawBase64 of base64Candidates) {
    const cleaned = rawBase64.trim();
    if (cleaned) return { kind: "base64", data: cleaned };
  }
  for (const candidate of candidates) {
    if (candidate.startsWith("file://")) return { kind: "file", path: fileURLToPath(candidate) };
    if (isAbsolute(candidate)) return { kind: "file", path: candidate };
  }
  return null;
}

async function toNodeReadable(response) {
  if (response.body && typeof response.body.getReader === "function") {
    return Readable.fromWeb(response.body);
  }
  if (response.body && typeof response.body.pipe === "function") {
    return response.body;
  }
  if (typeof response.arrayBuffer === "function") {
    return Readable.from(Buffer.from(await response.arrayBuffer()));
  }
  throw makeError("NETWORK_ERROR", "响应体不可读");
}

function sanitizeFilenameBase(value, fallback = "file") {
  let cleaned = String(value || "")
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_")
    .trim();
  cleaned = cleaned.replace(/^\.+/, "").replace(/\.+$/, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return [...cleaned].slice(0, 140).join("");
}

function cleanExt(ext) {
  if (!ext || typeof ext !== "string") return "";
  const cleaned = ext.trim().toLowerCase();
  return /^\.[a-z0-9]{1,12}$/i.test(cleaned) ? ext.trim() : "";
}

function inferExtension(nameOrPath, mimeType, urlOrAlt) {
  const fromName = cleanExt(extname(String(nameOrPath || "").split("?")[0]));
  if (fromName) return fromName;
  const fromMime = EXT_BY_MIME.get(normalizeMime(mimeType));
  if (fromMime) return fromMime;
  if (urlOrAlt) {
    try {
      const pathname = /^https?:\/\//i.test(urlOrAlt) ? new URL(urlOrAlt).pathname : String(urlOrAlt).split("?")[0];
      const fromUrl = cleanExt(extname(pathname));
      if (fromUrl) return fromUrl;
    } catch {
      const fromAlt = cleanExt(extname(String(urlOrAlt).split("?")[0]));
      if (fromAlt) return fromAlt;
    }
  }
  return "";
}

async function resolveSafeDownloadPath(downloadsDir, requestedFilename, fallbackRawName, realExt) {
  const resolvedDownloads = resolve(downloadsDir);
  const baseSource = requestedFilename && String(requestedFilename).trim()
    ? String(requestedFilename).trim()
    : String(fallbackRawName || "file");

  let sanitized = sanitizeFilenameBase(baseSource, "file");
  const normalizedRealExt = cleanExt(realExt);
  if (!extname(sanitized) && normalizedRealExt) {
    sanitized = `${sanitized}${normalizedRealExt}`;
  }

  const ext = extname(sanitized);
  const stem = (ext ? sanitized.slice(0, -ext.length) : sanitized) || "file";

  for (let suffix = 1; suffix <= 1000; suffix += 1) {
    const candidateName = suffix === 1 ? `${stem}${ext}` : `${stem}-${suffix}${ext}`;
    const candidatePath = resolve(resolvedDownloads, candidateName);
    if (dirname(candidatePath) !== resolvedDownloads || !candidatePath.startsWith(`${resolvedDownloads}${sep}`)) {
      throw makeError("UNSUPPORTED_SOURCE", "目标文件路径越界");
    }
    const existing = await lstat(candidatePath).catch(() => null);
    if (!existing) {
      return { targetPath: candidatePath, finalFilename: candidateName };
    }
  }
  throw makeError("NETWORK_ERROR", "无法为下载文件分配不冲突的文件名");
}

async function measureDirectoryBytes(dir) {
  const info = await lstat(dir).catch(() => null);
  if (!info || info.isSymbolicLink() || !info.isDirectory()) return 0;
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await measureDirectoryBytes(full);
    } else if (entry.isFile()) {
      const childInfo = await stat(full).catch(() => null);
      if (childInfo) total += childInfo.size;
    }
  }
  return total;
}

function toRelativePosix(rootDir, targetPath) {
  return relative(rootDir, targetPath).split(sep).join("/");
}

function normalizeMime(value) {
  return String(value || "").split(";", 1)[0].trim().toLowerCase();
}

function mimeFromExtension(extension) {
  return MIME_BY_EXT.get(String(extension || "").toLowerCase()) || "application/octet-stream";
}
