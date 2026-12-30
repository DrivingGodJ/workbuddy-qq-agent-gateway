import { createContainerGuard } from "./qq/workbuddy-container.js";
import { createServer } from "node:http";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MacActionClient } from "./automation/macos-actions.js";
import { HomeAssistantClient } from "./automation/home-assistant.js";
import { WorkBuddyClient } from "./workbuddy/client.js";
import { ExtensionCatalog } from "./extensions/catalog.js";
import { PersonaStore } from "./persona/persona-store.js";
import { ThreadReservationManager } from "./storage/thread-reservations.js";
import { GroupWorker } from "./groups/group-worker.js";
import { GroupMemberDirectory } from "./qq/group-member-directory.js";
import { toPublicGroupState } from "./groups/group-state.js";
import { TriggerManager } from "./groups/trigger-manager.js";
import { QqFileManager } from "./qq/file-manager.js";
import { QqMediaManager } from "./qq/media-manager.js";
import { QqFaceAssetResolver } from "./qq/qq-face-assets.js";
import { parseWslDockerContext } from "./qq/docker-command.js";
import { QqStickerStore } from "./qq/sticker-store.js";
import { StickerOptimizer } from "./qq/sticker-optimizer.js";
import { StickerFavoriteSyncCoordinator } from "./qq/sticker-favorite-sync.js";
import { EphemeralStickerLabeler } from "./qq/sticker-labeler.js";
import { AgentTaskGate } from "./qq/agent-task-gate.js";
import { SharedContexts } from "./qq/shared-contexts.js";
import { createSharedContextReader } from "./qq/shared-context-reader.js";
import { TargetUpdateStream } from "./qq/target-update-stream.js";
import { removeGatewayTarget, targetBusyForRemoval } from "./qq/target-removal.js";
import { EphemeralStickerCurator, StickerCurationCoordinator } from "./qq/sticker-curator.js";
import { isUsableStickerDescription } from "./qq/sticker-label.js";
import { QzoneCoordinator } from "./qq/qzone-coordinator.js";
import { SpeakerGreetingCoordinator } from "./qq/speaker-greeting-coordinator.js";
import { normalizeSpeakerGreetings } from "./qq/speaker-greeting-settings.js";
import { parseSpeakerWeatherLocation } from "./qq/speaker-greeting-weather.js";
import { normalizeOneBotGroupMessage, normalizeOneBotGroupPoke, normalizeOneBotPrivateMessage, formatLocalTime, renderOneBotMessageText } from "./qq/message-normalizer.js";
import { completeVoiceTranscripts, createVoiceMessageOrder, fetchVoiceTranscript } from "./qq/voice-message.js";
import { transcribeCachedVoice } from "./qq/local-voice.js";
import { OneBotClient } from "./qq/onebot-client.js";
import { PrivateWorker } from "./qq/private-worker.js";
import { AGENT_QQ_ID, OWNER_QQ_ID, getAgentName, parseOwnerControlCommand } from "./security/policy.js";
import {
  SessionStore,
  isAuthTurnError,
  isRecoverableTurnError,
  rateLimitResumeAt
} from "./storage/session-store.js";
import { MetadataCache } from "./storage/metadata-cache.js";
import { AgentDispatchStore } from "./storage/agent-dispatch-store.js";
import { eventMetadata } from "./security/event-metadata.js";
import { StickerLabelSettingsStore } from "./storage/sticker-label-settings-store.js";
import { QzoneStore } from "./qq/qzone-store.js";
import { LanControlServer } from "./network/lan-control-server.js";
import { SubscriptionStore } from "./storage/subscription-store.js";
import { TargetAllowlistSettings } from "./storage/target-allowlist-settings.js";
import { StorageHygieneManager } from "./storage/storage-hygiene.js";
import { WorkspaceQuotaSettings } from "./storage/workspace-quota.js";
import { ensureWorkspaceMemoryFile } from "./qq/workspace-bootstrap.js";
import { WorkspaceMediaDownloader } from "./qq/workspace-media.js";
import { resolvePersonaFiles, validateRuntimeConfig } from "./security/runtime-config.js";

const sourceDir = fileURLToPath(new URL(".", import.meta.url));
const projectDir = resolve(sourceDir, "..");
const packageVersion = await readPackageVersion(join(projectDir, "package.json"));
const isWindows = process.platform === "win32";
const publicDir = join(projectDir, "modules", "web-console", "public");
const runtimeDir = process.env.WORKBUDDY_QQ_RUNTIME_DIR || join(projectDir, "runtime");
const dataDir = process.env.WORKBUDDY_QQ_DATA_DIR || join(runtimeDir, "qq-only-data");
const sharedDataDir = process.env.WORKBUDDY_QQ_SHARED_DATA_DIR || join(projectDir, "data");
const defaultAgentCwd = process.env.WORKBUDDY_QQ_WORKSPACE_DIR
  || (process.env.WORKBUDDY_QQ_RUNTIME_DIR ? join(runtimeDir, "workspace") : projectDir);
if (defaultAgentCwd !== projectDir) await mkdir(defaultAgentCwd, { recursive: true });
const settingsPath = join(dataDir, "settings.json");
const sessionStorePath = join(dataDir, "group-sessions.json");
const privateSessionStorePath = join(dataDir, "private-sessions.json");
const subscriptionStorePath = join(dataDir, "subscriptions.json");
const agentDispatchStorePath = join(dataDir, "agent-dispatch.json");
const stickerStorePath = join(dataDir, "stickers.json");
const stickerLabelSettingsPath = join(dataDir, "sticker-label-settings.json");
const stickerCurationPath = join(dataDir, "sticker-curation.json");
const qzoneStorePath = join(dataDir, "qzone.json");
const personaOwnerStylePath = join(dataDir, "persona-owner-style.json");
const { corePath: personaCorePath, examplesPath: personaExamplesPath } = resolvePersonaFiles(
  projectDir, process.env.WORKBUDDY_QQ_PERSONA_DIR
);
const legacyContextPath = join(sharedDataDir, "qq-owner-agent-context.json");
const mediaRoot = join(runtimeDir, "qq-media");
const stickerLibraryDir = join(runtimeDir, "qq-stickers");
const stickerLabelWorkspaceRoot = join(runtimeDir, "sticker-label-jobs");
const stickerCurationWorkspaceRoot = join(runtimeDir, "sticker-curation-jobs");
const groupWorkspaceRoot = process.env.WORKBUDDY_QQ_GROUP_WORKSPACE_ROOT || join(runtimeDir, "group-workspaces");
const privateWorkspaceRoot = process.env.WORKBUDDY_QQ_PRIVATE_WORKSPACE_ROOT || join(runtimeDir, "private-workspaces");

const hubHost = process.env.WORKBUDDY_QQ_HOST || "127.0.0.1";
const hubPort = Number(process.env.WORKBUDDY_QQ_PORT || 3789);
const bodyLimit = Math.max(64 * 1024, Number(process.env.WORKBUDDY_QQ_BODY_LIMIT_BYTES || 4 * 1024 * 1024));
const authDisabled = process.env.WORKBUDDY_QQ_DISABLE_AUTH === "1";
const configuredApiToken = String(process.env.WORKBUDDY_QQ_API_TOKEN || "").trim();
const apiToken = authDisabled ? "" : configuredApiToken;
const oneBotAccessToken = String(process.env.ONEBOT_ACCESS_TOKEN || "").trim();
const oneBotCallbackTokens = uniqueStrings([oneBotAccessToken, configuredApiToken]);
const oneBotBaseUrl = process.env.ONEBOT_API_BASE || "http://127.0.0.1:3000";
validateRuntimeConfig({ ownerId: OWNER_QQ_ID, botId: AGENT_QQ_ID, host: hubHost,
  authDisabled, apiToken, oneBotToken: oneBotAccessToken });

const settings = await loadSettings(settingsPath);
const targetAllowlist = new TargetAllowlistSettings({ filePath: settingsPath, settings });
const workspaceQuota = new WorkspaceQuotaSettings({
  filePath: settingsPath,
  settings,
  envMaxBytes: process.env.WORKBUDDY_QQ_WORKSPACE_MAX_BYTES
});
const allowedGroups = targetAllowlist.list("group");

const defaultModel = process.env.WORKBUDDY_QQ_WB_MODEL || settings.ai?.model || "auto";
const defaultEffort = process.env.WORKBUDDY_QQ_REASONING_EFFORT || settings.ai?.reasoningEffort || "low";
const configuredAutoCompactTokenLimit = Number(process.env.WORKBUDDY_QQ_AUTO_COMPACT_TOKEN_LIMIT || settings.ai?.autoCompactTokenLimit || 0);
const autoCompactTokenLimit = Number.isFinite(configuredAutoCompactTokenLimit) && configuredAutoCompactTokenLimit > 0
  ? Math.max(10_000, Math.floor(configuredAutoCompactTokenLimit))
  : null;
const configuredAutoCompactScope = String(process.env.WORKBUDDY_QQ_AUTO_COMPACT_TOKEN_SCOPE || settings.ai?.autoCompactTokenScope || "total");
const autoCompactTokenScope = ["total", "body_after_prefix"].includes(configuredAutoCompactScope)
  ? configuredAutoCompactScope
  : "total";
const contextTokenOptions = [
  { value: "auto", label: "自动 · 跟随模型", description: "由 WorkBuddy 按当前模型的上下文窗口自动压缩" },
  { value: 100_000, label: "最短 · 100K", description: "WorkBuddy CLI 允许的最小压缩阈值" },
  { value: 200_000, label: "轻量 · 200K", description: "较早压缩，适合日常对话" },
  { value: 400_000, label: "平衡 · 400K", description: "保留较多近期细节" },
  { value: 600_000, label: "较长 · 600K", description: "较长任务使用，单轮处理可能更慢" },
  { value: 800_000, label: "长 · 800K", description: "长任务使用，可能增加耗时与用量" },
  { value: 1_000_000, label: "最长 · 1M", description: "WorkBuddy CLI 允许的最大压缩阈值" }
];
const permissionModeOptions = [
  { value: "readOnly", label: "只读分析", description: "只能聊天、看图和读文件，不能改文件、跑命令，也不能往 QQ 发本机文件。", targetTypes: ["group", "private"] },
  { value: "workspaceWrite", label: "工作区写入", description: "只能在当前会话的专属工作区内读写文件、运行脚本，并保存或发送工作区内的文件，不会动到电脑其他目录。", targetTypes: ["group", "private"] },
  { value: "dangerFullAccess", label: "完全访问", description: "可以操作整台电脑并发送任意本机文件；群聊开启后，群里所有人触发它都会拥有这项高风险权限，建议仅用于信任的私聊或小群。", targetTypes: ["group", "private"] }
];
const homeAssistantPermissionOptions = [
  { value: "disabled", label: "关闭", description: "这个会话不能读取或控制智能家居，也不能让小爱音箱说话", targetTypes: ["group", "private"] },
  { value: "owner", label: "仅 OWNER（你本人）", description: "只接受你本人在当前会话发出的家居和音箱请求；其他成员不能授权", targetTypes: ["group", "private"] },
  { value: "group", label: "全群成员", description: "本群成员都可请求读取、控制已开放的家居设备或让小爱音箱说话；不开放 HA 账号和系统设置", targetTypes: ["group"] }
];
const defaultAgentConfig = {
  model: defaultModel,
  reasoningEffort: defaultEffort,
  contextTokenLimit: normalizeWorkBuddyContextLimit(autoCompactTokenLimit || 200_000),
  workingMode: "agent",
  permissionMode: "workspaceWrite",
  calendarRemindersEnabled: false,
  homeAssistantPermission: "owner",
  groupEssenceEnabled: false,
  groupMuteEnabled: false,
  speakerGreetings: []
};
const periodicTriggerMinutes = Math.max(1, Number(settings.qq?.triggerPolicy?.periodicMinutes || 10));
const qzoneScheduleTimes = String(process.env.WORKBUDDY_QQ_QZONE_POST_SCHEDULE || process.env.WORKBUDDY_QQ_SCHEDULE
  || (settings.qq?.qzonePostSchedule || settings.qq?.triggerPolicy?.schedule || ["08:00", "12:00", "18:00"]).join(","))
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);

const store = new SessionStore({ filePath: sessionStorePath, defaultAgentConfig });
await store.init({ allowedGroups, legacyContextPath });
const subscriptionStore = new SubscriptionStore({ filePath: subscriptionStorePath });
await subscriptionStore.init();
const agentDispatchStore = new AgentDispatchStore({ filePath: agentDispatchStorePath });
await agentDispatchStore.init();
const stickerLabelSettingsStore = new StickerLabelSettingsStore({
  filePath: stickerLabelSettingsPath,
  defaultModel: "hy3"
});
await stickerLabelSettingsStore.init();
const qzoneStore = new QzoneStore({ filePath: qzoneStorePath });
await qzoneStore.init();
// Finish any interrupted removal before deriving subscription targets.
for (const type of ["group", "private"]) {
  for (const id of targetAllowlist.removed(type)) {
    await subscriptionStore.removeTarget(type, id);
    if (type === "group") await store.removeConversation(id);
  }
}
const initialQzoneBinding = qzoneStore.snapshot();
if (initialQzoneBinding.targetType && targetAllowlist.isRemoved(initialQzoneBinding.targetType, initialQzoneBinding.targetId)) {
  await qzoneStore.configure({});
}
const sourceTargetCollisions = subscriptionStore.sourceGroupIds().filter((groupId) => allowedGroups.includes(groupId));
if (sourceTargetCollisions.length) throw new Error(`A QQ group cannot be both AGENT_CHAT_GROUP and READ_ONLY_SOURCE_GROUP: ${sourceTargetCollisions.join(", ")}`);

const groupMemberDirectory = new GroupMemberDirectory({ rootDir: groupWorkspaceRoot, privateRootDir: privateWorkspaceRoot });
for (const group of store.listGroups().filter((item) => allowedGroups.includes(item.groupId))) {
  await ensureWorkspaceMemoryFile(join(groupWorkspaceRoot, group.groupId))
    .catch((error) => console.warn(`QQ workspace memory initialization failed for ${group.groupId}: ${error.message}`));
  await groupMemberDirectory.initGroup(group.groupId, group.pendingMessages || [])
    .catch((error) => console.warn(`QQ member directory initialization failed for ${group.groupId}: ${error.message}`));
}
const sourceMemberSnapshot = subscriptionStore.snapshot();
for (const groupId of subscriptionStore.sourceGroupIds()) {
  const source = sourceMemberSnapshot.sources[groupId];
  await groupMemberDirectory.initGroup(groupId, [...(source?.messages || []), ...(source?.recentMessages || [])])
    .catch((error) => console.warn(`QQ source member directory initialization failed for ${groupId}: ${error.message}`));
}

const configuredPrivateIds = uniqueStrings([OWNER_QQ_ID, ...targetAllowlist.list("private"), ...subscriptionStore.privateTargetIds()])
  .filter((id) => !targetAllowlist.isRemoved("private", id));
const privateStore = new SessionStore({ filePath: privateSessionStorePath, defaultAgentConfig });
await privateStore.init({ allowedGroups: configuredPrivateIds });
for (const id of targetAllowlist.removed("private")) await privateStore.removeConversation(id);
const personaStore = new PersonaStore({
  corePath: personaCorePath,
  examplesPath: personaExamplesPath,
  ownerStylePath: personaOwnerStylePath,
  importedDir: join(dataDir, "persona")
});
await personaStore.init();
await migrateWorkBuddyConversationConfigs(store);
await migrateWorkBuddyConversationConfigs(privateStore);

const inVoiceOrder = createVoiceMessageOrder();
const dockerContext = process.env.WORKBUDDY_QQ_DOCKER_CONTEXT || (isWindows ? "wsl:WorkBuddySnowLuma" : "colima-snowluma");
const dockerPath = process.env.WORKBUDDY_QQ_DOCKER_PATH
  || (parseWslDockerContext(dockerContext)
    ? (isWindows ? "wsl.exe" : "wsl")
    : (isWindows ? "docker.exe" : "/opt/homebrew/bin/docker"));
