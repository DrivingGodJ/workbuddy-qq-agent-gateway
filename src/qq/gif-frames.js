import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, readFileSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const defaultExecFile = promisify(execFileCallback);
const defaultGifFramesScript = fileURLToPath(new URL("../../scripts/macos-gif-frames.swift", import.meta.url));
const windowsImageScript = fileURLToPath(new URL("../../scripts/windows-image.py", import.meta.url));
const compilePromises = new Map();
const MAX_GIF_READ_RAW_BYTES = 520 * 1024;

export function defaultGifStoryboardFrames(frameCount) {
  const count = Number(frameCount || 0);
  if (count <= 6) return Math.max(2, count);
  if (count <= 10) return 6;
  return 9;
}

const NON_GIF_INFO = Object.freeze({
  isGif: false,
  animated: false,
  frameCount: 0,
  durationMs: 0,
  width: 0,
  height: 0
});

const NON_PNG_INFO = Object.freeze({
  isPng: false,
  isApng: false,
  animated: false,
  frameCount: 0,
  durationMs: 0,
  width: 0,
  height: 0
});

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Pure-JS PNG/APNG header & frame scanner (works on all platforms). */
export function inspectApngBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33) return { ...NON_PNG_INFO };
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return { ...NON_PNG_INFO };

  let width = 0;
  let height = 0;
  let frameCount = 0;
  let durationMs = 0;
  let offset = 8;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataOffset = offset + 8;
    const nextOffset = dataOffset + length + 4;
    if (nextOffset > buffer.length) break;

    if (type === "IHDR" && length >= 8) {
      width = buffer.readUInt32BE(dataOffset);
      height = buffer.readUInt32BE(dataOffset + 4);
    } else if (type === "acTL" && length >= 4) {
      frameCount = buffer.readUInt32BE(dataOffset);
    } else if (type === "fcTL" && length >= 26) {
      const delayNum = buffer.readUInt16BE(dataOffset + 20);
      const delayDenRaw = buffer.readUInt16BE(dataOffset + 22);
      const delayDen = delayDenRaw === 0 ? 100 : delayDenRaw;
      const delayMs = delayNum === 0 ? 100 : Math.max(20, Math.round((delayNum / delayDen) * 1000));
      durationMs += delayMs;
    } else if (type === "IEND") {
      break;
    }
    offset = nextOffset;
  }

  const isApng = frameCount > 1;
  return {
    isPng: true,
    isApng,
    animated: isApng,
    frameCount: frameCount || 1,
    durationMs: isApng ? (durationMs || frameCount * 100) : 0,
    width,
    height
  };
}

/** Pure-JS GIF87a/GIF89a header & frame scanner (works on all platforms). */
export function inspectGifBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 14) return { ...NON_GIF_INFO };
  const header = buffer.toString("ascii", 0, 6);
  if (header !== "GIF87a" && header !== "GIF89a") return { ...NON_GIF_INFO };

  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  const packed = buffer[10];
  let offset = 13;
  if (packed & 0x80) {
    offset += 3 * (1 << ((packed & 0x07) + 1));
  }

  let frameCount = 0;
  let durationMs = 0;
  let pendingDelayCs = null;

  const skipSubBlocks = (pos) => {
    let cursor = pos;
    while (cursor < buffer.length) {
      const size = buffer[cursor];
      cursor += 1;
      if (size === 0) break;
      cursor += size;
    }
    return cursor;
  };

  while (offset < buffer.length) {
    const sentinel = buffer[offset];
    if (sentinel === 0x3b) break;
    if (sentinel === 0x21) {
      if (offset + 1 >= buffer.length) break;
      const label = buffer[offset + 1];
      offset += 2;
      if (label === 0xf9 && offset + 5 <= buffer.length && buffer[offset] >= 4) {
        const rawCs = buffer.readUInt16LE(offset + 2);
        pendingDelayCs = rawCs < 2 ? 10 : rawCs;
      }
      offset = skipSubBlocks(offset);
      continue;
    }
    if (sentinel === 0x2c) {
      if (offset + 10 > buffer.length) break;
      const localPacked = buffer[offset + 9];
      offset += 10;
      if (localPacked & 0x80) {
        offset += 3 * (1 << ((localPacked & 0x07) + 1));
      }
      if (offset >= buffer.length) break;
      offset += 1; // LZW minimum code size
      offset = skipSubBlocks(offset);
      frameCount += 1;
      durationMs += (pendingDelayCs ?? 10) * 10;
      pendingDelayCs = null;
      continue;
    }
    break;
  }

  return {
    isGif: true,
    animated: frameCount > 1,
    frameCount,
    durationMs,
    width,
    height
  };
}

