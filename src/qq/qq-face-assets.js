import { execFile as execFileCallback } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { buildDockerExecInvocation, parseWslDockerContext } from "./docker-command.js";
import { GifFrameExtractor, inspectAnimatedImageBuffer, prepareGifStoryboard } from "./gif-frames.js";

const defaultExecFile = promisify(execFileCallback);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CONTAINER_FACE_READ_SCRIPT = `
id="$1"
for dir in /app/.config/QQ/nt_qq_*; do
  [ -d "$dir" ] || continue
  for p in \\
    "$dir/nt_data/Emoji/BaseEmojiSyastems/EmojiSystermResource/$id/apng/$id.png" \\
    "$dir/nt_data/Emoji/BaseEmojiSyastems/EmojiSystermResource/$id/png/$id.png"
  do
    if [ -f "$p" ]; then cat "$p"; exit 0; fi
  done
done
for p in \\
  "/app/.config/QQ/global/nt_data/Emoji/emoji-resource/sysface_res/apng/s$id.png" \\
  "/app/.config/QQ/global/nt_data/Emoji/emoji-resource/sysface_res/static/s$id.png"
do
  if [ -f "$p" ]; then cat "$p"; exit 0; fi
done
exit 1
`;

export class QqFaceAssetResolver {
  constructor({
    cacheDir,
    verifyContainer,
    dockerPath,
    dockerContext = "colima-snowluma",
    container = "snowluma",
    macosQqBaseDir = join(homedir(), "Library/Containers/com.tencent.qq/Data/Library/Application Support/QQ"),
    gifExtractor = new GifFrameExtractor(),
    execFileImpl = defaultExecFile,
    negativeTtlMs = 5 * 60 * 1000
  } = {}) {
    this.verifyContainer = verifyContainer;
    this.cacheDir = resolve(String(cacheDir));
    this.dockerContext = dockerContext;
    this.dockerPath = dockerPath ?? (String(dockerContext || "").startsWith("wsl:") ? "wsl.exe" : "/opt/homebrew/bin/docker");
    this.container = container;
    this.macosQqBaseDir = macosQqBaseDir;
    this.gifExtractor = gifExtractor;
    this.execFileImpl = execFileImpl;
    this.negativeTtlMs = negativeTtlMs;
    this.inFlight = new Map();
    this.missingUntil = new Map();
  }

  async init() {
    await mkdir(this.cacheDir, { recursive: true });
  }