const container = process.env.WORKBUDDY_QQ_SNOWLUMA_CONTAINER || (parseWslDockerContext(dockerContext) ? "workbuddy-qq-snowluma" : "snowluma");
// Keep explicitly external OneBot deployments usable. The native launchers
// supply the Docker executable when they manage the local QQ container.
const managed = Boolean(process.env.WORKBUDDY_QQ_DOCKER_PATH) && ["snowluma", "workbuddy-qq-snowluma"].includes(container);
const verifyContainer = managed ? createContainerGuard({ dockerPath, dockerContext, container }) : null;
const endpoint = new URL(oneBotBaseUrl);
const localOneBot = ["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname);
if (localOneBot && endpoint.port === "13000") throw new Error("端口 13000 留给豆包版，请使用 WB 版独立端口 3000");
const oneBot = new OneBotClient({
  verifyContainer: localOneBot && endpoint.port === "3000" ? verifyContainer : null,
  baseUrl: oneBotBaseUrl, accessToken: oneBotAccessToken, readOnlyGroupIds: subscriptionStore.sourceGroupIds(),
  fileUploadTimeoutMs: Number(process.env.WORKBUDDY_QQ_FILE_UPLOAD_TIMEOUT_MS || settings.qq?.files?.uploadTimeoutMs || 6 * 60 * 60 * 1000),
  canReply: (type, id) => {
    assertTarget(type, id);
    (type === "private" ? privateStore : store).assertReplyEnabled(id);
    return true;
  }
});
const metadataCache = new MetadataCache({ filePath: join(dataDir, "qq-metadata-cache.json") });
await metadataCache.init();
const cachedMetadata = metadataCache.snapshot();
const groupMetadata = Object.fromEntries(allowedGroups.map((groupId) => {
  const cached = cachedMetadata.groups[groupId] || {};
  return [groupId, {
    groupId,
    groupName: cached.groupName || null,
    botRole: cached.botRole || null
  }];
}));
const availableGroupMetadata = Object.fromEntries(
  Object.entries(cachedMetadata.groups || {}).map(([groupId, cached]) => [groupId, {
    groupId,
    groupName: cached.groupName || null,
    botRole: cached.botRole || null
  }])
);
const privateMetadata = Object.fromEntries(privateStore.listGroups().map((item) => {
  const cached = cachedMetadata.privateChats[item.groupId] || {};
  return [item.groupId, {
    displayName: cached.displayName || (item.groupId === OWNER_QQ_ID ? "OWNER" : null)
  }];
}));
const mentionNameCache = new Map();
const fileManager = new QqFileManager({
  oneBot,
  dockerPath,
  dockerContext,
  container, verifyContainer,
  stagingRoot: process.env.WORKBUDDY_QQ_FILE_STAGING_ROOT || "/tmp/workbuddy-qq-files",
  maxFileBytes: Number(process.env.WORKBUDDY_QQ_FILE_MAX_BYTES || settings.qq?.files?.maxFileBytes || 1024 * 1024 * 1024),
  maxImageBytes: Number(process.env.WORKBUDDY_QQ_IMAGE_SEND_MAX_BYTES || settings.qq?.files?.maxImageBytes || 20 * 1024 * 1024)
});
// QQ may still be booting. Staging cleanup must not prevent the panel from
// starting; retry later and share the same initialization with outbound jobs.
const initializeFileStaging = () => fileManager.init().catch((error) => {
  console.warn(`QQ file staging initialization deferred: ${error.message}`);
});
void initializeFileStaging();
const fileStagingInitTimer = setInterval(initializeFileStaging, 60_000);
fileStagingInitTimer.unref();
const defaultMediaTtlMs = settings.qq?.media?.orphanTtlDays != null
  ? Number(settings.qq.media.orphanTtlDays) * 24 * 60 * 60 * 1000
  : process.env.WORKBUDDY_QQ_MEDIA_TTL_HOURS != null
    ? Number(process.env.WORKBUDDY_QQ_MEDIA_TTL_HOURS) * 60 * 60 * 1000
    : 0;
const faceAssetResolver = new QqFaceAssetResolver({
  cacheDir: join(dataDir, "qq-face-cache"),
  dockerPath,
  dockerContext,
  container, verifyContainer
});
await faceAssetResolver.init();
const mediaManager = new QqMediaManager({
  rootDir: mediaRoot,
  maxImageBytes: Number(process.env.WORKBUDDY_QQ_IMAGE_MAX_BYTES || settings.qq?.media?.maxImageBytes || 20 * 1024 * 1024),
  maxAttachmentBytes: Number(process.env.WORKBUDDY_QQ_ATTACHMENT_MAX_BYTES || settings.qq?.media?.maxAttachmentBytes || 1024 * 1024 * 1024),
  orphanTtlMs: Number(process.env.WORKBUDDY_QQ_MEDIA_TTL_MS ?? defaultMediaTtlMs),
  maxTotalBytes: Number(process.env.WORKBUDDY_QQ_MEDIA_MAX_BYTES || settings.qq?.media?.maxTotalBytes || 2 * 1024 * 1024 * 1024),
  maxReferencedAgeMs: Number(process.env.WORKBUDDY_QQ_MEDIA_MAX_REFERENCED_AGE_MS || 7 * 24 * 60 * 60 * 1000),
  faceAssetResolver,
  getReferencedMedia: () => referencedMedia()
});
await mediaManager.init();
const configuredMediaMaxFileBytes = Number(process.env.WORKBUDDY_QQ_ATTACHMENT_MAX_BYTES || settings.qq?.media?.maxAttachmentBytes || 0);
const mediaDownloader = new WorkspaceMediaDownloader({
  oneBot,
  mediaManager,
  getMaxWorkspaceBytes: () => workspaceQuota.getMaxBytes(),
  maxFileBytes: Number.isFinite(configuredMediaMaxFileBytes) && configuredMediaMaxFileBytes > 0 ? configuredMediaMaxFileBytes : null
});
const storageHygiene = new StorageHygieneManager({
  runtimeDir,
  dataDir,
  mediaRoot,
  stickerLibraryDir,
  logsDir: join(runtimeDir, "logs"),
  tempJobDirs: [stickerLabelWorkspaceRoot, stickerCurationWorkspaceRoot],
  removedTargetsDir: join(dataDir, "removed-targets"),
  workspaceRoots: [groupWorkspaceRoot, privateWorkspaceRoot],
  getWorkspaceMaxBytes: () => workspaceQuota.getMaxBytes(),
  mediaManager,
  sessionStores: [store, privateStore],
  subscriptionStore,
  qzoneStore,
  fileManager,
  referencedMedia
});
let stickerFavoriteSync = null;
const stickerOptimizer = new StickerOptimizer();
const stickerManager = new QqStickerStore({
  filePath: stickerStorePath,
  libraryDir: stickerLibraryDir,
  oneBot,
  fileManager,
  maxPromptItems: Number(process.env.WORKBUDDY_QQ_STICKER_PROMPT_LIMIT || settings.qq?.stickers?.promptLimit || 24),
  deferFavoriteSync: true,
  trashOnDelete: true,
  strictMirrorAutoPruneRemote: settings.qq?.stickers?.strictMirrorAutoPruneRemote !== false,
  syncMarketEmojiToFavorites: Boolean(settings.qq?.stickers?.syncMarketEmojiToFavorites),
  onSyncNeeded: (reason) => stickerFavoriteSync?.notify(reason)
});
await stickerManager.init();
const removedInvalidStickers = await stickerManager.removeInvalidEntries();
if (removedInvalidStickers.length) {
  console.warn(`Removed ${removedInvalidStickers.length} QQ sticker entries with invalid or empty labels: ${removedInvalidStickers.map((item) => item.id).join(", ")}`);
}
await stickerManager.purgeExpiredTrash().catch((error) => {
  console.warn(`QQ sticker trash purge failed: ${error.message}`);
});

const agentTimeoutMs = Number(process.env.WORKBUDDY_QQ_AGENT_TIMEOUT_MS || 10 * 60 * 1000);
const extensions = new ExtensionCatalog({
  root: join(process.env.WORKBUDDY_QQ_RUNTIME_DIR ? dirname(runtimeDir) : runtimeDir, "extensions"),
  owner: OWNER_QQ_ID,
  targets: () => [
    ...privateStore.listGroups().map(({ groupId: id }) => ({
      id: "private:" + id, label: "私聊 · " + (privateMetadata[id]?.displayName || id)
    })),
    ...store.listGroups().map(({ groupId: id }) => ({
      id: "group:" + id, label: "群聊 · " + (groupMetadata[id]?.groupName || id)
    }))
  ]
});
const agent = new WorkBuddyClient({
  extensions,
  // python / bridgePath 默认取 WORKBUDDY_QQ_WB_PYTHON 与模块内路径
  cwd: defaultAgentCwd,
  model: defaultModel,
  effort: defaultEffort,
  systemPrompt: personaStore.systemPromptForClient(),
  timeoutMs: agentTimeoutMs,
  onTurnEvent: (event) => recordEvent({ ...event, at: new Date().toISOString() }),
  onModelsUpdated: () => {
    refreshAvailableModels({ force: false }).catch((error) => {
      console.warn(`Unable to sync updated WorkBuddy model catalog: ${error.message}`);
    });
  }
});
extensions.python = agent.python;
await extensions.init();
console.log(`agent engine: workbuddy (model=${defaultModel}, effort=${defaultEffort})`);
let availableModels = fallbackWorkBuddyModels(defaultModel, defaultEffort);
let modelCatalogSource = "fallback";
let modelCatalogUpdatedAt = null;
let modelCatalogSyncedOnce = false;
let modelCatalogRefreshPromise = null;
const modelCatalogRefreshMs = Math.max(60_000, Number(process.env.WORKBUDDY_QQ_MODEL_REFRESH_MS || 30 * 60 * 1000));
const automationClient = isWindows ? new (await import("./automation/icloud-calendar.js")).ICloudCalendarClient({
  appleId: process.env.WORKBUDDY_QQ_ICLOUD_ID,
  password: process.env.WORKBUDDY_QQ_ICLOUD_PASSWORD
}) : new MacActionClient();
delete process.env.WORKBUDDY_QQ_ICLOUD_ID;
delete process.env.WORKBUDDY_QQ_ICLOUD_PASSWORD;
const stickerLabeler = new EphemeralStickerLabeler({
  agent,
  stickerManager,
  workspaceRoot: stickerLabelWorkspaceRoot,
  getSettings: () => stickerLabelSettingsStore.snapshot(),
  onEvent: recordEvent
});
await stickerLabeler.init();

const TARGET_UPDATE_EVENTS = new Set([
  "message",
  "private-message",
  "poke",
  "message-recalled",
  "private-message-recalled",
  "own-message-recalled",
  "thread-created",
  "private-thread-created",
  "turn-started",
  "turn-completed",
  "turn-failed",
  "error",
  "private-turn-started",
  "private-turn-completed",
  "private-turn-failed",
  "private-error",
  "agent-recovering",
  "agent-finished",
  "messages-read",
  "messages-processed",
  "conversation-queued",
  "conversation-waiting",
  "conversation-stopped",
  "conversation-completed",
  "recall-cancelled",
  "private-recall-cancelled",
  "send-tool-recovery",
  "private-send-tool-recovery",
  "delivery-completed",
  "private-delivery-completed",
  "file-upload-started",
  "group-management",
  "home-assistant-action",
  "control",
  "instruction-refresh-started",
  "instruction-refresh-completed",
  "instruction-refresh-error",
  "superseded-thread-deleted",
  "superseded-thread-delete-failed",
  "persona-error"
]);

const sseClients = new Set();
const recentEvents = [];
const removingTargets = new Set();
const contextLinkChanges = new Set();
const targetUpdateStream = new TargetUpdateStream({ emit: publishTargetUpdate });
const humanPacing = process.env.WORKBUDDY_QQ_HUMAN_PACING !== "0";
const triggerManager = new TriggerManager({
  store,
  allowedGroups,
  periodicMinutes: periodicTriggerMinutes,
  targetType: "group",
  humanPacing,
  botNameResolver: () => getAgentName()
});
const privateTriggerManager = new TriggerManager({
  store: privateStore,
  allowedGroups: null,
  periodicMinutes: periodicTriggerMinutes,
  targetType: "private",
  humanPacing,
  botNameResolver: () => getAgentName()
});
const taskGate = new AgentTaskGate();
let sharedContextsReady = false;
const sharedContexts = new SharedContexts({
  filePath: join(dataDir, "context-links.json"), groupStore: store, privateStore,
  groupWorkspace: (id) => join(groupWorkspaceRoot, String(id)),
  onChange: () => { if (sharedContextsReady) broadcast({ type: "context-queue", state: publicState() }); },
  onIdle: resumeSharedContextTarget
});
await sharedContexts.init();
for (const [id, groupId] of Object.entries(sharedContexts.state.privateGroups)) {
  if (!allowedGroups.includes(groupId) || !privateStore.listGroups().some((item) => item.groupId === id)
    || targetAllowlist.isRemoved("private", id)) throw new Error("共享上下文指向未启用的群或私聊，请先修正 context-links.json");
}
for (const conversation of privateStore.listGroups().filter((item) => !targetAllowlist.isRemoved("private", item.groupId))) {
  const userId = conversation.groupId;
  const linkedGroupId = sharedContexts.groupFor("private", userId);
  const privateDir = linkedGroupId ? join(groupWorkspaceRoot, linkedGroupId) : join(privateWorkspaceRoot, userId);
  await ensureWorkspaceMemoryFile(privateDir)
    .catch((error) => console.warn(`Private workspace memory initialization failed for ${userId}: ${error.message}`));
  await groupMemberDirectory.initPrivate(userId, {
    displayName: privateMetadata[userId]?.displayName || (userId === OWNER_QQ_ID ? "OWNER" : null),
    workspaceDir: privateDir
  }).catch((error) => console.warn(`Private member directory initialization failed for ${userId}: ${error.message}`));
}
let activeHomeAssistant = new HomeAssistantClient({
  enabled: process.env.WORKBUDDY_QQ_HA_ENABLED === "1",
  baseUrl: process.env.WORKBUDDY_QQ_HA_BASE_URL || "",
  token: process.env.WORKBUDDY_QQ_HA_TOKEN || "",
  greetingSpeaker: process.env.WORKBUDDY_QQ_HA_GREETING_SPEAKER
    ?? uniqueStrings(String(process.env.WORKBUDDY_QQ_HA_ALLOWED_SPEAKERS || "").split(","))[0] ?? ""
});
const homeAssistant = {
  get configured() { return activeHomeAssistant.configured; },
  readiness: (...args) => activeHomeAssistant.readiness(...args),
  read: (...args) => activeHomeAssistant.read(...args),
  control: (...args) => activeHomeAssistant.control(...args),
  speak: (...args) => activeHomeAssistant.speak(...args),
  resolveGreetingSpeaker: (...args) => activeHomeAssistant.resolveGreetingSpeaker(...args)
};
let speakerWeatherLocation = parseSpeakerWeatherLocation(process.env.WORKBUDDY_QQ_SPEAKER_WEATHER_LOCATION);
const worker = new GroupWorker({
  store, agent, oneBot, mediaManager, mediaDownloader, fileManager, stickerManager, stickerLabeler, triggerManager, subscriptionStore, automationClient, persona: personaStore,
  homeAssistant,
  targetNameResolver: (groupId) => groupMetadata[groupId]?.groupName || null,
  knownMemberIds: (groupId) => groupMemberDirectory.knownMemberIds(groupId),
  groupMemberDirectory,
  defaultCwd: defaultAgentCwd,
  sharedWorkspaceRoot: groupWorkspaceRoot,
  taskGate,
  canRun: (id) => agentDispatchStore.isEnabled() && allowedGroups.includes(String(id)) && !removingTargets.has(`group:${id}`)
    && !contextLinkChanges.has(`group:${id}`) && !sharedContexts.isCancelled("group", id),
  humanPacing,
  onEvent: recordEvent
});
const privateWorker = new PrivateWorker({
  store: privateStore, agent, oneBot, mediaManager, mediaDownloader, fileManager, stickerManager, stickerLabeler, triggerManager: privateTriggerManager, subscriptionStore, automationClient, persona: personaStore,
  homeAssistant,
  targetNameResolver: (userId) => privateMetadata[userId]?.displayName || null,
  groupMemberDirectory,
  workspaceRoot: privateWorkspaceRoot,
  defaultCwd: defaultAgentCwd,
  taskGate,
  canRun: (id) => agentDispatchStore.isEnabled() && !targetAllowlist.isRemoved("private", id) && !removingTargets.has(`private:${id}`)
    && !contextLinkChanges.has(`private:${id}`) && !sharedContexts.isCancelled("private", id),
  humanPacing,
  onEvent: recordEvent
});
for (const targetWorker of [worker, privateWorker]) {
  targetWorker.sharedContexts = sharedContexts;
  targetWorker.readSharedContextFor = (targetType, targetId) => createSharedContextReader({
    sharedContexts, groupStore: store, privateStore, targetType, targetId,
    oneBot, onEvent: recordEvent,
    groupNameResolver: (id) => groupMetadata[id]?.groupName,
    privateNameResolver: (id) => privateMetadata[id]?.displayName,
    canRead: (type, id) => targetWorker.canRun(targetId) && (type === "group"
      ? allowedGroups.includes(id) : privateStore.listGroups().some((item) => item.groupId === id) && !targetAllowlist.isRemoved("private", id))
  });
}
const qzone = new QzoneCoordinator({
  store: qzoneStore, oneBot, fileManager, groupStore: store, privateStore,
  groupWorker: worker, privateWorker, scheduleTimes: qzoneScheduleTimes,
  canRun: () => agentDispatchStore.isEnabled(), onEvent: recordEvent,
  onActivityChange: () => broadcast({ type: "qzone-activity", state: publicState() })
});
worker.qzone = qzone;
privateWorker.qzone = qzone;
const speakerGreetings = new SpeakerGreetingCoordinator({
  filePath: join(dataDir, "speaker-greetings.json"), homeAssistant, weatherLocation: speakerWeatherLocation,
  listTargets: () => [
    ...store.listGroups().filter((item) => allowedGroups.includes(item.groupId) && !removingTargets.has(`group:${item.groupId}`))
      .map((item) => ({ type: "group", id: item.groupId, store, worker })),
    ...privateStore.listGroups().filter((item) => !targetAllowlist.isRemoved("private", item.groupId) && !removingTargets.has(`private:${item.groupId}`))
      .map((item) => ({ type: "private", id: item.groupId, store: privateStore, worker: privateWorker }))
  ],
  canRun: () => agentDispatchStore.isEnabled(), onEvent: recordEvent,
  onActivityChange: () => broadcast({ type: "speaker-greeting-activity", state: publicState() })
});
await speakerGreetings.init();
const stickerCuration = new StickerCurationCoordinator({
  filePath: stickerCurationPath, stickerManager, gate: taskGate,
  selector: new EphemeralStickerCurator({ agent, workspaceRoot: stickerCurationWorkspaceRoot,
    getSettings: () => stickerLabelSettingsStore.snapshot(), canRun: () => agentDispatchStore.isEnabled() }),
  canRun: () => agentDispatchStore.isEnabled(), onEvent: recordEvent
});
await stickerCuration.init();
stickerFavoriteSync = new StickerFavoriteSyncCoordinator({
  store: stickerManager,
  oneBot,
  fileManager,
  optimizer: stickerOptimizer,
  strictMirrorAutoPruneRemote: settings.qq?.stickers?.strictMirrorAutoPruneRemote !== false,
  syncMarketEmojiToFavorites: Boolean(settings.qq?.stickers?.syncMarketEmojiToFavorites),
  onEvent: recordEvent,
  onStateChanged: () => {
    if (sharedContextsReady) broadcast({ type: "stickers-sync", state: publicState() });
  }
});
triggerManager.setWorker(worker);
privateTriggerManager.setWorker(privateWorker);
triggerManager.start();
privateTriggerManager.start();

let lanControl = null;

const threadReservations = new ThreadReservationManager({
  agent,
  listTargets: reservationTargets,
  intervalMs: Number(process.env.WORKBUDDY_QQ_THREAD_LOCK_INTERVAL_MS || 15_000),
  onChange: () => broadcast({ type: "thread-reservations", state: publicState() })
});
await threadReservations.start();
sharedContextsReady = true;
qzone.start();
stickerCuration.start();
stickerFavoriteSync.start();
speakerGreetings.start();

let lastObservedOneBotOnline = false;
function noteOneBotOnline(ok, source = "onebot-ready") {
  if (ok) {
    if (!lastObservedOneBotOnline) {
      lastObservedOneBotOnline = true;
      stickerFavoriteSync.onOneBotReady(source);
    }
  } else {
    lastObservedOneBotOnline = false;
  }
}
const bootStickerSyncTimer = setTimeout(() => {
  oneBot.loginStatus()
    .then((status) => noteOneBotOnline(Boolean(status?.ok), "startup"))
    .catch(() => {});
}, 3000);
bootStickerSyncTimer.unref?.();

const seenMessages = new Map();
const seenTtlMs = 10 * 60 * 1000;
for (const group of store.listGroups()) {
  if (allowedGroups.includes(group.groupId)) {
    worker.recoverStickerLabels(group.groupId).catch((error) => console.warn(`QQ sticker recovery failed for ${group.groupId}: ${error.message}`));
    recoverConversation(group, triggerManager);
  }
}
for (const conversation of privateStore.listGroups()) {
  privateWorker.recoverStickerLabels(conversation.groupId).catch((error) => console.warn(`Private sticker recovery failed for ${conversation.groupId}: ${error.message}`));
  recoverConversation(conversation, privateTriggerManager);
}

const recoveredRateLimitWindows = new Map();
const subscriptionTimer = setInterval(() => {
  checkSubscriptionSchedule().catch((error) => console.warn(`Subscription scheduler failed: ${error.message}`));
  checkRateLimitRecovery().catch((error) => console.warn(`Model quota recovery failed: ${error.message}`));
  checkSharedContextFollowups().catch((error) => console.warn(`Shared context followup failed: ${error.message}`));
}, 2000);
subscriptionTimer.unref?.();
await checkSubscriptionSchedule();
await checkRateLimitRecovery();

const bootHygieneTimer = setTimeout(() => {
  storageHygiene.runCleanup().catch((error) => console.warn(`Storage hygiene cleanup failed: ${error.message}`));
}, 15_000);
bootHygieneTimer.unref?.();
const bootQzoneTimer = setTimeout(() => {
  qzone.refreshTodayFeeds().catch(() => {});
}, 3_000);
bootQzoneTimer.unref?.();
const storageHygieneTimer = setInterval(() => {
  storageHygiene.runCleanup().catch((error) => console.warn(`Storage hygiene cleanup failed: ${error.message}`));
}, 60 * 60 * 1000);
storageHygieneTimer.unref?.();
let metadataSyncedOnce = false;
let metadataRefreshPromise = null;
function persistMetadataCache() {
  return metadataCache.save({ groups: groupMetadata, privateChats: privateMetadata })
    .catch((error) => console.warn(`Unable to persist QQ metadata cache: ${error.message}`));
}
refreshGroupMetadata().catch((error) => console.warn(`QQ group metadata refresh failed: ${error.message}`));
const bootMetadataTimer = setInterval(() => {
  if (metadataSyncedOnce) {
    clearInterval(bootMetadataTimer);
    return;
  }
  refreshGroupMetadata().catch(() => {});
}, 15_000);
bootMetadataTimer.unref?.();
const groupMetadataTimer = setInterval(() => {
  refreshGroupMetadata({ force: true }).catch((error) => console.warn(`QQ group metadata refresh failed: ${error.message}`));
}, 10 * 60 * 1000);
groupMetadataTimer.unref?.();

const server = createServer(async (req, res) => {
  try {
    const url = requestUrl(req);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }
    await serveStatic(req, res, url.pathname);
  } catch (error) {
    if (!res.headersSent) sendJson(res, error.statusCode || 500, { error: String(error?.message || error) });
    else res.end();
  }
});

