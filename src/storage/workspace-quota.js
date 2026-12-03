import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const MIN_WORKSPACE_MAX_MB = 512;
export const DEFAULT_WORKSPACE_MAX_MB = 2048;
export const MAX_WORKSPACE_MAX_MB = 51200;

export const MIN_WORKSPACE_MAX_BYTES = MIN_WORKSPACE_MAX_MB * 1024 * 1024;
export const DEFAULT_WORKSPACE_MAX_BYTES = DEFAULT_WORKSPACE_MAX_MB * 1024 * 1024;
export const MAX_WORKSPACE_MAX_BYTES = 50 * 1024 * 1024 * 1024;

function clampBytes(value) {
  return Math.min(MAX_WORKSPACE_MAX_BYTES, Math.max(MIN_WORKSPACE_MAX_BYTES, Math.floor(value)));
}

function parsePositiveFinite(value) {
  if (value == null || value === "" || typeof value === "boolean") return NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN;
}

export function normalizeWorkspaceMaxBytes(value, fallback = DEFAULT_WORKSPACE_MAX_BYTES) {
  const parsed = parsePositiveFinite(value);
  if (Number.isFinite(parsed)) return clampBytes(parsed);
  const fb = parsePositiveFinite(fallback);
  return Number.isFinite(fb) ? clampBytes(fb) : DEFAULT_WORKSPACE_MAX_BYTES;
}

export function validateWorkspaceMaxMb(value) {
  const numeric = value == null || (typeof value === "string" && !value.trim()) || typeof value === "boolean"
    ? NaN
    : Number(value);
  if (!Number.isInteger(numeric) || numeric < MIN_WORKSPACE_MAX_MB || numeric > MAX_WORKSPACE_MAX_MB) {
    throw new Error("单个工作区大小上限须为 512–51200 MB（0.5–50 GB）之间的整数");
  }
  return numeric;
}

export class WorkspaceQuotaSettings {
  constructor({ filePath, settings = {}, envMaxBytes = null } = {}) {
    if (!filePath) throw new Error("Workspace quota settings path is required");
    this.filePath = filePath;
    this.settings = structuredClone(settings || {});
    this.envMaxBytes = envMaxBytes;
    this.saveChain = Promise.resolve();
  }

  getMaxBytes() {
    const envParsed = parsePositiveFinite(this.envMaxBytes);
    if (Number.isFinite(envParsed)) return clampBytes(envParsed);
    const configured = parsePositiveFinite(this.settings?.qq?.workspace?.maxBytesPerWorkspace);
    if (Number.isFinite(configured)) return clampBytes(configured);
    return DEFAULT_WORKSPACE_MAX_BYTES;
  }

  getMaxMb() {
    return Math.round(this.getMaxBytes() / (1024 * 1024));
  }

  async setMaxMb(mb) {
    const validatedMb = validateWorkspaceMaxMb(mb);
    const operation = this.saveChain.then(async () => {
      const diskSettings = await readLatestSettings(this.filePath, this.settings);
      const next = structuredClone(diskSettings);
      if (!next.qq || typeof next.qq !== "object" || Array.isArray(next.qq)) next.qq = {};
      if (!next.qq.workspace || typeof next.qq.workspace !== "object" || Array.isArray(next.qq.workspace)) {
        next.qq.workspace = {};
      }
      const maxBytes = validatedMb * 1024 * 1024;
      next.qq.workspace.maxBytesPerWorkspace = maxBytes;
      await writeSettings(this.filePath, next);
      this.settings = next;
      this.envMaxBytes = null;
      return { maxMb: validatedMb, maxBytes };
    });
    this.saveChain = operation.then(() => {}, () => {});
    return operation;
  }
}

async function readLatestSettings(filePath, fallbackSettings) {
  try {
    const raw = await readFile(filePath, "utf8");
    const trimmed = raw.trim();
    if (!trimmed) return {};
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return fallbackSettings && typeof fallbackSettings === "object" && !Array.isArray(fallbackSettings)
    ? fallbackSettings
    : {};
}

async function writeSettings(filePath, settings) {
  await mkdir(dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, filePath);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}