export function inspectAnimatedImageBuffer(buffer) {
  const gif = inspectGifBuffer(buffer);
  if (gif.isGif) return { ...gif, isApng: false, format: "gif" };
  const apng = inspectApngBuffer(buffer);
  if (apng.isApng) {
    return {
      isGif: false,
      isApng: true,
      format: "apng",
      animated: true,
      frameCount: apng.frameCount,
      durationMs: apng.durationMs,
      width: apng.width,
      height: apng.height
    };
  }
  return { ...NON_GIF_INFO, isApng: false, format: null };
}

export async function inspectAnimatedImageFile(filePath) {
  try {
    const buffer = await readFile(String(filePath || ""));
    return inspectAnimatedImageBuffer(buffer);
  } catch {
    return { ...NON_GIF_INFO, isApng: false, format: null };
  }
}

export async function inspectGifFile(filePath) {
  try {
    const buffer = await readFile(String(filePath || ""));
    return inspectGifBuffer(buffer);
  } catch {
    return { ...NON_GIF_INFO };
  }
}

export class GifFrameExtractor {
  constructor({
    executable = "/usr/bin/swift",
    swiftCompiler = "/usr/bin/swiftc",
    scriptPath = defaultGifFramesScript,
    execFileImpl = defaultExecFile,
    timeoutMs = 15_000,
    platform = process.platform
  } = {}) {
    this.executable = executable;
    this.swiftCompiler = swiftCompiler;
    this.scriptPath = scriptPath;
    this.execFileImpl = execFileImpl;
    this.timeoutMs = timeoutMs;
    this.platform = platform;
  }

  async resolveRunner() {
    if (this.platform === "win32" && this.execFileImpl === defaultExecFile) {
      return { command: process.env.WORKBUDDY_QQ_WB_PYTHON || "python.exe", prefixArgs: [windowsImageScript, "frames"] };
    }
    if (this.execFileImpl !== defaultExecFile) {
      return { command: this.executable || "/usr/bin/swift", prefixArgs: [this.scriptPath] };
    }
    let sourceBuffer;
    try {
      sourceBuffer = readFileSync(this.scriptPath);
    } catch {
      return { command: this.executable || "/usr/bin/swift", prefixArgs: [this.scriptPath] };
    }
    const hash = createHash("sha256").update(sourceBuffer).digest("hex").slice(0, 12);
    const binPath = join(tmpdir(), `wbqq-gif-frames-${hash}`);
    try {
      accessSync(binPath, fsConstants.X_OK);
      return { command: binPath, prefixArgs: [] };
    } catch { /* need compile */ }

    if (!compilePromises.has(binPath)) {
      const promise = (async () => {
        const tmpBin = `${binPath}.tmp.${process.pid}`;
        await this.execFileImpl(this.swiftCompiler, ["-O", this.scriptPath, "-o", tmpBin], {
          timeout: 60_000,
          maxBuffer: 1024 * 1024
        });
        await rename(tmpBin, binPath);
        return binPath;
      })().finally(() => {
        compilePromises.delete(binPath);
      });
      compilePromises.set(binPath, promise);
    }

    try {
      const compiled = await compilePromises.get(binPath);
      return { command: compiled, prefixArgs: [] };
    } catch {
      return { command: this.executable || "/usr/bin/swift", prefixArgs: [this.scriptPath] };
    }
  }

  inspect(filePath) {
    return inspectAnimatedImageFile(filePath);
  }