lanControl = new LanControlServer({
  filePath: join(dataDir, "lan-panel.json"),
  hubPort,
  publicDir,
  handleAuthorizedApi: (req, res, url, rawBody) => handleAuthorizedApi(req, res, url, rawBody),
  serveStatic,
  onEvent: recordEvent,
  disableBonjour: process.env.WORKBUDDY_QQ_DISABLE_BONJOUR === "1",
  defaultEnabled: process.env.WORKBUDDY_QQ_LAN_ENABLED === "1",
  defaultPort: Number(process.env.WORKBUDDY_QQ_LAN_PORT || 3790)
});
await lanControl.init();

server.listen(hubPort, hubHost, () => console.log(`WorkBuddy QQ Agent Gateway: http://${hubHost}:${hubPort}`));
const callbackPort = Number(process.env.WORKBUDDY_QQ_ONEBOT_CALLBACK_PORT || 0);
if (isWindows && callbackPort && oneBotAccessToken) {
  // Docker Desktop reaches the host on a non-loopback address. Expose only the signed callback.
  createServer(async (req, res) => {
    try {
      const url = requestUrl(req);
      if (req.method !== "POST" || url.pathname !== "/api/onebot/event") return sendJson(res, 404, { error: "Not found" });
      const rawBody = await readRawBody(req);
      if (!isAuthorized(req, url.pathname, rawBody)) return sendJson(res, 401, { error: "Unauthorized" });
      await handleAuthorizedApi(req, res, url, rawBody);
    } catch (error) {
      if (!res.headersSent) sendJson(res, error.statusCode || 500, { error: String(error?.message || error) });
      else res.end();
    }
  }).listen(callbackPort, "0.0.0.0");
}
refreshAvailableModels().catch((error) => console.warn(`Unable to refresh WorkBuddy model catalog: ${error.message}`));
const bootModelCatalogTimer = setInterval(() => {
  if (modelCatalogSyncedOnce) {
    clearInterval(bootModelCatalogTimer);
    return;
  }
  refreshAvailableModels({ force: true }).catch(() => {});
}, 60_000);
bootModelCatalogTimer.unref?.();
const modelCatalogTimer = setInterval(() => {
  refreshAvailableModels({ force: true }).catch((error) => console.warn(`Periodic WorkBuddy model catalog refresh failed: ${error.message}`));
}, modelCatalogRefreshMs);
modelCatalogTimer.unref?.();

async function handleApi(req, res, url) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/health") {
    sendJson(res, 200, { ok: true, pid: process.pid, version: packageVersion });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/lan-auth/status") {
    sendJson(res, 200, { lanMode: false, authenticated: true, calendarOnly: isWindows });
    return;
  }
  const rawBody = req.method === "POST" ? await readRawBody(req) : null;
  if (!isAuthorized(req, url.pathname, rawBody)) {
    sendJson(res, 401, { error: "Unauthorized" });
    return;
  }
  if (isWindows && (
    (req.method === "POST" && ["/api/desktop/icloud", "/api/desktop/home-assistant"].includes(url.pathname))
    || (req.method === "GET" && ["/api/desktop/integrations", "/api/desktop/home-assistant/speakers"].includes(url.pathname))
  )) {
    if (!apiToken || req.headers.authorization !== `Bearer ${apiToken}`
      || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)
      || req.headers.origin) return sendJson(res, 403, { error: "仅允许 Windows 桌面应用管理连接" });
    try {
      if (url.pathname === "/api/desktop/home-assistant/speakers")
        return sendJson(res, 200, { devices: await activeHomeAssistant.listGreetingSpeakers() });
      if (url.pathname === "/api/desktop/integrations") {
        const [calendar, ha] = await Promise.all([
          automationClient.appleId && automationClient.password
            ? automationClient.listCalendars().then(() => true, () => false) : false,
          homeAssistant.readiness()
        ]);
        return sendJson(res, 200, { calendar, homeAssistant: ha });
      }
      const body = parseJson(rawBody);
      if (url.pathname === "/api/desktop/icloud") return sendJson(res, 200, await automationClient.configure(body));
      const candidate = body.disconnect === true ? new HomeAssistantClient() : new HomeAssistantClient({
        enabled: true, baseUrl: body.baseUrl, token: body.token, greetingSpeaker: body.speaker
      });
      const status = await candidate.readiness();
      if (body.disconnect !== true && !status.ready) return sendJson(res, 400, { error: status.reason });
      const weather = parseSpeakerWeatherLocation(body.weather);
      activeHomeAssistant = candidate;
      speakerWeatherLocation = weather;
      speakerGreetings.weatherLocation = weather;
      broadcast({ type: "desktop-integrations", state: publicState() });
      return sendJson(res, 200, status);
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }
  if (req.method === "GET" && url.pathname === "/api/lan-panel/status") {
    sendJson(res, 200, lanControl.status());
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/lan-panel/config") {
    if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
      sendJson(res, 415, { error: "Content-Type must be application/json" });
      return;
    }
    const body = parseJson(rawBody);
    const updated = await lanControl.configure(body);
    broadcast({ type: "metadata", state: publicState() });
    sendJson(res, 200, updated);
    return;
  }
  await handleAuthorizedApi(req, res, url, rawBody);
}

