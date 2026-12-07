import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inspectAnimatedImageBuffer } from "./gif-frames.js";

const defaultExecFile = promisify(execFileCallback);
const windowsImageScript = fileURLToPath(new URL("../../scripts/windows-image.py", import.meta.url));

export const DEFAULT_FAVORITE_MAX_BYTES = 4_500_000;

const MIME_BY_EXT = Object.freeze({
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp"
});

const EXT_BY_MIME = Object.freeze({
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/bmp": ".bmp"
});

let sharpLoaderPromise = null;
async function loadSharp() {
  if (!sharpLoaderPromise) {
    sharpLoaderPromise = import("sharp").then((mod) => mod?.default || mod).catch(() => null);
  }
  return sharpLoaderPromise;
}

function resolveConfiguredMaxBytes(explicitMaxBytes) {
  const candidate = explicitMaxBytes ?? process.env.WORKBUDDY_QQ_FAVORITE_MAX_BYTES;
  const parsed = Number(candidate);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_FAVORITE_MAX_BYTES;
}

function formatSizeMb(bytes) {
  return `${(Number(bytes || 0) / (1024 * 1024)).toFixed(2)} MB`;
}

function hashBuffer(buffer) {
  return {
    md5: createHash("md5").update(buffer).digest("hex"),
    sha256: createHash("sha256").update(buffer).digest("hex")
  };
}

function resolveSourcePath(stickerOrPath) {
  if (typeof stickerOrPath === "string") return stickerOrPath.trim();
  return String(stickerOrPath?.localPath || stickerOrPath?.sourcePath || stickerOrPath?.filePath || "").trim();
}