  async extract(filePath, {
    mode = "sheet",
    maxFrames = 9,
    frameIndices = null,
    startRatio = 0,
    endRatio = 1,
    outputDir,
    maxDimension = 1200,
    quality = 0.78
  } = {}) {
    const info = await this.inspect(filePath);
    if (!info.animated) {
      return { ...info, extracted: false, sheetPath: null, frames: [] };
    }
    if (!["darwin", "win32"].includes(this.platform) && this.execFileImpl === defaultExecFile) {
      return {
        ...info,
        extracted: false,
        sheetPath: null,
        frames: [],
        fallbackReason: "当前运行环境不支持 macOS 原生动态图像拆帧"
      };
    }
    if (!outputDir) throw new Error("GifFrameExtractor.extract requires outputDir");
    await mkdir(outputDir, { recursive: true });

    const { command, prefixArgs } = await this.resolveRunner();
    const payload = {
      inputPath: String(filePath),
      mode: mode === "frames" ? "frames" : "sheet",
      maxFrames,
      ...(Array.isArray(frameIndices) && frameIndices.length ? { frameIndices } : {}),
      startRatio,
      endRatio,
      outputDir,
      maxDimension,
      quality
    };
    let stdout = "";
    try {
      ({ stdout = "" } = await this.execFileImpl(command, [...prefixArgs, JSON.stringify(payload)], {
        timeout: this.timeoutMs,
        maxBuffer: 2 * 1024 * 1024
      }));
    } catch (error) {
      const detail = String(error?.stderr || "").trim();
      if (detail && !String(error.message || "").includes(detail)) error.message = `${error.message}\n${detail}`;
      throw error;
    }

    const parsed = JSON.parse(String(stdout || "{}").trim() || "{}");
    if (!parsed.animated) {
      return {
        isGif: Boolean(info.isGif),
        isApng: Boolean(info.isApng),
        format: info.format || null,
        animated: false,
        frameCount: parsed.frameCount ?? info.frameCount,
        durationMs: parsed.durationMs ?? info.durationMs,
        width: parsed.width ?? info.width,
        height: parsed.height ?? info.height,
        extracted: false,
        sheetPath: null,
        frames: []
      };
    }

    const frames = Array.isArray(parsed.frames) ? parsed.frames : [];
    if (parsed.mode === "frames") {
      if (!frames.length) throw new Error("动态图拆帧未生成任何关键帧文件");
      for (const frame of frames) await access(frame.path, fsConstants.R_OK);
    } else {
      if (!parsed.sheetPath) throw new Error("动态图拆帧未生成分镜图");
      await access(parsed.sheetPath, fsConstants.R_OK);
    }

    return {
      isGif: Boolean(info.isGif),
      isApng: Boolean(info.isApng),
      format: info.format || (info.isApng ? "apng" : "gif"),
      animated: true,
      extracted: true,
      frameCount: parsed.frameCount ?? info.frameCount,
      durationMs: parsed.durationMs ?? info.durationMs,
      width: parsed.width ?? info.width,
      height: parsed.height ?? info.height,
      mode: parsed.mode || (mode === "frames" ? "frames" : "sheet"),
      layout: parsed.layout || null,
      sheetPath: parsed.sheetPath || null,
      frames
    };
  }