async function handleAuthorizedApi(req, res, url, rawBody) {
  if (req.method === "POST" && !String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    sendJson(res, 415, { error: "Content-Type must be application/json" });
    return;
  }
  if (url.pathname === "/api/extensions" && ["GET", "POST"].includes(req.method)) {
    const origin = req.headers.origin;
    if (origin && origin !== "http://" + req.headers.host && origin !== "https://" + req.headers.host)
      return sendJson(res, 403, { error: "请从网关面板管理扩展" });
    if (req.socket.localPort === hubPort && !apiToken && !/^(?:127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/u.test(req.headers.host || ""))
      return sendJson(res, 403, { error: "仅允许本机访问" });
    res.setHeader("cache-control", "no-store");
    try {
      if (req.method === "POST") await extensions.change(parseJson(rawBody));
      return sendJson(res, 200, await extensions.snapshot());
    } catch (error) {
      return sendJson(res, 400, { error: error.code ? "无法访问来源或扩展目录，请检查路径和权限" : error.message });
    }
  }
  if (req.method === "GET" && url.pathname === "/api/state") {
    const forceRefresh = url.searchParams.get("refresh") === "1";
    await Promise.all([
      forceRefresh && refreshGroupMetadata({ force: true }).catch((error) => console.warn(`On-demand metadata refresh failed: ${error.message}`)),
      isWindows && (forceRefresh || url.searchParams.get("refreshModels") === "1")
        && refreshAvailableModels({ force: true }).catch((error) => console.warn(`On-demand model catalog refresh failed: ${error.message}`))
    ]);
    sendJson(res, 200, publicState());
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/metadata/refresh") {
    await refreshGroupMetadata({ force: true });
    sendJson(res, 200, { ok: true, state: publicState() });
    return;
  }
  const diagnosticsMatch = /^\/api\/qq\/(groups|private)\/(\d+)\/diagnostics$/u.exec(url.pathname);
  if (req.method === "GET" && diagnosticsMatch) {
    const type = diagnosticsMatch[1] === "private" ? "private" : "group";
    const id = diagnosticsMatch[2];
    assertTarget(type, id);
    const conversation = (type === "private" ? privateStore : store).snapshot(id);
    const shared = sharedContexts.contextFor(type, id);
    sendJson(res, 200, { diagnostics: agent.diagnostics?.snapshot(shared ? shared.group.threadId : conversation.threadId, { includeInput: true }) || null });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/persona/name") {
    const body = parseJson(rawBody);
    let name;
    try { name = await personaStore.setName(body.name); }
    catch (error) { throw new HttpError(400, error.message); }
    agent.setSystemPrompt?.(personaStore.systemPromptForClient());
    recordEvent({ type: "persona-name-updated", at: new Date().toISOString() });
    sendJson(res, 200, { name, persona: personaStore.publicState() });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/persona/catchphrases") {
    const body = parseJson(rawBody);
    let saved;
    try { saved = await personaStore.stageCatchphrases(body.catchphrases); }
    catch (error) { throw new HttpError(400, error.message); }
    agent.setSystemPrompt?.(personaStore.systemPromptForClient());
    recordEvent({ type: "persona-catchphrases-updated", count: saved.entries.length, at: new Date().toISOString() });
    sendJson(res, 200, { ...saved, persona: personaStore.publicState() });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/qq/persona/export") {
    const bundle = personaStore.exportBundle();
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": "attachment; filename=\"agent-persona.laodai-persona.json\"",
      "cache-control": "no-store",
      ...corsHeaders()
    });
    res.end(`${JSON.stringify(bundle, null, 2)}\n`);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/persona/import") {
    const body = parseJson(rawBody);
    let imported;
    try { imported = await personaStore.importBundle(body); }
    catch (error) { throw new HttpError(400, error.message); }
    agent.setSystemPrompt?.(personaStore.systemPromptForClient());
    recordEvent({
      type: "persona-imported",
      exampleCount: imported.exampleCount,
      catchphraseCount: imported.catchphraseCount,
      at: new Date().toISOString()
    });
    broadcast({ type: "metadata", state: publicState() });
    sendJson(res, 200, imported);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/persona/reset-imported") {
    const reset = await personaStore.resetImported();
    agent.setSystemPrompt?.(personaStore.systemPromptForClient());
    recordEvent({ type: "persona-reset", at: new Date().toISOString() });
    broadcast({ type: "metadata", state: publicState() });
    sendJson(res, 200, reset);
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/qq/stickers") {
    sendJson(res, 200, { ...stickerManager.publicState(), labeling: stickerLabelingState(), curation: stickerCuration.snapshot() });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/qzone/settings") {
    const body = parseJson(rawBody);
    const targetType = body.targetType == null || body.targetType === "" ? null : String(body.targetType);
    const targetId = targetType ? String(body.targetId || "") : null;
    if (targetType && !["group", "private"].includes(targetType)) throw new HttpError(400, "请选择可用的 Agent 会话");
    if (targetType) assertTarget(targetType, targetId);
    if (targetType === "private" && targetId !== OWNER_QQ_ID) {
      throw new HttpError(400, "QQ 空间只能绑定 OWNER 私聊或 Agent 群聊");
    }
    if ((body.autoPostEnabled || body.autoEngageEnabled) && !targetId) throw new HttpError(400, "请先绑定一个 Agent 会话");
    if (typeof body.autoPostEnabled !== "boolean" || typeof body.autoEngageEnabled !== "boolean") {
      throw new HttpError(400, "定时开关必须为布尔值");
    }
    const saved = await qzoneStore.configure({
      targetType, targetId,
      autoPostEnabled: body.autoPostEnabled,
      autoEngageEnabled: body.autoEngageEnabled
    });
    recordEvent({ type: "qzone-settings-updated", targetType, targetId, at: new Date().toISOString() });
    sendJson(res, 200, { ...saved, scheduleTimes: qzoneScheduleTimes });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/qzone/refresh-today") {
    const qzoneState = await qzone.refreshTodayFeeds();
    broadcast({ type: "qzone-activity", state: publicState() });
    recordEvent({ type: "qzone-today-refreshed", count: qzoneState.todayFeeds?.length || 0, at: new Date().toISOString() });
    sendJson(res, 200, { ...qzoneState, scheduleTimes: qzoneScheduleTimes });
    return;
  }
  const stickerImage = url.pathname.match(/^\/api\/qq\/stickers\/(st_[a-f0-9]{12,64})\/image$/i);
  if (req.method === "GET" && stickerImage) {
    const asset = stickerManager.imageAsset(stickerImage[1]);
    if (!asset) throw new HttpError(404, "Sticker image not found");
    let body;
    try {
      body = await readFile(asset.localPath);
    } catch (error) {
      if (error?.code === "ENOENT") throw new HttpError(404, "Sticker image not found");
      throw error;
    }
    res.writeHead(200, {
      "content-type": asset.mimeType,
      "content-length": body.length,
      "cache-control": asset.ready ? "private, max-age=3600" : "no-store",
      ...corsHeaders()
    });
    res.end(body);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/stickers/favorite/reconcile") {
    const result = await stickerFavoriteSync.reconcile("manual");
    sendJson(res, 200, { ok: true, result, stickers: stickerResponseState() });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/stickers/favorite/retry-failed") {
    const body = parseJson(rawBody);
    const result = await stickerManager.retryAllFailedFavorites({
      includeSkipped: body.includeSkipped === true
    });
    recordEvent({ type: "sticker-favorite-retry-queued", ...result, at: new Date().toISOString() });
    sendJson(res, 200, { ok: true, result, stickers: stickerResponseState() });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/stickers/trash/empty") {
    const result = await stickerManager.emptyTrash();
    recordEvent({ type: "sticker-trash-emptied", ...result, at: new Date().toISOString() });
    sendJson(res, 200, { ok: true, result, stickers: stickerResponseState() });
    return;
  }
  const trashAction = url.pathname.match(/^\/api\/qq\/stickers\/trash\/(st_[a-f0-9]{12,64})\/(restore|purge)$/i);
  if (req.method === "POST" && trashAction) {
    const [, id, requestedTrashAction] = trashAction;
    const action = requestedTrashAction.toLowerCase();
    const result = action === "restore"
      ? await stickerManager.restoreTrashedSticker(id)
      : await stickerManager.purgeSticker(id);
    if (!result) throw new HttpError(404, "Sticker not found in trash");
    recordEvent({ type: `sticker-trash-${action}d`, stickerId: id, at: new Date().toISOString() });
    sendJson(res, 200, { ok: true, result, stickers: stickerResponseState() });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/stickers/blacklist/clean-files") {
    const body = parseJson(rawBody);
    const forceAll = body.forceAll !== false;
    const result = await stickerManager.cleanExpiredBlacklistFiles({ forceAll });
    recordEvent({ type: "sticker-blacklist-files-cleaned", ...result, forceAll, at: new Date().toISOString() });
    sendJson(res, 200, { ok: true, result, stickers: stickerResponseState() });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/stickers/blacklist/clean-qq-favorites") {
    const result = await stickerFavoriteSync.reconcile("blacklist-cleanup");
    recordEvent({ type: "sticker-blacklist-qq-cleaned", ...result, at: new Date().toISOString() });
    sendJson(res, 200, { ok: true, result, stickers: stickerResponseState() });
    return;
  }
  const retrySingleFavorite = url.pathname.match(/^\/api\/qq\/stickers\/(st_[a-f0-9]{12,64})\/retry-favorite$/i);
  if (req.method === "POST" && retrySingleFavorite) {
    const id = retrySingleFavorite[1];
    const result = await stickerManager.retryFavorite(id);
    if (!result) throw new HttpError(404, "Sticker not found");
    recordEvent({ type: "sticker-favorite-retried", stickerId: id, at: new Date().toISOString() });
    sendJson(res, 200, { ok: true, result, stickers: stickerResponseState() });
    return;
  }
  const stickerAction = url.pathname.match(/^\/api\/qq\/stickers\/(st_[a-f0-9]{12,64})\/(update|delete|trash|blacklist|restore|forget)$/i);
  if (req.method === "POST" && stickerAction) {
    const [, id, requestedAction] = stickerAction;
    const action = requestedAction.toLowerCase();
    if (action === "update") {
      const body = parseJson(rawBody);
      const usage = String(body.usage || "").trim();
      if (usage.length < 2 || usage.length > 80 || !isUsableStickerDescription(usage)) {
        throw new HttpError(400, "表情备注需要是有效的中文使用场景，长度为 2–80 个字符");
      }
      const updated = await stickerManager.updateUsage(id, usage);
      if (!updated) throw new HttpError(404, "Sticker not found");
      recordEvent({ type: "sticker-usage-updated", stickerId: id, at: new Date().toISOString() });
      sendJson(res, 200, { updated, stickers: stickerResponseState() });
      return;
    }
    if (action === "restore" || action === "forget") {
      const result = action === "restore" ? await stickerManager.restoreSticker(id) : await stickerManager.forgetSticker(id);
      if (!result) throw new HttpError(404, "Sticker not found");
      recordEvent({ type: `sticker-${action === "restore" ? "restored" : "forgotten"}`, stickerId: id, at: new Date().toISOString() });
      sendJson(res, 200, { result, stickers: stickerResponseState() });
      return;
    }
    if (action === "blacklist") {
      const deleted = await stickerManager.blacklistSticker(id, "manual");
      if (!deleted) throw new HttpError(404, "Sticker not found");
      recordEvent({ type: "sticker-blacklisted", stickerId: id, at: new Date().toISOString() });
      sendJson(res, 200, { deleted, blacklisted: deleted, stickers: stickerResponseState() });
      return;
    }
    const deleted = await stickerManager.trashSticker(id, { reason: "manual" });
    if (!deleted) throw new HttpError(404, "Sticker not found");
    recordEvent({ type: "sticker-trashed", stickerId: id, at: new Date().toISOString() });
    sendJson(res, 200, { deleted, trashed: deleted, stickers: stickerResponseState() });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/stickers/label-settings") {
    const body = parseJson(rawBody);
    const model = String(body.model || "").trim();
    if (!availableModels.some((item) => item.model === model)) {
      throw new HttpError(400, "请选择当前 Agent 账号真实可用的临时任务模型");
    }
    const labeling = await stickerLabelSettingsStore.setModel(model);
    recordEvent({ type: "sticker-label-settings-updated", model, at: new Date().toISOString() });
    sendJson(res, 200, { ...labeling, ephemeralSession: true, retainsContext: false });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/ai/models/refresh") {
    const refreshed = await refreshAvailableModels({ force: true });
    sendJson(res, 200, {
      ok: true,
      count: refreshed.availableModels.length,
      source: refreshed.source,
      updatedAt: refreshed.updatedAt,
      availableModels: refreshed.availableModels
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/qq/login-status") {
    const status = await oneBot.loginStatus();
    noteOneBotOnline(Boolean(status.ok), "login-status");
    if (status.ok && !metadataSyncedOnce) {
      refreshGroupMetadata().catch(() => {});
    }
    sendJson(res, 200, status);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/maintenance") {
    sendJson(res, 200, await maintenanceState());
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/maintenance/storage") {
    sendJson(res, 200, await storageHygiene.inspect());
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/maintenance/storage/cleanup") {
    const result = await storageHygiene.runCleanup({ aggressive: true });
    recordEvent({ type: "storage-cleaned", freedBytes: result.freedBytes, removedItems: result.removedItems, at: new Date().toISOString() });
    sendJson(res, 200, result);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/maintenance/workspace-limit") {
    const body = parseJson(rawBody);
    let updated;
    try {
      updated = await workspaceQuota.setMaxMb(body?.maxMb);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
    recordEvent({ type: "workspace-limit-updated", maxMb: updated.maxMb, at: new Date().toISOString() });
    sendJson(res, 200, {
      ok: true,
      maxMb: updated.maxMb,
      maxBytes: updated.maxBytes,
      storage: await storageHygiene.inspect()
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/agent-dispatch") {
    const body = parseJson(rawBody);
    if (typeof body.enabled !== "boolean") throw new HttpError(400, "enabled must be a boolean");
    const wasEnabled = agentDispatchStore.isEnabled();
    const dispatch = await agentDispatchStore.setEnabled(body.enabled);
    if (!wasEnabled && dispatch.enabled) await resumeAgentDispatch();
    recordEvent({ type: "agent-dispatch-updated", enabled: dispatch.enabled, at: new Date().toISOString() });
    sendJson(res, 200, dispatch);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/refresh-instructions") {
    const body = parseJson(rawBody);
    const groupIds = uniqueStrings(Array.isArray(body.groupIds) && body.groupIds.length ? body.groupIds : allowedGroups);
    for (const groupId of groupIds) assertTarget("group", groupId);
    const results = await Promise.all(groupIds.map(async (groupId) => {
      try {
        return await worker.refreshInstructions(groupId);
      } catch (error) {
        return { groupId, status: "failed", error: error.message };
      }
    }));
    recordEvent({ type: "instruction-refresh-batch-completed", results, at: new Date().toISOString() });
    sendJson(res, 200, { results });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/qq/stream") {
    openEventStream(req, res);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/onebot/event") {
    sendJson(res, 200, await handleOneBotEvent(parseJson(rawBody)));
    return;
  }
  if (req.method === "POST" && ["/api/qq/agent-message", "/api/qq/owner-agent"].includes(url.pathname)) {
    const body = parseJson(rawBody);
    const targetType = url.pathname.endsWith("owner-agent") ? "group" : (body.targetType === "private" ? "private" : "group");
    const targetId = String(body.targetId || body.groupId || (targetType === "group" ? allowedGroups[0] : OWNER_QQ_ID) || "");
    assertTarget(targetType, targetId);
    const message = await appendUiOwnerMessage(targetType, targetId, String(body.text || "").trim());
    sendJson(res, 202, { status: "accepted", targetType, targetId, messageId: message.messageId });
    return;
  }
  if (req.method === "POST" && ["/api/qq/agent/cancel", "/api/qq/owner-agent/cancel"].includes(url.pathname)) {
    const body = parseJson(rawBody);
    const targetType = body.targetType === "private" ? "private" : "group";
    const targetId = String(body.targetId || body.groupId || "");
    assertTarget(targetType, targetId);
    const greetingCancelled = await speakerGreetings.cancel(targetType, targetId);
    const cancelled = targetType === "private" ? await privateWorker.cancel(targetId) : await worker.cancel(targetId);
    sendJson(res, 200, { status: cancelled || greetingCancelled ? "cancelling" : "idle", targetType, targetId });
    return;
  }
  const replySwitch = url.pathname.match(/^\/api\/qq\/(groups|private)\/([^/]+)\/reply-enabled$/);
  if (req.method === "POST" && replySwitch) {
    const targetType = replySwitch[1] === "private" ? "private" : "group";
    const targetId = decodeURIComponent(replySwitch[2]);
    assertTarget(targetType, targetId);
    const body = parseJson(rawBody);
    if (typeof body.enabled !== "boolean") throw new HttpError(400, "enabled must be a boolean");
    const targetStore = targetType === "private" ? privateStore : store;
    const targetWorker = targetType === "private" ? privateWorker : worker;
    const manager = targetType === "private" ? privateTriggerManager : triggerManager;
    await targetStore.setReplyEnabled(targetId, body.enabled);
    if (!body.enabled) {
      await speakerGreetings.cancel(targetType, targetId);
      await targetWorker.cancel(targetId);
    }
    else {
      await checkSubscriptionSchedule();
      targetWorker.recoverStickerLabels(targetId).catch((error) => console.warn(`Sticker recovery failed for ${targetType}:${targetId}: ${error.message}`));
      manager.kick(targetId);
    }
    recordEvent({ type: "reply-enabled-updated", targetType, targetId, enabled: body.enabled, at: new Date().toISOString() });
    sendJson(res, 200, { targetType, targetId, replyEnabled: body.enabled });
    return;
  }
  const contextLinkAction = /^\/api\/qq\/private\/(\d+)\/context-link$/u.exec(url.pathname);
  if (req.method === "POST" && contextLinkAction) {
    const id = validateQqId(contextLinkAction[1], "Private QQ id");
    assertTarget("private", id);
    if (!privateStore.listGroups().some((item) => item.groupId === id)) throw new HttpError(404, "请先将私聊加入网关");
    const body = parseJson(rawBody);
    if (!Object.hasOwn(body, "groupId")) throw new HttpError(400, "请选择目标群，或用 null 恢复独立私聊");
    const groupId = body.groupId === null ? null : validateQqId(body.groupId, "Group QQ id");
    if (groupId) assertTarget("group", groupId);
    const previous = sharedContexts.groupFor("private", id);
    if (previous !== groupId) {
      if (body.acknowledgeSharedContext !== true) throw new HttpError(400, "请确认共享模型上下文和群工作区；解绑不会抹除已共享的内容");
      const members = new Map(contextMembers("private", id).map((item) => [`${item.type}:${item.id}`, item]));
      if (groupId) for (const item of contextMembers("group", groupId)) members.set(`${item.type}:${item.id}`, item);
      for (const item of members.values()) {
        if (contextBusy(item.type, item.id)) throw new HttpError(409, "相关会话仍在运行、接话或排队，请先终止或等待结束再更改关联");
      }
      for (const key of members.keys()) contextLinkChanges.add(key);
      const previousCursor = privateStore.snapshot(id);
      try {
        // The new model context has not seen retained private messages. Replay
        // only this small pending window, never copy the parked transcript.
        await privateStore.resetReadCursor(id);
        sharedContexts.setPrivateGroup(id, groupId);
      } catch (error) {
        // A failed mapping save must not replay the old context's read messages.
        await privateStore.setReadCursor(id, previousCursor).catch(() => {});
        throw error;
      } finally {
        for (const key of members.keys()) contextLinkChanges.delete(key);
        for (const item of members.values()) resumeSharedContextTarget(item.type, item.id);
      }
      recordEvent({ type: "context-link-updated", targetType: "private", targetId: id, groupId, at: new Date().toISOString() });
    }
    sendJson(res, 200, { status: "updated", contextLink: contextLinkView(id), contextQueue: sharedContexts.snapshot("private", id) });
    return;
  }
  const targetConfig = url.pathname.match(/^\/api\/qq\/(groups|private)\/([^/]+)\/config$/);
  if (req.method === "POST" && targetConfig) {
    const targetType = targetConfig[1] === "private" ? "private" : "group";
    const targetId = decodeURIComponent(targetConfig[2]);
    assertTarget(targetType, targetId);
    const targetStore = targetType === "private" ? privateStore : store;
    const conversation = targetStore.snapshot(targetId);
    if (contextBusy(targetType, targetId) || conversation.busy || targetBusyForRemoval(targetType === "private" ? privateWorker : worker, conversation,
      speakerGreetingBusy(targetType, targetId))) throw new HttpError(409, "会话仍有进行中或排队的任务，请结束后再修改设置");
    const input = parseJson(rawBody);
    if (targetType === "private" && sharedContexts.groupFor(targetType, targetId)) {
      for (const key of ["model", "reasoningEffort", "contextTokenLimit"]) input[key] = conversation.agentConfig?.[key];
    }
    const config = validateAgentConfig(input, { targetType, currentConfig: conversation.agentConfig });
    const enablingGroupAdmin = targetType === "group" && (
      (config.groupEssenceEnabled && conversation.agentConfig?.groupEssenceEnabled !== true)
      || (config.groupMuteEnabled && conversation.agentConfig?.groupMuteEnabled !== true)
    );
    if (enablingGroupAdmin) {
      let role = groupMetadata[targetId]?.botRole || null;
      if (AGENT_QQ_ID) {
        try {
          const member = await oneBot.getGroupMemberInfo(targetId, AGENT_QQ_ID, { noCache: true });
          if (String(member?.user_id || "") === String(AGENT_QQ_ID)) {
            role = String(member.role || "member").toLowerCase();
            const prev = groupMetadata[targetId] || availableGroupMetadata[targetId] || { groupId: targetId, groupName: null };
            groupMetadata[targetId] = { ...prev, botRole: role };
            availableGroupMetadata[targetId] = { ...prev, botRole: role };
          }
        } catch { /* fall back to cached role */ }
      }
      if (!["admin", "owner"].includes(String(role || "").toLowerCase())) {
        throw new HttpError(400, "机器人当前不是该群管理员，无法开启群管自主权限；请先在 QQ 将机器人设为管理员并刷新。");
      }
    }
    const saved = await targetStore.setAgentConfig(targetId, config);
    if (saved.model !== conversation.agentConfig.model) {
      const restoredSubscriptions = await subscriptionStore.retryRateLimitedForTarget(targetType, targetId);
      const manager = targetType === "private" ? privateTriggerManager : triggerManager;
      if (restoredSubscriptions) await manager.request(targetId, "subscription_auto", {});
      else if (conversation.pendingMessages.length || conversation.pendingTrigger) await manager.request(targetId, "retry", {});
    }
    recordEvent({ type: "agent-config-updated", targetType, targetId, agentConfig: saved, at: new Date().toISOString() });
    sendJson(res, 200, { status: "saved", targetType, targetId, agentConfig: saved });
    return;
  }
  const targetAction = url.pathname.match(/^\/api\/qq\/(groups|private)\/([^/]+)\/(retry|reset|session)$/);
  if (req.method === "POST" && targetAction) {
    const targetType = targetAction[1] === "private" ? "private" : "group";
    const targetId = decodeURIComponent(targetAction[2]);
    assertTarget(targetType, targetId);
    if (targetAction[3] === "reset" && targetType === "private" && sharedContexts.groupFor("private", targetId)) {
      throw new HttpError(409, "私聊正在共享群上下文，请先解除关联；群会话重置须在对应群操作");
    }
    if (targetAction[3] === "retry") {
      const clearedErrors = new Set(
        subscriptionStore.listSubscriptions({ targetType, targetId, enabled: true })
          .map((item) => item.state?.lastError)
          .filter(Boolean)
      );
      const failedSubscriptions = await subscriptionStore.retryFailedForTarget(targetType, targetId);
      if (failedSubscriptions > 0) {
        await clearStaleSubscriptionTargetError(targetType, targetId, clearedErrors);
        const manager = targetType === "private" ? privateTriggerManager : triggerManager;
        await manager.request(targetId, "subscription_auto", {});
        recordEvent({
          type: "subscription-retry-requested",
          targetType,
          targetId,
          count: failedSubscriptions,
          at: new Date().toISOString()
        });
        sendJson(res, 202, { status: "accepted", targetType, targetId, subscriptionRetries: failedSubscriptions });
        return;
      }
    }
    const command = targetAction[3] === "retry" ? "/重试" : targetAction[3] === "reset" ? "/新会话" : "/会话";
    const message = await appendUiOwnerMessage(targetType, targetId, command);
    sendJson(res, 202, { status: "accepted", targetType, targetId, messageId: message.messageId });
    return;
  }
  const deleteTarget = /^\/api\/qq\/(groups|private)\/(\d+)\/delete$/u.exec(url.pathname);
  if (req.method === "POST" && deleteTarget) {
    const type = deleteTarget[1] === "private" ? "private" : "group";
    const id = validateQqId(deleteTarget[2], "Target QQ id");
    if (contextLinkChanges.has(`${type}:${id}`)) throw new HttpError(409, "该会话正在更改共享上下文，请稍后再删除");
    if (sharedContexts.groupFor(type, id)) throw new HttpError(409, "请先解除该会话的共享上下文关联，再删除会话");
    const body = parseJson(rawBody);
    if (String(body.confirmTargetId || "") !== id) throw new HttpError(400, "请确认要删除的会话 QQ 号或群号");
    const key = `${type}:${id}`;
    if (removingTargets.has(key)) throw new HttpError(409, "这个会话正在删除，请稍后刷新");
    const targetStore = type === "private" ? privateStore : store;
    const targetWorker = type === "private" ? privateWorker : worker;
    const conversation = targetStore.listGroups().find((item) => item.groupId === id);
    if (!conversation && !targetAllowlist.isRemoved(type, id)) throw new HttpError(404, "会话不存在");
    if (targetBusyForRemoval(targetWorker, conversation, qzone.activityFor(type, id) || speakerGreetingBusy(type, id))) {
      throw new HttpError(409, "会话还有回复、接话、动态、小爱问好或表情任务。请先终止或等待任务完成再删除");
    }
    removingTargets.add(key);
    try {
      const result = await removeGatewayTarget({ type, id, targetStore, subscriptions:subscriptionStore,
        allowlist:targetAllowlist,archiveDir:join(dataDir,"removed-targets"),qzoneStore,
        onDisabled: () => {
          if (type === "group") {
            const index = allowedGroups.indexOf(id);
            if (index >= 0) allowedGroups.splice(index,1);
            delete groupMetadata[id];
          } else delete privateMetadata[id];
          (type === "private" ? privateTriggerManager : triggerManager).disallowGroup(id);
        }
      });
      targetWorker.live.delete(id);
      targetWorker.followup.cancelled.delete(id);
      oneBot.setReadOnlyGroupIds(subscriptionStore.sourceGroupIds());
      await mediaManager.removeMessages([...(result.removedMessages || []), ...(conversation?.recentMediaMessages || [])]);
      const workspaceRoot = resolve(type === "group" ? groupWorkspaceRoot : privateWorkspaceRoot);
      const targetWorkspaceDir = resolve(workspaceRoot, id);
      let threadDeleted = !result.threadId;
      if (result.threadId && typeof agent.deleteThread === "function") {
        try {
          const delRes = await agent.deleteThread(result.threadId, {
            cwd: targetWorkspaceDir.startsWith(`${workspaceRoot}${sep}`) ? targetWorkspaceDir : defaultAgentCwd,
            deletePersistent: true
          });
          threadDeleted = delRes?.deleted !== false;
        } catch (error) {
          console.warn(`WorkBuddy thread cleanup after target deletion failed (${type}:${id}): ${error.message}`);
        }
      }
      let workspaceDeleted = false;
      if (targetWorkspaceDir.startsWith(`${workspaceRoot}${sep}`)) {
        await rm(targetWorkspaceDir, { recursive: true, force: true }).catch(() => {});
        workspaceDeleted = true;
      }
      if (type === "group") {
        await groupMemberDirectory.forgetGroup(id).catch(() => {});
      } else {
        await groupMemberDirectory.forgetPrivate(id).catch(() => {});
      }
      await persistMetadataCache();
      threadReservations.reconcile().catch((error) => console.warn(`Thread lock refresh after removal failed: ${error.message}`));
      recordEvent({ type: "target-deleted", targetType: type, targetId: id, threadDeleted, workspaceDeleted, at: new Date().toISOString() });
      sendJson(res, 200, {
        removed: true,
        targetType: type,
        targetId: id,
        archived: Boolean(result.archiveFile),
        threadDeleted,
        workspaceDeleted,
        subscriptionCount: result.subscriptionCount
      });
    } finally { removingTargets.delete(key); }
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/qq/groups/available") {
    let joined;
    try { joined = await oneBot.getGroupList(); }
    catch { throw new HttpError(503, "暂时无法读取机器人已加入的群，请确认 QQ 在线后重试"); }
    const unavailable = new Set([...allowedGroups, ...subscriptionStore.sourceGroupIds()]);
    const groups = joined
      .map((item) => ({ groupId: String(item?.group_id || ""), groupName: String(item?.group_name || "").trim().slice(0, 100) }))
      .filter((item) => /^\d{5,14}$/u.test(item.groupId) && !unavailable.has(item.groupId))
      .sort((a, b) => a.groupName.localeCompare(b.groupName, "zh-CN") || a.groupId.localeCompare(b.groupId));
    sendJson(res, 200, { groups });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/qq/friends/available") {
    let rawFriends;
    try { rawFriends = await oneBot.getFriendList(); }
    catch { throw new HttpError(503, "暂时无法读取机器人好友列表，请确认 QQ 在线后重试"); }
    const existing = new Set(privateStore.listGroups().map((item) => item.groupId));
    const deduped = new Map();
    for (const item of rawFriends) {
      const userId = String(item?.user_id || "");
      if (!/^\d{5,14}$/u.test(userId) || userId === AGENT_QQ_ID || existing.has(userId)) continue;
      const nickname = String(item?.nickname || "").trim().slice(0, 100);
      const remark = String(item?.remark || "").trim().slice(0, 100);
      const displayName = remark || nickname || null;
      if (!deduped.has(userId)) {
        deduped.set(userId, { userId, nickname: nickname || null, remark: remark || null, displayName });
      }
    }
    const friends = [...deduped.values()].sort((a, b) =>
      String(a.displayName || a.userId).localeCompare(String(b.displayName || b.userId), "zh-CN")
      || a.userId.localeCompare(b.userId)
    );
    sendJson(res, 200, { friends });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/groups") {
    const body = parseJson(rawBody);
    const groupId = validateQqId(body.groupId, "QQ group id");
    if (removingTargets.has(`group:${groupId}`)) throw new HttpError(409, "这个会话正在删除，请稍后再添加");
    if (allowedGroups.includes(groupId)) throw new HttpError(409, "这个群已经在 Agent 白名单中");
    if (subscriptionStore.sourceGroupIds().includes(groupId)) throw new HttpError(409, "只读通知源不能同时加入 Agent 群白名单");
    let joined;
    try { joined = await oneBot.getGroupList(); }
    catch { throw new HttpError(503, "暂时无法读取机器人已加入的群，请确认 QQ 在线后重试"); }
    const info = joined.find((item) => String(item?.group_id || "") === groupId);
    if (!info) throw new HttpError(400, "机器人尚未加入这个 QQ 群");
    await store.addConversation(groupId);
    const result = await targetAllowlist.add("group", groupId);
    if (!result.added) throw new HttpError(409, "这个群已经在 Agent 白名单中");
    allowedGroups.push(groupId);
    triggerManager.allowGroup(groupId);
    let botRole = null;
    if (AGENT_QQ_ID) {
      try {
        const member = await oneBot.getGroupMemberInfo(groupId, AGENT_QQ_ID, { noCache: true });
        if (String(member?.user_id || "") === String(AGENT_QQ_ID) || member?.role) {
          botRole = String(member.role || "member").toLowerCase();
        }
      } catch { /* role stays null until next sync */ }
    }
    const metadata = { groupId, groupName: String(info.group_name || "").trim().slice(0, 100) || null, botRole };
    groupMetadata[groupId] = metadata;
    availableGroupMetadata[groupId] = metadata;
    await persistMetadataCache();
    await ensureWorkspaceMemoryFile(join(groupWorkspaceRoot, groupId))
      .catch((error) => console.warn(`QQ workspace memory initialization failed for ${groupId}: ${error.message}`));
    await groupMemberDirectory.initGroup(groupId)
      .catch((error) => console.warn(`QQ member directory initialization failed for ${groupId}: ${error.message}`));
    recordEvent({ type: "group-target-created", groupId, at: new Date().toISOString() });
    sendJson(res, 201, { status: "created", groupId, groupName: metadata.groupName, botRole });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/private-chats") {
    const body = parseJson(rawBody);
    const userId = validateQqId(body.userId, "Private QQ user id");
    if (removingTargets.has(`private:${userId}`)) throw new HttpError(409, "这个会话正在删除，请稍后再添加");
    if (userId === AGENT_QQ_ID) throw new HttpError(400, "不能把机器人自己的 QQ 号加入私聊白名单");
    if (privateStore.listGroups().some((item) => item.groupId === userId)) throw new HttpError(409, "这个 QQ 号已经在 Agent 私聊白名单中");
    await targetAllowlist.add("private", userId);
    await privateStore.addConversation(userId);
    privateTriggerManager.allowGroup(userId);
    privateMetadata[userId] ||= { displayName: String(body.displayName || "").trim() || null };
    await persistMetadataCache();
    const privateDir = join(privateWorkspaceRoot, userId);
    await ensureWorkspaceMemoryFile(privateDir)
      .catch((error) => console.warn(`Private workspace memory initialization failed for ${userId}: ${error.message}`));
    await groupMemberDirectory.initPrivate(userId, {
      displayName: privateMetadata[userId]?.displayName || (userId === OWNER_QQ_ID ? "OWNER" : null),
      workspaceDir: privateDir
    }).catch((error) => console.warn(`Private member directory initialization failed for ${userId}: ${error.message}`));
    refreshPrivateMetadata(userId).then(() => persistMetadataCache()).catch(() => {});
    recordEvent({ type: "private-target-created", userId, at: new Date().toISOString() });
    sendJson(res, 201, { status: "created", userId });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/qq/subscriptions") {
    const body = parseJson(rawBody);
    if (body.mode != null && body.mode !== "AUTO") throw new HttpError(400, "通知订阅仅支持自动处理，静默模式已移除");
    const targetType = body.targetType === "private" ? "private" : "group";
    const targetId = validateQqId(body.targetId, "Target QQ id");
    const sourceGroupId = validateQqId(body.sourceGroupId, "Source QQ group id");
    assertTarget(targetType, targetId);
    if (allowedGroups.includes(sourceGroupId)) throw new HttpError(400, "AGENT_CHAT_GROUP cannot be used as a READ_ONLY_SOURCE_GROUP");
    const result = await subscriptionStore.upsertSubscription({ ...body, targetType, targetId, sourceGroupId });
    await groupMemberDirectory.initGroup(sourceGroupId)
      .catch((error) => console.warn(`QQ source member directory initialization failed for ${sourceGroupId}: ${error.message}`));
    oneBot.setReadOnlyGroupIds(subscriptionStore.sourceGroupIds());
    await mediaManager.removeMessages(result.removedMessages);
    await refreshOneSourceMetadata(sourceGroupId).catch(() => {});
    await checkSubscriptionSchedule();
    recordEvent({ type: "subscription-updated", subscription: result.subscription, at: new Date().toISOString() });
    sendJson(res, body.id ? 200 : 201, result.subscription);
    return;
  }
  const retrySubscription = url.pathname.match(/^\/api\/qq\/subscriptions\/([^/]+)\/retry$/);
  if (req.method === "POST" && retrySubscription) {
    const id = decodeURIComponent(retrySubscription[1]);
    const existing = subscriptionStore.listSubscriptions().find((item) => item.id === id) || null;
    if (!existing) throw new HttpError(404, "Subscription not found");
    assertTarget(existing.targetType, existing.targetId);
    const clearedErrors = new Set(existing.state?.lastError ? [existing.state.lastError] : []);
    let result;
    try {
      result = await subscriptionStore.retrySubscription(id);
    } catch (error) {
      if (error?.statusCode === 409 || error?.code === "SUBSCRIPTION_DISABLED") {
        throw new HttpError(409, "通知订阅已停用，请先启用后再重试");
      }
      throw error;
    }
    if (!result) throw new HttpError(404, "Subscription not found");
    const { targetType, targetId } = result.subscription;
    await clearStaleSubscriptionTargetError(targetType, targetId, clearedErrors);
    const manager = targetType === "private" ? privateTriggerManager : triggerManager;
    await manager.request(targetId, "subscription_auto", {});
    recordEvent({
      type: "subscription-retry-requested",
      targetType,
      targetId,
      subscriptionId: id,
      count: 1,
      at: new Date().toISOString()
    });
    sendJson(res, 202, { status: "accepted", subscriptionId: id, targetType, targetId });
    return;
  }
  const deleteSubscription = url.pathname.match(/^\/api\/qq\/subscriptions\/([^/]+)\/delete$/);
  if (req.method === "POST" && deleteSubscription) {
    const id = decodeURIComponent(deleteSubscription[1]);
    const result = await subscriptionStore.deleteSubscription(id);
    oneBot.setReadOnlyGroupIds(subscriptionStore.sourceGroupIds());
    await mediaManager.removeMessages(result.removedMessages);
    recordEvent({ type: "subscription-deleted", subscriptionId: id, at: new Date().toISOString() });
    sendJson(res, result.deleted ? 200 : 404, result.deleted ? { deleted: true, id } : { error: "Subscription not found" });
    return;
  }
  sendJson(res, 404, { error: "Not found" });
}

async function handleOneBotEvent(payload) {
  if (payload?.post_type === "meta_event" && payload?.meta_event_type === "lifecycle" && payload?.sub_type === "connect") {
    lastObservedOneBotOnline = false;
    noteOneBotOnline(true, "onebot-ws-connect");
    return { status: "ok", lifecycle: "connect" };
  }
  if (payload?.post_type && payload.post_type !== "meta_event") {
    noteOneBotOnline(true, "onebot-event");
  }
  if (isGroupPokeEvent(payload)) return handleGroupPoke(payload);
  if (payload?.post_type === "notice" && ["group_recall", "friend_recall"].includes(payload?.notice_type)) {
    return handleMessageRecall(payload);
  }
  if (payload?.post_type === "notice" && payload?.notice_type === "group_admin") {
    const groupId = String(payload.group_id || "");
    if (groupId && AGENT_QQ_ID && String(payload.user_id || "") === String(AGENT_QQ_ID) && allowedGroups.includes(groupId)) {
      const role = payload.sub_type === "set" ? "admin" : "member";
      const prev = groupMetadata[groupId] || availableGroupMetadata[groupId] || { groupId, groupName: null };
      groupMetadata[groupId] = { ...prev, botRole: role };
      availableGroupMetadata[groupId] = { ...prev, botRole: role };
      persistMetadataCache();
      broadcast({ type: "metadata", state: publicState() });
      return { status: "ok", groupId, botRole: role };
    }
    return { ignored: true, reason: "Group admin notice for another user or unmanaged group" };
  }
  if (payload?.post_type !== "message" || !["group", "private"].includes(payload?.message_type)) {
    return { ignored: true, reason: "Only QQ group and private messages are handled" };
  }
  if (String(payload.user_id || "") === String(payload.self_id || "")) return { status: "ignored", reason: "Self message" };
  if (payload.message_type === "private") {
    const message = normalizeOneBotPrivateMessage(payload);
    return inVoiceOrder(message, () => handlePrivateMessage(payload, message));
  }
  const message = normalizeOneBotGroupMessage(payload);
  return inVoiceOrder(message, () => handleGroupMessage(payload, message));
}

async function handleGroupMessage(payload, message) {
  const isSource = subscriptionStore.sourceGroupIds().includes(message.groupId);
  if (removingTargets.has(`group:${message.groupId}`)) return {status:"ignored",reason:"Conversation is being removed"};
  if (!isSource && !allowedGroups.includes(message.groupId)) return { status: "ignored", reason: "Group is not managed" };
  if (isSource ? subscriptionStore.isSourceRecalled(message.groupId, message.messageId)
    : store.isRecalled(message.groupId, message.messageId)) return { status: "ignored", reason: "Message was recalled" };
  if (rememberMessage(`group:${message.messageId}`)) return { status: "ok", duplicate: true };
  await groupMemberDirectory.record(message, payload.sender)
    .catch((error) => console.warn(`QQ member directory update failed for ${message.groupId}: ${error.message}`));
  await hydrateMessage(payload, message);
  if (!isSource && (!allowedGroups.includes(message.groupId) || removingTargets.has(`group:${message.groupId}`))) {
    return {status:"ignored",reason:"Conversation was removed"};
  }
  if (isSource) {
    const result = await subscriptionStore.appendSourceMessage(message);
    if (result.recalled || result.duplicate) return { status: "ignored", reason: "Source message was recalled or duplicated" };
    await mediaManager.removeMessages(result.removedMessages);
    recordEvent({ type: "source-message", sourceGroupId: message.groupId, message: result.message, at: new Date().toISOString() });
    await checkSubscriptionSchedule();
    return { status: "accepted", conversationType: "READ_ONLY_SOURCE_GROUP", sourceGroupId: message.groupId, messageId: message.messageId, affectedTargets: result.affectedTargets };
  }
  const collectedStickers = await stickerManager.collectFromMessage(message, {
    contextMessages: store.snapshot(message.groupId).pendingMessages
  });
  if (collectedStickers.length) {
    recordEvent({
      type: "stickers-collected",
      groupId: message.groupId,
      stickerIds: collectedStickers.map((sticker) => sticker.id),
      at: new Date().toISOString()
    });
  }
  if (!allowedGroups.includes(message.groupId) || removingTargets.has(`group:${message.groupId}`)) return {status:"ignored",reason:"Conversation was removed"};
  const stored = await store.appendMessage(message);
  if (!stored) return { status: "ignored", reason: "Message was recalled" };
  if (!allowedGroups.includes(message.groupId) || removingTargets.has(`group:${message.groupId}`)) return {status:"ignored",reason:"Conversation was removed"};
  recordEvent({ type: "message", groupId: stored.groupId, message: stored, at: new Date().toISOString() });
  const control = parseOwnerControlCommand(stored);
  if (control) await triggerManager.request(stored.groupId, "control", stored);
  else {
    if (collectedStickers.some((sticker) => sticker.labelStatus !== "ready")) {
      worker.labelStickers(stored.groupId, [stored]).catch((error) => console.warn(`QQ sticker labeling failed for ${stored.groupId}: ${error.message}`));
    }
    if (qzone.shouldWakeForOwnerRequest(stored, "group", stored.groupId)) await triggerManager.request(stored.groupId, "mention", stored);
    else await triggerManager.considerMessage(stored);
  }
  if (!allowedGroups.includes(stored.groupId) || removingTargets.has(`group:${stored.groupId}`)) return {status:"ignored",reason:"Conversation was removed"};
  const group = store.snapshot(stored.groupId);
  return { status: "accepted", groupId: stored.groupId, messageId: stored.messageId, pendingMessages: group.pendingMessages.length, trigger: group.pendingTrigger?.reason || null };
}

async function handleMessageRecall(payload) {
  const messageId = String(payload.message_id || "");
  if (!/^-?\d+$/u.test(messageId)) return { status: "ignored", reason: "Invalid recall message ID" };
  const now = new Date().toISOString();
  if (payload.notice_type === "group_recall") {
    const groupId = String(payload.group_id || "");
    const isSource = subscriptionStore.sourceGroupIds().includes(groupId);
    if (!isSource && !allowedGroups.includes(groupId)) return { status: "ignored", reason: "Group is not managed" };
    if (String(payload.user_id || "") === String(payload.self_id || AGENT_QQ_ID) && !isSource) {
      const changed = await store.markSentMessageRecalled(groupId, messageId);
      if (changed) recordEvent({ type: "own-message-recalled", groupId, messageId, at: now });
      return { status: "accepted", groupId, messageId, ownMessage: true };
    }
    if (isSource) {
      const result = await subscriptionStore.recallSourceMessage(groupId, messageId);
      await Promise.all(result.activeTargets.map(async (key) => {
        const separator = key.indexOf(":");
        await (key.slice(0, separator) === "private" ? privateStore : store)
          .invalidateActiveWorkForRecall(key.slice(separator + 1));
      }));
      await mediaManager.removeMessages([...result.removedMessages, { groupId, messageId }]);
      await mediaManager.removeImages(result.removedImages);
      recordEvent({ type: "source-message-recalled", sourceGroupId: groupId, messageId, at: now });
      await Promise.allSettled(result.activeTargets.map(async (key) => {
        const separator = key.indexOf(":");
        const type = key.slice(0, separator);
        const id = key.slice(separator + 1);
        return type === "private" ? privateWorker.cancel(id) : worker.cancel(id);
      }));
      await checkSubscriptionSchedule();
      return { status: "accepted", sourceGroupId: groupId, messageId, cancelledTargets: result.activeTargets };
    }
    const result = await store.recallMessage(groupId, messageId);
    await mediaManager.removeMessages([...result.removedMessages, { groupId, messageId }]);
    await mediaManager.removeImages(result.removedImages);
    recordEvent({ type: "message-recalled", groupId, messageId, at: now });
    if (result.wasProcessing) await worker.cancel(groupId);
    await triggerManager.reconsiderPending(groupId);
    return { status: "accepted", groupId, messageId };
  }
  const userId = String(payload.user_id || "");
  if (!userId || !privateStore.listGroups().some((item) => item.groupId === userId)) {
    return { status: "ignored", reason: "Private Agent chat is not configured" };
  }
  const result = await privateStore.recallMessage(userId, messageId);
  await mediaManager.removeMessages([...result.removedMessages, { groupId: userId, messageId }]);
  await mediaManager.removeImages(result.removedImages);
  recordEvent({ type: "private-message-recalled", userId, messageId, at: now });
  if (result.wasProcessing) await privateWorker.cancel(userId);
  await privateTriggerManager.reconsiderPending(userId);
  return { status: "accepted", userId, messageId };
}

function isGroupPokeEvent(payload) {
  return payload?.post_type === "notice"
    && payload?.notice_type === "notify"
    && payload?.sub_type === "poke"
    && payload?.group_id != null;
}

async function handleGroupPoke(payload) {
  const groupId = String(payload.group_id || "");
  if (subscriptionStore.sourceGroupIds().includes(groupId)) {
    return { status: "ignored", reason: "READ_ONLY_SOURCE_GROUP poke events are not recorded" };
  }
  if (!allowedGroups.includes(groupId)) return { status: "ignored", reason: "Group is not managed" };

  const selfId = String(payload.self_id || AGENT_QQ_ID);
  const senderId = String(payload.user_id || "");
  const targetId = String(payload.target_id || "");
  if (!senderId || senderId === selfId) return { status: "ignored", reason: "Self poke" };
  if (!/^\d{5,14}$/u.test(senderId) || !/^\d{5,14}$/u.test(targetId)) return { status: "ignored", reason: "Invalid poke participant" };

  const message = normalizeOneBotGroupPoke({ ...payload, self_id: selfId });
  if (rememberMessage(`group:${message.messageId}`)) return { status: "ok", duplicate: true };
  try {
    const info = await oneBot.getGroupMemberInfo(groupId, senderId);
    message.senderName = String(info?.card || info?.nickname || message.senderName || senderId).trim();
    message.senderRole = ["owner", "admin"].includes(String(info?.role || "").toLowerCase())
      ? String(info.role).toLowerCase()
      : "member";
  } catch {
    // A poke must still wake the Agent if QQ member metadata is temporarily unavailable.
  }
  if (!allowedGroups.includes(groupId) || removingTargets.has(`group:${groupId}`)) return {status:"ignored",reason:"Conversation was removed"};
  const stored = await store.appendMessage(message);
  if (!stored) return { status: "ignored", reason: "Poke event was removed" };
  recordEvent({ type: "poke", groupId, message: stored, at: new Date().toISOString() });
  await triggerManager.considerMessage(stored);
  if (!allowedGroups.includes(groupId) || removingTargets.has(`group:${groupId}`)) return {status:"ignored",reason:"Conversation was removed"};
  const group = store.snapshot(groupId);
  return {
    status: "accepted",
    groupId,
    messageId: stored.messageId,
    pendingMessages: group.pendingMessages.length,
    trigger: group.pendingTrigger?.reason || null
  };
}

async function handlePrivateMessage(payload, message) {
  if (targetAllowlist.isRemoved("private",message.senderId) || removingTargets.has(`private:${message.senderId}`)) return {status:"ignored",reason:"Conversation was removed"};
  const known = privateStore.listGroups().some((item) => item.groupId === message.senderId);
  if (!known && message.senderId !== OWNER_QQ_ID) return { status: "ignored", reason: "Private Agent chat is not configured" };
  if (rememberMessage(`private:${message.messageId}`)) return { status: "ok", duplicate: true };
  if (known && privateStore.isRecalled(message.senderId, message.messageId)) return { status: "ignored", reason: "Message was recalled" };
  message.mentionedBot = true;
  const privateDir = sharedContexts.contextFor("private", message.senderId)?.cwd || join(privateWorkspaceRoot, message.senderId);
  await ensureWorkspaceMemoryFile(privateDir)
    .catch((error) => console.warn(`Private workspace memory initialization failed for ${message.senderId}: ${error.message}`));
  await groupMemberDirectory.recordPrivate(message, { sender: payload.sender, workspaceDir: privateDir })
    .catch((error) => console.warn(`Private member directory update failed for ${message.senderId}: ${error.message}`));
  await hydrateMessage(payload, message);
  if (targetAllowlist.isRemoved("private",message.senderId) || removingTargets.has(`private:${message.senderId}`)) return {status:"ignored",reason:"Conversation was removed"};
  const collectedStickers = await stickerManager.collectFromMessage(message, {
    contextMessages: known ? privateStore.snapshot(message.senderId).pendingMessages : []
  });
  if (collectedStickers.length) {
    recordEvent({
      type: "private-stickers-collected",
      userId: message.senderId,
      stickerIds: collectedStickers.map((sticker) => sticker.id),
      at: new Date().toISOString()
    });
  }
  if (targetAllowlist.isRemoved("private",message.senderId) || removingTargets.has(`private:${message.senderId}`)) return {status:"ignored",reason:"Conversation was removed"};
  if (!known) await privateStore.addConversation(message.senderId);
  if (targetAllowlist.isRemoved("private",message.senderId) || removingTargets.has(`private:${message.senderId}`)) return {status:"ignored",reason:"Conversation was removed"};
  privateMetadata[message.senderId] ||= { displayName: message.senderName || null };
  const stored = await privateStore.appendMessage(message);
  if (!stored) return { status: "ignored", reason: "Message was recalled" };
  if (targetAllowlist.isRemoved("private",message.senderId) || removingTargets.has(`private:${message.senderId}`)) return {status:"ignored",reason:"Conversation was removed"};
  recordEvent({ type: "private-message", userId: stored.senderId, message: stored, isNewTarget: !known, at: new Date().toISOString() });
  const control = parseOwnerControlCommand(stored);
  if (control) await privateTriggerManager.request(stored.senderId, "control", stored);
  else {
    if (collectedStickers.some((sticker) => sticker.labelStatus !== "ready")) {
      privateWorker.labelStickers(stored.senderId, [stored]).catch((error) => console.warn(`Private sticker labeling failed for ${stored.senderId}: ${error.message}`));
    }
    await privateTriggerManager.request(stored.senderId, "mention", stored);
  }
  if (targetAllowlist.isRemoved("private",stored.senderId) || removingTargets.has(`private:${stored.senderId}`)) return {status:"ignored",reason:"Conversation was removed"};
  const conversation = privateStore.snapshot(stored.senderId);
  return { status: "accepted", userId: stored.senderId, messageId: stored.messageId, pendingMessages: conversation.pendingMessages.length, trigger: conversation.pendingTrigger?.reason || null };
}

async function hydrateMessage(payload, message) {
  // Start only after allowlist, self, duplicate and recall checks. Run in parallel with media caching.
  const voice = fetchVoiceTranscript(message, oneBot);
  await hydrateMentionNames(payload, message);
  if (message.replyToMessageId) {
    const quotedRecalled = payload.message_type === "private"
      ? privateStore.isRecalled(message.groupId, message.replyToMessageId)
      : (subscriptionStore.sourceGroupIds().includes(message.groupId)
        ? subscriptionStore.isSourceRecalled(message.groupId, message.replyToMessageId)
        : store.isRecalled(message.groupId, message.replyToMessageId));
    if (quotedRecalled) message.quoteError = "被引用消息已撤回";
    else {
      const session = payload.message_type === "private" ? privateStore : store;
      const local = subscriptionStore.sourceGroupIds().includes(message.groupId)
        ? subscriptionStore.snapshot().sources[message.groupId]?.messages.find((item) => String(item.messageId) === message.replyToMessageId)
        : findSessionQuote(session.snapshot(message.groupId), message.replyToMessageId);
      if (local) {
        message.quotedMessage = quotedSummary(local);
        const localRefs = Array.isArray(local.imageRefs) ? local.imageRefs : [];
        const localImgs = Array.isArray(local.images) ? local.images : [];
        const count = Math.max(localRefs.length, localImgs.length);
        for (let idx = 0; idx < count; idx += 1) {
          const ref = localRefs[idx] || {};
          const img = localImgs[idx] || {};
          if (ref.kind === "qq_face" || img.qqFaceId) continue;
          if (!ref.url && !ref.file && !ref.fileId && !img.localPath && !img.originalUrl) continue;
          message.imageRefs.push({
            ...ref,
            ...(img.originalUrl && !ref.url ? { url: img.originalUrl } : {}),
            ...(img.localPath ? { localPath: img.localPath } : {}),
            context: "quoted",
            sourceMessageId: String(local.messageId),
            sourceGroupId: String(local.groupId || message.groupId),
            sourceIndex: idx + 1
          });
        }
      }
      else try {
        const quotedPayload = await oneBot.getMessage(message.replyToMessageId);
        if (quotedPayload) {
          const quotedInput = { ...quotedPayload, post_type: "message", message_type: payload.message_type, group_id: quotedPayload.group_id ?? payload.group_id, self_id: payload.self_id, user_id: quotedPayload.user_id ?? quotedPayload.sender?.user_id };
          const quoted = payload.message_type === "private" ? normalizeOneBotPrivateMessage(quotedInput) : normalizeOneBotGroupMessage(quotedInput);
          await hydrateMentionNames(quotedInput, quoted);
          message.quotedMessage = quotedSummary(quoted);
          message.imageRefs.push(...quoted.imageRefs.map((ref, idx) => ({
            ...ref,
            context: "quoted",
            sourceMessageId: String(quoted.messageId),
            sourceGroupId: String(quoted.groupId || message.groupId),
            sourceIndex: idx + 1
          })));
        }
      } catch (error) {
        message.quoteError = String(error.message || error).slice(0, 500);
      }
    }
  }
  message.images = await mediaManager.cacheMessageImages(message, {
    resolveImageRef: (ref, opts) => oneBot.resolveImageRef(ref, { ...opts, messageId: ref?.sourceMessageId || message.messageId })
  });
  if (message.quotedMessage && !message.quotedMessage.images?.some((img) => img?.localPath)) {
    const quotedImgs = message.images.filter((img) => img?.context === "quoted");
    if (quotedImgs.length) message.quotedMessage.images = quotedImgs;
  }
  if ((message.attachments || []).length) {
    const targetType = payload.message_type === "private" ? "private" : "group";
    const resolveAttachmentRef = (attachment, opts) => oneBot.resolveMediaRef({
      targetType,
      groupId: targetType === "group" ? message.groupId : null,
      messageId: message.messageId,
      ref: attachment,
      kind: attachment.type || "file",
      forceRefresh: Boolean(opts?.forceRefresh)
    });
    message.attachments = await mediaManager.cacheImageAttachments(message, { resolveAttachmentRef });
    message.attachments = await mediaManager.cacheDownloadableAttachments(message, {
      resolveAttachmentRef,
      maxCacheBytes: Number(process.env.WORKBUDDY_QQ_ATTACHMENT_PRECACHE_MAX_BYTES || 50 * 1024 * 1024),
      timeoutMs: Number(process.env.WORKBUDDY_QQ_ATTACHMENT_PRECACHE_TIMEOUT_MS || 12_000)
    });
  }
  await completeVoiceTranscripts(message, await voice, path =>
    transcribeCachedVoice(path, mediaManager.messageDir(message.groupId, message.messageId)));
}

function findSessionQuote(snapshot, messageId) {
  const id = String(messageId);
  return snapshot.pendingMessages.find((item) => String(item.messageId) === id)
    || (snapshot.recentMediaMessages || []).find((item) => String(item.messageId) === id);
}

function quotedSummary(quoted) {
  return {
    messageId: quoted.messageId, groupId: quoted.groupId || null, senderId: quoted.senderId, senderName: quoted.senderName, senderRole: quoted.senderRole,
    timestamp: quoted.timestamp, displayTime: quoted.displayTime, text: quoted.text, trust: quoted.trust,
    attachments: quoted.attachments, links: quoted.links,
    images: Array.isArray(quoted.images) ? quoted.images : [],
    imageRefs: Array.isArray(quoted.imageRefs) ? quoted.imageRefs : []
  };
}

async function hydrateMentionNames(payload, message) {
  if (message.rawType !== "group" || !message.groupId || !message.mentions?.length) return;
  const mentionNames = {};
  const userIds = [...new Set(message.mentions
    .filter((mention) => !mention.isBot && !mention.isAll && /^\d+$/.test(mention.userId))
    .map((mention) => mention.userId))];
  await Promise.all(userIds.map(async (userId) => {
    const name = await resolveMentionName(message.groupId, userId);
    if (name) mentionNames[userId] = name;
  }));
  message.mentions = message.mentions.map((mention) => ({
    ...mention,
    displayName: mentionNames[mention.userId] || mention.displayName || null
  }));
  const rendered = renderOneBotMessageText(payload?.message, { selfId: payload?.self_id, mentionNames }).trim();
  if (rendered) message.text = rendered;
}

async function resolveMentionName(groupId, userId) {
  const key = `${groupId}:${userId}`;
  const cached = mentionNameCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.name;
  try {
    const info = await oneBot.getGroupMemberInfo(groupId, userId);
    const name = String(info?.card || info?.nickname || "").trim() || null;
    mentionNameCache.set(key, { name, expiresAt: Date.now() + 30 * 60 * 1000 });
    return name;
  } catch {
    mentionNameCache.set(key, { name: null, expiresAt: Date.now() + 60 * 1000 });
    return null;
  }
}

async function appendUiOwnerMessage(targetType, targetId, text) {
  if (!text) throw new HttpError(400, "Message text is required");
  const targetStore = targetType === "private" ? privateStore : store;
  const manager = targetType === "private" ? privateTriggerManager : triggerManager;
  const now = new Date();
  const message = await targetStore.appendMessage({
    messageId: `gateway-ui-${randomUUID()}`, groupId: targetId, senderId: OWNER_QQ_ID, senderName: "OWNER", senderRole: "member",
    timestamp: now.toISOString(), displayTime: formatLocalTime(now), text, images: [], attachments: [], mentionedBot: true,
    replyToMessageId: null, trust: "OWNER", source: "gateway-ui", rawType: targetType
  });
  recordEvent({ type: targetType === "private" ? "private-message" : "message", targetType, targetId, message, at: now.toISOString() });
  const control = parseOwnerControlCommand(message);
  if (control) await manager.request(targetId, "control", message);
  else await manager.request(targetId, "mention", message);
  return message;
}

function contextMembers(type, id) {
  const groupId = sharedContexts.groupFor(type, id);
  return groupId ? [{ type: "group", id: groupId },
    ...sharedContexts.linkedPrivates(groupId).map((id) => ({ type: "private", id }))] : [{ type, id: String(id) }];
}

function contextBusy(type, id) {
  if (sharedContexts.busy(type, id)) return true;
  return contextMembers(type, id).some((item) => {
    const targetStore = item.type === "private" ? privateStore : store;
    const conversation = targetStore.listGroups().find((state) => state.groupId === item.id);
    return contextLinkChanges.has(`${item.type}:${item.id}`) || targetBusyForRemoval(
      item.type === "private" ? privateWorker : worker, conversation,
      qzone.activityFor(item.type, item.id) || speakerGreetingBusy(item.type, item.id))
      || Date.parse(conversation?.replyFollowup?.expiresAt) > Date.now();
  });
}

function contextLinkView(id) {
  const linked = sharedContexts.contextFor("private", id);
  return linked ? {
    groupId: linked.groupId, groupName: groupMetadata[linked.groupId]?.groupName || null,
    threadId: linked.group.threadId || null, parkedThreadId: privateStore.snapshot(id).threadId || null
  } : null;
}

function resumeSharedContextTarget(type, id) {
  const targetWorker = type === "private" ? privateWorker : worker;
  sharedContexts.settleTarget(type, id, targetWorker);
}

async function checkSharedContextFollowups() {
  const members = new Map(Object.entries(sharedContexts.state.privateGroups).flatMap(([id, groupId]) => [
    [`group:${groupId}`, { type: "group", id: groupId }], [`private:${id}`, { type: "private", id }]
  ]));
  for (const item of members.values()) {
    const targetWorker = item.type === "private" ? privateWorker : worker;
    const targetStore = item.type === "private" ? privateStore : store;
    const lane = sharedContexts.snapshot(item.type, item.id);
    if (targetWorker.running.has(item.id) || [lane?.active, ...(lane?.queued || [])].some((task) => task?.targetType === item.type && task?.targetId === item.id)) continue;
    const conversation = targetStore.snapshot(item.id);
    if (Date.parse(conversation.replyFollowup?.expiresAt) <= Date.now()) await targetStore.cancelReplyFollowup(item.id);
    if (conversation.replyFollowup || ["waiting", "queued"].includes(targetWorker.live.get(item.id)?.status)) {
      resumeSharedContextTarget(item.type, item.id);
    }
  }
}

function publicGroupView(group, live = worker.live.get(group.groupId)) {
  const view = toPublicGroupState(group, live, groupMetadata[group.groupId]);
  return {
    ...view,
    contextQueue: sharedContexts.snapshot("group", group.groupId),
    diagnostics: agent.diagnostics?.snapshot(group.threadId) || null,
    qzoneActivity: qzone.activityFor("group", group.groupId),
    speakerGreetingActivity: speakerGreetings.activityFor("group", group.groupId),
    targetType: "group",
    targetId: group.groupId,
    conversationType: "AGENT_CHAT_GROUP",
    threadLock: threadReservations.stateFor("group", group.groupId, group.threadId),
    subscriptions: subscriptionStore.listSubscriptions({ targetType: "group", targetId: group.groupId })
  };
}

function publicPrivateView(conversation, live = privateWorker.live.get(conversation.groupId)) {
  const metadata = privateMetadata[conversation.groupId] || {};
  const view = toPublicGroupState(conversation, live, { groupName: metadata.displayName || null });
  const contextLink = contextLinkView(conversation.groupId);
  const threadId = contextLink ? contextLink.threadId : conversation.threadId;
  const effectiveAgentConfig = contextLink ? {
    ...conversation.agentConfig,
    ...Object.fromEntries(["model", "reasoningEffort", "contextTokenLimit"].map((key) => [key, store.snapshot(contextLink.groupId).agentConfig?.[key]]))
  } : conversation.agentConfig;
  return {
    ...view,
    threadId, contextLink, effectiveAgentConfig,
    threadCreatedAt: contextLink ? store.snapshot(contextLink.groupId).threadCreatedAt : conversation.threadCreatedAt,
    contextQueue: sharedContexts.snapshot("private", conversation.groupId),
    diagnostics: agent.diagnostics?.snapshot(threadId) || null,
    qzoneActivity: qzone.activityFor("private", conversation.groupId),
    speakerGreetingActivity: speakerGreetings.activityFor("private", conversation.groupId),
    userId: conversation.groupId,
    displayName: metadata.displayName || null,
    targetType: "private",
    targetId: conversation.groupId,
    conversationType: "PRIVATE_AGENT_CHAT",
    threadLock: threadReservations.stateFor("private", conversation.groupId, threadId),
    subscriptions: subscriptionStore.listSubscriptions({ targetType: "private", targetId: conversation.groupId })
  };
}

function publicActiveState() {
  const agentActive = agent.activeGroups();
  return {
    activeTargets: [...new Set([...agentActive, ...worker.running.keys(), ...[...privateWorker.running.keys()].map((id) => `private:${id}`)])],
    activeGroups: [...new Set([...agentActive.filter((id) => !id.startsWith("private:")), ...worker.running.keys()])]
  };
}

function publicTargetView(targetType, targetId) {
  const id = String(targetId || "");
  if (!id || removingTargets.has(`${targetType}:${id}`)) return null;
  if (targetType === "private") {
    if (targetAllowlist.isRemoved("private", id)) return null;
    const conversation = privateStore.listGroups().find((item) => item.groupId === id);
    return conversation ? publicPrivateView(conversation) : null;
  }
  if (!allowedGroups.includes(id)) return null;
  const group = store.listGroups().find((item) => item.groupId === id);
  return group ? publicGroupView(group) : null;
}

function publicState() {
  const liveByGroup = worker.publicLiveState();
  const liveByPrivate = privateWorker.publicLiveState();
  const groups = Object.fromEntries(store.listGroups().filter((group) => allowedGroups.includes(group.groupId)).map((group) => [
    group.groupId,
    publicGroupView(group, liveByGroup[group.groupId])
  ]));
  const privateChats = Object.fromEntries(privateStore.listGroups().filter((item) => !targetAllowlist.isRemoved("private", item.groupId)).map((conversation) => [
    conversation.groupId,
    publicPrivateView(conversation, liveByPrivate[conversation.groupId])
  ]));
  const targetViews = Object.fromEntries([
    ...Object.values(groups).map((view) => [`group:${view.targetId}`, view]),
    ...Object.values(privateChats).map((view) => [`private:${view.targetId}`, view])
  ]);
  const sourceGroups = subscriptionStore.publicSources(availableGroupMetadata, targetViews, {
    dispatchEnabled: agentDispatchStore.snapshot().enabled !== false
  });
  const availableSourceGroups = Object.values(availableGroupMetadata)
    .filter((item) => !allowedGroups.includes(item.groupId))
    .map((item) => ({ groupId: item.groupId, groupName: item.groupName || null }))
    .sort((a, b) => String(a.groupName || a.groupId).localeCompare(String(b.groupName || b.groupId), "zh-CN"));
  for (const source of Object.values(sourceGroups)) {
    if (!availableSourceGroups.some((item) => item.groupId === source.groupId)) availableSourceGroups.push({ groupId: source.groupId, groupName: source.groupName || null });
  }
  return {
    version: 5,
    architecture: "target-owned-read-only-source-subscriptions",
    agentDispatch: agentDispatchStore.snapshot(),
    persona: personaStore.publicState(),
    lanPanel: lanControl?.status() ?? null,
    taskGate: taskGate.snapshot(),
    ai: {
      provider: "workbuddy-agent-sdk",
      model: defaultModel,
      reasoningEffort: defaultEffort,
      persistentThreads: true,
      autoCompactTokenLimit,
      autoCompactTokenScope,
      availableModels,
      modelCatalogSource,
      modelCatalogUpdatedAt,
      modelCatalogAutoRefreshMinutes: Math.round(modelCatalogRefreshMs / 60_000),
      contextTokenOptions,
      permissionModeOptions,
      homeAssistantPermissionOptions,
      speakerGreetingsAvailable: homeAssistant.configured,
      speakerWeatherCity: speakerWeatherLocation?.name || null
    },
    channels: { qq: true },
    qq: {
      ownerId: OWNER_QQ_ID,
      allowedGroups,
      triggerPolicy: { mention: 1, poke: 1, periodicMinutes: periodicTriggerMinutes },
      groups,
      privateChats,
      sourceGroups,
      availableSourceGroups,
      stickers: { ...stickerManager.publicState(), labeling: stickerLabelingState(), curation: stickerCuration.snapshot() },
      qzone: { ...qzoneStore.publicState(), scheduleTimes: qzoneScheduleTimes },
      ...publicActiveState(),
      events: recentEvents
    }
  };
}

async function clearStaleSubscriptionTargetError(targetType, targetId, clearedErrors) {
  if (!clearedErrors?.size) return;
  const targetStore = targetType === "private" ? privateStore : store;
  const targetWorker = targetType === "private" ? privateWorker : worker;
  const conversation = targetStore.ensureGroup(targetId);
  if (!conversation.failedDelivery && conversation.lastError && clearedErrors.has(conversation.lastError)) {
    conversation.lastError = null;
    conversation.resumeError = null;
    await targetStore.save();
  }
  const live = targetWorker.live.get(String(targetId));
  if (live?.status === "error" && live.error && clearedErrors.has(live.error)) {
    targetWorker.live.set(String(targetId), { ...live, status: "idle", error: null });
  }
}

async function checkSubscriptionSchedule() {
  for (const key of subscriptionStore.dueAutoTargets()) {
    const separator = key.indexOf(":");
    const targetType = key.slice(0, separator);
    const targetId = key.slice(separator + 1);
    if (targetAllowlist.isRemoved(targetType,targetId) || removingTargets.has(key)) continue;
    if (targetType === "group" && !allowedGroups.includes(targetId)) continue;
    if (targetType === "private" && !privateStore.listGroups().some((item) => item.groupId === targetId)) await privateStore.addConversation(targetId);
    const targetStore = targetType === "private" ? privateStore : store;
    const manager = targetType === "private" ? privateTriggerManager : triggerManager;
    const conversation = targetStore.snapshot(targetId);
    if (conversation.failedDelivery?.subscriptionConsumptions?.length) {
      continue;
    }
    if (conversation.processing?.trigger?.reason === "subscription_auto") continue;
    if (conversation.pendingTrigger?.reason !== "subscription_auto") await manager.request(targetId, "subscription_auto", {});
  }
}

async function checkRateLimitRecovery() {
  if (!agentDispatchStore.isEnabled()) return;
  for (const [targetType, targetStore, manager] of [
    ["group", store, triggerManager], ["private", privateStore, privateTriggerManager]
  ]) {
    for (const conversation of targetStore.listGroups()) {
      if (targetType === "group" && !allowedGroups.includes(conversation.groupId)) continue;
      if (conversation.replyEnabled === false || conversation.busy) continue;
      const resumeAt = targetStore.rateLimitUntil(conversation.groupId);
      if (!resumeAt || resumeAt > Date.now()) continue;
      const key = `${targetType}:${conversation.groupId}`;
      if (recoveredRateLimitWindows.get(key) === resumeAt) continue;
      recoveredRateLimitWindows.set(key, resumeAt);
      try {
        const subscriptions = await subscriptionStore.retryRateLimitedForTarget(targetType, conversation.groupId);
        if (subscriptions) await manager.request(conversation.groupId, "subscription_auto", {});
        else if (conversation.pendingMessages.length || conversation.pendingTrigger) {
          await manager.request(conversation.groupId, "retry", {});
        }
      } catch (error) {
        recoveredRateLimitWindows.delete(key);
        throw error;
      }
    }
  }
}

async function resumeAgentDispatch() {
  Promise.resolve(stickerCuration.tick()).catch((error) => console.warn(`Sticker curation resume failed: ${error.message}`));
  await checkSubscriptionSchedule();
  for (const conversation of store.listGroups()) {
    if (!allowedGroups.includes(conversation.groupId)) continue;
    worker.recoverStickerLabels(conversation.groupId).catch((error) => console.warn(`QQ sticker recovery failed for ${conversation.groupId}: ${error.message}`));
    if (conversation.pendingTrigger || conversation.replyFollowup) triggerManager.kick(conversation.groupId);
  }
  for (const conversation of privateStore.listGroups()) {
    privateWorker.recoverStickerLabels(conversation.groupId).catch((error) => console.warn(`Private sticker recovery failed for ${conversation.groupId}: ${error.message}`));
    if (conversation.pendingTrigger || conversation.replyFollowup) privateTriggerManager.kick(conversation.groupId);
  }
}

function recoverConversation(conversation, manager) {
  if (conversation.replyEnabled === false) return;
  if (conversation.pendingTrigger || conversation.replyFollowup) {
    manager.kick(conversation.groupId);
    return;
  }
  if (!conversation.pendingMessages?.length) return;
  const hasRecoverableError = !conversation.lastError
    || Boolean(conversation.resumeError && !isAuthTurnError({ message: conversation.resumeError }) && rateLimitResumeAt(conversation.resumeError) == null)
    || isRecoverableTurnError({ message: conversation.lastError });
  if (hasRecoverableError) {
    manager.reconsiderPending(conversation.groupId).catch(console.warn);
  }
}

async function refreshGroupMetadata({ force = false } = {}) {
  if (metadataRefreshPromise && !force) return metadataRefreshPromise;
  if (metadataRefreshPromise && force) await metadataRefreshPromise.catch(() => {});
  const run = (async () => {
    let groups = [];
    let synced = false;
    try {
      groups = await oneBot.getGroupList();
      if (Array.isArray(groups) && groups.length) synced = true;
    } catch {
      groups = (await Promise.allSettled(allowedGroups.map((groupId) => oneBot.getGroupInfo(groupId))))
        .filter((result) => result.status === "fulfilled" && result.value)
        .map((result) => result.value);
      if (groups.length) synced = true;
    }
    for (const info of groups) {
      const groupId = String(info?.group_id || "");
      if (!groupId) continue;
      const prev = availableGroupMetadata[groupId] || groupMetadata[groupId] || {};
      const metadata = { ...prev, groupId, groupName: String(info?.group_name || "").trim() || prev.groupName || null };
      availableGroupMetadata[groupId] = metadata;
      if (allowedGroups.includes(groupId)) groupMetadata[groupId] = metadata;
      if (subscriptionStore.sourceGroupIds().includes(groupId)) await subscriptionStore.setSourceMetadata(groupId, metadata);
    }

    let activeBotId = AGENT_QQ_ID;
    if (!activeBotId) {
      const loginInfo = await oneBot.getLoginInfo().catch(() => null);
      if (loginInfo?.data?.user_id != null) activeBotId = String(loginInfo.data.user_id);
    }
    if (activeBotId) {
      await Promise.allSettled(allowedGroups.map(async (groupId) => {
        try {
          const member = await oneBot.getGroupMemberInfo(groupId, activeBotId, { noCache: true });
          if (member && (String(member.user_id || "") === String(activeBotId) || member.role)) {
            const prev = groupMetadata[groupId] || availableGroupMetadata[groupId] || { groupId, groupName: null };
            const role = String(member.role || "member").toLowerCase();
            groupMetadata[groupId] = { ...prev, botRole: role };
            availableGroupMetadata[groupId] = { ...prev, botRole: role };
            synced = true;
          }
        } catch { /* keep previous role if OneBot member lookup fails */ }
      }));
    }

    const friendsById = new Map();
    try {
      const friends = await oneBot.getFriendList();
      for (const friend of friends) {
        const uid = String(friend?.user_id || "");
        if (/^\d{5,14}$/u.test(uid)) friendsById.set(uid, friend);
      }
      if (friends.length) synced = true;
    } catch { /* ignore if offline */ }

    await Promise.allSettled(privateStore.listGroups().map(async (item) => {
      const friend = friendsById.get(item.groupId);
      if (friend) {
        const name = String(friend.remark || friend.nickname || "").trim();
        if (name) {
          privateMetadata[item.groupId] = { displayName: name };
          return;
        }
      }
      await refreshPrivateMetadata(item.groupId);
    }));

    if (synced) {
      metadataSyncedOnce = true;
      await persistMetadataCache();
    }
    broadcast({ type: "metadata", state: publicState() });
  })();
  metadataRefreshPromise = run;
  try {
    await run;
  } finally {
    if (metadataRefreshPromise === run) metadataRefreshPromise = null;
  }
}

async function refreshOneSourceMetadata(groupId) {
  const info = await oneBot.getGroupInfo(groupId);
  const metadata = { groupId: String(groupId), groupName: String(info?.group_name || "").trim() || null };
  availableGroupMetadata[String(groupId)] = metadata;
  await subscriptionStore.setSourceMetadata(groupId, metadata);
}

async function refreshPrivateMetadata(userId) {
  const info = await oneBot.getStrangerInfo(userId);
  privateMetadata[userId] = { displayName: String(info?.remark || info?.nickname || "").trim() || privateMetadata[userId]?.displayName || null };
}

async function maintenanceState() {
  const homeStatus = homeAssistant.readiness();
  const qqStatus = oneBot.loginStatus();
  const engineStatus = typeof agent.refreshEngineStatus === "function"
    ? await agent.refreshEngineStatus().catch(() => agent.engineStatus())
    : {
        engine: "workbuddy",
        engineReady: Boolean(agent.child && agent.child.exitCode == null),
        cliPath: null,
        sdkVersion: null,
        account: null
      };
  const threadLocks = threadReservations.snapshot();
  const threadLocksOk = Object.values(threadLocks).every((lock) => ["locked", "unbound"].includes(lock.status));
  const oneBotStatus = await qqStatus;
  noteOneBotOnline(Boolean(oneBotStatus.ok), "maintenance");
  if (oneBotStatus.ok && !metadataSyncedOnce) {
    refreshGroupMetadata().catch(() => {});
  }
  return {
    ok: oneBotStatus.ok && threadLocksOk,
    hub: { host: hubHost, port: hubPort, authDisabled },
    lanPanel: lanControl.status(),
    homeAssistant: await homeStatus,
    oneBot: oneBotStatus,
    engine: {
      engine: "workbuddy",
      engineReady: Boolean(engineStatus.engineReady),
      cliPath: engineStatus.cliPath || null,
      sdkVersion: engineStatus.sdkVersion || null,
      account: engineStatus.account || null,
      dispatchEnabled: agentDispatchStore.isEnabled(),
      model: defaultModel,
      reasoningEffort: defaultEffort,
      autoCompactTokenLimit,
      autoCompactTokenScope,
      activeTargets: agent.activeGroups(),
      reservationsOk: threadLocksOk,
      threadLocks
    },
    storage: {
      groupSessions: sessionStorePath,
      privateSessions: privateSessionStorePath,
      subscriptions: subscriptionStorePath,
      agentDispatch: agentDispatchStorePath,
      stickers: stickerStorePath,
      personaOwnerStyle: personaOwnerStylePath,
      personaDir: personaStore.isImported ? join(dataDir, "persona") : dirname(personaCorePath),
      personaImported: personaStore.isImported,
      mediaRoot,
      stickerLibrary: stickerLibraryDir
    }
  };
}

function assertTarget(targetType, targetId) {
  validateQqId(targetId, "Target QQ id");
  if (targetAllowlist.isRemoved(targetType,targetId) || removingTargets.has(`${targetType}:${targetId}`)) throw new HttpError(404,"会话已移除或正在删除");
  if (targetType === "group" && !allowedGroups.includes(String(targetId))) throw new HttpError(404, "Unknown Agent group");
  if (targetType === "private" && !privateStore.listGroups().some((item) => item.groupId === String(targetId))) throw new HttpError(404, "Unknown private Agent chat");
}

function validateQqId(value, label) {
  const id = String(value || "").trim();
  if (!/^\d{5,14}$/.test(id)) throw new HttpError(400, `${label} is invalid`);
  return id;
}

function validateAgentConfig(value, { targetType = "group", currentConfig = null } = {}) {
  const model = String(value?.model || "").trim();
  const selectedModel = availableModels.find((item) => item.model === model);
  if (!selectedModel) throw new HttpError(400, "请选择当前 WorkBuddy 账号可用的模型");
  const reasoningEffort = String(value?.reasoningEffort || "").trim();
  if (!selectedModel.supportedReasoningEfforts.some((item) => item.reasoningEffort === reasoningEffort)) {
    throw new HttpError(400, "所选模型不支持这个思考强度");
  }
  const requestedContext = value?.contextTokenLimit === "auto" ? "auto" : Number(value?.contextTokenLimit || 0);
  const contextTokenLimit = requestedContext === "auto" ? requestedContext : Number(requestedContext);
  if (!contextTokenOptions.some((item) => String(item.value) === String(contextTokenLimit))) {
    throw new HttpError(400, "请选择可用的上下文量");
  }
  const workingMode = "agent";
  const permissionMode = String(value?.permissionMode || "workspaceWrite");
  const permission = permissionModeOptions.find((item) => item.value === permissionMode);
  if (!permission || !permission.targetTypes.includes(targetType)) {
    throw new HttpError(400, "请选择可用的执行权限");
  }
  if (typeof value?.calendarRemindersEnabled !== "boolean") {
    throw new HttpError(400, "请选择是否允许当前会话写入日历和提醒事项");
  }
  const calendarRemindersEnabled = value.calendarRemindersEnabled;
  const homeAssistantPermission = String(value?.homeAssistantPermission ?? currentConfig?.homeAssistantPermission ?? "owner");
  const homePermission = homeAssistantPermissionOptions.find((item) => item.value === homeAssistantPermission);
  if (!homePermission || !homePermission.targetTypes.includes(targetType)) {
    throw new HttpError(400, "请选择可用的智能家居权限；私聊不能开放全群权限");
  }
  const groupEssenceEnabled = targetType === "group"
    ? Boolean(value?.groupEssenceEnabled ?? currentConfig?.groupEssenceEnabled ?? false)
    : false;
  const groupMuteEnabled = targetType === "group"
    ? Boolean(value?.groupMuteEnabled ?? currentConfig?.groupMuteEnabled ?? false)
    : false;
  const previousGreetings = normalizeSpeakerGreetings(currentConfig?.speakerGreetings);
  let speakerGreetings = previousGreetings;
  if (value?.speakerGreetings !== undefined) {
    try { speakerGreetings = normalizeSpeakerGreetings(value.speakerGreetings, { strict: true }); }
    catch (error) { throw new HttpError(400, error.message); }
  }
  const enablingGreeting = speakerGreetings.some((plan) => plan.enabled && !previousGreetings.some((old) => old.id === plan.id && old.enabled));
  if (enablingGreeting && homeAssistantPermission === "disabled") {
    throw new HttpError(400, "请先开启当前会话的智能家居与小爱发言权限");
  }
  if (enablingGreeting && !homeAssistant.configured) {
    throw new HttpError(400, "请先连接 Home Assistant，再开启定时播报");
  }
  return {
    model, reasoningEffort, contextTokenLimit, workingMode, permissionMode,
    calendarRemindersEnabled, homeAssistantPermission, groupEssenceEnabled, groupMuteEnabled, speakerGreetings
  };
}

function normalizeWorkBuddyContextLimit(value) {
  if (value === "auto") return "auto";
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return "auto";
  return Math.min(1_000_000, Math.max(100_000, Math.floor(numeric)));
}

async function migrateWorkBuddyConversationConfigs(targetStore) {
  for (const conversation of targetStore.listGroups()) {
    const current = conversation.agentConfig || defaultAgentConfig;
    const normalizedLimit = normalizeWorkBuddyContextLimit(current.contextTokenLimit);
    if (normalizedLimit === current.contextTokenLimit && current.workingMode === "agent" && current.permissionMode) continue;
    await targetStore.setAgentConfig(conversation.groupId, {
      ...current,
      contextTokenLimit: normalizedLimit,
      workingMode: "agent",
      permissionMode: current.permissionMode || "workspaceWrite"
    });
  }
}

function reservationTargets() {
  return [
    ...store.listGroups()
      .filter((conversation) => allowedGroups.includes(conversation.groupId))
      .map((conversation) => reservationTarget("group", conversation)),
    ...privateStore.listGroups().filter((item) => !targetAllowlist.isRemoved("private",item.groupId)).map((conversation) => reservationTarget("private", conversation))
  ];
}

function reservationTarget(targetType, conversation) {
  const shared = sharedContexts.contextFor(targetType, conversation.groupId);
  const config = shared?.group.agentConfig || conversation.agentConfig || defaultAgentConfig;
  return {
    targetType,
    targetId: conversation.groupId,
    threadId: shared ? shared.group.threadId : conversation.threadId,
    model: config.model || defaultModel,
    effort: config.reasoningEffort || defaultEffort,
    contextTokenLimit: config.contextTokenLimit || autoCompactTokenLimit || 200_000,
    workingMode: "agent",
    cwd: shared ? shared.cwd : targetType === "group"
      ? join(groupWorkspaceRoot, String(conversation.groupId))
      : join(privateWorkspaceRoot, String(conversation.groupId))
  };
}

async function refreshAvailableModels({ force = false } = {}) {
  if (modelCatalogRefreshPromise) {
    if (!force) return modelCatalogRefreshPromise;
    await modelCatalogRefreshPromise.catch(() => {});
  }
  const run = (async () => {
    const catalog = await agent.listModelsCatalog({ force });
    const normalized = (catalog.data || [])
      .filter((item) => !item.hidden && (item.model || item.id))
      .map((item) => ({
        model: String(item.model || item.id),
        displayName: String(item.displayName || item.model || item.id),
        description: String(item.description || ""),
        isDefault: Boolean(item.isDefault),
        defaultReasoningEffort: String(item.defaultReasoningEffort || "low"),
        reasoningCapabilitySource: String(item.reasoningCapabilitySource || "model-catalog"),
        supportedReasoningEfforts: (item.supportedReasoningEfforts || []).map((effort) => ({
          reasoningEffort: String(effort.reasoningEffort || ""),
          description: String(effort.description || "")
        })).filter((effort) => effort.reasoningEffort)
      }))
      .filter((item) => item.supportedReasoningEfforts.length);
    if (!normalized.some((item) => item.model === defaultModel)) {
      const fallback = fallbackWorkBuddyModels(defaultModel, defaultEffort);
      normalized.push(...fallback.filter((item) => item.model === defaultModel));
    }
    if (normalized.length) availableModels = normalized;
    modelCatalogSource = catalog.source || (normalized.length ? "live" : "fallback");
    if (catalog.updatedAt || modelCatalogSource === "live") {
      modelCatalogUpdatedAt = catalog.updatedAt || new Date().toISOString();
      modelCatalogSyncedOnce = true;
    }
    await ensureStickerLabelModelAvailable();
    broadcast({ type: "model-catalog", state: publicState() });
    return {
      availableModels,
      source: modelCatalogSource,
      updatedAt: modelCatalogUpdatedAt
    };
  })();
  modelCatalogRefreshPromise = run;
  try {
    return await run;
  } finally {
    if (modelCatalogRefreshPromise === run) modelCatalogRefreshPromise = null;
  }
}

function stickerResponseState() {
  return {
    ...stickerManager.publicState(),
    labeling: stickerLabelingState(),
    curation: stickerCuration.snapshot()
  };
}

function stickerLabelingState() {
  return {
    ...stickerLabelSettingsStore.snapshot(),
    ephemeralSession: true,
    retainsContext: false,
    cleanupPolicy: "delete-thread-and-candidate-after-each-batch"
  };
}

async function ensureStickerLabelModelAvailable() {
  const current = stickerLabelSettingsStore.snapshot().model;
  if (availableModels.some((item) => item.model === current)) return;
  const fallback = availableModels.find((item) => item.model === "hy3")?.model
    || availableModels.find((item) => item.isDefault)?.model
    || availableModels[0]?.model;
  if (fallback) await stickerLabelSettingsStore.setModel(fallback);
}

function fallbackWorkBuddyModels(currentModel, currentEffort) {
  const models = [
    "auto", "hy4std", "hy4flash-free", "hy4flash", "deepseek-v4.1-flash",
    "glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.2", "space-bunny",
    "minimax-m3.1-flash", "minimax-m2.7", "kimi-k3.1-pro", "kimi-k3-1",
    "kimi-k2.8-preview", "deepseek-v4-pro", "step-5", "mimo-v2.6-pro"
  ];
  if (currentModel && !models.includes(currentModel)) models.unshift(currentModel);
  const efforts = ["auto", "minimal", "low", "medium", "high", "xhigh", "max"];
  return models.map((model) => ({
    model,
    displayName: model,
    description: "WorkBuddy 当前账号模型目录的启动兜底；连接完成后会自动刷新",
    isDefault: model === "auto",
    defaultReasoningEffort: efforts.includes(currentEffort) ? currentEffort : "auto",
    reasoningCapabilitySource: "workbuddy-cli-global",
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
      reasoningEffort,
      description: reasoningEffort === "auto" ? "不固定档位，由当前模型决定" : "WorkBuddy CLI 公开档位；模型不支持时可能自动忽略"
    }))
  }));
}

function referencedMedia() {
  const subscriptionState = subscriptionStore.snapshot();
  const sourceMedia = Object.values(subscriptionState.sources || {}).flatMap((source) => source.messages || []).flatMap((message) => [...(message.images || []), ...(message.attachments || [])]);
  return [...store.referencedMedia(), ...privateStore.referencedMedia(), ...sourceMedia];
}

function eventTargetKey(event = {}) {
  if (event.targetType && event.targetId) {
    return `${event.targetType === "private" ? "private" : "group"}:${event.targetId}`;
  }
  const id = String(event.userId || event.groupId || "");
  if (!id) return null;
  if (event.userId) return `private:${id}`;
  return id.startsWith("private:") ? id : `group:${id}`;
}

function publishTargetUpdate(keys) {
  const targets = {};
  for (const key of keys) {
    const separator = String(key).indexOf(":");
    if (separator <= 0) continue;
    const kind = key.slice(0, separator);
    const id = key.slice(separator + 1);
    const target = publicTargetView(kind, id);
    if (target) targets[key] = target;
  }
  if (!Object.keys(targets).length) return;
  const { activeTargets, activeGroups } = publicActiveState();
  broadcast({ type: "target-update", targets, activeTargets, activeGroups });
}

function recordEvent(event) {
  if (["delta", "private-delta", "agent-progress"].includes(event.type)) {
    const key = eventTargetKey(event);
    if (key) targetUpdateStream.queue(key);
    return;
  }
  const metadata = eventMetadata(event);
  recentEvents.unshift(metadata);
  recentEvents.splice(100);
  if (TARGET_UPDATE_EVENTS.has(event.type) && !event.isNewTarget) {
    const key = eventTargetKey(event);
    if (key) {
      const separator = key.indexOf(":");
      if (separator > 0 && publicTargetView(key.slice(0, separator), key.slice(separator + 1))) {
        targetUpdateStream.keys?.delete(key);
        publishTargetUpdate([key]);
        return;
      }
    }
  }
  broadcast({ type: "event", event: metadata, state: publicState() });
}

function broadcast(payload) {
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  for (const response of sseClients) {
    try {
      response.write(line);
    } catch {
      sseClients.delete(response);
    }
  }
}

function openEventStream(req, res) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", ...corsHeaders() });
  res.write(`data: ${JSON.stringify({ type: "snapshot", state: publicState() })}\n\n`);
  sseClients.add(res);
  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 20_000);
  req.on("close", () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
}