  resolveDockerBin() {
    let isWsl = false;
    try {
      isWsl = Boolean(parseWslDockerContext(this.dockerContext));
    } catch {
      isWsl = String(this.dockerContext || "").startsWith("wsl:");
    }
    const fallback = isWsl ? "wsl.exe" : (process.platform === "win32" ? "docker.exe" : "docker");
    if (this.execFileImpl !== defaultExecFile) return this.dockerPath || fallback;
    if (this.dockerPath && !/[\\/]/.test(this.dockerPath)) return this.dockerPath;
    const candidates = isWsl
      ? [
          this.dockerPath,
          process.platform === "win32" ? join(process.env.SystemRoot || "C:\\Windows", "System32", "wsl.exe") : null
        ]
      : [
          this.dockerPath,
          "/opt/homebrew/bin/docker",
          "/usr/local/bin/docker"
        ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        accessSync(candidate, fsConstants.X_OK);
        return candidate;
      } catch {
        // Try next candidate.
      }
    }
    return fallback;
  }

  async resolveFaceAsset(faceId) {
    const id = String(faceId ?? "").trim();
    if (!/^\d{1,5}$/.test(id)) return null;
    if (this.inFlight.has(id)) return this.inFlight.get(id);

    const task = this.resolveFaceAssetInner(id).finally(() => {
      if (this.inFlight.get(id) === task) this.inFlight.delete(id);
    });
    this.inFlight.set(id, task);
    return task;
  }

  async resolveFaceAssetInner(id) {
    const missingExpiry = this.missingUntil.get(id) || 0;
    if (missingExpiry > Date.now()) return null;

    await mkdir(this.cacheDir, { recursive: true });
    const cachedPath = join(this.cacheDir, `face-${id}.png`);
    let bytes = await readValidPngFile(cachedPath);

    if (!bytes) {
      bytes = await this.readFromDocker(id) || await this.readFromMacosQq(id);
      if (!bytes) {
        this.missingUntil.set(id, Date.now() + this.negativeTtlMs);
        return null;
      }
      const partialPath = `${cachedPath}.tmp.${process.pid}`;
      await writeFile(partialPath, bytes, { mode: 0o600 });
      await rename(partialPath, cachedPath);
    }

    this.missingUntil.delete(id);
    const info = inspectAnimatedImageBuffer(bytes);
    if (!info.animated) {
      return {
        localPath: cachedPath,
        mimeType: "image/png",
        size: bytes.length
      };
    }

    const framesDir = join(this.cacheDir, `face-${id}-frames`);
    const existingSheetPath = join(framesDir, "sheet.jpg");
    const gifMeta = {
      format: info.format || "apng",
      animated: true,
      frameCount: info.frameCount,
      durationMs: info.durationMs,
      width: info.width,
      height: info.height
    };
    const sheetExists = await stat(existingSheetPath).then((entry) => entry.isFile() && entry.size > 0).catch(() => false);
    if (sheetExists) {
      gifMeta.previewSheetPath = existingSheetPath;
      gifMeta.previewLayout = null;
      gifMeta.previewFrameCount = Math.min(info.frameCount, 9);
      return {
        localPath: cachedPath,
        mimeType: "image/png",
        size: bytes.length,
        gif: gifMeta
      };
    }

    const prepared = await prepareGifStoryboard(this.gifExtractor, cachedPath, framesDir, {
      maxDimension: 1024,
      quality: 0.78
    });
    if (prepared.gifInfo?.extracted && prepared.imagePath && prepared.imagePath !== cachedPath) {
      gifMeta.previewSheetPath = prepared.imagePath;
      gifMeta.previewLayout = prepared.gifInfo.layout || null;
      gifMeta.previewFrameCount = prepared.gifInfo.sampledFrames?.length || 0;
    }
    return {
      localPath: cachedPath,
      mimeType: "image/png",
      size: bytes.length,
      gif: gifMeta
    };
  }

  async readFromDocker(id) {
    try {
      await this.verifyContainer?.();
      const dockerBin = this.resolveDockerBin();
      const invocation = buildDockerExecInvocation({
        dockerPath: dockerBin,
        dockerContext: this.dockerContext,
        args: ["exec", this.container, "sh", "-c", CONTAINER_FACE_READ_SCRIPT, "--", id]
      });
      const { stdout } = await this.execFileImpl(
        invocation.command,
        invocation.args,
        { ...invocation.options, encoding: "buffer", maxBuffer: 10 * 1024 * 1024, timeout: 6000 }
      );
      return isValidPngBuffer(stdout) ? stdout : null;
    } catch {
      return null;
    }
  }

  async readFromMacosQq(id) {
    if (!this.macosQqBaseDir) return null;
    const candidates = [];
    const entries = await readdir(this.macosQqBaseDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("nt_qq_")) continue;
      candidates.push(
        join(this.macosQqBaseDir, entry.name, "nt_data/Emoji/BaseEmojiSyastems/EmojiSystermResource", id, "apng", `${id}.png`),
        join(this.macosQqBaseDir, entry.name, "nt_data/Emoji/BaseEmojiSyastems/EmojiSystermResource", id, "png", `${id}.png`)
      );
    }
    candidates.push(
      join(this.macosQqBaseDir, "global/nt_data/Emoji/emoji-resource/sysface_res/apng", `s${id}.png`),
      join(this.macosQqBaseDir, "global/nt_data/Emoji/emoji-resource/sysface_res/static", `s${id}.png`)
    );
    for (const candidate of candidates) {
      const bytes = await readValidPngFile(candidate);
      if (bytes) return bytes;
    }
    return null;
  }
}

function isValidPngBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 33 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
}

async function readValidPngFile(filePath) {
  try {
    const bytes = await readFile(filePath);
    return isValidPngBuffer(bytes) ? bytes : null;
  } catch {
    return null;
  }
}