  async extractAsBase64(filePath, options = {}) {
    const dir = await mkdtemp(join(tmpdir(), "wbqq-gif-read-"));
    try {
      const readImages = async (attemptOptions) => {
        const result = await this.extract(filePath, { ...attemptOptions, outputDir: dir });
        if (!result.extracted) return { result, images: [], totalBytes: 0 };
        const images = [];
        let totalBytes = 0;
        if (result.mode === "frames") {
          for (const frame of result.frames) {
            const bytes = await readFile(frame.path);
            totalBytes += bytes.length;
            images.push({
              mimeType: "image/jpeg",
              base64: bytes.toString("base64"),
              bytes: bytes.length,
              slot: frame.slot,
              frameIndex: frame.frameIndex,
              timestampMs: frame.timestampMs
            });
          }
        } else {
          const bytes = await readFile(result.sheetPath);
          totalBytes = bytes.length;
          images.push({
            mimeType: "image/jpeg",
            base64: bytes.toString("base64"),
            bytes: bytes.length,
            slot: null,
            frameIndex: null,
            timestampMs: null
          });
        }
        return { result, images, totalBytes };
      };

      let { result, images, totalBytes } = await readImages(options);
      if (!result.extracted) return result;

      if (totalBytes > MAX_GIF_READ_RAW_BYTES) {
        const compactOptions = options.mode === "frames"
          ? { ...options, maxDimension: Math.min(Number(options.maxDimension || 640), 480), quality: Math.min(Number(options.quality || 0.78), 0.60) }
          : { ...options, maxDimension: Math.min(Number(options.maxDimension || 1200), 840), quality: Math.min(Number(options.quality || 0.78), 0.64) };
        ({ result, images, totalBytes } = await readImages(compactOptions));
      }

      return { ...result, totalBytes, images };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function prepareGifStoryboard(gifExtractor, filePath, outputDir, {
  maxFrames = null,
  maxDimension = 1200,
  quality = 0.78
} = {}) {
  if (!gifExtractor || !filePath) return { imagePath: filePath, gifInfo: null };
  let info;
  try {
    info = await gifExtractor.inspect(filePath);
  } catch {
    return { imagePath: filePath, gifInfo: null };
  }
  if (!info?.animated) {
    return { imagePath: filePath, gifInfo: null };
  }
  const format = info.format || (info.isApng ? "apng" : "gif");
  const chosenMaxFrames = maxFrames ?? defaultGifStoryboardFrames(info.frameCount);
  try {
    const extracted = await gifExtractor.extract(filePath, {
      mode: "sheet",
      maxFrames: chosenMaxFrames,
      outputDir,
      maxDimension,
      quality
    });
    if (extracted?.extracted && extracted.sheetPath) {
      return {
        imagePath: extracted.sheetPath,
        gifInfo: {
          format,
          animated: true,
          extracted: true,
          frameCount: extracted.frameCount ?? info.frameCount,
          durationMs: extracted.durationMs ?? info.durationMs,
          layout: extracted.layout || null,
          sampledFrames: Array.isArray(extracted.frames) ? extracted.frames : []
        }
      };
    }
  } catch {
    // Fall back to original image when frame extraction fails.
  }
  return {
    imagePath: filePath,
    gifInfo: {
      format,
      animated: true,
      extracted: false,
      frameCount: info.frameCount,
      durationMs: info.durationMs
    }
  };
}

export function formatGifChatAnnotation(image, messageId, imageIndex) {
  if (!image?.localPath || image.error) return "";
  const idArg = JSON.stringify(String(messageId || ""));
  if (image.gif?.animated) {
    const durationSec = (Number(image.gif.durationMs || 0) / 1000).toFixed(1);
    const kindLabel = image.gif.format === "apng" ? "动态APNG" : "GIF动图";
    if (image.gif.previewSheetPath) {
      const countText = image.gif.previewFrameCount ? `${image.gif.previewFrameCount}帧` : "关键帧";
      const layoutText = image.gif.previewLayout || "顺序";
      return `${kindLabel} ${image.gif.frameCount}帧/${durationSec}s，已默认拆出${countText}拼成分镜图（${layoutText}，左上→右下，非静态多格漫画）；如需看单帧高清或放大局部段落可调 read_gif_frames(message_id=${idArg}, image_index=${imageIndex})`;
    }
    return `${kindLabel} ${image.gif.frameCount}帧/${durationSec}s，当前仅附首帧；如需看动作变化请调 read_gif_frames(message_id=${idArg}, image_index=${imageIndex})`;
  }
  if (image.gif == null && (image.mimeType === "image/gif" || /\.gif$/iu.test(String(image.localPath)))) {
    return `GIF，默认仅附首帧；若为动图可调 read_gif_frames(message_id=${idArg}, image_index=${imageIndex})`;
  }
  return "";
}