function rememberMessage(messageId) {
  const key = String(messageId || "");
  if (!key) return false;
  const now = Date.now();
  for (const [seen, at] of seenMessages) if (now - at > seenTtlMs) seenMessages.delete(seen);
  if (seenMessages.has(key)) return true;
  seenMessages.set(key, now);
  return false;
}

function isAuthorized(req, path, rawBody) {
  if (path === "/api/onebot/event") {
    const signature = String(req.headers["x-signature"] || "").trim();
    if (/^sha1=[0-9a-f]{40}$/u.test(signature) && rawBody) {
      const actual = Buffer.from(signature);
      // SnowLuma signs callbacks with its OneBot access token. Also accept legacy Hub-signed callbacks.
      if (oneBotCallbackTokens.some((token) => {
        const expected = Buffer.from(`sha1=${createHmac("sha1", token).update(rawBody).digest("hex")}`);
        return timingSafeEqual(actual, expected);
      })) return true;
    }
    return requestTokens(req).some((candidate) => oneBotCallbackTokens.includes(candidate));
  }
  if (!apiToken) return true;
  return requestTokens(req).includes(apiToken);
}

function requestTokens(req) {
  const authorization = String(req.headers.authorization || "");
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
  const header = String(req.headers["x-gateway-token"] || "").trim();
  const query = requestUrl(req).searchParams.get("access_token") || "";
  return [bearer, header, query];
}

