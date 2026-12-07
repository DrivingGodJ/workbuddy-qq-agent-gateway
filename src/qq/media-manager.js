import { createWriteStream } from "node:fs";
import { copyFile, mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { GifFrameExtractor, inspectGifBuffer, inspectGifFile, prepareGifStoryboard } from "./gif-frames.js";
import { isImageAttachmentFile } from "../security/subscription-input.js";

const EXT_BY_MIME = new Map([
  ["image/jpeg", ".jpg"],
  ["image/jpg", ".jpg"],
  ["image/png", ".png"],
  ["image/gif", ".gif"],
  ["image/webp", ".webp"],
  ["image/bmp", ".bmp"],
  ["image/heic", ".heic"],
  ["image/heif", ".heif"],
  ["image/tiff", ".tiff"]
]);

export class QqMediaManager {
  constructor({
    rootDir,
    maxImageBytes = 50 * 1024 * 1024,
    maxAttachmentBytes = 1024 * 1024 * 1024,
    orphanTtlMs = 0,
    maxTotalBytes = 2 * 1024 * 1024 * 1024,
    maxReferencedAgeMs = 7 * 24 * 60 * 60 * 1000,
    clock = () => Date.now(),
    fetchImpl = fetch,
    gifExtractor = new GifFrameExtractor(),
    faceAssetResolver = null,
    getReferencedMedia = null
  } = {}) {
    this.rootDir = resolve(rootDir);
    this.maxImageBytes = maxImageBytes;
    this.maxAttachmentBytes = maxAttachmentBytes;
    this.orphanTtlMs = orphanTtlMs == null ? 0 : Math.max(0, Number(orphanTtlMs) || 0);
    this.maxTotalBytes = Math.max(1024 * 1024, Number(maxTotalBytes) || 2 * 1024 * 1024 * 1024);
    this.maxReferencedAgeMs = Math.max(60_000, Number(maxReferencedAgeMs) || 7 * 24 * 60 * 60 * 1000);
    this.clock = clock;
    this.fetchImpl = fetchImpl;
    this.gifExtractor = gifExtractor;
    this.faceAssetResolver = faceAssetResolver;
    this.getReferencedMedia = typeof getReferencedMedia === "function" ? getReferencedMedia : null;
  }

  setReferencedMediaProvider(provider) {
    this.getReferencedMedia = typeof provider === "function" ? provider : null;
  }

  async init() {
    await mkdir(this.rootDir, { recursive: true });
  }

  async cacheMessageImages(message, { resolveImageRef } = {}) {
    const refs = Array.isArray(message.imageRefs) ? message.imageRefs : [];
    if (refs.length === 0) return [];
    const messageDir = this.messageDir(message.groupId, message.messageId);
    let dirReady = false;
    const ensureMessageDir = async () => {
      if (!dirReady) {
        await mkdir(messageDir, { recursive: true });
        dirReady = true;
      }
    };
    const images = [];

    for (let index = 0; index < refs.length; index += 1) {
      const ref = refs[index];
      if (ref?.kind === "qq_face") {
        if (!this.faceAssetResolver) continue;
        try {
          const asset = await this.faceAssetResolver.resolveFaceAsset(ref.faceId);
          if (!asset?.localPath) continue;
          images.push({
            ...asset,
            qqFaceId: String(ref.faceId),
            summary: ref.summary || null,
            context: ref.context || null,
            subType: 0,
            emojiId: null,
            emojiPackageId: 0,
            emojiKey: "",
            isSticker: false
          });
        } catch {
          // Big emoji visual lookup is best-effort; preserve text token silently.
        }
        continue;
      }
      try {
        await ensureMessageDir();
        let cachedLocalSource = null;
        if (ref?.localPath) {
          const existingInfo = await stat(ref.localPath).catch(() => null);
          if (existingInfo?.isFile()) cachedLocalSource = { file: ref.localPath };
        }
        if (!cachedLocalSource && ref?.sourceMessageId) {
          const hit = await this.findCachedImageFile(
            ref.sourceGroupId || message.groupId,
            ref.sourceMessageId,
            ref.sourceIndex || 1
          ).catch(() => null);
          if (hit?.localPath) cachedLocalSource = { file: hit.localPath };
        }
        let cached;
        if (cachedLocalSource) {
          cached = await this.cacheOne({ ...ref, url: "" }, cachedLocalSource, messageDir, index + 1);
        } else {
          const resolvedRef = resolveImageRef ? await resolveImageRef(ref, { forceRefresh: false }).catch(() => null) : null;
          try {
            cached = await this.cacheOne(ref, resolvedRef, messageDir, index + 1);
          } catch (firstError) {
            if (!resolveImageRef) throw firstError;
            const refreshedRef = await resolveImageRef(ref, { forceRefresh: true }).catch(() => null);
            if (!refreshedRef?.url && !refreshedRef?.file && !refreshedRef?.base64) throw firstError;
            const nextRef = {
              ...ref,
              url: "",
              ...(refreshedRef?.url || refreshedRef?.base64 ? { file: "" } : {})
            };
            cached = await this.cacheOne(nextRef, refreshedRef, messageDir, index + 1);
          }
        }
        images.push({
          ...cached,
          context: ref.context || null,
          summary: ref.summary || null,
          subType: Number(ref.subType || 0),
          emojiId: ref.emojiId || null,
          emojiPackageId: Number(ref.emojiPackageId || 0),
          emojiKey: ref.emojiKey || "",
          isSticker: Boolean(ref.isSticker),
          ...(ref.sourceMessageId ? { sourceMessageId: String(ref.sourceMessageId) } : {}),
          ...(ref.sourceGroupId ? { sourceGroupId: String(ref.sourceGroupId) } : {}),
          ...(ref.sourceIndex != null ? { sourceIndex: Number(ref.sourceIndex) } : {})
        });
      } catch (error) {
        images.push({
          localPath: null,
          mimeType: null,
          originalUrl: ref.url || null,
          size: 0,
          error: String(error?.message || error).slice(0, 500)
        });
      }
    }
    return images;
  }

  async cacheImageAttachments(message, { resolveAttachmentRef } = {}) {
    const attachments = Array.isArray(message.attachments) ? message.attachments : [];
    if (attachments.length === 0) return [];
    const messageDir = this.messageDir(message.groupId, message.messageId);
    let dirReady = false;
    const ensureMessageDir = async () => {
      if (!dirReady) {
        await mkdir(messageDir, { recursive: true });
        dirReady = true;
      }
    };
    const nextAttachments = [];
    for (let index = 0; index < attachments.length; index += 1) {
      const attachment = attachments[index];
      // Non-image files (documents, archives, video, audio, cards) stay on demand via save_chat_media / read_attachment.
      if (!isImageAttachmentFile(attachment)) {
        nextAttachments.push(attachment);
        continue;
      }
      if (Number(attachment.size || 0) > this.maxImageBytes) {
        nextAttachments.push({ ...attachment, localPath: null, error: `Image exceeds ${this.maxImageBytes} bytes` });
        continue;
      }
      try {
        await ensureMessageDir();
        const resolvedRef = resolveAttachmentRef
          ? await resolveAttachmentRef(attachment, { forceRefresh: false }).catch(() => null)
          : null;
        let cached;
        try {
          cached = await this.cacheOne(attachment, resolvedRef, messageDir, index + 1, { filePrefix: "attachment-image" });
        } catch (firstError) {
          if (!resolveAttachmentRef) throw firstError;
          const refreshedRef = await resolveAttachmentRef(attachment, { forceRefresh: true }).catch(() => null);
          if (!refreshedRef?.url && !refreshedRef?.file && !refreshedRef?.base64) throw firstError;
          const nextRef = {
            ...attachment,
            url: "",
            ...(refreshedRef?.url || refreshedRef?.base64 ? { file: "" } : {})
          };
          cached = await this.cacheOne(nextRef, refreshedRef, messageDir, index + 1, { filePrefix: "attachment-image" });
        }
        nextAttachments.push({ ...attachment, ...cached });
      } catch (error) {
        nextAttachments.push({ ...attachment, localPath: null, error: String(error?.message || error).slice(0, 500) });
      }
    }
    return nextAttachments;
  }

  async cacheDownloadableAttachments(message, {
    resolveAttachmentRef,
    maxCacheBytes = 50 * 1024 * 1024,
    timeoutMs = 15_000
  } = {}) {
    const attachments = Array.isArray(message.attachments) ? message.attachments : [];
    if (attachments.length === 0) return [];
    const effectiveMaxBytes = Math.min(this.maxAttachmentBytes, Math.max(1024, Number(maxCacheBytes) || 50 * 1024 * 1024));
    const effectiveTimeoutMs = Math.max(1000, Number(timeoutMs) || 15_000);
    const messageDir = this.messageDir(message.groupId, message.messageId);
    let dirReady = false;
    const ensureMessageDir = async () => {
      if (!dirReady) {
        await mkdir(messageDir, { recursive: true });
        dirReady = true;
      }
    };
    const nextAttachments = [];
    for (let index = 0; index < attachments.length; index += 1) {
      const attachment = attachments[index];
      if (!attachment || ["forward", "json"].includes(attachment.type)) {
        nextAttachments.push(attachment);
        continue;
      }
      if (attachment.localPath) {
        const existing = await stat(attachment.localPath).catch(() => null);
        if (existing?.isFile()) {
          nextAttachments.push(attachment);
          continue;
        }
      }
      const declaredSize = Number(attachment.size || 0);
      if (Number.isFinite(declaredSize) && declaredSize > effectiveMaxBytes) {
        nextAttachments.push(attachment);
        continue;
      }
      try {
        await ensureMessageDir();
        const resolvedRef = resolveAttachmentRef
          ? await resolveAttachmentRef(attachment, { forceRefresh: false }).catch(() => null)
          : null;
        let cached;
        try {
          cached = await this.cacheAttachment(attachment, resolvedRef, messageDir, index + 1, {
            maxBytes: effectiveMaxBytes,
            timeoutMs: effectiveTimeoutMs
          });
        } catch (firstError) {
          if (!resolveAttachmentRef) throw firstError;
          const refreshedRef = await resolveAttachmentRef(attachment, { forceRefresh: true }).catch(() => null);
          if (!refreshedRef?.url && !refreshedRef?.file && !refreshedRef?.base64) throw firstError;
          const nextRef = {
            ...attachment,
            url: "",
            ...(refreshedRef?.url || refreshedRef?.base64 ? { file: "" } : {})
          };
          cached = await this.cacheAttachment(nextRef, refreshedRef, messageDir, index + 1, {
            maxBytes: effectiveMaxBytes,
            timeoutMs: effectiveTimeoutMs
          });
        }
        nextAttachments.push({
          ...attachment,
          localPath: cached.localPath,
          size: Number(attachment.size || 0) > 0 ? Number(attachment.size) : cached.size,
          originalUrl: cached.originalUrl || attachment.originalUrl || null,
          error: null
        });
      } catch {
        // Best-effort pre-cache: keep original attachment metadata untouched for on-demand save_chat_media fallback.
        if (dirReady && this.isInsideRoot(messageDir)) {
          const rest = await readdir(messageDir).catch(() => null);
          if (rest && rest.length === 0) {
            await rm(messageDir, { recursive: true, force: true }).catch(() => {});
            dirReady = false;
          }
        }
        nextAttachments.push(attachment);
      }
    }
    return nextAttachments;
  }

  async cacheMessageAttachments(message, { resolveAttachmentRef } = {}) {
    const attachments = Array.isArray(message.attachments) ? message.attachments : [];
    if (attachments.length === 0) return [];
    const messageDir = this.messageDir(message.groupId, message.messageId);
    const cached = [];
    for (let index = 0; index < attachments.length; index += 1) {
      const attachment = attachments[index];
      // Cards and forwards are references, not downloadable local files.
      if (["forward", "json"].includes(attachment.type)) {
        cached.push({ ...attachment, localPath: null });
        continue;
      }
      await mkdir(messageDir, { recursive: true });
      try {
        const resolvedRef = resolveAttachmentRef ? await resolveAttachmentRef(attachment).catch(() => null) : null;
        cached.push({ ...attachment, ...(await this.cacheAttachment(attachment, resolvedRef, messageDir, index + 1)) });
      } catch (error) {
        cached.push({ ...attachment, localPath: null, error: String(error?.message || error).slice(0, 500) });
      }
    }
    return cached;
  }

  async cacheAttachment(ref, resolvedRef, messageDir, number, { maxBytes = this.maxAttachmentBytes, timeoutMs = 60_000 } = {}) {
    const source = chooseSource(ref, resolvedRef);
    if (!source) throw new Error("OneBot attachment did not include a downloadable URL or accessible file");
    const limitBytes = Math.max(1024, Number(maxBytes) || this.maxAttachmentBytes);
    const effectiveTimeoutMs = Math.max(1000, Number(timeoutMs) || 60_000);
    const name = safeFilename(ref.name || ref.file || `attachment-${number}`);
    const localPath = join(messageDir, `attachment-${number}-${name}`);
    const partialPath = `${localPath}.partial`;
    if (source.kind === "base64") {
      const cleaned = source.data.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
      const bytes = Buffer.from(cleaned, "base64");
      if (!bytes.length) throw new Error("OneBot base64 attachment was empty");
      if (bytes.length > limitBytes) throw new Error(`Attachment exceeds ${limitBytes} bytes`);
      try {
        await writeFile(partialPath, bytes, { mode: 0o600 });
        await rename(partialPath, localPath);
        return { localPath, size: bytes.length, originalUrl: ref.url || null };
      } catch (error) {
        await rm(partialPath, { force: true }).catch(() => {});
        throw error;
      }
    }
    if (source.kind === "file") {
      const info = await stat(source.path);
      if (!info.isFile()) throw new Error("OneBot attachment path is not a file");
      if (info.size > limitBytes) throw new Error(`Attachment exceeds ${limitBytes} bytes`);
      try {
        await copyFile(source.path, partialPath);
        await rename(partialPath, localPath);
        return { localPath, size: info.size, originalUrl: ref.url || null };
      } catch (error) {
        await rm(partialPath, { force: true }).catch(() => {});
        throw error;
      }
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), effectiveTimeoutMs);
    let response;
    try {
      response = await this.fetchImpl(source.url, { signal: controller.signal, redirect: "follow" });
      if (!response.ok) throw new Error(`Attachment download returned HTTP ${response.status}`);
      const declaredLength = Number(response.headers?.get?.("content-length") || 0);
      if (declaredLength > limitBytes) throw new Error(`Attachment exceeds ${limitBytes} bytes`);
      let size = 0;
      const limiter = new Transform({
        transform: (chunk, _encoding, callback) => {
          size += chunk.length;
          callback(size > limitBytes ? new Error(`Attachment exceeds ${limitBytes} bytes`) : null, chunk);
        }
      });
      const readable = response.body && typeof response.body.getReader === "function"
        ? Readable.fromWeb(response.body)
        : response.body && typeof response.body.pipe === "function"
          ? response.body
          : Readable.from(Buffer.from(await response.arrayBuffer()));
      await pipeline(readable, limiter, createWriteStream(partialPath, { mode: 0o600 }));
      await rename(partialPath, localPath);
      return { localPath, size, originalUrl: source.url };
    } catch (error) {
      await rm(partialPath, { force: true }).catch(() => {});
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async buildGifMeta(gif, localPath, messageDir, imageNumber, { filePrefix = "image" } = {}) {
    if (!gif?.isGif) return null;
    const meta = {
      animated: gif.animated,
      frameCount: gif.frameCount,
      durationMs: gif.durationMs,
      width: gif.width,
      height: gif.height
    };
    if (!gif.animated) return meta;
    try {
      const prepared = await prepareGifStoryboard(
        this.gifExtractor,
        localPath,
        join(messageDir, `${filePrefix}-${imageNumber}-gif`),
        { maxDimension: 1200, quality: 0.78 }
      );
      if (prepared.gifInfo?.extracted && prepared.imagePath && prepared.imagePath !== localPath) {
        meta.previewSheetPath = prepared.imagePath;
        meta.previewLayout = prepared.gifInfo.layout || null;
        meta.previewFrameCount = prepared.gifInfo.sampledFrames?.length || 0;
      }
    } catch {
      // Keep base GIF metadata if storyboard extraction fails.
    }
    return meta;
  }

  async cacheOne(ref, resolvedRef, messageDir, imageNumber, { filePrefix = "image" } = {}) {
    const source = chooseSource(ref, resolvedRef);
    if (!source) throw new Error("OneBot image did not include a downloadable URL or accessible file");

    if (source.kind === "base64") {
      const cleaned = source.data.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
      const bytes = Buffer.from(cleaned, "base64");
      if (!bytes.length) throw new Error("OneBot base64 image was empty");
      if (bytes.length > this.maxImageBytes) throw new Error(`Image exceeds ${this.maxImageBytes} bytes`);
      const gif = inspectGifBuffer(bytes);
      const mimeType = gif.isGif ? "image/gif" : detectImageMimeFromBytes(bytes);
      const extension = EXT_BY_MIME.get(mimeType)
        || safeImageExtension(extname(String(ref?.name || ref?.file || "")))
        || (gif.isGif ? ".gif" : ".img");
      const localPath = join(messageDir, `${filePrefix}-${imageNumber}${extension}`);
      const partialPath = `${localPath}.partial`;
      await writeFile(partialPath, bytes);
      await rename(partialPath, localPath);
      const gifMeta = await this.buildGifMeta(gif, localPath, messageDir, imageNumber, { filePrefix });
      return {
        localPath,
        mimeType: mimeType || mimeFromExtension(extension),
        originalUrl: ref.url || null,
        size: bytes.length,
        ...(gifMeta ? { gif: gifMeta } : {})
      };
    }

    if (source.kind === "file") {
      const info = await stat(source.path);
      if (!info.isFile()) throw new Error("OneBot image path is not a file");
      if (info.size > this.maxImageBytes) throw new Error(`Image exceeds ${this.maxImageBytes} bytes`);
      const initialExt = safeImageExtension(extname(source.path)) || safeImageExtension(extname(String(ref?.name || ref?.file || "")));
      const extension = initialExt || ".img";
      const localPath = join(messageDir, `${filePrefix}-${imageNumber}${extension}`);
      const partialPath = `${localPath}.partial`;
      await copyFile(source.path, partialPath);
      await rename(partialPath, localPath);
      const gif = await inspectGifFile(localPath);
      const gifMeta = await this.buildGifMeta(gif, localPath, messageDir, imageNumber, { filePrefix });
      return {
        localPath,
        mimeType: gif.isGif ? "image/gif" : mimeFromExtension(extension),
        originalUrl: ref.url || null,
        size: info.size,
        ...(gifMeta ? { gif: gifMeta } : {})
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    let response;
    try {
      response = await this.fetchImpl(source.url, { signal: controller.signal, redirect: "follow" });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) throw new Error(`Image download returned HTTP ${response.status}`);
    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > this.maxImageBytes) throw new Error(`Image exceeds ${this.maxImageBytes} bytes`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > this.maxImageBytes) throw new Error(`Image exceeds ${this.maxImageBytes} bytes`);
    const gif = inspectGifBuffer(bytes);
    const detectedMime = normalizeMime(response.headers.get("content-type"));
    const mimeType = gif.isGif ? "image/gif" : (detectedMime && detectedMime !== "application/octet-stream" ? detectedMime : detectImageMimeFromBytes(bytes)) || detectedMime;
    const extension = EXT_BY_MIME.get(mimeType)
      || safeImageExtension(extname(new URL(source.url).pathname))
      || safeImageExtension(extname(String(ref?.name || ref?.file || "")))
      || (gif.isGif ? ".gif" : ".img");
    const localPath = join(messageDir, `${filePrefix}-${imageNumber}${extension}`);
    const partialPath = `${localPath}.partial`;
    await writeFile(partialPath, bytes);
    await rename(partialPath, localPath);
    const gifMeta = await this.buildGifMeta(gif, localPath, messageDir, imageNumber, { filePrefix });
    return {
      localPath,
      mimeType: mimeType || mimeFromExtension(extension),
      originalUrl: source.url,
      size: bytes.length,
      ...(gifMeta ? { gif: gifMeta } : {})
    };
  }

  async removeMessages(messages) {
    const directories = new Set();
    for (const message of messages || []) {
      directories.add(this.messageDir(message.groupId, message.messageId));
    }
    for (const directory of directories) {
      if (!this.isInsideRoot(directory)) continue;
      await rm(directory, { recursive: true, force: true });
    }
  }

  async removeImages(images) {
    for (const image of images || []) {
      for (const candidatePath of [image?.localPath, image?.gif?.previewSheetPath]) {
        if (!candidatePath || resolve(candidatePath) === this.rootDir || !this.isInsideRoot(candidatePath)) continue;
        await rm(candidatePath, { force: true });
      }
    }
  }

  async findCachedMessageImages(groupId, messageId) {
    if (!groupId || !messageId) return [];
    const dir = this.messageDir(groupId, messageId);
    if (!this.isInsideRoot(dir)) return [];
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const matched = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.endsWith(".partial")) continue;
      const m = /^(?:image|attachment-image)-(\d+)\.([A-Za-z0-9]+)$/i.exec(entry.name);
      if (!m) continue;
      const localPath = join(dir, entry.name);
      const info = await stat(localPath).catch(() => null);
      if (!info?.isFile()) continue;
      const ext = `.${m[2].toLowerCase()}`;
      matched.push({
        index: Number(m[1]),
        localPath,
        mimeType: mimeFromExtension(ext),
        size: info.size
      });
    }
    matched.sort((a, b) => a.index - b.index);
    return matched;
  }

  async findCachedImageFile(groupId, messageId, index = 1) {
    const items = await this.findCachedMessageImages(groupId, messageId);
    if (!items.length) return null;
    const target = items.find((item) => item.index === Number(index)) || (Number(index) === 1 ? items[0] : null);
    if (!target) return null;
    const nowSec = this.clock() / 1000;
    const msgDir = this.messageDir(groupId, messageId);
    await utimes(target.localPath, nowSec, nowSec).catch(() => {});
    await utimes(msgDir, nowSec, nowSec).catch(() => {});
    return target;
  }

  async findCachedAttachmentFile(groupId, messageId, { index = 1, name = null } = {}) {
    if (!groupId || !messageId) return null;
    const dir = this.messageDir(groupId, messageId);
    if (!this.isInsideRoot(dir)) return null;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const candidates = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.endsWith(".partial")) continue;
      const imgMatch = /^attachment-image-(\d+)\.([A-Za-z0-9]+)$/i.exec(entry.name);
      const fileMatch = !imgMatch ? /^attachment-(\d+)-(.+)$/i.exec(entry.name) : null;
      if (!imgMatch && !fileMatch) continue;
      const localPath = join(dir, entry.name);
      const info = await stat(localPath).catch(() => null);
      if (!info?.isFile()) continue;
      candidates.push({
        index: Number((imgMatch || fileMatch)[1]),
        storedName: fileMatch ? fileMatch[2] : entry.name,
        localPath,
        size: info.size
      });
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => a.index - b.index);
    const wantedName = name ? safeFilename(name).toLowerCase() : "";
    const target = wantedName
      ? (candidates.find((item) => item.storedName.toLowerCase() === wantedName)
        || (isImageAttachmentFile({ name })
          ? candidates.find((item) => /^attachment-image-\d+\./i.test(item.storedName) && item.index === Number(index))
          : null)
        || null)
      : (candidates.find((item) => item.index === Number(index)) || null);
    if (!target) return null;
    const nowSec = this.clock() / 1000;
    await utimes(target.localPath, nowSec, nowSec).catch(() => {});
    await utimes(dir, nowSec, nowSec).catch(() => {});
    return target;
  }

  async enforceSizeCap(referencedImages = null) {
    const effective = referencedImages == null ? (this.getReferencedMedia?.() || []) : referencedImages;
    return this.cleanupOrphans(effective, { forceOrphans: false, respectTtl: false });
  }

  async cleanupOrphans(referencedImages = null, { forceOrphans = false, respectTtl = true } = {}) {
    const effective = referencedImages == null ? (this.getReferencedMedia?.() || []) : referencedImages;
    const referencedDirs = new Set(
      effective
        .flatMap((image) => [image?.localPath, image?.gif?.previewSheetPath])
        .filter(Boolean)
        .map((path) => resolve(path, ".."))
    );
    const now = this.clock();
    const ttlEnabled = Boolean(respectTtl && this.orphanTtlMs > 0);
    const survivors = [];
    let removedDirs = 0;
    let freedBytes = 0;

    const groupEntries = await readdir(this.rootDir, { withFileTypes: true }).catch(() => []);
    for (const groupEntry of groupEntries) {
      if (!groupEntry.isDirectory()) continue;
      const groupDir = join(this.rootDir, groupEntry.name);
      const messageEntries = await readdir(groupDir, { withFileTypes: true }).catch(() => []);
      for (const messageEntry of messageEntries) {
        const entryPath = join(groupDir, messageEntry.name);
        if (!messageEntry.isDirectory()) {
          const fileInfo = await stat(entryPath).catch(() => null);
          if (fileInfo && (forceOrphans || (ttlEnabled && now - fileInfo.mtimeMs >= this.orphanTtlMs))) {
            if (this.isInsideRoot(entryPath)) {
              await rm(entryPath, { force: true }).catch(() => {});
              freedBytes += fileInfo.size;
            }
          }
          continue;
        }
        const resolvedMsgDir = resolve(entryPath);
        const info = await stat(entryPath).catch(() => null);
        if (!info) continue;
        const sizeBytes = await measureDirectoryBytes(entryPath);
        const referenced = referencedDirs.has(resolvedMsgDir);
        const ageMs = now - info.mtimeMs;
        const expiredOrphan = !referenced && (forceOrphans || (ttlEnabled && ageMs >= this.orphanTtlMs));
        const expiredStaleReferenced = referenced && forceOrphans && ageMs >= this.maxReferencedAgeMs;
        if ((expiredOrphan || expiredStaleReferenced) && this.isInsideRoot(entryPath)) {
          await rm(entryPath, { recursive: true, force: true });
          removedDirs += 1;
          freedBytes += sizeBytes;
        } else {
          survivors.push({ path: entryPath, groupDir, mtimeMs: info.mtimeMs, sizeBytes, referenced });
        }
      }
    }

    let remainingBytes = survivors.reduce((sum, item) => sum + item.sizeBytes, 0);
    if (remainingBytes > this.maxTotalBytes) {
      survivors.sort((a, b) => Number(a.referenced) - Number(b.referenced) || a.mtimeMs - b.mtimeMs);
      for (const item of survivors) {
        if (remainingBytes <= this.maxTotalBytes) break;
        if (!this.isInsideRoot(item.path)) continue;
        await rm(item.path, { recursive: true, force: true }).catch(() => {});
        remainingBytes = Math.max(0, remainingBytes - item.sizeBytes);
        removedDirs += 1;
        freedBytes += item.sizeBytes;
      }
    }

    for (const groupEntry of groupEntries) {
      if (!groupEntry.isDirectory()) continue;
      const groupDir = join(this.rootDir, groupEntry.name);
      const rest = await readdir(groupDir).catch(() => null);
      if (rest && rest.length === 0 && this.isInsideRoot(groupDir)) {
        await rm(groupDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    return { removedDirs, freedBytes, remainingBytes };
  }

  messageDir(groupId, messageId) {
    return join(this.rootDir, safeSegment(groupId), safeSegment(messageId));
  }

  isInsideRoot(path) {
    const target = resolve(path);
    return target === this.rootDir || target.startsWith(`${this.rootDir}${sep}`);
  }
}

async function measureDirectoryBytes(dir) {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await measureDirectoryBytes(full);
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => null);
      if (info) total += info.size;
    }
  }
  return total;
}