function normalizeExt(sourcePath, mimeType, bytes) {
  const ext = extname(sourcePath).toLowerCase();
  if (MIME_BY_EXT[ext]) return ext;
  const byMime = EXT_BY_MIME[String(mimeType || "").toLowerCase()];
  if (byMime) return byMime;
  if (bytes?.length >= 6) {
    const head = bytes.subarray(0, 6).toString("ascii");
    if (head === "GIF87a" || head === "GIF89a") return ".gif";
  }
  if (bytes?.length >= 8 && bytes.subarray(0, 4).toString("hex") === "89504e47") return ".png";
  if (bytes?.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return ".jpg";
  return ".png";
}

export class StickerOptimizer {
  constructor({
    maxBytes = DEFAULT_FAVORITE_MAX_BYTES,
    execFileImpl = defaultExecFile,
    sipsPath = "/usr/bin/sips",
    ffmpegPath = process.env.WORKBUDDY_QQ_FFMPEG_PATH || "ffmpeg",
    gifsiclePath = process.env.WORKBUDDY_QQ_GIFSICLE_PATH || "gifsicle",
    pythonPath = process.env.WORKBUDDY_QQ_WB_PYTHON || (process.platform === "win32" ? "python.exe" : "python3"),
    sharpLoader = loadSharp
  } = {}) {
    this.maxBytes = resolveConfiguredMaxBytes(maxBytes);
    this.execFileImpl = execFileImpl;
    this.sipsPath = sipsPath;
    this.ffmpegPath = ffmpegPath;
    this.gifsiclePath = gifsiclePath;
    this.pythonPath = pythonPath;
    this.sharpLoader = sharpLoader;
  }

  /**
   * Prepare an original or temporary compressed copy <= maxBytes for QQ favorite upload.
   * Never mutates or overwrites the original sticker file.
   */
  async prepareForFavorite(stickerOrPath, { maxBytes } = {}) {
    const limit = maxBytes != null ? resolveConfiguredMaxBytes(maxBytes) : this.maxBytes;
    const sourcePath = resolveSourcePath(stickerOrPath);
    if (!sourcePath) {
      return {
        uploadable: false,
        unsupported: true,
        compressed: false,
        size: 0,
        originalSize: 0,
        errorCode: "UNSUPPORTED_FORMAT",
        reason: "表情本地文件路径缺失",
        cleanup: async () => {}
      };
    }

    let bytes;
    try {
      bytes = await readFile(sourcePath);
    } catch (error) {
      return {
        uploadable: false,
        unsupported: false,
        compressed: false,
        size: 0,
        originalSize: 0,
        errorCode: error?.code === "ENOENT" ? "UNSUPPORTED_FORMAT" : "FILE_READ_FAILED",
        reason: error?.code === "ENOENT" ? "本地表情文件不存在" : `读取本地表情失败：${error?.message || error}`,
        cleanup: async () => {}
      };
    }

    const ext = normalizeExt(sourcePath, stickerOrPath?.mimeType, bytes);
    const mimeType = MIME_BY_EXT[ext] || "application/octet-stream";
    if (bytes.length === 0) {
      return {
        uploadable: false,
        unsupported: true,
        compressed: false,
        ext,
        size: 0,
        originalSize: 0,
        errorCode: "UNSUPPORTED_FORMAT",
        reason: "表情文件为空（0 字节），无法上传 QQ 收藏",
        cleanup: async () => {}
      };
    }

    const { md5, sha256 } = hashBuffer(bytes);
    if (bytes.length <= limit) {
      return {
        uploadable: true,
        unsupported: false,
        compressed: false,
        filePath: sourcePath,
        temporaryDir: null,
        ext,
        mimeType,
        size: bytes.length,
        originalSize: bytes.length,
        md5,
        sha256,
        reason: null,
        cleanup: async () => {}
      };
    }

    const animInfo = inspectAnimatedImageBuffer(bytes);
    const isAnimatedGif = ext === ".gif" || animInfo.isGif;
    const tempDir = await mkdtemp(join(tmpdir(), "workbuddy-qq-fav-opt-"));
    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    };

    try {
      const result = isAnimatedGif
        ? await this.compressGif(sourcePath, tempDir, limit, bytes.length)
        : await this.compressStaticImage(sourcePath, ext, tempDir, limit, bytes.length, animInfo.animated);

      if (result) {
        const outBytes = await readFile(result.filePath);
        const hashes = hashBuffer(outBytes);
        return {
          uploadable: true,
          unsupported: false,
          compressed: true,
          filePath: result.filePath,
          temporaryDir: tempDir,
          ext: result.ext,
          mimeType: MIME_BY_EXT[result.ext] || "image/jpeg",
          size: outBytes.length,
          originalSize: bytes.length,
          md5: hashes.md5,
          sha256: hashes.sha256,
          reason: `${result.strategy} (${formatSizeMb(bytes.length)} -> ${formatSizeMb(outBytes.length)})`,
          cleanup
        };
      }

      await cleanup();
      return {
        uploadable: false,
        unsupported: true,
        compressed: false,
        ext,
        size: bytes.length,
        originalSize: bytes.length,
        errorCode: "FILE_TOO_LARGE",
        reason: `原图 ${formatSizeMb(bytes.length)} 超过 ${formatSizeMb(limit)} 限制，逐级压缩后仍超限或缺少压缩工具`,
        cleanup: async () => {}
      };
    } catch (error) {
      await cleanup();
      return {
        uploadable: false,
        unsupported: true,
        compressed: false,
        ext,
        size: bytes.length,
        originalSize: bytes.length,
        errorCode: "FILE_TOO_LARGE",
        reason: `原图 ${formatSizeMb(bytes.length)} 压缩失败：${String(error?.message || error).slice(0, 200)}`,
        cleanup: async () => {}
      };
    }
  }

  async withOptimizedFavorite(stickerOrPath, callback, options = {}) {
    const prepared = await this.prepareForFavorite(stickerOrPath, options);
    try {
      return await callback(prepared);
    } finally {
      await prepared.cleanup();
    }
  }

  async compressStaticImage(sourcePath, originalExt, tempDir, limit, originalSize, isAnimatedOther) {
    const sharp = await this.sharpLoader();
    const tiers = [
      { maxDim: 1600, quality: 84, ext: [".png", ".jpg", ".jpeg", ".webp"].includes(originalExt) ? originalExt : ".jpg" },
      { maxDim: 1200, quality: 76, ext: ".jpg" },
      { maxDim: 960, quality: 68, ext: ".jpg" },
      { maxDim: 720, quality: 58, ext: ".jpg" },
      { maxDim: 512, quality: 50, ext: ".jpg" }
    ];

    if (sharp && !isAnimatedOther) {
      for (let i = 0; i < tiers.length; i += 1) {
        const tier = tiers[i];
        const outExt = tier.ext === ".jpeg" ? ".jpg" : tier.ext;
        const outPath = join(tempDir, `static-sharp-${i}${outExt}`);
        try {
          let pipeline = sharp(sourcePath, { failOn: "none" })
            .rotate()
            .resize({ width: tier.maxDim, height: tier.maxDim, fit: "inside", withoutEnlargement: true });
          if (outExt === ".png") {
            pipeline = pipeline.png({ compressionLevel: 9, palette: true, quality: tier.quality });
          } else if (outExt === ".webp") {
            pipeline = pipeline.webp({ quality: tier.quality });
          } else {
            pipeline = pipeline.flatten({ background: "#ffffff" }).jpeg({ quality: tier.quality, mozjpeg: true });
          }
          await pipeline.toFile(outPath);
          if (await this.fitsLimit(outPath, limit)) {
            return { filePath: outPath, ext: outExt, strategy: `sharp:${tier.maxDim}px@q${tier.quality}` };
          }
        } catch {
          // Try next tier or fallback tool.
        }
      }
    }

    // Cross-platform ffmpeg static image compression
    for (let i = 0; i < tiers.length; i += 1) {
      const tier = tiers[i];
      const outExt = tier.ext === ".jpeg" ? ".jpg" : tier.ext;
      const outPath = join(tempDir, `static-ffmpeg-${i}${outExt}`);
      const vf = `scale='min(${tier.maxDim},iw)':'min(${tier.maxDim},ih)':force_original_aspect_ratio=decrease`;
      const args = ["-y", "-i", sourcePath, "-vf", vf, "-frames:v", "1"];
      if (outExt === ".jpg") {
        const qscale = Math.max(2, Math.min(31, Math.round((100 - tier.quality) * 0.31)));
        args.push("-q:v", String(qscale));
      } else if (outExt === ".webp") {
        args.push("-quality", String(tier.quality));
      }
      args.push(outPath);
      if (await this.tryExec(this.ffmpegPath, args, outPath, limit)) {
        return { filePath: outPath, ext: outExt, strategy: `ffmpeg:${tier.maxDim}px@q${tier.quality}` };
      }
    }

    // macOS sips / Windows Python Pillow fallback
    for (let i = 0; i < tiers.length; i += 1) {
      const tier = tiers[i];
      const outExt = tier.ext === ".jpeg" ? ".jpg" : tier.ext;
      const outPath = join(tempDir, `static-native-${i}${outExt}`);
      if (process.platform === "darwin") {
        const args = ["-Z", String(tier.maxDim)];
        if (outExt === ".jpg") args.push("-s", "format", "jpeg", "-s", "formatOptions", String(tier.quality));
        args.push(sourcePath, "--out", outPath);
        if (await this.tryExec(this.sipsPath, args, outPath, limit)) {
          return { filePath: outPath, ext: outExt, strategy: `sips:${tier.maxDim}px@q${tier.quality}` };
        }
      } else if (process.platform === "win32") {
        const args = [windowsImageScript, "resize", sourcePath, outPath, String(tier.maxDim), String(tier.quality)];
        if (await this.tryExec(this.pythonPath, args, outPath, limit)) {
          return { filePath: outPath, ext: outExt, strategy: `pillow:${tier.maxDim}px@q${tier.quality}` };
        }
      }
    }

    void originalSize;
    return null;
  }

  async compressGif(sourcePath, tempDir, limit, originalSize) {
    // 1. gifsicle ladder (if installed)
    const gifsicleTiers = [
      { dim: "480x480", colors: "192", lossy: "60" },
      { dim: "360x360", colors: "128", lossy: "90" },
      { dim: "320x320", colors: "96", lossy: "120" }
    ];
    for (let i = 0; i < gifsicleTiers.length; i += 1) {
      const tier = gifsicleTiers[i];
      const outPath = join(tempDir, `gif-gifsicle-${i}.gif`);
      const args = ["-O3", `--lossy=${tier.lossy}`, "--colors", tier.colors, "--resize-fit", tier.dim, sourcePath, "-o", outPath];
      if (await this.tryExec(this.gifsiclePath, args, outPath, limit)) {
        return { filePath: outPath, ext: ".gif", strategy: `gifsicle:${tier.dim}@${tier.colors}c` };
      }
    }

    // 2. ffmpeg palettegen/paletteuse ladder (widely available on Windows & macOS)
    const ffmpegTiers = [
      { maxDim: 480, fps: 12, colors: 192 },
      { maxDim: 360, fps: 10, colors: 128 },
      { maxDim: 320, fps: 9, colors: 96 },
      { maxDim: 256, fps: 7, colors: 64 }
    ];
    for (let i = 0; i < ffmpegTiers.length; i += 1) {
      const tier = ffmpegTiers[i];
      const outPath = join(tempDir, `gif-ffmpeg-${i}.gif`);
      const filter = `fps=${tier.fps},scale='min(${tier.maxDim},iw)':'min(${tier.maxDim},ih)':force_original_aspect_ratio=decrease:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=${tier.colors}:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3`;
      const args = ["-y", "-i", sourcePath, "-vf", filter, "-loop", "0", outPath];
      if (await this.tryExec(this.ffmpegPath, args, outPath, limit)) {
        return { filePath: outPath, ext: ".gif", strategy: `ffmpeg:${tier.maxDim}px@${tier.fps}fps/${tier.colors}c` };
      }
    }

    // 3. Windows Pillow animated GIF fallback
    if (process.platform === "win32") {
      for (const maxDim of [480, 360, 280]) {
        const outPath = join(tempDir, `gif-pillow-${maxDim}.gif`);
        const args = [windowsImageScript, "resize", sourcePath, outPath, String(maxDim), "75"];
        if (await this.tryExec(this.pythonPath, args, outPath, limit)) {
          return { filePath: outPath, ext: ".gif", strategy: `pillow:${maxDim}px` };
        }
      }
    }

    void originalSize;
    return null;
  }

  async tryExec(command, args, outputPath, limit) {
    try {
      await this.execFileImpl(command, args, { timeout: 45_000, windowsHide: true });
      return await this.fitsLimit(outputPath, limit);
    } catch {
      return false;
    }
  }

  async fitsLimit(outputPath, limit) {
    try {
      const info = await stat(outputPath);
      return info.isFile() && info.size > 0 && info.size <= limit;
    } catch {
      return false;
    }
  }
}

export async function optimizeStickerForFavorite(stickerOrPath, options = {}) {
  const optimizer = new StickerOptimizer(options);
  return optimizer.prepareForFavorite(stickerOrPath, options);
}