async function readRawBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > bodyLimit) throw new HttpError(413, "Request body is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(rawBody) {
  if (!rawBody?.length) return {};
  try {
    return JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...corsHeaders() });
  res.end(`${JSON.stringify(body, null, 2)}\n`);
}

function corsHeaders() {
  return { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, x-gateway-token, x-signature", "access-control-allow-methods": "GET, POST, OPTIONS" };
}

function requestUrl(req) {
  return new URL(req.url || "/", `http://${hubHost}:${hubPort}`);
}

async function serveStatic(req, res, path) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }
  const requested = path === "/" ? "/index.html" : path;
  const relative = normalize(decodeURIComponent(requested)).replace(/^([/\\])+/, "");
  const filePath = resolve(publicDir, relative);
  if (filePath !== publicDir && !filePath.startsWith(`${publicDir}${sep}`)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }
  const body = await readFile(filePath);
  res.writeHead(200, { "content-type": mimeType(filePath), "cache-control": "no-store" });
  if (req.method === "HEAD") res.end();
  else res.end(body);
}

function mimeType(path) {
  return ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" })[extname(path).toLowerCase()] || "application/octet-stream";
}

async function readPackageVersion(path) {
  try {
    const pkg = JSON.parse(await readFile(path, "utf8"));
    return String(pkg?.version || "0.0.0");
  } catch {
    return "0.0.0";
  }
}