function decodeHtmlAmp(value) {
  return String(value || "").replace(/&amp;/gi, "&").trim();
}

function detectImageMimeFromBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return "";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 6 && (bytes.subarray(0, 6).toString("ascii") === "GIF87a" || bytes.subarray(0, 6).toString("ascii") === "GIF89a")) return "image/gif";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  return "";
}

function chooseSource(ref, resolvedRef) {
  const candidates = [ref?.url, resolvedRef?.url, resolvedRef?.file, ref?.file]
    .filter(Boolean)
    .map((value) => decodeHtmlAmp(value))
    .filter(Boolean);
  for (const candidate of candidates) {
    if (/^https?:\/\//i.test(candidate)) return { kind: "url", url: candidate };
  }
  const base64Candidates = [resolvedRef?.base64, ref?.base64].filter(Boolean).map(String);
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

function safeSegment(value) {
  return String(value || "unknown").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "unknown";
}

function safeFilename(value) {
  const cleaned = String(value || "attachment").replace(/[\0/\\:*?"<>|]/g, "_").trim().slice(0, 160);
  return cleaned || "attachment";
}

function normalizeMime(value) {
  return String(value || "").split(";", 1)[0].trim().toLowerCase();
}

function safeImageExtension(value) {
  const extension = String(value || "").toLowerCase();
  return [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif", ".tiff", ".tif"].includes(extension) ? extension : "";
}

function mimeFromExtension(extension) {
  const normalized = extension === ".jpeg" ? ".jpg" : extension;
  return [...EXT_BY_MIME.entries()].find(([, ext]) => ext === normalized)?.[0] || "application/octet-stream";
}