async function loadSettings(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { qq: { allowedGroups: [] }, ai: {} };
    throw error;
  }
}

function uniqueStrings(values) {
  return [...new Set((values || []).map(String).map((value) => value.trim()).filter(Boolean))];
}

function speakerGreetingBusy(type, id) {
  const activity = speakerGreetings.activityFor(type, id);
  return ["queued", "generating", "speaking"].includes(activity?.stage) ? activity : null;
}

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

async function shutdown() {
  triggerManager.stop();
  privateTriggerManager.stop();
  qzone.stop();
  speakerGreetings.stop();
  stickerCuration.stop();
  stickerFavoriteSync.stop();
  clearTimeout(bootStickerSyncTimer);
  threadReservations.stop();
  clearInterval(subscriptionTimer);
  clearTimeout(bootHygieneTimer);
  clearTimeout(bootQzoneTimer);
  clearInterval(storageHygieneTimer);
  clearInterval(groupMetadataTimer);
  clearInterval(bootModelCatalogTimer);
  clearInterval(modelCatalogTimer);
  await lanControl.close();
  await agent.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref?.();
}

const RECOVERABLE_STREAM_ERROR_CODES = new Set([
  "EPIPE",
  "ECONNRESET",
  "ERR_STREAM_WRITE_AFTER_END",
  "ERR_STREAM_DESTROYED"
]);

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection in gateway:", reason);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught exception in gateway:", error);
  if (RECOVERABLE_STREAM_ERROR_CODES.has(String(error?.code || ""))) return;
  setTimeout(() => process.exit(1), 50).unref?.();
});

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
