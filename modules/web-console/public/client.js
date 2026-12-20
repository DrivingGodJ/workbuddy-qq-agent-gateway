import { collectTargetErrors, conversationStatus, failedSubscriptionsForTarget, isSpeakerGreetingBusy, speakerGreetingStatus } from "./client-status.js";
import { extensionPanel } from "./extensions.js";
const HUB = location.protocol.startsWith("http") ? "" : "http://127.0.0.1:3789";
const els = Object.fromEntries([
  "deleteTargetButton", "deleteTargetHint", "deleteTargetDialog", "deleteTargetForm", "deleteTargetName", "deleteTargetStatus", "cancelDeleteTargetButton", "confirmDeleteTargetButton",
  "conversationsTabButton", "toggleNavigationButton", "returnToChatButton", "closeInspectorButton", "globalSettingsButton", "settingsButton", "settingsButtonLabel", "headerResetButton", "headerDeleteButton",
  "topActions", "globalControls", "mobileGlobalControls", "mobileReplyControls",
  "conversationInspector", "inspectorEmptyState", "inspectorTabBtnConfig", "inspectorTabBtnSubscriptions", "inspectorTabBtnSession", "inspectorTabBtnDiagnostics",
  "inspectorPaneConfig", "inspectorPaneSubscriptions", "inspectorPaneSession", "inspectorPaneDiagnostics",
  "settingsDrawer", "closeSettingsButton", "settingsTargetName", "globalSettingsBody", "storageSettingsBody", "settingsTabBtnGlobal", "settingsTabBtnStorage", "settingsTabBtnExtensions", "extensionSettingsBody",
  "storageSummaryCards", "storagePolicyNote", "workspaceMaxMbInput", "saveWorkspaceLimitButton", "refreshStorageButton", "cleanupStorageButton", "storageActionStatus",
  "diagnosticsDetails", "usageSummary", "turnInputPreview", "refreshInputButton", "conversationSearch",
  "stickerLibraryButton", "stickerTrashButton", "stickerBlacklistButton", "stickerLibraryCount", "stickerTrashCount", "stickerBlacklistCount", "stickerLibraryHelp", "stickerTrashTools", "emptyStickerTrashButton", "stickerBlacklistTools", "cleanStickerBlacklistExpiredButton", "cleanStickerBlacklistFilesButton", "cleanStickerBlacklistQqButton",
  "stickerMirrorBar", "stickerMirrorSummary", "stickerMirrorPills", "stickerMirrorMeta", "reconcileStickerFavoritesButton", "retryFailedStickersButton",
  "connectionBadge", "lanLogoutButton", "refreshButton", "agentDispatchToggle", "agentDispatchLabel", "qzoneButton", "stickerGalleryButton", "stickerGalleryButtonCount",
  "workspace", "qzonePanel", "qzoneBanner", "qzoneTodayHeading", "qzoneTodaySubtitle", "qzoneFilterAll", "qzoneFilterBot", "qzoneFilterBotPosts", "refreshQzoneTodayButton", "qzoneTodayStatus", "qzoneTodayFeeds", "qzoneForm", "qzoneTarget", "qzoneAutoPost", "qzonePostTimes", "qzoneAutoEngage", "qzoneLastSeenTime", "saveQzoneButton", "qzoneSaveStatus", "qzoneEvents",
  "stickerGallery", "stickerReadyCount", "stickerRecognizingCount", "stickerCommitCount", "stickerGalleryModel", "stickerRecognitionStatus", "stickerGalleryActionStatus", "stickerGalleryGrid",
  "groupCount", "agentGroupCount", "sourceCount", "groupList", "privateList", "sourceList",
  "addGroupButton", "groupForm", "groupCandidate", "groupFormStatus", "reloadGroupCandidatesButton", "saveGroupButton", "cancelGroupButton",
  "addPrivateButton", "privateForm", "privateFriendCandidate", "reloadFriendCandidatesButton", "privateUserId", "privateDisplayName", "privateFormStatus", "savePrivateButton", "cancelPrivateButton",
  "hubStatus", "oneBotStatus", "engineStatus", "sessionDetails", "subscriptionDetails", "subscriptionCount", "subscriptionErrorBadge", "subscriptionList",
  "agentSettingsDetails", "agentSettingsSummary", "agentSettingsForm", "agentModel", "agentReasoningEffort",
  "contextLinkForm", "contextLinkGroup", "contextLinkHint", "contextLinkStatus", "contextLinkActions", "discardContextLinkButton", "saveContextLinkButton", "sharedContextInfo",
  "agentContextTokenLimit", "agentPermissionMode", "agentPermissionModeGuide", "agentCalendarRemindersEnabled", "agentHomeAssistantPermission",
  "groupAdminPermissions", "groupBotRoleBadge", "agentGroupEssenceEnabled", "agentGroupMuteEnabled", "groupAdminPermissionsHint",
  "agentModeExplanation",
  "speakerGreetingSettings", "speakerGreetingRows", "addSpeakerGreetingButton", "speakerGreetingsHint",
  "agentSettingsHint", "agentSettingsStatus", "agentSettingsActions", "discardAgentSettingsButton", "saveAgentSettingsButton",
  "personaDetails", "personaSummary", "personaPromptPreview",
  "personaNameForm", "personaNameInput", "personaNameStatus", "savePersonaNameButton",
  "personaCatchphraseForm", "personaCatchphraseRows", "personaCatchphraseStatus", "personaCatchphraseSaveStatus", "addPersonaCatchphraseButton", "savePersonaCatchphraseButton",
  "personaPortabilityBadge", "exportPersonaButton", "importPersonaButton", "resetPersonaButton", "importPersonaFileInput", "personaPortabilityStatus",
  "stickerLabelDetails", "stickerLabelSummary", "stickerLabelForm", "stickerLabelModel", "stickerModelCatalogMeta", "refreshStickerModelsButton", "stickerLabelStatus", "saveStickerLabelButton",
  "agentModelCatalogMeta", "refreshModelsButton",
  "addSubscriptionButton", "subscriptionForm", "subscriptionId", "subscriptionSource", "subscriptionIntake",
  "subscriptionDelayLabel", "subscriptionDelay", "subscriptionEnabled", "cancelSubscriptionButton",
  "threadId", "threadLockState", "threadCreatedAt", "lastActivityAt", "pendingCount", "workerState", "triggerState",
  "selectedGroupId", "selectedGroupName", "activityStatus", "groupError", "groupErrorTitle", "groupErrorText", "groupErrorRetryButton", "sessionButton", "retryButton",
  "resetButton", "cancelButton", "replyControl", "replyEnabledToggle", "replyEnabledLabel", "replyEnabledHint", "conversation", "jumpToLatest", "composer", "promptInput", "sendButton"
].map((id) => [id, document.getElementById(id)]));

let state = null;
let maintenance = null;
let qqLoginStatus;
let selectedKey = localStorage.getItem("wbqq-selected-target") || "";
const phoneLayout = window.matchMedia("(max-width: 780px)");
const narrowLayout = window.matchMedia("(max-width: 1120px)");
els.workspace.dataset.mobilePane = selectedKey ? "chat" : "list";
let stream = null;
let refreshTimer = null;
let renderedKey = "";
let conversationSignature = "";
let conversationStructureSignature = "";
let navigationSignature = "";
let settingsSignature = "";
let settingsDirty = false;
let settingsSavingKey = "";
let settingsContextKey = "";
const contextLinkDrafts = new Map();
let stickerLabelSignature = "";
let stickerLabelDirty = false;
let stickerGallerySignature = "";
let stickerGalleryView = "library";
let stickerEditingId = "";
let stickerEditDraft = "";
let stickerActionSavingId = "";
let qzoneDirty = false;
let qzoneTodayFilter = "all";
let qzoneRefreshing = false;
let settingsActiveTab = "global";
let inspectorActiveTab = "config";
let inspectorCollapsed = localStorage.getItem("wbqq-inspector-collapsed") === "1";
let storageReport = null;
let storageBusy = false;
let personaNameDirty = false;
let personaCatchphraseDirty = false;
let personaCatchphraseSignature = "";
let replySwitchSaving = false;
let modelsRefreshing = false;
let groupCandidatesLoading = false;
let inputPreviewKey = "";
let deletingTarget = null;
let deleteTargetSaving = false;
let retryingTargetKey = "";
const retryingSubscriptionIds = new Set();
const scrollState = new Map();
const RETRY_ICON_SVG = '<svg class="retry-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7" /></svg>';

let lanMode = false;

async function checkLanSession() {
  try {
    const res = await fetch(`${HUB}/api/lan-auth/status`, { cache: "no-store" });
    if (!res.ok) return true;
    const info = await res.json();
    lanMode = Boolean(info.lanMode);
    if (info.calendarOnly) {
      const label = document.querySelector("#calendarPermissionCopy");
      if (label) {
        label.querySelector("strong").textContent = "iCloud 日历自动化权限";
        label.querySelector("small").textContent = "开启后每轮聊天可查询和添加日历事件，事件进入「学习 / 社团 / 活动」。";
      }
    }
    if (lanMode && !info.authenticated) {
      location.replace("/login.html");
      return false;
    }
    if (els.lanLogoutButton) els.lanLogoutButton.hidden = !lanMode;
  } catch {}
  return true;
}

async function api(path, options = {}) {
  const token = lanMode ? "" : (localStorage.getItem("wbqq-hub-token") || "");
  const response = await fetch(`${HUB}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 401 && lanMode) {
    location.replace("/login.html");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

async function refresh({ forceMetadata = false } = {}) {
  setConnection("正在连接", "neutral");
  try {
    [state, maintenance] = await Promise.all([api(forceMetadata ? "/api/state?refresh=1" : "/api/state"), api("/api/maintenance")]);
    render();
    setConnection("已连接", "good");
  } catch (error) {
    setConnection(error.message, "bad");
  }
}

function render() {
  document.querySelectorAll("[data-agent-name]").forEach((node) => { node.textContent = agentName(); });
  const all = allItems();
  if (!all.some((item) => item.key === selectedKey)) {
    rememberCurrentScroll();
    selectedKey = all[0]?.key || "";
    conversationSignature = "";
  }
  localStorage.setItem("wbqq-selected-target", selectedKey);
  renderNavigation(all);
  renderServices();
  const selected = all.find((item) => item.key === selectedKey) || null;
  renderSelected(selected);
  renderConversation(selected);
  renderAgentSettings(selected);
  renderPersona(selected);
  renderStickerLabelSettings();
  renderSubscriptions(selected);
  renderStickerGallery();
  renderQzone();
  renderView();
  renderDiagnostics(selected);
}

function agentName() { return state?.persona?.name || "机器人"; }

function renderView() {
  const galleryOpen = location.hash === "#stickers";
  const qzoneOpen = location.hash === "#qzone";
  const conversationsOpen = !galleryOpen && !qzoneOpen;
  els.workspace.hidden = !conversationsOpen;
  els.stickerGallery.hidden = !galleryOpen;
  els.qzonePanel.hidden = !qzoneOpen;
  if (els.conversationsTabButton) {
    els.conversationsTabButton.setAttribute("aria-selected", String(conversationsOpen));
    els.conversationsTabButton.classList.toggle("selected", conversationsOpen);
  }
  els.qzoneButton.setAttribute("aria-selected", String(qzoneOpen));
  els.qzoneButton.classList.toggle("selected", qzoneOpen);
  els.stickerGalleryButton.setAttribute("aria-selected", String(galleryOpen));
  els.stickerGalleryButton.classList.toggle("selected", galleryOpen);
  applyInspectorState();
}

function renderQzone() {
  const config = state?.qq?.qzone || {};
  const choices = allItems().filter((item) => item.kind === "group" || (item.kind === "private" && item.data.targetId === state?.qq?.ownerId));
  const current = config.targetType && config.targetId ? `${config.targetType}:${config.targetId}` : "";
  const options = `<option value="">暂不绑定</option>${choices.map((item) => `<option value="${escapeHtml(item.key)}">${escapeHtml(item.kind === "group" ? `群聊 · ${itemName(item)}` : `私聊 · ${itemName(item)}`)}</option>`).join("")}`;
  if (!qzoneDirty) {
    if (els.qzoneTarget.innerHTML !== options) els.qzoneTarget.innerHTML = options;
    els.qzoneTarget.value = choices.some((item) => item.key === current) ? current : "";
    els.qzoneAutoPost.checked = Boolean(config.autoPostEnabled);
    els.qzoneAutoEngage.checked = Boolean(config.autoEngageEnabled);
  }
  const bound = choices.find((item) => item.key === current);
  const enabled = Boolean(state?.agentDispatch?.enabled ?? true);
  const warning = !enabled ? "Agent 总开关已关闭，手动发布与定时任务都暂停。" : !bound ? "你可以在任一 Agent 会话中手动发动态；自动任务尚未绑定会话。" : bound.data.replyEnabled === false ? "绑定会话的定时任务暂停；其他可回复会话仍允许你手动发动态。" : "你可在任一 Agent 会话中手动发动态；定时任务使用这里选定的会话。";
  els.qzoneBanner.textContent = warning;
  els.qzoneBanner.className = `recognition-status ${enabled ? "active" : "waiting"}`;
  els.qzonePostTimes.textContent = `沿用现有早中晚时间：${(config.scheduleTimes || []).join("、") || "未配置"}（北京时间）。每个时段可自行跳过。`;
  els.qzoneLastSeenTime.textContent = `上次读到的最新动态发布时间：${config.lastSeenFeedTimeMs ? formatTime(config.lastSeenFeedTimeMs) : "尚无"}。新动态按发布时间判断；同一秒内按记录去重。`;

  renderQzoneTodayFeeds(config);

  const events = (config.events || []).slice(0, 15);
  els.qzoneEvents.innerHTML = events.length ? events.map((event) => `<article><span>${escapeHtml(formatTime(event.at))} · ${escapeHtml(({"scheduled-post":"定时发动态",post:"手动发动态","feed-scan":"好友动态检查",like:"点赞",comment:"评论",error:"错误"})[event.kind] || event.kind)}</span><strong>${escapeHtml(event.message || event.status || "")}</strong></article>`).join("") : '<p class="empty compact">尚无任务记录。设置默认关闭，保存后才开始运行。</p>';
}

function renderQzoneTodayFeeds(config) {
  const feeds = Array.isArray(config.todayFeeds) ? config.todayFeeds : [];
  const todayLabel = config.todayDate || "今日";
  if (els.qzoneTodayHeading) {
    els.qzoneTodayHeading.textContent = `今日动态与评论（${todayLabel} · ${feeds.length} 条）`;
  }
  for (const [btn, key] of [
    [els.qzoneFilterAll, "all"],
    [els.qzoneFilterBot, "engaged"],
    [els.qzoneFilterBotPosts, "posts"]
  ]) {
    if (btn) btn.classList.toggle("selected", qzoneTodayFilter === key);
  }
  const filtered = feeds.filter((feed) => {
    if (qzoneTodayFilter === "posts") return Boolean(feed.isBotPost);
    if (qzoneTodayFilter === "engaged") return Boolean(feed.botLiked || feed.isBotPost || (feed.comments || []).some((c) => c.isBot));
    return true;
  });
  if (!els.qzoneTodayFeeds) return;
  if (!filtered.length) {
    els.qzoneTodayFeeds.innerHTML = `<p class="empty compact">${feeds.length ? "当前筛选条件下没有匹配动态。" : "今日暂无动态，点击「刷新动态」查看。"}</p>`;
    return;
  }
  els.qzoneTodayFeeds.innerHTML = filtered.map((feed) => {
    const comments = Array.isArray(feed.comments) ? feed.comments : [];
    const botCommented = comments.some((comment) => comment.isBot);
    const badges = [
      feed.isBotPost ? `<span class="qzone-pill bot">${escapeHtml(agentName())}发布</span>` : "",
      feed.botLiked ? `<span class="qzone-pill liked">${escapeHtml(agentName())}已赞</span>` : "",
      botCommented ? `<span class="qzone-pill bot">${escapeHtml(agentName())}已评</span>` : ""
    ].filter(Boolean).join("");
    const metaBadges = [
      feed.imageCount > 0 ? `<span class="qzone-meta-chip">含 ${Number(feed.imageCount)} 张图</span>` : "",
      `<span class="qzone-meta-chip">♥ ${Number(feed.likeCount || 0)}</span>`,
      `<span class="qzone-meta-chip">💬 ${comments.length}</span>`
    ].filter(Boolean).join("");
    const commentHtml = comments.length
      ? `<ul class="qzone-comment-list">${comments.map((comment) => `
          <li class="qzone-comment ${comment.isBot ? "qzone-comment-bot" : ""}">
            <div class="qzone-comment-head">
              <strong>${escapeHtml(comment.nickname || comment.uin || "好友")}</strong>
              ${comment.isBot ? `<span class="qzone-pill bot">${escapeHtml(agentName())}评论</span>` : ""}
              ${comment.timeText ? `<span class="qzone-comment-time">${escapeHtml(comment.timeText)}</span>` : ""}
            </div>
            <p class="qzone-comment-body">${escapeHtml(comment.content)}</p>
          </li>`).join("")}</ul>`
      : '<p class="qzone-no-comments">暂无评论</p>';
    return `
      <article class="qzone-feed-card">
        <header class="qzone-feed-head">
          <div class="qzone-feed-author">
            <strong>${escapeHtml(feed.nickname || feed.uin)}</strong>
            <span class="qzone-feed-uin">(${escapeHtml(feed.uin)})</span>
            ${badges}
          </div>
          <time class="qzone-feed-time">${escapeHtml(formatTime(feed.timeMs))}</time>
        </header>
        <p class="qzone-feed-text">${escapeHtml(feed.text || "（仅图片或无正文内容）")}</p>
        <div class="qzone-feed-stats">${metaBadges}</div>
        ${commentHtml}
      </article>
    `;
  }).join("");
}

function renderStickerGallery() {
  const stickers = state?.qq?.stickers || {};
  const items = [...(stickers.items || [])].sort((a, b) => stickerTimestamp(b) - stickerTimestamp(a));
  const candidates = [...(stickers.candidates || [])].sort((a, b) => stickerTimestamp(b) - stickerTimestamp(a));
  const trash = [...(stickers.trash || stickers.trashItems || [])].sort((a, b) => Date.parse(b?.trashedAt || 0) - Date.parse(a?.trashedAt || 0));
  const excluded = [...(stickers.excludedItems || [])].sort((a, b) => stickerTimestamp(b) - stickerTimestamp(a));
  const mirror = stickers.favoriteSync || stickers.mirror || {};
  const view = stickerGalleryView === "trash" || stickerGalleryView === "blacklist" ? stickerGalleryView : "library";

  const trashCount = Number(stickers.trashCount ?? trash.length);
  const excludedCount = Number(stickers.excludedCount ?? excluded.length);
  els.stickerLibraryCount.textContent = `${items.length + candidates.length} / ${stickers.collectionLimit || 110}`;
  if (els.stickerTrashCount) els.stickerTrashCount.textContent = String(trashCount);
  els.stickerBlacklistCount.textContent = String(excludedCount);

  for (const [btn, active] of [[els.stickerLibraryButton, view === "library"], [els.stickerTrashButton, view === "trash"], [els.stickerBlacklistButton, view === "blacklist"]]) {
    if (!btn) continue;
    btn.setAttribute("aria-pressed", String(active));
    btn.classList.toggle("selected", active);
  }
  if (els.stickerTrashTools) els.stickerTrashTools.hidden = view !== "trash";
  els.stickerBlacklistTools.hidden = view !== "blacklist";

  if (els.emptyStickerTrashButton) {
    els.emptyStickerTrashButton.disabled = Boolean(stickerActionSavingId) || trashCount === 0;
    els.emptyStickerTrashButton.textContent = stickerActionSavingId === "empty-trash" ? "正在清空回收站…" : "清空回收站";
  }
  if (els.cleanStickerBlacklistExpiredButton) {
    els.cleanStickerBlacklistExpiredButton.disabled = Boolean(stickerActionSavingId) || excludedCount === 0;
    els.cleanStickerBlacklistExpiredButton.textContent = stickerActionSavingId === "clean-blacklist-expired" ? "正在清理过期缓存…" : "清理过期缓存(30天+)";
  }
  els.cleanStickerBlacklistFilesButton.disabled = Boolean(stickerActionSavingId) || excludedCount === 0;
  els.cleanStickerBlacklistFilesButton.setAttribute("aria-busy", String(stickerActionSavingId === "clean-blacklist-files"));
  els.cleanStickerBlacklistFilesButton.textContent = stickerActionSavingId === "clean-blacklist-files" ? "正在清理本地文件…" : "清理全部本地文件";
  if (els.cleanStickerBlacklistQqButton) {
    els.cleanStickerBlacklistQqButton.disabled = Boolean(stickerActionSavingId);
    els.cleanStickerBlacklistQqButton.textContent = stickerActionSavingId === "clean-blacklist-qq" ? "正在核对 QQ 收藏…" : "核对并清理 QQ 收藏";
  }

  els.stickerLibraryHelp.textContent = view === "trash"
    ? `移入回收站的表情保留 ${stickers.trashRetentionDays || 7} 天，到期自动彻底清理；7 天内可还原回表情库并自动补回 QQ 收藏。`
    : view === "blacklist"
    ? `黑名单中的表情不再识别、入库或供${agentName()}发送。超 30 天且不在 QQ 收藏的缓存可自动或手动清理；彻底删除则忘记指纹。`
    : `最多收录 ${stickers.collectionLimit || 110} 个（含识别候选）。${stickers.collectionFull ? "已满额，暂停收集新表情。" : "AI 可选择收录或拉黑无使用价值的图。"}删除会先进入 7 天回收站；拉黑则永久屏蔽并同步清理 QQ 收藏。`;

  renderStickerMirrorBar(items, mirror);

  const awaitingAi = Number(stickers.awaitingAi || 0);
  const awaitingCommit = Number(stickers.awaitingCommit || 0);
  const model = stickers.labeling?.model || "—";
  els.stickerGalleryButtonCount.textContent = String(items.length + candidates.length);
  els.stickerReadyCount.textContent = String(items.length);
  els.stickerRecognizingCount.textContent = String(awaitingAi);
  els.stickerCommitCount.textContent = String(awaitingCommit);
  els.stickerGalleryModel.textContent = modelInfo(model)?.displayName || model;

  let statusText = "识别队列空闲，新表情到达后会自动去重并标注。";
  let statusTone = "idle";
  if (awaitingAi > 0) {
    statusText = `正在识别 ${awaitingAi} 个新表情，结果会实时出现在这里。`;
    statusTone = "active";
  } else if (awaitingCommit > 0) {
    statusText = `${awaitingCommit} 个表情已完成识别，正在等待当前聊天回复结束后入库。`;
    statusTone = "waiting";
  }
  els.stickerRecognitionStatus.className = `recognition-status ${statusTone}`;
  els.stickerRecognitionStatus.innerHTML = `<span class="status-dot" aria-hidden="true"></span><span>${escapeHtml(statusText)}</span>`;
  const curation = stickers.curation;
  const curationEl = document.getElementById("stickerCurationStatus");
  let curationText = "每天 05:00（北京时间）检查；超过 100 个时用临时任务共用模型筛选到 80 个。";
  if (curation?.status === "queued") curationText = "表情筛选已排队，等待 Agent 总开关开启；消息继续收集。";
  else if (curation?.status === "waiting") curationText = "表情筛选等待正在进行的任务结束；新的回复和识别任务正在排队，消息继续收集。";
  else if (curation?.status === "running") curationText = `正在筛选：已看 ${curation.progress?.reviewed || 0}/${curation.beforeCount || 0} 个${curation.progress?.phase === "selection" ? "，正在决定保留名单" : ""}。回复和新表情识别暂时排队；消息继续收集。`;
  else if (curation?.status === "completed") curationText = `上次筛选保留 ${curation.retainedCount} 个，移除 ${curation.removedCount} 个；回复和识别已恢复。每天 05:00 再检查。`;
  else if (curation?.status === "skipped") curationText = `上次检查 ${curation.beforeCount} 个，未超过 100 个，无需筛选。每天 05:00 再检查。`;
  else if (curation?.status === "failed") curationText = `筛选失败：${curation.error || "模型未返回有效结果"}。回复和识别已恢复；下一次 05:00 再检查。`;
  if (curationEl) { if (curationEl.textContent !== curationText) curationEl.textContent = curationText; curationEl.className = `recognition-status ${["waiting", "running"].includes(curation?.status) ? "waiting" : "idle"}`; }

  const signature = JSON.stringify([items, candidates, trash, excluded, mirror, view, model, statusText, stickerEditingId, stickerEditDraft, stickerActionSavingId]);
  if (signature === stickerGallerySignature) return;
  stickerGallerySignature = signature;
  const cards = view === "trash"
    ? trash.map((item) => renderTrashStickerCard(item))
    : view === "blacklist"
    ? excluded.map((item) => renderStickerCard(item, false, true))
    : [
      ...candidates.map((candidate) => renderStickerCard(candidate, true)),
      ...items.map((item) => renderStickerCard(item, false))
    ];
  els.stickerGalleryGrid.innerHTML = cards.length
    ? cards.join("")
    : view === "trash" ? '<div class="gallery-empty"><strong>回收站为空</strong><span>从表情库删除的表情会在这里保留 7 天，可随时还原。</span></div>'
    : view === "blacklist" ? '<div class="gallery-empty"><strong>黑名单为空</strong><span>手动移入或自动筛选排除的表情会出现在这里。</span></div>'
    : '<div class="gallery-empty"><strong>还没有收录表情</strong><span>群里出现新的 QQ 原生表情包后，会在这里显示识别进度和使用场景。</span></div>';
}

function renderStickerMirrorBar(items, mirror) {
  if (!els.stickerMirrorBar) return;
  const synced = Number(mirror.synced ?? mirror.added ?? items.filter((x) => x.favoriteStatus === "added" || x.favoriteStatus === "synced").length);
  const pending = Number(mirror.pending ?? 0) + Number(mirror.syncing ?? 0);
  const retryWait = Number(mirror.retryWait ?? items.filter((x) => x.favoriteStatus === "retry_wait").length);
  const failed = Number(mirror.failed ?? items.filter((x) => x.favoriteStatus === "failed").length);
  const skipped = Number(mirror.skippedUnsupported ?? items.filter((x) => x.favoriteStatus === "skipped_unsupported").length);
  const marketNative = Number(mirror.marketNative ?? items.filter((x) => x.favoriteStatus === "market_native").length);
  const reconciling = Boolean(mirror.reconciling);
  const online = mirror.oneBotOnline !== false;
  const circuitBroken = Boolean(mirror.circuitBroken);

  els.stickerMirrorBar.classList.toggle("circuit-broken", circuitBroken);
  els.stickerMirrorSummary.textContent = `QQ 收藏镜像：${online ? "OneBot 在线" : "OneBot 离线（等待重连）"}${reconciling ? " · 正在全量对账…" : ""}`;
  const pills = [
    `<span class="mirror-pill ready">已同步 ${synced}</span>`,
    `<span class="mirror-pill recognizing">待同步 ${pending}</span>`,
    retryWait > 0 ? `<span class="mirror-pill waiting">等待重试 ${retryWait}</span>` : "",
    failed > 0 ? `<span class="mirror-pill failed">失败 ${failed}</span>` : `<span class="mirror-pill">失败 0</span>`,
    skipped > 0 ? `<span class="mirror-pill">已跳过 ${skipped}</span>` : "",
    marketNative > 0 ? `<span class="mirror-pill native">原生市场 ${marketNative}</span>` : ""
  ].filter(Boolean);
  els.stickerMirrorPills.innerHTML = pills.join("");

  const metaParts = [];
  if (mirror.lastReconcileAt) {
    const s = mirror.lastReconcileSummary;
    const detail = s ? `（认领 ${Number(s.claimed || 0)} · 补回 ${Number(s.healed || 0)} · 清理未登记 ${Number(s.prunedUnregistered || 0)} · 清理黑名单 ${Number(s.prunedExcluded || 0)}）` : "";
    metaParts.push(`上次对账 ${formatTime(mirror.lastReconcileAt)}${detail}`);
  } else {
    metaParts.push("尚未对账（每 30 分钟及重连后自动执行）");
  }
  if (mirror.nextScheduledRetryAt) metaParts.push(`下次自动重试 ${formatTime(mirror.nextScheduledRetryAt)}`);
  if (circuitBroken) metaParts.push(`熔断保护：${mirror.circuitBreakerReason || mirror.lastError || "已中止远程清理"}`);
  else if (mirror.lastError) metaParts.push(`最近提示：${mirror.lastError}`);
  els.stickerMirrorMeta.textContent = metaParts.join(" · ");

  if (els.reconcileStickerFavoritesButton) {
    els.reconcileStickerFavoritesButton.disabled = Boolean(stickerActionSavingId) || reconciling;
    els.reconcileStickerFavoritesButton.textContent = (stickerActionSavingId === "reconcile-favorites" || reconciling) ? "对账中…" : "立即全量对账";
  }
  if (els.retryFailedStickersButton) {
    const actionable = failed + retryWait + skipped;
    els.retryFailedStickersButton.disabled = Boolean(stickerActionSavingId) || actionable === 0;
    els.retryFailedStickersButton.textContent = stickerActionSavingId === "retry-failed" ? "重试中…"
      : failed + retryWait > 0 ? `重试失败项 (${failed + retryWait})`
      : skipped > 0 ? `重试跳过项 (${skipped})` : "重试失败项";
  }
}

function stickerFavoriteBadge(item) {
  const status = item?.favoriteStatus || "pending";
  const retryCount = Number(item?.favoriteRetryCount || 0);
  if (status === "added" || status === "synced") return { label: "QQ已同步", tone: "ready" };
  if (status === "pending") return { label: "待上传", tone: "recognizing" };
  if (status === "syncing") return { label: "同步中", tone: "recognizing" };
  if (status === "retry_wait") return { label: retryCount > 0 ? `等待重试(${retryCount})` : "等待重试", tone: "waiting" };
  if (status === "failed") return { label: "同步失败", tone: "failed" };
  if (status === "skipped_unsupported") return { label: "已跳过", tone: "muted" };
  if (status === "market_native") return { label: "原生市场", tone: "native" };
  return { label: "待同步", tone: "recognizing" };
}

function renderStickerCard(item, candidate, blacklisted = false) {
  const status = blacklisted ? { label: "黑名单", tone: "waiting" } : candidate ? stickerCandidateStatus(item.status) : { label: "已入库", tone: "ready" };
  const favBadge = !candidate && !blacklisted ? stickerFavoriteBadge(item) : null;
  const description = candidate
    ? (item.usage || item.labelError || (item.status === "labeling" ? "正在读取画面并生成使用场景…" : "等待识别…"))
    : item.usage || (blacklisted ? "历史排除记录，暂无备注" : "");
  const imageUrl = stickerImageUrl(item.id, item.lastSeenAt || item.createdAt);
  const cleanup = ({ deleted: "QQ 收藏已清理", absent: "QQ 收藏已核对：不存在", pending: "QQ 收藏待清理", unknown: "QQ 收藏删除未确认", protected: "QQ 收藏冲突保护，未删" })[item.favoriteCleanupStatus] || "QQ 收藏尚未核对";
  const sizeHint = Number(item.size || 0) > 0 ? ` · ${formatBytes(item.size)}` : "";
  const autoCleanHint = blacklisted && item.hasPreview && item.autoCleanPreviewAt ? ` · 缓存保留至 ${formatTime(item.autoCleanPreviewAt)}` : "";
  const counts = blacklisted ? `${item.reason === "curation" ? "自动筛选排除" : item.reason === "ai_rejected" ? "AI 判断不收录" : "手动移入"} · ${cleanup}${autoCleanHint} · 排除后又收到 ${Number(item.receiveCount || 0)} 次` : candidate
    ? `收到 ${Number(item.receiveCount || 0)} 次`
    : `收到 ${Number(item.receiveCount || 0)} 次 · 发送 ${Number(item.sendCount || 0)} 次${sizeHint}`;
  const editing = !candidate && stickerEditingId === item.id;
  const saving = Boolean(stickerActionSavingId);
  const favStatus = item.favoriteStatus || "pending";
  const canRetryFav = !candidate && !blacklisted && (["failed", "retry_wait", "skipped_unsupported"].includes(favStatus) || item.favoriteDescDirty);
  const favNotes = [];
  if (!candidate && !blacklisted) {
    if (item.favoriteError) favNotes.push(`<div class="sticker-favorite-note ${favStatus === "failed" ? "failed" : favStatus === "retry_wait" ? "waiting" : ""}">${escapeHtml(item.favoriteError)}</div>`);
    if (favStatus === "retry_wait" && item.favoriteNextRetryAt) favNotes.push(`<div class="sticker-favorite-note">下次重试：${escapeHtml(formatTime(item.favoriteNextRetryAt))}</div>`);
    if (Number(item.favoriteAutoHealCount || 0) > 0) favNotes.push(`<div class="sticker-favorite-note">已自动补回 QQ 收藏 ${Number(item.favoriteAutoHealCount)} 次</div>`);
  }
  const actions = blacklisted
    ? `<div class="sticker-card-actions"><button class="button ghost" type="button" data-restore-sticker="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>${item.canRestore ? "恢复到表情库" : "解除黑名单"}</button><button class="button danger" type="button" data-forget-sticker="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>彻底删除并忘记</button></div>`
    : candidate ? "" : editing
    ? `<form class="sticker-edit-form" data-sticker-edit-form="${escapeHtml(item.id)}">
        <label for="sticker-usage-${escapeHtml(item.id)}">使用场景备注</label>
        <textarea id="sticker-usage-${escapeHtml(item.id)}" name="usage" rows="3" maxlength="80" required>${escapeHtml(stickerEditDraft)}</textarea>
        <span class="field-note">写清楚适合在什么语境下使用，保存后会同步给 Agent 与 QQ 收藏备注。</span>
        <div class="sticker-edit-actions"><button class="button primary" type="submit" ${saving ? "disabled" : ""}>${saving ? "保存中…" : "保存备注"}</button><button class="button ghost" type="button" data-cancel-sticker-edit ${saving ? "disabled" : ""}>取消</button></div>
      </form>`
    : `<div class="sticker-card-actions">${canRetryFav ? `<button class="button ghost" type="button" data-retry-favorite="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>重试同步</button>` : ""}<button class="button ghost" type="button" data-edit-sticker="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>修改备注</button><button class="button ghost" type="button" data-trash-sticker="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>移入回收站</button><button class="button danger" type="button" data-blacklist-sticker="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>移入黑名单</button></div>`;
  const badgesHtml = `<div class="sticker-card-badges"><span class="sticker-state ${status.tone}">${escapeHtml(status.label)}</span>${favBadge ? `<span class="sticker-state ${favBadge.tone}">${escapeHtml(favBadge.label)}</span>` : ""}${item.favoriteDescDirty ? '<span class="sticker-state waiting">备注待同步</span>' : ""}</div>`;
  return `<article class="sticker-card ${candidate ? "candidate" : ""}" data-sticker-id="${escapeHtml(item.id)}">
    <div class="sticker-preview">${blacklisted && !item.hasPreview ? `<span class="sticker-preview-placeholder">${item.filesCleanedAt ? "本地文件已清理<br>仍在黑名单中；解除后等下次收到恢复" : "旧记录暂无预览<br>仍保留黑名单和备注"}</span>` : `<img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(description || "待识别表情")}" loading="${candidate ? "eager" : "lazy"}" />`}</div>
    <div class="sticker-card-body">
      <div class="sticker-card-meta">${badgesHtml}<time>${escapeHtml(formatTime(item.lastSeenAt || item.excludedAt || item.createdAt))}</time></div>
      <p>${escapeHtml(description || "等待识别…")}</p>
      ${favNotes.join("")}
      <small>${escapeHtml(counts)} · ${escapeHtml(item.id)}</small>
      ${actions}
    </div>
  </article>`;
}

function renderTrashStickerCard(item) {
  const imageUrl = stickerImageUrl(item.id, item.trashedAt || item.id);
  const saving = Boolean(stickerActionSavingId);
  const remainDays = Number(item.remainingDays || 0);
  const remainText = remainDays > 0 ? `剩余 ${remainDays} 天` : "即将到期清理";
  const cleanup = ({ deleted: "QQ 收藏已清理", absent: "QQ 收藏已核对：不存在", pending: "QQ 收藏待清理", protected: "QQ 收藏冲突保护" })[item.favoriteCleanupStatus] || "待对账清理 QQ 收藏";
  const sizeHint = Number(item.size || 0) > 0 ? ` · ${formatBytes(item.size)}` : "";
  return `<article class="sticker-card" data-sticker-id="${escapeHtml(item.id)}">
    <div class="sticker-preview">${item.hasPreview === false ? '<span class="sticker-preview-placeholder">暂无预览图</span>' : `<img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(item.usage || "回收站表情")}" loading="lazy" />`}</div>
    <div class="sticker-card-body">
      <div class="sticker-card-meta"><div class="sticker-card-badges"><span class="sticker-state waiting">回收站</span><span class="sticker-state muted">${escapeHtml(remainText)}</span></div><time>${escapeHtml(formatTime(item.trashedAt))}</time></div>
      <p>${escapeHtml(item.usage || "暂无备注")}</p>
      <div class="sticker-favorite-note">到期自动清理：${escapeHtml(formatTime(item.purgeAt))} · ${escapeHtml(cleanup)}</div>
      <small>${escapeHtml(item.id)}${escapeHtml(sizeHint)}</small>
      <div class="sticker-card-actions"><button class="button primary" type="button" data-restore-trash="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>还原</button><button class="button danger" type="button" data-purge-trash="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>彻底删除</button><button class="button ghost" type="button" data-blacklist-sticker="${escapeHtml(item.id)}" ${saving ? "disabled" : ""}>移入黑名单</button></div>
    </div>
  </article>`;
}

function stickerCandidateStatus(value) {
  return ({
    awaiting_ai: { label: "等待识别", tone: "waiting" },
    labeling: { label: "识别中", tone: "recognizing" },
    ready_to_commit: { label: "等待入库", tone: "waiting" },
    label_failed: { label: "识别失败", tone: "failed" }
  })[value] || { label: "处理中", tone: "waiting" };
}

function stickerTimestamp(item) {
  return Date.parse(item?.lastSeenAt || item?.excludedAt || item?.createdAt || 0) || 0;
}

function stickerImageUrl(id, version) {
  const token = localStorage.getItem("wbqq-hub-token") || "";
  const parameters = new URLSearchParams();
  if (version) parameters.set("v", String(version));
  if (token) parameters.set("access_token", token);
  const query = parameters.toString();
  return `${HUB}/api/qq/stickers/${encodeURIComponent(id)}/image${query ? `?${query}` : ""}`;
}

function allItems() {
  const qq = state?.qq || {};
  return [
    ...Object.values(qq.groups || {}).map((data) => ({ key: `group:${data.targetId || data.groupId}`, kind: "group", data })),
    ...Object.values(qq.privateChats || {}).map((data) => ({ key: `private:${data.targetId || data.userId}`, kind: "private", data })),
    ...Object.values(qq.sourceGroups || {}).map((data) => ({ key: `source:${data.groupId}`, kind: "source", data }))
  ];
}

function isItemBusy(item) {
  const data = item?.data || null;
  if (!data || item.kind === "source") return false;
  const active = getActiveReply(data);
  return Boolean(data.busy || active.running || data.qzoneActivity || isSpeakerGreetingBusy(data));
}

function renderNavigation(all) {
  const query = els.conversationSearch.value.trim().toLowerCase();
  const visible = all.filter((item) => !query || `${itemName(item)} ${item.data.targetId || item.data.groupId}`.toLowerCase().includes(query));
  const groups = visible.filter((item) => item.kind === "group");
  const privateChats = visible.filter((item) => item.kind === "private");
  const sources = visible.filter((item) => item.kind === "source");
  els.groupCount.textContent = String(all.length);
  els.agentGroupCount.textContent = String(groups.length);
  els.sourceCount.textContent = String(sources.length);
  const signature = JSON.stringify([query, state?.agentDispatch?.enabled, visible.map((item) => [item.key, itemName(item), item.data.busy, item.data.replyEnabled, item.data.pendingCount, item.data.retainedCount, item.data.visibleCount, item.data.pendingSubscriberCount, item.data.failedSubscriberCount, item.data.lastError, item.data.failedDelivery?.failedAt, item.data.activeReply?.running, item.data.activeReply?.status, item.data.activeReply?.error, item.data.diagnostics?.stage, item.data.qzoneActivity, item.data.speakerGreetingActivity, item.data.contextLink, item.data.contextQueue, item.data.threadLock?.status, item.data.subscriptions?.length, failedSubscriptionsForTarget(item.data).map((sub) => [sub.id, sub.state?.lastError, sub.state?.lastErrorAt]), item.key === selectedKey])]);
  if (signature === navigationSignature) return;
  navigationSignature = signature;
  els.groupList.innerHTML = groups.length ? groups.map(renderNavigationButton).join("") : `<p class="empty compact">${query ? "没有匹配群聊" : "尚未配置 Agent 群"}</p>`;
  els.privateList.innerHTML = privateChats.length ? privateChats.map(renderNavigationButton).join("") : '<p class="empty compact">尚未配置 Agent 私聊</p>';
  els.sourceList.innerHTML = sources.length ? sources.map(renderNavigationButton).join("") : '<p class="empty compact">添加订阅后会显示通知源</p>';
}

function renderNavigationButton(item) {
  const data = item.data;
  const selected = item.key === selectedKey;
  let status = "空闲";
  let tone = "idle";
  if (item.kind === "source") {
    status = data.failedSubscriberCount ? "需重试" : data.pendingSubscriberCount ? `${data.pendingSubscriberCount} 待完成` : "只读";
    tone = data.failedSubscriberCount ? "error" : data.pendingSubscriberCount ? "pending" : "idle";
  } else if (data.qzoneActivity) {
    status = qzoneActivityShort(data.qzoneActivity);
    tone = "running";
  } else if (data.replyEnabled === false) {
    status = "不回复";
    tone = "idle";
  } else if (data.activeReply?.uploading) {
    status = "传文件";
    tone = "running";
  } else if (data.activeReply?.waiting) {
    status = "接话运行中";
    tone = "running";
  } else if (data.activeReply?.running || data.busy) {
    status = "回复中";
    tone = "running";
  } else if (data.lastError) {
    status = "异常";
    tone = "error";
  } else if (["external_writer", "error"].includes(data.threadLock?.status)) {
    status = data.threadLock.status === "external_writer" ? "被占用" : "未锁定";
    tone = "error";
  } else if (data.pendingTrigger?.reason === "mention") {
    status = "待处理";
    tone = "attention";
  } else if (data.pendingCount > 0) {
    status = String(data.pendingCount);
    tone = "pending";
  }
  if (item.kind !== "source") ({ short: status, tone } = conversationStatus(data, state));
  const subtitle = item.kind === "group" ? `群 ${data.targetId}` : item.kind === "private" ? `私聊 ${data.targetId}` : `来源群 ${data.groupId}`;
  const rowButton = `
    <button class="group-button ${selected ? "selected" : ""}" type="button" data-target-key="${escapeHtml(item.key)}" ${selected ? 'aria-current="true"' : ""}>
      <span class="group-copy"><strong>${escapeHtml(itemName(item))}</strong><small>${escapeHtml(subtitle)}</small></span>
      <span class="group-status ${tone}">${escapeHtml(status)}</span>
    </button>`;
  if (item.kind === "source") return rowButton;
  const busyOrLinked = isItemBusy(item) || Boolean(data.contextLink);
  const deleteTitle = data.contextLink ? "请先解除共享上下文关联，再删除会话" : isItemBusy(item) ? "会话运行中，暂不可删除" : "删除会话并清理工作目录与记录";
  return `
    <div class="group-row ${selected ? "selected" : ""}">
      ${rowButton}
      <button class="row-delete-btn" type="button" data-delete-target-key="${escapeHtml(item.key)}" title="${escapeHtml(deleteTitle)}" aria-label="删除 ${escapeHtml(itemName(item))}" ${busyOrLinked ? "disabled" : ""}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m-1 0v14H9V6h6Z" /></svg>
      </button>
    </div>`;
}

function qzoneActivityShort(activity) {
  if (activity.stage === "queued") return "动态排队";
  if (activity.kind === "post") return "发动态";
  return ({ checking: "检查动态", reading: "看动态", interacting: "动态互动" })[activity.stage] || "看动态";
}

function qzoneActivityDetail(activity) {
  if (activity.stage === "queued") return activity.kind === "post" ? "定时发动态已排队，等待当前任务结束" : "好友动态检查已排队，等待当前任务结束";
  if (activity.kind === "post") return `${agentName()}正在决定是否发布 QQ 空间动态`;
  if (activity.stage === "checking") return activity.manual ? `${agentName()}正在读取 QQ 好友动态` : "正在检查是否有新好友动态；没有新动态就不会启动 AI";
  if (activity.manual) return activity.stage === "interacting" ? `${agentName()}正在决定是否点赞或评论刚读到的动态` : `${agentName()}正在查看 QQ 好友动态${activity.total ? ` · 已读取 ${activity.total} 条` : ""}`;
  const count = activity.total > 0 ? ` · 已查看 ${activity.processed || 0} / ${activity.total} 条` : "";
  return activity.stage === "interacting"
    ? `${agentName()}正在决定是否点赞或评论${count}`
    : `${agentName()}正在查看 QQ 好友动态${count}`;
}

function renderServices() {
  const dispatchEnabled = state?.agentDispatch?.enabled !== false;
  els.agentDispatchToggle.checked = dispatchEnabled;
  els.agentDispatchLabel.textContent = dispatchEnabled ? "Agent 已开启" : "Agent 已暂停";
  els.hubStatus.textContent = maintenance?.hub ? "运行中" : "未知";
  renderQQLoginStatus();
  const active = state?.qq?.activeTargets || [];
  els.engineStatus.textContent = !dispatchEnabled ? "已暂停 · 仅记录消息" : active.length ? `${active.length} 个会话处理中` : "空闲";
}

function renderQQLoginStatus() {
  const status = qqLoginStatus ?? maintenance?.oneBot;
  els.oneBotStatus.textContent = status?.ok ? `${status.login?.nickname || "QQ"} 在线` : (status?.error || "离线");
}

async function pollQQLoginStatus() {
  try {
    qqLoginStatus = await api("/api/qq/login-status", { cache: "no-store", signal: AbortSignal.timeout(5000) });
  } catch {
    qqLoginStatus = { ok: false };
  }
  renderQQLoginStatus();
  setTimeout(pollQQLoginStatus, document.hidden || qqLoginStatus.ok ? 10000 : 2000);
}

function renderSelected(item) {
  const data = item?.data || null;
  const source = item?.kind === "source";
  const editableTarget = Boolean(item && !source);
  const active = source ? { running: false } : getActiveReply(data);
  const busy = isItemBusy(item);
  const replyEnabled = data?.replyEnabled !== false;
  els.returnToChatButton.hidden = !item;
  els.settingsButton.disabled = !item;
  els.replyControl.hidden = !editableTarget;
  els.replyEnabledToggle.checked = replyEnabled;
  els.replyEnabledToggle.disabled = replySwitchSaving;
  els.replyEnabledLabel.textContent = replyEnabled ? "允许回复" : "不回复";
  els.replyEnabledHint.textContent = !replyEnabled ? "消息继续记录" : state?.agentDispatch?.enabled === false ? "总开关已暂停" : "仅影响当前会话";
  if (els.headerResetButton) {
    els.headerResetButton.hidden = !editableTarget;
    els.headerResetButton.disabled = !editableTarget || busy || Boolean(data?.contextLink);
    els.headerResetButton.title = data?.contextLink ? "请先解除共享上下文关联，再新建独立私聊会话" : "清空当前会话工作目录、聊天记录与上下文并新建会话";
  }
  if (els.headerDeleteButton) {
    els.headerDeleteButton.hidden = !editableTarget;
    els.headerDeleteButton.disabled = !editableTarget || busy || Boolean(data?.contextLink);
    els.headerDeleteButton.title = data?.contextLink ? "请先解除共享上下文关联，再删除会话" : busy ? "会话运行中，暂不可删除" : "删除会话并清理工作目录与记录";
  }
  els.sessionDetails.hidden = !editableTarget;
  els.deleteTargetButton.disabled = !editableTarget || busy || Boolean(data?.contextLink);
  els.deleteTargetHint.textContent = busy
    ? "请先终止或等待当前任务完成，再删除会话。"
    : data?.contextLink
      ? "请先在「参数」页解除共享上下文关联，再删除此会话。"
      : "移出白名单，彻底清理工作目录、聊天记录、缓存媒体与 WorkBuddy 历史，不退群、不删好友。";
  els.agentSettingsDetails.hidden = !editableTarget;
  els.personaDetails.hidden = false;
  els.subscriptionDetails.hidden = !editableTarget;
  if (els.inspectorEmptyState) {
    els.inspectorEmptyState.hidden = editableTarget;
    if (source) {
      els.inspectorEmptyState.textContent = "只读通知源展示通知和订阅投递进度。会话参数与订阅设置位于对应群聊或私聊的详情。";
    } else {
      els.inspectorEmptyState.textContent = "请从会话列表选择一个群聊或私聊。";
    }
  }
  for (const btn of [els.inspectorTabBtnConfig, els.inspectorTabBtnSubscriptions, els.inspectorTabBtnSession, els.inspectorTabBtnDiagnostics]) {
    if (btn) btn.disabled = !editableTarget;
  }
  setInspectorTab(inspectorActiveTab, { fetchDiagnostics: false, activeTarget: editableTarget });
  const effectiveThreadId = data?.contextLink?.threadId || data?.threadId;
  els.threadId.textContent = source ? "只读来源" : (effectiveThreadId || "尚未创建");
  els.threadId.title = data?.contextLink ? `共享群聊会话；搁置的私聊：${data.contextLink.parkedThreadId || "尚未创建"}` : effectiveThreadId || "";
  els.resetButton.disabled = !editableTarget || busy || Boolean(data?.contextLink);
  els.resetButton.title = data?.contextLink ? "先解除上下文关联，再新建独立私聊会话；群聊会话请在群聊设置中操作。" : "清空当前会话工作目录、聊天记录与上下文并新建会话";
  els.threadLockState.textContent = source ? "不适用" : formatThreadLock(data?.threadLock);
  els.threadLockState.title = data?.threadLock?.error || "";
  els.threadCreatedAt.textContent = source ? "—" : formatTime(data?.threadCreatedAt);
  els.lastActivityAt.textContent = formatTime(data?.lastActivityAt);
  els.pendingCount.textContent = String(source ? (data?.visibleCount || 0) : (data?.pendingCount || 0));
  els.workerState.textContent = source ? "不运行" : conversationStatus(data, state).short;
  els.triggerState.textContent = source ? "禁止触发" : formatTrigger(data?.pendingTrigger?.reason);
  els.selectedGroupId.textContent = !item ? "QQ AGENT" : item.kind === "group" ? `AGENT 群 · ${data.targetId}` : item.kind === "private" ? `AGENT 私聊 · ${data.targetId}` : `只读通知源 · ${data.groupId}`;
  els.selectedGroupName.textContent = item ? itemName(item) : "选择一个会话";
  if (!item) els.activityStatus.textContent = "尚未配置可查看的会话";
  else if (source) els.activityStatus.textContent = data.pendingSubscriberCount
    ? `${data.pendingSubscriberCount} / ${data.subscriptionCount || 0} 个订阅会话尚未完成；全部送达后才清理来源消息`
    : `${data.subscriptionCount || 0} 个会话订阅 · 当前没有待发送通知`;
  else if (!replyEnabled) els.activityStatus.textContent = "本会话不回复 · 消息继续记录，重新开启后继续处理";
  else if (state?.agentDispatch?.enabled === false) els.activityStatus.textContent = "总开关已暂停 · 消息继续记录";
  else if (data.qzoneActivity) els.activityStatus.textContent = qzoneActivityDetail(data.qzoneActivity);
  else if (active.uploading) els.activityStatus.textContent = active.text || "QQ 正在上传文件…";
  else if (active.waiting) els.activityStatus.textContent = "接话运行中 · 新消息立即续接，连续两分钟无人发消息后结束";
  else if (active.running) els.activityStatus.textContent = active.trigger === "subscription_auto" ? "WorkBuddy 正在整理自动通知…" : active.trigger === "qzone-feed" ? `${agentName()}正在查看 QQ 好友动态…` : active.trigger === "qzone-post" ? `${agentName()}正在处理 QQ 空间发布…` : "WorkBuddy 正在回复…";
  else if (data.threadLock?.status === "external_writer") els.activityStatus.textContent = "会话被其他写入端占用，网关会自动重试";
  else if (data.threadLock?.status === "error") els.activityStatus.textContent = "会话暂未锁定，网关会自动重试";
  else if (data.lastError || active.error) els.activityStatus.textContent = "本次回复失败，消息仍保留";
  else if (data.pendingCount > 0) els.activityStatus.textContent = `${data.pendingCount} 条消息等待处理`;
  else els.activityStatus.textContent = "消息已处理完毕";
  if (item && !source) els.activityStatus.textContent = conversationStatus(data, state).detail;
  const targetErrors = editableTarget ? collectTargetErrors(data) : collectTargetErrors(null);
  const failedSubCount = targetErrors.failedSubscriptions.length;
  els.inspectorTabBtnSubscriptions?.classList.toggle("has-error", failedSubCount > 0);
  if (els.subscriptionErrorBadge) {
    els.subscriptionErrorBadge.hidden = failedSubCount === 0;
    els.subscriptionErrorBadge.textContent = `!${failedSubCount}`;
    els.subscriptionErrorBadge.title = `${failedSubCount} 个订阅处理失败`;
    els.subscriptionErrorBadge.setAttribute("aria-label", `${failedSubCount} 个订阅处理失败`);
  }
  const hasVisibleErrors = editableTarget && targetErrors.hasErrors && !active.running;
  const targetRetrying = editableTarget && retryingTargetKey === item.key;
  if (els.retryButton) {
    els.retryButton.classList.toggle("retry-prominent", hasVisibleErrors);
    els.retryButton.classList.toggle("ghost", !hasVisibleErrors);
    els.retryButton.disabled = !editableTarget || active.running || targetRetrying;
    els.retryButton.setAttribute("aria-busy", String(targetRetrying));
    els.retryButton.textContent = targetRetrying ? "正在重试…" : hasVisibleErrors ? "立即重试" : "重试待处理消息";
  }
  renderStickyErrorBanner(item, targetErrors, { visible: hasVisibleErrors, retrying: targetRetrying });
  els.cancelButton.hidden = source || !item;
  els.cancelButton.disabled = !active.running && !isSpeakerGreetingBusy(data);
  els.composer.hidden = source || !item;
  els.sendButton.disabled = !item || source;
  els.promptInput.disabled = !item || source;
  if (editableTarget) setComposerPlaceholder(item);
}

function renderDiagnostics(item) {
  els.settingsTargetName.textContent = item ? `${itemName(item)}${item.kind === "source" ? " · 只读来源" : ""}` : "当前会话操作栏";
  els.diagnosticsDetails.hidden = !item || item.kind === "source";
  const data = item?.data?.diagnostics;
  const number = (value) => Number.isFinite(value) ? value.toLocaleString() : "未提供";
  const metrics = [
    ["模型启动次数", data?.requests], ["本轮 QQ 工具调用", data?.toolCalls],
    ["输入（SDK）", data?.usage?.inputTokens], ["缓存读取（SDK）", data?.usage?.cachedTokens],
    ["缓存写入（SDK）", data?.usage?.cacheCreationTokens],
    ["输出 token", data?.usage?.outputTokens], ["SDK 轮次", data?.usage?.modelCalls],
    ["本轮消息字符", data?.inputChars], ["视觉图片数", data?.imageCount]
  ];
  els.usageSummary.innerHTML = metrics.map(([label, value]) => `<div><span>${label}</span><strong>${number(value)}</strong></div>`).join("");
  if (data?.firstTextMs !== null && Number.isFinite(data?.firstTextMs)) els.usageSummary.insertAdjacentHTML("beforeend", `<div><span>首段模型文字</span><strong>${(data.firstTextMs / 1000).toFixed(1)} 秒</strong></div>`);
  const key = `${item?.key}:${data?.requests || 0}:${data?.finishedAtMs ?? "running"}`;
  if (key !== inputPreviewKey) {
    inputPreviewKey = key;
    els.turnInputPreview.textContent = data?.stage === "complete"
      ? "本轮已正常完成，输入正文已清理；会话上下文由 WorkBuddy 保存。"
      : "运行期间可查看本轮提交内容；正常完成后立即清理，不积累聊天历史。";
    if (inspectorActiveTab === "diagnostics" && isInspectorVisible() && item && item.kind !== "source") {
      loadInputPreview();
    }
  }
}

async function loadInputPreview() {
  const item = currentTarget();
  if (!item) return;
  const key = inputPreviewKey;
  try {
    const segment = item.kind === "private" ? "private" : "groups";
    const result = await api(`/api/qq/${segment}/${encodeURIComponent(item.data.targetId)}/diagnostics`);
    if (key !== inputPreviewKey) return;
    els.turnInputPreview.textContent = result.diagnostics?.inputPreview
      ? `${result.diagnostics.inputPreview}${result.diagnostics.inputTruncated ? "\n（预览限 32000 字符，真实输入未截断）" : ""}`
      : result.diagnostics?.stage === "complete"
        ? "本轮已正常完成，输入正文已清理；会话上下文由 WorkBuddy 保存。"
        : "尚无本轮模型输入记录。";
  } catch (error) { if (key === inputPreviewKey) els.turnInputPreview.textContent = error.message; }
}

function renderAgentSettings(item) {
  if (!item || item.kind === "source") return;
  const data = item.data;
  renderContextLink(item);
  const config = data.agentConfig || {
    model: state?.ai?.model,
    reasoningEffort: state?.ai?.reasoningEffort,
    contextTokenLimit: state?.ai?.autoCompactTokenLimit,
    workingMode: "agent",
    permissionMode: "workspaceWrite",
    calendarRemindersEnabled: true,
    homeAssistantPermission: "owner",
    speakerGreetings: []
  };
  const modelConfig = data.contextLink ? data.effectiveAgentConfig || config : config;
  const model = modelInfo(modelConfig.model);
  els.agentSettingsSummary.textContent = `${data.contextLink ? "共享群 · " : ""}${permissionModeLabel(config.permissionMode)} · ${model?.displayName || modelConfig.model || "默认"} · ${effortLabel(modelConfig.reasoningEffort)} · 自动化${config.calendarRemindersEnabled === false ? "关" : "开"}`;
  const nextSignature = JSON.stringify([item.key, config, modelConfig, data.contextLink, data.botRole, data.isBotGroupAdmin, state?.ai?.availableModels, state?.ai?.modelCatalogSource, state?.ai?.modelCatalogUpdatedAt, state?.ai?.contextTokenOptions, state?.ai?.permissionModeOptions, state?.ai?.homeAssistantPermissionOptions]);
  const nextContextKey = `${item.key}:${data.contextLink?.groupId || ""}`;
  if ((!settingsDirty || settingsContextKey !== nextContextKey) && settingsSignature !== nextSignature) {
    populateModelOptions(modelConfig.model);
    populateEffortOptions(modelConfig.reasoningEffort);
    populateContextOptions(modelConfig.contextTokenLimit);
  }
  settingsContextKey = nextContextKey;
  if (!settingsDirty && settingsSignature !== nextSignature) {
    populatePermissionOptions(config.permissionMode, item.kind);
    els.agentCalendarRemindersEnabled.checked = config.calendarRemindersEnabled !== false;
    populateHomeAssistantPermissionOptions(config.homeAssistantPermission || "owner", item.kind);
    els.agentGroupEssenceEnabled.checked = config.groupEssenceEnabled === true;
    els.agentGroupMuteEnabled.checked = config.groupMuteEnabled === true;
    els.speakerGreetingRows.replaceChildren();
    for (const plan of config.speakerGreetings || []) appendSpeakerGreetingRow(plan);
    settingsSignature = nextSignature;
  }
  updateParameterExplanation(item);
  renderModelCatalogMeta();
  const busy = Boolean(settingsSavingKey === item.key || contextLinkDrafts.get(item.key)?.saving || data.busy || data.activeReply?.running || isSpeakerGreetingBusy(data));
  for (const control of [els.agentModel, els.agentReasoningEffort, els.agentContextTokenLimit]) control.disabled = busy || Boolean(data.contextLink);
  els.agentPermissionMode.disabled = busy;
  els.agentCalendarRemindersEnabled.disabled = busy;
  els.agentHomeAssistantPermission.disabled = busy;
  const isGroupTarget = item.kind === "group";
  els.groupAdminPermissions.hidden = !isGroupTarget;
  if (isGroupTarget) {
    const botIsAdmin = data.isBotGroupAdmin === true || data.botRole === "admin" || data.botRole === "owner";
    els.groupBotRoleBadge.textContent = data.botRole === "owner" ? "群主"
      : data.botRole === "admin" ? "管理员"
      : data.botRole === "member" ? "普通成员"
      : "未检测";
    els.agentGroupEssenceEnabled.disabled = busy || (!botIsAdmin && !els.agentGroupEssenceEnabled.checked);
    els.agentGroupMuteEnabled.disabled = busy || (!botIsAdmin && !els.agentGroupMuteEnabled.checked);
    els.groupAdminPermissionsHint.textContent = botIsAdmin
      ? "机器人已是本群管理员；开启后将自动写入系统提示词，引导机器人按需设精华或对违反公序良俗的成员酌情禁言。"
      : "当前机器人不是本群管理员，无法开启群管自主权限；在 QQ 设为管理员后刷新即可解锁。";
  }
  const greetingAvailable = maintenance?.homeAssistant?.speakerReady ?? (state?.ai?.speakerGreetingsAvailable === true);
  const homeEnabled = els.agentHomeAssistantPermission.value !== "disabled";
  els.speakerGreetingSettings.disabled = busy;
  for (const toggle of els.speakerGreetingRows.querySelectorAll(".greeting-enabled")) {
    toggle.disabled = (!greetingAvailable || !homeEnabled) && !toggle.checked;
  }
  els.speakerGreetingsHint.textContent = !greetingAvailable
    ? "小爱发言尚未配置，可以先保存停用的播报计划。"
    : !homeEnabled ? "开启智能家居与小爱发言权限后，计划才会播报。"
    : `按北京时间播报。天气${state?.ai?.speakerWeatherCity ? `使用${state.ai.speakerWeatherCity}当天预报` : "地点尚未配置"}。修改后请保存会话参数。`;
  const savingConfig = settingsSavingKey === item.key;
  els.agentSettingsActions.hidden = !settingsDirty && !savingConfig;
  els.discardAgentSettingsButton.disabled = savingConfig;
  els.saveAgentSettingsButton.disabled = busy || !settingsDirty;
  els.saveAgentSettingsButton.textContent = savingConfig ? "保存中…" : "保存修改";
  els.agentSettingsHint.textContent = busy
    ? "会话运行中暂不能修改权限；请先立即终止，或等待本轮结束。未保存的选择会保留。"
    : data.contextLink ? "模型、思考强度和压缩阈值继承关联群聊，请前往该群更改；下方权限只影响当前私聊。"
    : item.kind === "group" && els.agentPermissionMode.value === "dangerFullAccess"
        ? `家居权限保存后立即生效；其他参数下轮生效。当前群的所有成员都能通过${agentName()}操作本机和发送本机文件。`
        : "家居权限保存后立即生效；其他参数从下一轮起生效，历史 thread 不变。";
}

const greetingWeekdays = [[1, "一"], [2, "二"], [3, "三"], [4, "四"], [5, "五"], [6, "六"], [0, "日"]];

function appendSpeakerGreetingRow(plan) {
  const row = document.createElement("div");
  row.className = "speaker-greeting-row";
  row.dataset.planId = plan.id;
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", `${plan.time || "新建"}播报计划`);
  row.innerHTML = `
    <div class="speaker-greeting-row-header">
      <label>播报时间 <input class="greeting-time" type="time" value="${escapeHtml(plan.time)}" required /></label>
      <button type="button" class="button greeting-remove" aria-label="删除这条播报">删除</button>
    </div>
    <div class="greeting-days" role="group" aria-label="播报星期">
      ${greetingWeekdays.map(([day, name]) => `<label><input type="checkbox" value="${day}" aria-label="星期${name}" ${plan.days.includes(day) ? "checked" : ""} /><span>${name}</span></label>`).join("")}
    </div>
    <label class="settings-switch"><strong>启用计划</strong><input class="greeting-enabled" type="checkbox" role="switch" ${plan.enabled ? "checked" : ""} /></label>
    <label class="settings-switch"><strong>播报天气和穿衣建议</strong><input class="greeting-weather" type="checkbox" role="switch" ${plan.weather ? "checked" : ""} /></label>`;
  els.speakerGreetingRows.append(row);
  return row;
}

function speakerGreetingDraft() {
  return [...els.speakerGreetingRows.children].map((row) => ({
    id: row.dataset.planId,
    time: row.querySelector(".greeting-time").value,
    days: [...row.querySelectorAll(".greeting-days input:checked")].map((day) => Number(day.value)),
    enabled: row.querySelector(".greeting-enabled").checked,
    weather: row.querySelector(".greeting-weather").checked
  }));
}

function renderContextLink(item) {
  const data = item.data;
  const link = data.contextLink;
  const linkedCount = data.contextQueue?.linkedPrivateIds?.length || 0;
  els.contextLinkForm.hidden = item.kind !== "private";
  els.sharedContextInfo.hidden = !link && !linkedCount;
  els.sharedContextInfo.textContent = link
    ? `正在共享：${link.groupName || link.groupId}（群 ${link.groupId}）。原私聊会话已搁置：${link.parkedThreadId || "尚未创建"}。模型参数继承群聊，消息按渠道独立读取和发送。`
    : linkedCount ? `已有 ${linkedCount} 个私聊共用本群上下文和工作区；各渠道消息独立，触发任务共用顺序队列。` : "";
  if (item.kind !== "private") return;
  const currentGroupId = String(link?.groupId || "");
  const draft = contextLinkDrafts.get(item.key) || { groupId: currentGroupId, dirty: false, saving: false, message: "", error: false };
  contextLinkDrafts.set(item.key, draft);
  if (!draft.dirty && !draft.saving) draft.groupId = currentGroupId;
  const groups = Object.values(state?.qq?.groups || {});
  const groupIds = new Set(groups.map((group) => String(group.targetId || group.groupId)));
  const options = '<option value="">独立私聊</option>' + groups.map((group) => {
    const id = String(group.targetId || group.groupId);
    return `<option value="${escapeHtml(id)}">${escapeHtml(group.groupName || id)} · ${escapeHtml(id)}</option>`;
  }).join("") + (draft.groupId && !groupIds.has(draft.groupId) ? `<option value="${escapeHtml(draft.groupId)}" disabled>群 ${escapeHtml(draft.groupId)}（当前不可用）</option>` : "");
  if (els.contextLinkGroup.innerHTML !== options) els.contextLinkGroup.innerHTML = options;
  els.contextLinkGroup.value = draft.groupId;
  const busy = Boolean(settingsSavingKey === item.key || data.busy || data.activeReply?.running || data.qzoneActivity || isSpeakerGreetingBusy(data) || data.contextQueue?.active || data.contextQueue?.queued?.length);
  els.contextLinkGroup.disabled = draft.saving;
  els.contextLinkActions.hidden = !draft.dirty && !draft.saving;
  els.discardContextLinkButton.disabled = draft.saving;
  els.saveContextLinkButton.disabled = draft.saving || busy || !draft.dirty || Boolean(draft.groupId && !groupIds.has(draft.groupId));
  els.saveContextLinkButton.textContent = draft.saving ? "保存中…" : "保存修改";
  els.contextLinkForm.setAttribute("aria-busy", String(draft.saving));
  els.contextLinkHint.textContent = busy
    ? "相关会话有运行或排队任务，请先终止相关任务，或等待队列结束后保存。未保存的选择会保留。"
    : "解绑后恢复原私聊会话；已进入群上下文的私聊内容无法从群会话中抹除。文件、家居和通知自动化权限仍按各渠道单独设置。";
  els.contextLinkStatus.textContent = draft.message;
  els.contextLinkStatus.className = `form-status${draft.error ? " error" : ""}`;
}

function renderPersona(item) {
  const persona = state?.persona || {};
  els.personaSummary.textContent = `${agentName()} · 所有会话共用`;
  if (!personaNameDirty && els.personaNameInput.value !== agentName()) els.personaNameInput.value = agentName();
  els.savePersonaNameButton.disabled = !personaNameDirty;
  const active = persona.catchphrases || [];
  const signature = JSON.stringify(active);
  if (!personaCatchphraseDirty && signature !== personaCatchphraseSignature) {
    els.personaCatchphraseRows.innerHTML = active.map((entry, index) => catchphraseRow(entry, index)).join("") || '<p class="field-note">当前没有口头禅。可以添加，或保存空列表以清除已生效的口头禅。</p>';
    personaCatchphraseSignature = signature;
  }
  els.personaCatchphraseStatus.textContent = `已保存 ${active.length} 条`;
  els.savePersonaCatchphraseButton.disabled = !personaCatchphraseDirty;
  els.addPersonaCatchphraseButton.disabled = els.personaCatchphraseRows.querySelectorAll(".persona-catchphrase-row").length >= 20;
  els.personaPromptPreview.textContent = persona.promptPreview || "—";
  if (els.personaPortabilityBadge) {
    els.personaPortabilityBadge.textContent = persona.isImported ? "已导入人格" : "基础配置";
  }
  if (els.resetPersonaButton) {
    els.resetPersonaButton.hidden = !persona.isImported;
  }
}

function catchphraseRow(entry = { text: "", when: "" }, index = 0) {
  return `<div class="persona-catchphrase-row">
    <div class="persona-catchphrase-row-head"><span>口头禅 ${index + 1}</span><button class="button ghost" type="button" data-remove-catchphrase="${index}" aria-label="删除口头禅 ${index + 1}">删除</button></div>
    <label>短句<input name="catchphraseText" value="${escapeHtml(entry.text)}" maxlength="40" required placeholder="例如：这么好" /></label>
    <label>使用场景<input name="catchphraseWhen" value="${escapeHtml(entry.when)}" maxlength="240" required placeholder="什么时候自然地说这句" /></label>
  </div>`;
}

function renderStickerLabelSettings() {
  const labeling = state?.qq?.stickers?.labeling || { model: "hy3" };
  const model = modelInfo(labeling.model);
  els.stickerLabelSummary.textContent = `${model?.displayName || labeling.model || "hy3"} · 两项共用`;
  const nextSignature = JSON.stringify([labeling.model, state?.ai?.availableModels, state?.ai?.modelCatalogSource, state?.ai?.modelCatalogUpdatedAt]);
  if (!stickerLabelDirty && stickerLabelSignature !== nextSignature) {
    const models = [...(state?.ai?.availableModels || [])];
    if (labeling.model && !models.some((item) => item.model === labeling.model)) {
      models.unshift({ model: labeling.model, displayName: `${labeling.model}（当前已保存）` });
    }
    els.stickerLabelModel.innerHTML = models
      .map((item) => `<option value="${escapeHtml(item.model)}">${escapeHtml(item.displayName || item.model)}</option>`)
      .join("");
    els.stickerLabelModel.value = labeling.model || models[0]?.model || "";
    stickerLabelSignature = nextSignature;
  }
  renderModelCatalogMeta();
  els.saveStickerLabelButton.disabled = !stickerLabelDirty;
}

function modelCatalogSummaryText() {
  const ai = state?.ai || {};
  const count = Array.isArray(ai.availableModels) ? ai.availableModels.length : 0;
  const minutes = Math.max(1, Number(ai.modelCatalogAutoRefreshMinutes || 30));
  if (ai.modelCatalogSource === "live") {
    const updatedLabel = ai.modelCatalogUpdatedAt ? formatTime(ai.modelCatalogUpdatedAt) : "";
    return updatedLabel
      ? `每 ${minutes} 分钟自动更新 · ${count} 个可用 · ${updatedLabel} 同步`
      : `每 ${minutes} 分钟自动更新 · ${count} 个可用`;
  }
  return "当前为兜底列表 · 将自动探测最新模型";
}

function renderModelCatalogMeta() {
  const text = modelCatalogSummaryText();
  if (els.agentModelCatalogMeta) els.agentModelCatalogMeta.textContent = text;
  if (els.stickerModelCatalogMeta) els.stickerModelCatalogMeta.textContent = text;
  for (const btn of document.querySelectorAll("[data-refresh-models]")) {
    btn.disabled = modelsRefreshing;
    btn.textContent = modelsRefreshing ? "刷新中…" : "刷新模型";
  }
}

function populateModelOptions(selectedModel) {
  const models = [...(state?.ai?.availableModels || [])];
  if (selectedModel && !models.some((item) => item.model === selectedModel)) {
    models.unshift({ model: selectedModel, displayName: selectedModel, supportedReasoningEfforts: [] });
  }
  els.agentModel.innerHTML = models.map((item) => `<option value="${escapeHtml(item.model)}">${escapeHtml(item.displayName || item.model)}</option>`).join("");
  els.agentModel.value = selectedModel || models[0]?.model || "";
}

function populateEffortOptions(selectedEffort) {
  const model = modelInfo(els.agentModel.value);
  const efforts = model?.supportedReasoningEfforts || [];
  let selected = selectedEffort;
  if (!efforts.some((item) => item.reasoningEffort === selected)) selected = model?.defaultReasoningEffort || efforts[0]?.reasoningEffort || "low";
  els.agentReasoningEffort.innerHTML = efforts.map((item) => `<option value="${escapeHtml(item.reasoningEffort)}">${escapeHtml(effortLabel(item.reasoningEffort))}</option>`).join("");
  els.agentReasoningEffort.value = selected;
}

function populateContextOptions(selectedLimit) {
  const options = [...(state?.ai?.contextTokenOptions || [])];
  const selected = selectedLimit === "auto" ? "auto" : Number(selectedLimit || 0);
  if (selected && !options.some((item) => String(item.value) === String(selected))) {
    options.unshift({ value: selected, label: `自定义 · ${formatTokenLimit(selected)}` });
  }
  els.agentContextTokenLimit.innerHTML = options.map((item) => `<option value="${escapeHtml(String(item.value))}" title="${escapeHtml(item.description || "")}">${escapeHtml(item.label || formatTokenLimit(item.value))}</option>`).join("");
  els.agentContextTokenLimit.value = String(selected || options[0]?.value || "");
}

function populatePermissionOptions(selectedPermission, targetType) {
  const options = (state?.ai?.permissionModeOptions || []).filter((item) => (item.targetTypes || []).includes(targetType));
  els.agentPermissionMode.innerHTML = options.map((item) => `<option value="${escapeHtml(item.value)}">${escapeHtml(item.label)}</option>`).join("");
  els.agentPermissionMode.value = options.some((item) => item.value === selectedPermission)
    ? selectedPermission
    : (options[0]?.value || "readOnly");
  renderPermissionModeGuide(targetType);
}

function renderPermissionModeGuide(targetType) {
  if (!els.agentPermissionModeGuide) return;
  const options = (state?.ai?.permissionModeOptions || []).filter((item) => !targetType || (item.targetTypes || []).includes(targetType));
  const selectedValue = els.agentPermissionMode.value;
  els.agentPermissionModeGuide.innerHTML = options.map((opt) => {
    const active = opt.value === selectedValue;
    const danger = active && opt.value === "dangerFullAccess";
    return `<div class="permission-mode-item${active ? " is-active" : ""}${danger ? " is-danger" : ""}"><strong>${escapeHtml(opt.label || opt.value)}：</strong>${escapeHtml(opt.description || "")}</div>`;
  }).join("");
}

function populateHomeAssistantPermissionOptions(selectedPermission, targetType) {
  const options = (state?.ai?.homeAssistantPermissionOptions || []).filter((item) => (item.targetTypes || []).includes(targetType));
  els.agentHomeAssistantPermission.innerHTML = options.map((item) => `<option value="${escapeHtml(item.value)}">${escapeHtml(item.label)}</option>`).join("");
  els.agentHomeAssistantPermission.value = options.some((item) => item.value === selectedPermission) ? selectedPermission : "owner";
}

function updateParameterExplanation(item) {
  const model = modelInfo(els.agentModel.value);
  const effort = model?.supportedReasoningEfforts?.find((entry) => entry.reasoningEffort === els.agentReasoningEffort.value);
  const context = (state?.ai?.contextTokenOptions || []).find((entry) => String(entry.value) === els.agentContextTokenLimit.value);
  const permission = (state?.ai?.permissionModeOptions || []).find((entry) => entry.value === els.agentPermissionMode.value);
  const homePermission = (state?.ai?.homeAssistantPermissionOptions || []).find((entry) => entry.value === els.agentHomeAssistantPermission.value);
  renderPermissionModeGuide(item.kind);
  const capabilityNote = model?.reasoningCapabilitySource === "workbuddy-cli-global"
    ? "WorkBuddy 当前只公开全局 6 档，未提供逐模型能力矩阵；不支持的档位会由模型忽略。"
    : (model?.description || "");
  const permissionWarning = item.kind === "group" && permission?.value === "dangerFullAccess"
    ? `；高风险：群内任何成员触发${agentName()}后都可读取、修改本机文件并发送本机文件到本群，通知源仍保持只读`
    : "";
  els.agentModeExplanation.innerHTML = [
    `<p><strong>${escapeHtml(permission?.label || "执行权限")}</strong>${escapeHtml(permission?.description || "")}${escapeHtml(permissionWarning)}</p>`,
    `<p><strong>${escapeHtml(effortLabel(els.agentReasoningEffort.value))} · ${escapeHtml(formatTokenLimit(els.agentContextTokenLimit.value))}</strong>${escapeHtml([effort?.description, context?.description, capabilityNote].filter(Boolean).join("；"))}</p>`,
    `<p><strong>通知自动化${els.agentCalendarRemindersEnabled.checked ? "已开启" : "已关闭"}</strong>${els.agentCalendarRemindersEnabled.checked ? "AUTO 通知可写入指定日历和“待办”提醒列表；写入成功后会在 QQ 回复中确认。" : "AUTO 通知仍会整理并回复，但网关不会执行日历或提醒事项写入。"}</p>`,
    `<p><strong>家居 · ${escapeHtml(homePermission?.label || "未配置")}</strong>${escapeHtml(homePermission?.description || "请刷新页面加载权限选项。")}</p>`,
    ...(item.kind === "group" ? [
      `<p><strong>群管权限</strong>设置精华消息${els.agentGroupEssenceEnabled.checked ? "已开启" : "已关闭"}；违规禁言${els.agentGroupMuteEnabled.checked ? "已开启" : "已关闭"}。</p>`
    ] : [])
  ].join("");
}

function modelInfo(model) {
  return (state?.ai?.availableModels || []).find((item) => item.model === model) || null;
}

function normalizedSpeakerGreetingList(plans) {
  return (Array.isArray(plans) ? plans : []).map((plan) => ({
    id: String(plan.id || ""),
    time: String(plan.time || ""),
    days: [...(plan.days || [])].map(Number).sort((a, b) => a - b),
    enabled: Boolean(plan.enabled),
    weather: Boolean(plan.weather)
  }));
}

function computeAgentSettingsDirty(item) {
  if (!item || item.kind === "source") return false;
  const data = item.data;
  const config = data.agentConfig || {
    model: state?.ai?.model,
    reasoningEffort: state?.ai?.reasoningEffort,
    contextTokenLimit: state?.ai?.autoCompactTokenLimit,
    workingMode: "agent",
    permissionMode: "workspaceWrite",
    calendarRemindersEnabled: true,
    homeAssistantPermission: "owner",
    speakerGreetings: []
  };
  const modelConfig = data.contextLink ? data.effectiveAgentConfig || config : config;
  if (!data.contextLink) {
    const savedModel = String(modelConfig.model || els.agentModel.options[0]?.value || "");
    const savedEffort = String(modelConfig.reasoningEffort || els.agentReasoningEffort.options[0]?.value || "");
    const savedContext = String(modelConfig.contextTokenLimit ?? "auto");
    if (String(els.agentModel.value || "") !== savedModel) return true;
    if (String(els.agentReasoningEffort.value || "") !== savedEffort) return true;
    if (String(els.agentContextTokenLimit.value || "") !== savedContext) return true;
  }
  const savedPerm = String(config.permissionMode || "workspaceWrite");
  const savedCalendar = config.calendarRemindersEnabled !== false;
  const savedHa = String(config.homeAssistantPermission || "owner");
  if (String(els.agentPermissionMode.value || "") !== savedPerm) return true;
  if (Boolean(els.agentCalendarRemindersEnabled.checked) !== savedCalendar) return true;
  if (String(els.agentHomeAssistantPermission.value || "") !== savedHa) return true;
  if (item.kind === "group") {
    if (Boolean(els.agentGroupEssenceEnabled.checked) !== (config.groupEssenceEnabled === true)) return true;
    if (Boolean(els.agentGroupMuteEnabled.checked) !== (config.groupMuteEnabled === true)) return true;
  }
  return JSON.stringify(normalizedSpeakerGreetingList(speakerGreetingDraft()))
    !== JSON.stringify(normalizedSpeakerGreetingList(config.speakerGreetings));
}

function markSettingsDirty() {
  const item = currentTarget();
  settingsDirty = computeAgentSettingsDirty(item);
  els.agentSettingsStatus.textContent = settingsDirty ? "有未保存的修改" : "";
  els.agentSettingsStatus.className = "form-status";
  renderAgentSettings(item);
}

function renderConversation(item) {
  if (!item) {
    replaceConversation('<div class="empty-state"><strong>没有可显示的会话</strong><span>请先配置 Agent 群或私聊。</span></div>', "", true);
    return;
  }
  if (item.kind === "source") {
    const data = item.data;
    const messages = data.visibleMessages || data.retainedMessages || [];
    const signature = `${item.key}:${JSON.stringify([messages, data.subscriberProgress, data.retainedCount])}`;
    const blocks = [
      '<section class="read-only-banner"><strong>只读通知源</strong><span>每个订阅会话分别处理；只有全部目标成功回复后才清理被引用的来源消息。最近十条上下文缓冲可能继续显示，但不代表仍待发送。Agent 不会向来源群回复。</span></section>',
      renderSourceProgress(data)
    ];
    if (messages.length) {
      const detail = data.retainedCount
        ? `${data.retainedCount} 条仍被订阅引用 · ${data.recentCount || 0} 条近期缓冲`
        : `${data.recentCount || messages.length} 条近期缓冲`;
      blocks.push(`<section class="conversation-section pending-section"><div class="section-label"><span>最近来源消息</span><span>${escapeHtml(detail)}</span></div><div class="message-stack">${messages.map((message) => renderMessage(message, false, true)).join("")}</div></section>`);
    } else {
      blocks.push('<div class="empty-state"><strong>暂无近期消息</strong><span>新通知会实时显示；全部订阅目标送达后，被引用的来源消息才会清理。</span></div>');
    }
    replaceConversation(blocks.join(""), signature, false, item.key);
    return;
  }

  const data = item.data;
  const active = getActiveReply(data);
  const targetErrors = collectTargetErrors(data);
  const targetRetrying = retryingTargetKey === item.key;
  const failedSubState = targetErrors.failedSubscriptions.map((sub) => [
    sub.id,
    sub.sourceGroupId,
    sub.sourceGroupName,
    Number(sub.state?.pendingCount || 0),
    sub.state?.lastError || "",
    sub.state?.lastErrorAt || "",
    retryingSubscriptionIds.has(sub.id)
  ]);
  const relevantState = {
    lastCompletedReply: data.lastCompletedReply,
    pendingMessages: data.pendingMessages,
    messageTimeline: data.messageTimeline,
    processing: data.processing,
    activeReply: active,
    qzoneActivity: data.qzoneActivity,
    speakerGreetingActivity: data.speakerGreetingActivity,
    lastError: data.lastError,
    failedDelivery: data.failedDelivery,
    failedSubscriptions: failedSubState,
    targetRetrying,
    replyEnabled: data.replyEnabled,
    dispatchEnabled: state?.agentDispatch?.enabled
  };
  const signature = `${item.key}:${agentName()}:${JSON.stringify(relevantState)}`;
  if (renderedKey === item.key && conversationSignature === signature) return;
  const structure = JSON.stringify({ ...relevantState, activeReply: { ...active, text: undefined, updatedAt: undefined } });
  const streamText = els.conversation.querySelector("[data-stream-output]");
  if (renderedKey === item.key && conversationStructureSignature === structure && active.running && !active.waiting && streamText) {
    rememberCurrentScroll();
    streamText.textContent = active.text || "正在思考……";
    const caret = document.createElement("span");
    caret.className = "stream-caret";
    caret.setAttribute("aria-hidden", "true");
    streamText.append(caret);
    conversationSignature = signature;
    if (scrollTracker(item.key).followLatest) els.conversation.scrollTop = els.conversation.scrollHeight;
    else { scrollTracker(item.key).hasNewContent = true; els.jumpToLatest.hidden = false; }
    return;
  }
  conversationStructureSignature = structure;
  const blocks = [];
  const timeline = data.messageTimeline || data.pendingMessages || [];
  if (data.lastCompletedReply?.text && !timeline.some((message) => message.isSelf && message.text === data.lastCompletedReply.text)) {
    blocks.push(`<section class="conversation-section last-reply"><div class="section-label"><span>上一次完整回答</span><time>${formatTime(data.lastCompletedReply.completedAt)}</time></div>${renderReply(data.lastCompletedReply.text)}</section>`);
  }
  if (timeline.length) {
    const cutoff = data.processing?.kind === "agent" ? Number(data.processing.cutoffSequence || 0) : 0;
    const label = item.kind === "private" ? "私聊活动消息" : "群聊活动消息";
    const unread = data.unreadCount ?? (data.pendingMessages || []).filter((message) => !message.readAt).length;
    blocks.push(`<section class="conversation-section pending-section"><div class="section-label"><span>${label}</span><span>${unread} 条未读 · 已读不重复输入${cutoff ? " · 原消息保留到本轮结束" : ""}</span></div><div class="message-stack">${timeline.map((message) => renderMessage(message, !message.isSelf && Number(message.sequence || 0) <= cutoff)).join("")}</div></section>`);
  }
  if (data.qzoneActivity) {
    const activity = data.qzoneActivity;
    blocks.push(`<section class="conversation-section active-section" role="status"><div class="section-label"><span>QQ 空间实时状态</span><span class="running-label"><i></i>${escapeHtml(qzoneActivityShort(activity))}</span></div><article class="bubble agent live"><div class="bubble-text">${escapeHtml(qzoneActivityDetail(activity))}</div></article></section>`);
  }
  if (data.speakerGreetingActivity) {
    blocks.push(renderSpeakerGreeting(data.speakerGreetingActivity));
  }
  if (active.waiting) {
    blocks.push(`<section class="conversation-section active-section" role="status"><div class="section-label"><span>${escapeHtml(agentName())}正在等待接话</span><span class="running-label"><i></i>运行中</span></div><article class="bubble agent live"><div class="bubble-text">新消息到达会立即继续判断<br>连续两分钟无人发消息后才结束；等待期间不调用模型</div></article></section>`);
  } else if (active.running && !(["qzone-feed", "qzone-post"].includes(active.trigger) && data.qzoneActivity)
    && !["generating", "speaking"].includes(data.speakerGreetingActivity?.stage)) {
    blocks.push(`<section class="conversation-section active-section"><div class="section-label"><span>WorkBuddy 正在回复</span><span class="running-label"><i></i>实时生成</span></div><article class="bubble agent live"><div class="bubble-meta"><strong>${escapeHtml(agentName())} · WorkBuddy</strong><span>${escapeHtml(formatTrigger(active.trigger))}</span></div><div class="bubble-text" data-stream-output>${escapeHtml(active.text || "正在思考……")}<span class="stream-caret" aria-hidden="true"></span></div></article></section>`);
  }
  if (active.uploading) {
    blocks.push(`<section class="conversation-section active-section"><div class="section-label"><span>QQ 文件发送</span><span class="running-label"><i></i>上传中</span></div><article class="bubble agent live"><div class="bubble-meta"><strong>${escapeHtml(agentName())}</strong><span>群文件</span></div><div class="bubble-text">${escapeHtml(active.text || "QQ 正在上传文件……")}</div></article></section>`);
  }
  if (targetErrors.hasErrors && !active.running) {
    blocks.push(renderFailureCard(item, data, targetErrors, targetRetrying));
  }
  if (!blocks.length) blocks.push('<div class="empty-state"><strong>这里暂时很安静</strong><span>新消息和实时 Agent 输出会直接出现在这里。</span></div>');
  replaceConversation(blocks.join(""), signature, false, item.key);
}

function subscriptionSourceLabel(subscription) {
  return subscription?.sourceGroupName || `QQ群 ${subscription?.sourceGroupId || ""}`.trim();
}

function formatFailedDeliverySummary(data, failedDelivery) {
  if (!failedDelivery) return "";
  const parts = ["QQ 发送尚未完成"];
  if (failedDelivery.failedAt) parts.push(`失败时间：${formatTime(failedDelivery.failedAt)}`);
  const triggerReason = failedDelivery.trigger?.reason || (typeof failedDelivery.trigger === "string" ? failedDelivery.trigger : "");
  if (triggerReason) parts.push(`触发：${formatTrigger(triggerReason)}`);
  const subIds = Array.isArray(failedDelivery.subscriptionIds) ? failedDelivery.subscriptionIds : [];
  if (subIds.length) {
    const subNames = subIds.map((id) => {
      const sub = (data?.subscriptions || []).find((candidate) => candidate.id === id);
      return sub ? subscriptionSourceLabel(sub) : id;
    });
    parts.push(`涉及订阅：${subNames.join("、")}`);
  }
  return parts.join(" · ");
}

function buildStickyErrorCopy(data, targetErrors) {
  const { failedSubscriptions, conversationError, failedDelivery } = targetErrors;
  if (failedSubscriptions.length > 0) {
    const names = failedSubscriptions.map(subscriptionSourceLabel);
    const sourceSummary = names.length <= 2 ? names.join("、") : `${names.slice(0, 2).join("、")} 等 ${names.length} 个来源群`;
    const pendingTotal = failedSubscriptions.reduce((sum, sub) => sum + Number(sub.state?.pendingCount || 0), 0);
    const pendingTag = pendingTotal > 0 ? ` · 待汇总 ${pendingTotal} 条` : "";
    if (conversationError || failedDelivery) {
      return {
        title: `回复与 ${failedSubscriptions.length} 个订阅处理失败（${sourceSummary}）`,
        text: conversationError || failedSubscriptions[0].state?.lastError || formatFailedDeliverySummary(data, failedDelivery)
      };
    }
    return {
      title: failedSubscriptions.length === 1
        ? `消息订阅失败 · 来源群：${names[0]}${pendingTag}`
        : `${failedSubscriptions.length} 个消息订阅失败（${sourceSummary}）${pendingTag}`,
      text: failedSubscriptions[0].state?.lastError || "待汇总消息与游标已保留，点击立即重试。"
    };
  }
  if (failedDelivery) {
    return {
      title: "QQ 回复发送尚未完成",
      text: conversationError || formatFailedDeliverySummary(data, failedDelivery)
    };
  }
  return {
    title: "本次回复失败，消息尚未标记为已处理",
    text: conversationError
  };
}

function renderStickyErrorBanner(item, targetErrors, { visible, retrying }) {
  if (!els.groupError) return;
  if (!visible || !item) {
    els.groupError.hidden = true;
    if (els.groupErrorTitle) els.groupErrorTitle.textContent = "";
    if (els.groupErrorText) els.groupErrorText.textContent = "";
    return;
  }
  const copy = buildStickyErrorCopy(item.data, targetErrors);
  els.groupError.hidden = false;
  if (els.groupErrorTitle) els.groupErrorTitle.textContent = copy.title;
  if (els.groupErrorText) els.groupErrorText.textContent = copy.text;
  if (els.groupErrorRetryButton) {
    els.groupErrorRetryButton.hidden = false;
    els.groupErrorRetryButton.disabled = retrying;
    els.groupErrorRetryButton.setAttribute("aria-busy", String(retrying));
    els.groupErrorRetryButton.innerHTML = `${RETRY_ICON_SVG}<span>${retrying ? "正在重试…" : "立即重试"}</span>`;
  }
}

function renderFailureCard(item, data, targetErrors, targetRetrying) {
  const { failedSubscriptions, conversationError, failedDelivery } = targetErrors;
  const headline = failedSubscriptions.length > 0 && !conversationError && !failedDelivery
    ? (failedSubscriptions.length === 1 ? "消息订阅处理失败" : `${failedSubscriptions.length} 个消息订阅处理失败`)
    : failedSubscriptions.length > 0
      ? "回复与消息订阅处理失败"
      : failedDelivery
        ? "QQ 回复发送尚未完成"
        : "本次回复没有完成";
  const subtitle = failedSubscriptions.length > 0
    ? "待汇总消息和通知订阅游标均未提交，可直接重试。"
    : "待处理消息和发送记录均已保留，可以安全重试。";
  const subItemsHtml = failedSubscriptions.length ? `<div class="failure-sub-list">${failedSubscriptions.map((sub) => {
    const sourceName = subscriptionSourceLabel(sub);
    const pendingCount = Number(sub.state?.pendingCount || 0);
    const errorAt = sub.state?.lastErrorAt ? `<time>${escapeHtml(formatTime(sub.state.lastErrorAt))}</time>` : "";
    const subRetrying = targetRetrying || retryingSubscriptionIds.has(sub.id);
    return `<article class="failure-sub-item">
      <div class="failure-sub-main">
        <div class="failure-sub-meta">
          <strong>来源群：${escapeHtml(sourceName)}</strong>
          <span class="failure-sub-chip">待汇总 ${pendingCount} 条</span>
          ${errorAt}
        </div>
        <p class="failure-sub-error">${escapeHtml(sub.state?.lastError || "")}</p>
      </div>
      <button class="button retry-sub-btn" type="button" data-retry-subscription-id="${escapeHtml(sub.id)}" ${subRetrying ? 'disabled aria-busy="true"' : ""}>${subRetrying ? "重试中…" : "重试此订阅"}</button>
    </article>`;
  }).join("")}</div>` : "";
  const detailLines = [];
  if (failedDelivery) {
    detailLines.push(`<p class="failure-detail-summary">${escapeHtml(formatFailedDeliverySummary(data, failedDelivery))}</p>`);
  }
  if (conversationError) {
    detailLines.push(`<p class="failure-detail-error">${escapeHtml(conversationError)}</p>`);
  }
  const detailBoxHtml = detailLines.length ? `<div class="failure-detail-box">${detailLines.join("")}</div>` : "";
  const pausedHint = data?.replyEnabled === false
    ? "当前会话已关闭回复；点击重试会清除错误状态，重新开启「允许回复」后继续执行。"
    : state?.agentDispatch?.enabled === false
      ? "Agent 总开关已暂停；点击重试会清除错误状态，恢复总开关后继续执行。"
      : "";
  const pausedHtml = pausedHint ? `<p class="failure-paused-note">${escapeHtml(pausedHint)}</p>` : "";
  return `<section class="failure-state" role="alert" aria-label="处理失败与重试">
    <div class="failure-state-head">
      <div class="failure-state-title">
        <span class="failure-icon" aria-hidden="true">!</span>
        <div>
          <strong>${escapeHtml(headline)}</strong>
          <span class="failure-subtitle">${escapeHtml(subtitle)}</span>
        </div>
      </div>
      <button class="button retry-prominent" type="button" data-retry-conversation ${targetRetrying ? 'disabled aria-busy="true"' : ""}>${RETRY_ICON_SVG}<span>${targetRetrying ? "正在重试…" : "立即重试"}</span></button>
    </div>
    ${subItemsHtml}
    ${detailBoxHtml}
    ${pausedHtml}
  </section>`;
}

function renderSpeakerGreeting(activity) {
  const status = speakerGreetingStatus(activity);
  const accepted = activity.stage === "completed";
  const title = [activity.label || "定时问候", activity.time].filter(Boolean).join(" · ");
  return `<section class="conversation-section speaker-greeting-section" role="status" aria-label="小爱定时问候"><div class="section-label"><span>小爱定时问候 · ${escapeHtml(title)}</span><time>${escapeHtml(formatTime(activity.scheduledAt))}</time></div><article class="bubble agent${["generating", "speaking"].includes(activity.stage) ? " live" : ""}"><div class="bubble-meta"><strong>${escapeHtml(agentName())} · 小爱音箱</strong><span>${accepted ? "HA 已接受播报" : escapeHtml(status.short)}</span></div>${activity.text ? `<div class="bubble-text">${escapeHtml(activity.text)}</div>` : ""}<p class="field-note">${escapeHtml(status.detail)}</p></article></section>`;
}

function sourceProgressLabel(status) {
  return ({ idle: "无待处理", collecting: "收集中", queued: "排队中", running: "整理中", sending: "QQ 发送中", paused: "已暂停", failed: "失败 · 可重试", complete: "已送达" })[status] || "状态未知";
}

function renderSourceProgress(data) {
  const progress = data.subscriberProgress || [];
  if (!progress.length) return '<section class="source-progress"><div class="section-label"><span>订阅处理进度</span></div><p>当前没有启用的订阅会话。</p></section>';
  const headline = data.pendingSubscriberCount
    ? `${data.pendingSubscriberCount} 个会话待完成 · ${data.retainedCount || 0} 条来源消息保留中`
    : "当前没有待发送消息";
  return `<section class="source-progress" aria-label="订阅处理进度"><div class="section-label"><span>订阅处理进度</span><span>${escapeHtml(headline)}</span></div><div class="source-progress-list">${progress.map((item) => {
    const name = item.targetName || (item.targetType === "private" ? `私聊 ${item.targetId}` : `群 ${item.targetId}`);
    const detail = item.lastError ? `错误：${item.lastError}`
      : item.pendingCount ? `${item.pendingCount} 条待处理${item.status === "collecting" && item.collectionDeadline ? ` · 预计 ${formatTime(item.collectionDeadline)}` : ""}`
      : item.lastCompletedAt ? `最近送达 ${formatTime(item.lastCompletedAt)}` : "暂无匹配消息";
    return `<div class="source-progress-row"><div class="source-progress-copy"><strong>${escapeHtml(name)}</strong><span>${escapeHtml(item.targetType === "private" ? "私聊" : "群聊")} · ${escapeHtml(detail)}</span></div><span class="source-progress-status ${escapeHtml(item.status)}">${escapeHtml(sourceProgressLabel(item.status))}</span></div>`;
  }).join("")}</div></section>`;
}

function renderSubscriptions(item) {
  if (!item || item.kind === "source") return;
  const subscriptions = item.data.subscriptions || [];
  const targetRunning = Boolean(getActiveReply(item.data).running);
  els.subscriptionCount.textContent = String(subscriptions.length);
  els.subscriptionList.innerHTML = subscriptions.length ? subscriptions.map((subscription) => {
    const pending = Number(subscription.state?.pendingCount || 0);
    const deadline = subscription.state?.collectionDeadline;
    const subscriptionError = String(subscription.state?.lastError || "").trim();
    const lastErrorAt = subscription.state?.lastErrorAt || "";
    const hasFailed = subscription.enabled !== false && Boolean(subscriptionError);
    const mode = `自动处理 · 本轮最后一条消息后等待 ${subscription.collectionDelayMinutes} 分钟`;
    const intake = subscription.intakeMode === "ADMIN_ONLY"
      ? "群管触发 · 前 10 条 + 等待期全部消息"
      : "全部消息";
    const sourceProgress = state?.qq?.sourceGroups?.[subscription.sourceGroupId]?.subscriberProgress
      ?.find((candidate) => candidate.subscriptionId === subscription.id);
    const status = !subscription.enabled ? "已停用" : sourceProgress
      ? sourceProgressLabel(sourceProgress.status) : subscriptionError ? "失败 · 可重试" : pending ? `${pending} 条待处理` : "已启用";
    const isFailedStyle = hasFailed || sourceProgress?.status === "failed";
    const isRetrying = retryingTargetKey === item.key || retryingSubscriptionIds.has(subscription.id);
    const errorHtml = subscriptionError
      ? `<div class="subscription-error-note"><strong>错误${lastErrorAt ? ` · ${escapeHtml(formatTime(lastErrorAt))}` : ""}</strong><span>${escapeHtml(subscriptionError)}</span></div>`
      : "";
    const retryBtnHtml = hasFailed
      ? `<button class="retry-sub-btn" type="button" data-retry-subscription-id="${escapeHtml(subscription.id)}" ${isRetrying || targetRunning ? 'disabled aria-busy="true"' : ""}>${isRetrying ? "重试中…" : "重试"}</button>`
      : "";
    return `<article class="subscription-card${isFailedStyle ? " failed" : ""}"><div class="subscription-card-head"><strong>${escapeHtml(subscription.sourceGroupName || `QQ群 ${subscription.sourceGroupId}`)}</strong><span class="subscription-pill${isFailedStyle ? " failed" : ""}">${escapeHtml(status)}</span></div><p>${escapeHtml(mode)}<br>${escapeHtml(intake)}${pending ? `<br>待汇总：${pending} 条` : ""}${deadline ? `<br>预计处理：${escapeHtml(formatTime(deadline))}` : ""}</p>${errorHtml}<div class="subscription-card-actions">${retryBtnHtml}<button type="button" data-edit-subscription="${escapeHtml(subscription.id)}">编辑</button><button class="delete" type="button" data-delete-subscription="${escapeHtml(subscription.id)}">删除</button></div></article>`;
  }).join("") : '<p class="empty compact">当前会话还没有订阅通知群</p>';
  refreshSourceOptions(item, null);
}

function refreshSourceOptions(item, current) {
  const available = [...(state?.qq?.availableSourceGroups || [])];
  if (current && !available.some((source) => source.groupId === current.sourceGroupId)) available.push({ groupId: current.sourceGroupId, groupName: current.sourceGroupName });
  const subscribed = new Set((item?.data?.subscriptions || []).filter((sub) => sub.id !== current?.id).map((sub) => sub.sourceGroupId));
  const options = available.filter((source) => !subscribed.has(source.groupId));
  els.subscriptionSource.innerHTML = options.length
    ? options.map((source) => `<option value="${escapeHtml(source.groupId)}">${escapeHtml(source.groupName || `QQ群 ${source.groupId}`)} · ${escapeHtml(source.groupId)}</option>`).join("")
    : '<option value="">没有可添加的来源群</option>';
  if (current) els.subscriptionSource.value = current.sourceGroupId;
}

function openSubscriptionForm(subscription = null) {
  const item = allItems().find((candidate) => candidate.key === selectedKey);
  if (!item || item.kind === "source") return;
  refreshSourceOptions(item, subscription);
  els.subscriptionId.value = subscription?.id || "";
  els.subscriptionIntake.value = subscription?.intakeMode || "ADMIN_ONLY";
  els.subscriptionDelay.value = String(subscription?.collectionDelayMinutes || 10);
  els.subscriptionEnabled.checked = subscription?.enabled !== false;
  els.subscriptionForm.hidden = false;
  els.addSubscriptionButton.hidden = true;
  if (inspectorCollapsed) {
    inspectorCollapsed = false;
    localStorage.setItem("wbqq-inspector-collapsed", "0");
    applyInspectorState();
  }
  setInspectorTab("subscriptions");
}

function closeSubscriptionForm() {
  els.subscriptionForm.hidden = true;
  els.addSubscriptionButton.hidden = false;
  els.subscriptionForm.reset();
  els.subscriptionId.value = "";
}

function replaceConversation(html, signature, forceBottom, key = "") {
  const switched = renderedKey !== key;
  const tracker = scrollTracker(key);
  const visible = els.conversation.clientHeight > 0;
  const useSavedScroll = switched || !visible;
  const followLatest = forceBottom || (useSavedScroll ? tracker.followLatest : isNearBottom());
  const savedTop = useSavedScroll ? tracker.top : els.conversation.scrollTop;
  els.conversation.innerHTML = html;
  renderedKey = key;
  conversationSignature = signature;
  tracker.followLatest = followLatest;
  tracker.hasNewContent = !followLatest;
  tracker.top = savedTop;
  if (!visible) return;
  requestAnimationFrame(() => {
    if (renderedKey !== key || conversationSignature !== signature || !els.conversation.clientHeight) return;
    if (followLatest) scrollToLatest(false);
    else {
      els.conversation.scrollTop = Math.min(savedTop, Math.max(0, els.conversation.scrollHeight - els.conversation.clientHeight));
      updateJumpButton();
    }
  });
}

function renderMessage(message, processing = false, source = false) {
  if (message.isSelf && !source) return `<article class="bubble agent"><div class="bubble-meta"><strong>${escapeHtml(agentName())} · 已发送</strong><span>${escapeHtml(message.displayTime || formatTime(message.timestamp))}</span></div><div class="bubble-text">${escapeHtml(message.text || "（无文字）")}</div><div class="message-state resolved">${message.readAt ? "已读 · 已进入上下文" : "下次读取时按时间顺序提供"}</div></article>`;
  const media = [
    ...(message.images || []).map((image) => image.error ? "图片下载失败" : `图片 · ${formatBytes(image.size)}`),
    ...(message.attachments || []).map((attachment) => attachment.error ? `${attachment.name || "附件"} · 下载失败` : `${attachment.name || "附件"} · ${attachment.localPath ? "已保存到工作区" : "未下载（按需）"}`)
  ];
  const attachments = media.length ? `<div class="attachment-row">${media.map((label) => `<span>${escapeHtml(label)}</span>`).join("")}</div>` : "";
  const sender = message.senderName || "群成员";
  const role = source ? ` · ${formatRole(message.senderRole)}` : "";
  const sourceState = message.retainedBySubscription
    ? `仍被 ${Number(message.pendingSubscriberCount || 0)} 个订阅会话引用 · 全部处理后清理`
    : "近期上下文缓冲 · 不等待发送";
  return `<article class="bubble user ${message.trust === "OWNER" && !source ? "owner" : "untrusted"} ${processing ? "processing" : ""}"><div class="bubble-meta"><strong>${escapeHtml(sender)}${escapeHtml(role)}</strong><span>${escapeHtml(message.displayTime || formatTime(message.timestamp))}</span></div><div class="bubble-text">${escapeHtml(message.text || "（无文字）")}</div>${attachments}<div class="message-state${message.readAt || source && !message.retainedBySubscription ? " resolved" : ""}">${source ? escapeHtml(sourceState) : message.readAt ? "已读 · 后续读取不重复提供" : processing ? "处理中 · 尚未读取" : "未读 · 等待读取"}</div></article>`;
}

function renderReply(text) {
  return `<article class="bubble agent"><div class="bubble-meta"><strong>${escapeHtml(agentName())} · WorkBuddy</strong><span>已发送到 QQ</span></div><div class="bubble-text">${escapeHtml(text)}</div></article>`;
}

function getActiveReply(data) {
  return data?.activeReply || { running: false, status: "idle", text: "", error: null };
}

function formatThreadLock(lock) {
  return ({
    locked: "已由网关锁定",
    external_writer: "被其他写入端占用",
    error: "锁定失败 · 自动重试",
    checking: "检查中",
    unbound: "首次对话时创建"
  })[lock?.status] || "检查中";
}

function itemName(item) {
  if (item.kind === "private") return item.data.displayName || item.data.groupName || `QQ ${item.data.targetId}`;
  return item.data.groupName || `${item.kind === "source" ? "通知群" : "QQ群"} ${item.data.groupId || item.data.targetId}`;
}

function scrollTracker(key) {
  if (!scrollState.has(key)) scrollState.set(key, { top: 0, followLatest: true, hasNewContent: false });
  return scrollState.get(key);
}

function rememberCurrentScroll() {
  if (!renderedKey || !els.conversation.clientHeight) return;
  const tracker = scrollTracker(renderedKey);
  tracker.top = els.conversation.scrollTop;
  tracker.followLatest = isNearBottom();
  if (tracker.followLatest) tracker.hasNewContent = false;
}

function restoreCurrentScroll() {
  if (!renderedKey || !els.conversation.clientHeight) return;
  const tracker = scrollTracker(renderedKey);
  if (tracker.followLatest) scrollToLatest(false);
  else {
    els.conversation.scrollTop = tracker.top;
    updateJumpButton();
  }
}

function isNearBottom() {
  return els.conversation.scrollHeight - els.conversation.scrollTop - els.conversation.clientHeight <= 72;
}

function scrollToLatest(smooth = true) {
  els.conversation.scrollTo({ top: els.conversation.scrollHeight, behavior: smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
  const tracker = scrollTracker(renderedKey);
  tracker.followLatest = true;
  tracker.hasNewContent = false;
  tracker.top = els.conversation.scrollHeight;
  updateJumpButton();
}

function updateJumpButton() {
  if (!renderedKey) {
    els.jumpToLatest.hidden = true;
    return;
  }
  const tracker = scrollTracker(renderedKey);
  els.jumpToLatest.hidden = tracker.followLatest && !tracker.hasNewContent;
}

function setConnection(text, tone) {
  els.connectionBadge.textContent = text;
  els.connectionBadge.className = `badge ${tone}`;
}

function connectStream() {
  if (!window.EventSource || stream) return;
  const token = localStorage.getItem("wbqq-hub-token") || "";
  const query = token ? `?access_token=${encodeURIComponent(token)}` : "";
  stream = new EventSource(`${HUB}/api/qq/stream${query}`);
  stream.onopen = () => setConnection("实时连接", "good");
  stream.onmessage = (event) => {
    const payload = JSON.parse(event.data);
    if (payload.state) {
      state = payload.state;
      render();
    } else if (payload.type === "target-update" && state?.qq) {
      for (const [key, target] of Object.entries(payload.targets || {})) {
        const [kind, id] = key.split(":");
        const container = kind === "private" ? state.qq.privateChats : state.qq.groups;
        if (container && Object.hasOwn(container, id)) container[id] = target;
      }
      state.qq.activeTargets = payload.activeTargets || state.qq.activeTargets;
      state.qq.activeGroups = payload.activeGroups || state.qq.activeGroups;
      render();
    } else scheduleRefresh();
  };
  stream.onerror = () => setConnection("实时连接重连中", "neutral");
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh(), 120);
}

function currentTarget() {
  const item = allItems().find((candidate) => candidate.key === selectedKey);
  return item && item.kind !== "source" ? item : null;
}

async function postTargetAction(action) {
  const item = currentTarget();
  if (!item) return;
  const segment = item.kind === "private" ? "private" : "groups";
  await api(`/api/qq/${segment}/${encodeURIComponent(item.data.targetId)}/${action}`, { method: "POST", body: "{}" });
  scheduleRefresh();
}

async function retryCurrentConversation() {
  const item = currentTarget();
  if (!item || retryingTargetKey || getActiveReply(item.data).running) return;
  retryingTargetKey = item.key;
  conversationSignature = "";
  renderSelected(item);
  renderConversation(item);
  renderSubscriptions(item);
  let actionError = null;
  try {
    await postTargetAction("retry");
    await refresh();
  } catch (error) {
    actionError = error;
  } finally {
    retryingTargetKey = "";
    conversationSignature = "";
    const current = currentTarget();
    if (current) {
      renderSelected(current);
      renderConversation(current);
      renderSubscriptions(current);
    }
    if (actionError) showError(actionError);
  }
}

async function retrySubscription(subscriptionId) {
  const id = String(subscriptionId || "").trim();
  const item = currentTarget();
  if (!id || !item || retryingTargetKey || retryingSubscriptionIds.has(id) || getActiveReply(item.data).running) return;
  retryingSubscriptionIds.add(id);
  conversationSignature = "";
  renderSelected(item);
  renderConversation(item);
  renderSubscriptions(item);
  let actionError = null;
  try {
    await api(`/api/qq/subscriptions/${encodeURIComponent(id)}/retry`, { method: "POST", body: "{}" });
    scheduleRefresh();
    await refresh();
  } catch (error) {
    actionError = error;
  } finally {
    retryingSubscriptionIds.delete(id);
    conversationSignature = "";
    const current = currentTarget();
    if (current) {
      renderSelected(current);
      renderConversation(current);
      renderSubscriptions(current);
    }
    if (actionError) showError(actionError);
  }
}

async function refreshModelCatalog() {
  if (modelsRefreshing) return;
  modelsRefreshing = true;
  renderModelCatalogMeta();
  try {
    await api("/api/ai/models/refresh", { method: "POST", body: "{}" });
    await refresh();
  } catch (error) {
    showError(error);
  } finally {
    modelsRefreshing = false;
    renderModelCatalogMeta();
  }
}

function selectTarget(key) {
  if (key !== selectedKey) {
    rememberCurrentScroll();
    selectedKey = key;
    conversationSignature = "";
    settingsSignature = "";
    settingsDirty = false;
    els.agentSettingsStatus.textContent = "";
    closeSubscriptionForm();
    localStorage.setItem("wbqq-selected-target", selectedKey);
    render();
  }
  if (phoneLayout.matches) setMobilePane("chat");
  else els.workspace.dataset.mobilePane = "chat";
}

const extensions = extensionPanel(api, escapeHtml);
function setSettingsTab(tab, target = "") {
  settingsActiveTab = ["global", "extensions", "storage"].includes(tab) ? tab : "global";
  const panes = [
    ["global", els.settingsTabBtnGlobal, els.globalSettingsBody],
    ["extensions", els.settingsTabBtnExtensions, els.extensionSettingsBody],
    ["storage", els.settingsTabBtnStorage, els.storageSettingsBody]
  ];
  for (const [key, btn, pane] of panes) {
    const active = key === settingsActiveTab;
    if (btn) {
      btn.classList.toggle("selected", active);
      btn.setAttribute("aria-selected", String(active));
    }
    if (pane) pane.hidden = !active;
  }
  if (settingsActiveTab === "extensions") extensions.open(target);
  if (settingsActiveTab === "storage") {
    loadStorageUsage();
  }
}

function setInspectorTab(tab, { fetchDiagnostics = true, activeTarget = null } = {}) {
  inspectorActiveTab = ["config", "subscriptions", "session", "diagnostics"].includes(tab) ? tab : "config";
  const hasTarget = activeTarget != null ? activeTarget : Boolean(currentTarget());
  const panes = [
    ["config", els.inspectorTabBtnConfig, els.inspectorPaneConfig],
    ["subscriptions", els.inspectorTabBtnSubscriptions, els.inspectorPaneSubscriptions],
    ["session", els.inspectorTabBtnSession, els.inspectorPaneSession],
    ["diagnostics", els.inspectorTabBtnDiagnostics, els.inspectorPaneDiagnostics]
  ];
  for (const [key, btn, pane] of panes) {
    const active = key === inspectorActiveTab;
    if (btn) {
      btn.classList.toggle("selected", active);
      btn.setAttribute("aria-selected", String(active));
    }
    if (pane) pane.hidden = !hasTarget || !active;
  }
  if (fetchDiagnostics && hasTarget && inspectorActiveTab === "diagnostics") {
    loadInputPreview();
  }
}

function applyInspectorState() {
  els.workspace.classList.toggle("inspector-collapsed", inspectorCollapsed);
  const open = isInspectorVisible();
  els.settingsButtonLabel.textContent = open ? "收起操作栏" : "打开操作栏";
  els.settingsButton.setAttribute("aria-expanded", String(open));
}

function isInspectorVisible() {
  if (els.workspace.hidden) return false;
  if (phoneLayout.matches) return els.workspace.dataset.mobilePane === "details";
  return narrowLayout.matches ? els.workspace.classList.contains("inspector-open") : !inspectorCollapsed;
}

function setMobilePane(pane) {
  const previous = els.workspace.dataset.mobilePane;
  if (previous === pane) return;
  if (previous === "chat") rememberCurrentScroll();
  els.workspace.dataset.mobilePane = pane;
  applyInspectorState();
  if (pane === "chat") restoreCurrentScroll();
  const focusTarget = pane === "list" ? document.getElementById("conversationSidebar")
    : pane === "details" ? els.closeInspectorButton
    : previous === "details" ? els.settingsButton : els.conversation;
  focusTarget.focus({ preventScroll: true });
  if (pane === "details" && inspectorActiveTab === "diagnostics") loadInputPreview();
}

function applyResponsiveLayout() {
  const phone = phoneLayout.matches;
  const globalHost = phone ? els.mobileGlobalControls : els.topActions;
  if (els.globalControls.parentElement !== globalHost) globalHost.append(els.globalControls);
  const replyHost = phone ? els.mobileReplyControls : els.settingsButton.parentElement;
  if (els.replyControl.parentElement !== replyHost) replyHost.prepend(els.replyControl);
  if (phone) els.workspace.classList.remove("inspector-open");
  const item = currentTarget();
  if (item) setComposerPlaceholder(item);
  applyInspectorState();
  restoreCurrentScroll();
}

function setComposerPlaceholder(item) {
  els.promptInput.placeholder = phoneLayout.matches ? "输入消息…"
    : item.kind === "private" ? "以 OWNER 身份发起这段私聊 Agent 对话……"
    : "以 OWNER 身份向当前群发起 Agent 对话……";
}

function fitMobileViewport() {
  const viewport = window.visualViewport;
  const editing = document.activeElement?.matches("textarea, input:not([type=checkbox]):not([type=button])");
  if (phoneLayout.matches && editing && viewport?.scale === 1 && viewport.height < window.innerHeight - 80) {
    document.documentElement.style.setProperty("--mobile-viewport-height", `${viewport.height}px`);
  } else {
    document.documentElement.style.removeProperty("--mobile-viewport-height");
  }
}

function openDeleteTargetDialog(item = currentTarget()) {
  if (!item || item.kind === "source") return;
  if (isItemBusy(item) || item.data?.contextLink) return;
  deletingTarget = { type: item.kind, id: String(item.data.targetId), name: itemName(item) };
  els.deleteTargetName.textContent = `${deletingTarget.name} · ${item.kind === "private" ? "QQ" : "群号"} ${deletingTarget.id}`;
  els.deleteTargetStatus.textContent = "";
  els.deleteTargetDialog.showModal();
}

function triggerResetConversation(item = currentTarget()) {
  if (!item || item.kind === "source") return;
  if (isItemBusy(item) || item.data?.contextLink) return;
  const warning = `确定新建「${itemName(item)}」的会话？\n\n确认后将删除上一个会话的 WorkBuddy 历史、清空本地聊天记录与缓存媒体，并重置该会话的工作目录，然后初始化全新上下文。`;
  if (!confirm(warning)) return;
  const segment = item.kind === "private" ? "private" : "groups";
  api(`/api/qq/${segment}/${encodeURIComponent(item.data.targetId)}/reset`, { method: "POST", body: "{}" })
    .then(() => scheduleRefresh())
    .catch(showError);
}

function renderStorageUsage() {
  if (!els.storageSummaryCards) return;
  if (!storageReport) {
    els.storageSummaryCards.innerHTML = '<p class="empty compact">正在读取磁盘占用…</p>';
    return;
  }
  const cats = storageReport.categories || {};
  const ordered = [cats.media, cats.workspaces, cats.logs, cats.tempJobs, cats.data, cats.stickers, cats.venv].filter(Boolean);
  els.storageSummaryCards.innerHTML = ordered.map((item) => `
    <article class="storage-stat-card">
      <span>${escapeHtml(item.label)}</span>
      <strong>${escapeHtml(formatBytes(item.bytes))}</strong>
    </article>
  `).join("") + `
    <article class="storage-stat-card total">
      <span>本地临时缓存合计</span>
      <strong>${escapeHtml(formatBytes(storageReport.ephemeralBytes || 0))}</strong>
    </article>
  `;
  const policy = storageReport.policy || {};
  const workspaceMaxMb = Number(policy.workspaceMaxMb || 2048);
  if (els.workspaceMaxMbInput && document.activeElement !== els.workspaceMaxMbInput && Number.isFinite(workspaceMaxMb)) {
    els.workspaceMaxMbInput.value = String(workspaceMaxMb);
  }
  if (els.storagePolicyNote) {
    const lastCleanup = storageReport.lastCleanupAt ? `上次清理：${formatTime(storageReport.lastCleanupAt)}。` : "";
    const ttlHours = Number(policy.mediaTtlHours || 0);
    const mediaMaxMb = Number(policy.mediaMaxMb || 500);
    const mediaPolicy = ttlHours > 0
      ? `QQ 临时图片保留 ${ttlHours} 小时且封顶 ${mediaMaxMb} MB`
      : `QQ 临时图片缓存达到 ${mediaMaxMb} MB 上限时自动淘汰旧图（未超限不清理）`;
    els.storagePolicyNote.textContent = `${lastCleanup}${mediaPolicy}；会话工作区长期保留（单工作区上限 ${workspaceMaxMb} MB）；空闲队列保留 ${policy.chatQueueTtlHours || 72} 小时 / ${policy.chatQueueMaxPerTarget || 120} 条；QQ 空间今日动态跨日自动清理；日志封顶 ${policy.logMaxMb || 5} MB。`;
  }
}

async function loadStorageUsage() {
  if (storageBusy) return;
  storageBusy = true;
  try {
    storageReport = await api("/api/maintenance/storage");
    renderStorageUsage();
  } catch (error) {
    if (els.storageActionStatus) {
      els.storageActionStatus.textContent = `读取占用失败：${error.message}`;
      els.storageActionStatus.className = "form-status error";
    }
  } finally {
    storageBusy = false;
  }
}

for (const btn of [els.inspectorTabBtnConfig, els.inspectorTabBtnSubscriptions, els.inspectorTabBtnSession, els.inspectorTabBtnDiagnostics]) {
  btn?.addEventListener("click", () => setInspectorTab(btn.dataset.inspectorTab));
}
els.settingsTabBtnExtensions?.addEventListener("click", () => setSettingsTab("extensions"));
document.getElementById("conversationExtensions")?.addEventListener("click", () => {
  setSettingsTab("extensions", selectedKey);
  els.settingsDrawer.showModal();
});
els.settingsTabBtnGlobal?.addEventListener("click", () => setSettingsTab("global"));
els.settingsTabBtnStorage?.addEventListener("click", () => setSettingsTab("storage"));
els.refreshStorageButton?.addEventListener("click", () => loadStorageUsage());
els.saveWorkspaceLimitButton?.addEventListener("click", async () => {
  if (storageBusy) return;
  const maxMb = Number(els.workspaceMaxMbInput?.value);
  if (!Number.isInteger(maxMb) || maxMb < 512 || maxMb > 51200) {
    if (els.storageActionStatus) {
      els.storageActionStatus.textContent = "单工作区保存上限须为 512–51200 MB（0.5–50 GB）之间的整数。";
      els.storageActionStatus.className = "form-status error";
    }
    return;
  }
  storageBusy = true;
  els.saveWorkspaceLimitButton.disabled = true;
  if (els.storageActionStatus) {
    els.storageActionStatus.textContent = "正在保存工作区上限…";
    els.storageActionStatus.className = "form-status";
  }
  try {
    const res = await api("/api/maintenance/workspace-limit", {
      method: "POST",
      body: JSON.stringify({ maxMb })
    });
    if (res.storage) storageReport = res.storage;
    renderStorageUsage();
    if (els.workspaceMaxMbInput && Number.isFinite(Number(res.maxMb))) {
      els.workspaceMaxMbInput.value = String(res.maxMb);
    }
    if (els.storageActionStatus) {
      els.storageActionStatus.textContent = `已保存：单工作区上限 ${Number(res.maxMb || maxMb)} MB。`;
      els.storageActionStatus.className = "form-status";
    }
  } catch (error) {
    if (els.storageActionStatus) {
      els.storageActionStatus.textContent = `保存失败：${error.message}`;
      els.storageActionStatus.className = "form-status error";
    }
  } finally {
    storageBusy = false;
    els.saveWorkspaceLimitButton.disabled = false;
  }
});
els.cleanupStorageButton?.addEventListener("click", async () => {
  if (storageBusy) return;
  storageBusy = true;
  els.cleanupStorageButton.disabled = true;
  if (els.storageActionStatus) {
    els.storageActionStatus.textContent = "正在清理过期媒体、冗余队列、日志与容器核心转储…";
    els.storageActionStatus.className = "form-status";
  }
  try {
    const res = await api("/api/maintenance/storage/cleanup", { method: "POST", body: "{}" });
    if (res.storage) storageReport = res.storage;
    renderStorageUsage();
    if (els.storageActionStatus) {
      els.storageActionStatus.textContent = `清理完成：处理 ${Number(res.removedItems || 0)} 项，释放 ${formatBytes(res.freedBytes || 0)}${res.containerCleaned ? "（已清理容器残留）" : ""}。`;
      els.storageActionStatus.className = "form-status";
    }
  } catch (error) {
    if (els.storageActionStatus) {
      els.storageActionStatus.textContent = `清理失败：${error.message}`;
      els.storageActionStatus.className = "form-status error";
    }
  } finally {
    storageBusy = false;
    els.cleanupStorageButton.disabled = false;
  }
});

els.settingsButton.addEventListener("click", () => {
  if (phoneLayout.matches) {
    setMobilePane("details");
    return;
  }
  if (narrowLayout.matches) {
    els.workspace.classList.toggle("inspector-open");
  } else {
    inspectorCollapsed = !inspectorCollapsed;
    localStorage.setItem("wbqq-inspector-collapsed", inspectorCollapsed ? "1" : "0");
  }
  applyInspectorState();
  if (isInspectorVisible() && inspectorActiveTab === "diagnostics") loadInputPreview();
});
phoneLayout.addEventListener("change", applyResponsiveLayout);
narrowLayout.addEventListener("change", applyInspectorState);
window.visualViewport?.addEventListener("resize", fitMobileViewport);
document.addEventListener("focusout", () => requestAnimationFrame(fitMobileViewport));
els.globalSettingsButton.addEventListener("click", () => {
  setSettingsTab("global");
  els.settingsDrawer.showModal();
});
els.closeSettingsButton.addEventListener("click", () => els.settingsDrawer.close());
els.headerResetButton?.addEventListener("click", () => triggerResetConversation());
els.headerDeleteButton?.addEventListener("click", () => openDeleteTargetDialog());
els.deleteTargetButton.addEventListener("click", () => openDeleteTargetDialog());
els.cancelDeleteTargetButton.addEventListener("click", () => els.deleteTargetDialog.close());
els.deleteTargetDialog.addEventListener("cancel", (event) => { if (deleteTargetSaving) event.preventDefault(); });
els.deleteTargetForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!deletingTarget || deleteTargetSaving) return;
  const target = {...deletingTarget};
  deleteTargetSaving = true;
  els.confirmDeleteTargetButton.disabled = els.cancelDeleteTargetButton.disabled = true;
  els.deleteTargetStatus.textContent = "正在删除会话并清理工作目录与记录……";
  try {
    const segment = target.type === "private" ? "private" : "groups";
    await api(`/api/qq/${segment}/${encodeURIComponent(target.id)}/delete`, {
      method:"POST",body:JSON.stringify({confirmTargetId:target.id}),signal:AbortSignal.timeout(20000)
    });
    els.deleteTargetDialog.close();
    els.settingsDrawer.close();
    await refresh();
  } catch (error) {
    els.deleteTargetStatus.textContent = error.name === "TimeoutError" ? "删除结果尚未确认，请刷新检查会话是否仍在。" : error.message;
  } finally {
    deleteTargetSaving = false;
    els.confirmDeleteTargetButton.disabled = els.cancelDeleteTargetButton.disabled = false;
  }
});
els.toggleNavigationButton.addEventListener("click", () => setMobilePane("list"));
els.returnToChatButton.addEventListener("click", () => setMobilePane("chat"));
els.closeInspectorButton.addEventListener("click", () => setMobilePane("chat"));
els.conversationSearch.addEventListener("input", () => renderNavigation(allItems()));
els.refreshInputButton.addEventListener("click", loadInputPreview);
setInterval(() => {
  const item = currentTarget();
  if (item?.data.activeReply?.waiting) els.activityStatus.textContent = conversationStatus(item.data, state).detail;
}, 1000);

els.refreshButton.addEventListener("click", () => refresh({ forceMetadata: true }));
els.conversationsTabButton?.addEventListener("click", () => {
  if (phoneLayout.matches && !els.workspace.hidden) setMobilePane("list");
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  renderView();
  restoreCurrentScroll();
});
els.qzoneButton.addEventListener("click", () => { location.hash = "qzone"; });
const qzonePaneButtons = [...document.querySelectorAll("button[data-mobile-qzone-pane]")];
for (const button of qzonePaneButtons) {
  button.addEventListener("click", () => {
    const pane = button.dataset.mobileQzonePane;
    els.qzonePanel.dataset.mobileQzonePane = pane;
    for (const entry of qzonePaneButtons) entry.setAttribute("aria-pressed", String(entry === button));
    els.qzonePanel.querySelector(".qzone-scroll").scrollTop = 0;
  });
}
for (const [btn, key] of [
  [els.qzoneFilterAll, "all"],
  [els.qzoneFilterBot, "engaged"],
  [els.qzoneFilterBotPosts, "posts"]
]) {
  btn?.addEventListener("click", () => {
    qzoneTodayFilter = key;
    renderQzone();
  });
}
els.refreshQzoneTodayButton?.addEventListener("click", async () => {
  if (qzoneRefreshing) return;
  qzoneRefreshing = true;
  els.refreshQzoneTodayButton.disabled = true;
  if (els.qzoneTodayStatus) {
    els.qzoneTodayStatus.textContent = "正在从 QQ 空间拉取今日动态与评论…";
    els.qzoneTodayStatus.className = "form-status";
  }
  try {
    const updated = await api("/api/qq/qzone/refresh-today", { method: "POST", body: "{}" });
    if (state?.qq) state.qq.qzone = updated;
    renderQzone();
    if (els.qzoneTodayStatus) {
      els.qzoneTodayStatus.textContent = `已刷新今日动态（共 ${(updated.todayFeeds || []).length} 条）。`;
      els.qzoneTodayStatus.className = "form-status";
    }
  } catch (error) {
    if (els.qzoneTodayStatus) {
      els.qzoneTodayStatus.textContent = `刷新失败：${error.message}`;
      els.qzoneTodayStatus.className = "form-status error";
    }
  } finally {
    qzoneRefreshing = false;
    els.refreshQzoneTodayButton.disabled = false;
  }
});
els.qzoneForm.addEventListener("change", () => { qzoneDirty = true; });
els.qzoneForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const [targetType, targetId] = els.qzoneTarget.value ? els.qzoneTarget.value.split(":") : [null, null];
  if (!targetId && (els.qzoneAutoPost.checked || els.qzoneAutoEngage.checked)) {
    els.qzoneSaveStatus.textContent = "请先选择绑定会话";
    return;
  }
  els.saveQzoneButton.disabled = true;
  els.qzoneSaveStatus.textContent = "正在保存…";
  try {
    const saved = await api("/api/qq/qzone/settings", { method: "POST", body: JSON.stringify({ targetType, targetId, autoPostEnabled: els.qzoneAutoPost.checked, autoEngageEnabled: els.qzoneAutoEngage.checked }) });
    state.qq.qzone = saved;
    qzoneDirty = false;
    els.qzoneSaveStatus.textContent = "已保存";
    renderQzone();
  } catch (error) {
    els.qzoneSaveStatus.textContent = error.message;
  } finally {
    els.saveQzoneButton.disabled = false;
  }
});
els.stickerGalleryButton.addEventListener("click", () => {
  location.hash = "stickers";
});
for (const [button, view] of [[els.stickerLibraryButton, "library"], [els.stickerTrashButton, "trash"], [els.stickerBlacklistButton, "blacklist"]]) {
  button?.addEventListener("click", () => {
    stickerGalleryView = view;
    stickerEditingId = "";
    stickerEditDraft = "";
    stickerGallerySignature = "";
    renderStickerGallery();
  });
}

async function runStickerGlobalAction(savingKey, progressText, path, body, formatSuccess) {
  if (stickerActionSavingId) return;
  stickerActionSavingId = savingKey;
  setStickerGalleryActionStatus(progressText, "progress");
  stickerGallerySignature = "";
  renderStickerGallery();
  try {
    const response = await api(path, { method: "POST", body: JSON.stringify(body || {}) });
    if (response.stickers) state.qq.stickers = { ...response.stickers, labeling: state.qq.stickers?.labeling, curation: state.qq.stickers?.curation };
    setStickerGalleryActionStatus(formatSuccess(response), "success");
  } catch (error) {
    setStickerGalleryActionStatus(`操作失败：${error.message}`, "error");
  } finally {
    stickerActionSavingId = "";
    stickerGallerySignature = "";
    renderStickerGallery();
  }
}

els.reconcileStickerFavoritesButton?.addEventListener("click", () => {
  void runStickerGlobalAction("reconcile-favorites", "正在执行 QQ 收藏全量镜像对账…", "/api/qq/stickers/favorite/reconcile", {}, (res) => {
    const r = res.result || {};
    if (r.circuitBroken) return "对账触发防误清空熔断保护，未执行删除；请检查本地库或 OneBot 返回。";
    return `全量对账完成：认领 ${Number(r.claimed || 0)} · 补回 ${Number(r.healed || 0)} · 清理未登记 ${Number(r.prunedUnregistered || 0)} · 清理黑名单 ${Number(r.prunedExcluded || 0)}。`;
  });
});

els.retryFailedStickersButton?.addEventListener("click", () => {
  const mirror = state?.qq?.stickers?.favoriteSync || state?.qq?.stickers?.mirror || {};
  const failedAndRetry = Number(mirror.failed || 0) + Number(mirror.retryWait || 0);
  const skipped = Number(mirror.skippedUnsupported || 0);
  let includeSkipped = false;
  if (failedAndRetry === 0 && skipped > 0) {
    if (!window.confirm("当前没有失败或等待重试项，是否重新尝试上传此前已跳过的表情？")) return;
    includeSkipped = true;
  }
  void runStickerGlobalAction("retry-failed", "正在将异常表情加入重传队列…", "/api/qq/stickers/favorite/retry-failed", { includeSkipped }, (res) => {
    const count = Number(res.result?.queuedCount || 0);
    return count > 0 ? `已将 ${count} 个表情加入 QQ 收藏同步队列。` : "当前没有需要重试的表情。";
  });
});

els.emptyStickerTrashButton?.addEventListener("click", () => {
  if (!Number(state?.qq?.stickers?.trashCount ?? state?.qq?.stickers?.trash?.length ?? 0)) return;
  if (!window.confirm("清空 7 天回收站？\n\n将立即彻底删除回收站内全部表情的本地副本与记录，不可还原。")) return;
  void runStickerGlobalAction("empty-trash", "正在清空回收站…", "/api/qq/stickers/trash/empty", {}, (res) =>
    `已清空回收站，彻底删除 ${Number(res.result?.purgedCount || 0)} 个表情。`);
});

els.cleanStickerBlacklistExpiredButton?.addEventListener("click", () => {
  if (!Number(state?.qq?.stickers?.excludedCount || 0)) return;
  if (!window.confirm("清理超过 30 天且已确认不在 QQ 收藏中的黑名单本地缓存？\n\n黑名单与去重指纹仍保留。")) return;
  void runStickerGlobalAction("clean-blacklist-expired", "正在清理过期黑名单缓存…", "/api/qq/stickers/blacklist/clean-files", { forceAll: false }, (res) => {
    const r = res.result || {};
    return `已清理 ${Number(r.cleanedCount || 0)} 个过期缓存文件，释放 ${formatBytes(r.freedBytes)}。`;
  });
});

els.cleanStickerBlacklistQqButton?.addEventListener("click", () => {
  if (!window.confirm("核对并清理 QQ 收藏中的残留项？\n\n将触发镜像对账，移除不在本地表情库内的 QQ 收藏。")) return;
  void runStickerGlobalAction("clean-blacklist-qq", "正在核对并清理 QQ 收藏…", "/api/qq/stickers/blacklist/clean-qq-favorites", {}, () =>
    "QQ 收藏核对与清理完成。");
});

els.cleanStickerBlacklistFilesButton.addEventListener("click", async () => {
  if (stickerActionSavingId || !Number(state?.qq?.stickers?.excludedCount || 0)) return;
  if (!window.confirm("清理全部黑名单表情的本地文件？\n\n仅删除网关保存的黑名单表情文件，释放空间；黑名单、去重指纹和备注仍保留。QQ 收藏及群消息原图不受影响。\n\n文件删除不可撤销，无法直接恢复。须先解除黑名单，再等下次收到该表情后恢复收录。")) return;
  await runStickerGlobalAction("clean-blacklist-files", "正在清理黑名单本地文件，黑名单和备注将保留…", "/api/qq/stickers/blacklist/clean-files", { forceAll: true }, (response) => {
    const result = response.result || {};
    const summary = `已清理 ${Number(result.cleanedCount || 0)} 个本地文件，释放 ${formatBytes(result.freedBytes)}。黑名单和备注保留。`;
    return result.pendingFiles ? `${summary} 仍有 ${Number(result.pendingFiles)} 个文件暂未删除，可稍后再次清理。`
      : `${summary} 已清理的表情须先解除黑名单，再等下次收到才能恢复。`;
  });
});
els.stickerGalleryGrid.addEventListener("input", (event) => {
  const form = event.target.closest("[data-sticker-edit-form]");
  if (form && form.dataset.stickerEditForm === stickerEditingId && event.target.name === "usage") {
    stickerEditDraft = event.target.value;
  }
});
els.stickerGalleryGrid.addEventListener("click", async (event) => {
  const editButton = event.target.closest("[data-edit-sticker]");
  if (editButton && !stickerActionSavingId) {
    const id = editButton.dataset.editSticker;
    const item = state?.qq?.stickers?.items?.find((candidate) => candidate.id === id);
    if (!item) return;
    stickerEditingId = id;
    stickerEditDraft = item.usage || "";
    setStickerGalleryActionStatus("");
    stickerGallerySignature = "";
    renderStickerGallery();
    requestAnimationFrame(() => els.stickerGalleryGrid.querySelector(`[data-sticker-edit-form="${CSS.escape(id)}"] textarea`)?.focus());
    return;
  }
  if (event.target.closest("[data-cancel-sticker-edit]") && !stickerActionSavingId) {
    stickerEditingId = "";
    stickerEditDraft = "";
    setStickerGalleryActionStatus("");
    stickerGallerySignature = "";
    renderStickerGallery();
    return;
  }
  const retryFavButton = event.target.closest("[data-retry-favorite]");
  const trashButton = event.target.closest("[data-trash-sticker]");
  const blacklistButton = event.target.closest("[data-blacklist-sticker]");
  const restoreTrashButton = event.target.closest("[data-restore-trash]");
  const purgeTrashButton = event.target.closest("[data-purge-trash]");
  const restoreButton = event.target.closest("[data-restore-sticker]");
  const forgetButton = event.target.closest("[data-forget-sticker]");
  const targetBtn = retryFavButton || trashButton || blacklistButton || restoreTrashButton || purgeTrashButton || restoreButton || forgetButton;
  if (!targetBtn || stickerActionSavingId) return;

  const id = retryFavButton?.dataset.retryFavorite || trashButton?.dataset.trashSticker || blacklistButton?.dataset.blacklistSticker
    || restoreTrashButton?.dataset.restoreTrash || purgeTrashButton?.dataset.purgeTrash
    || restoreButton?.dataset.restoreSticker || forgetButton?.dataset.forgetSticker;
  const allStickers = [
    ...(state?.qq?.stickers?.items || []),
    ...(state?.qq?.stickers?.trash || state?.qq?.stickers?.trashItems || []),
    ...(state?.qq?.stickers?.excludedItems || [])
  ];
  const item = allStickers.find((candidate) => candidate.id === id);
  if (!item) return;

  let route = "";
  let progressMsg = "正在处理…";
  let doneMsg = () => "操作完成。";
  if (retryFavButton) {
    route = `/api/qq/stickers/${encodeURIComponent(id)}/retry-favorite`;
    progressMsg = "正在触发 QQ 收藏重试同步…";
    doneMsg = () => "已触发单张重试同步。";
  } else if (trashButton) {
    if (!window.confirm(`将这个表情移入 7 天回收站？\n\n${item.usage || item.id}\n\n移入后将从表情库移除并在对账时清理 QQ 收藏；7 天内可在「回收站 (7天)」随时还原。`)) return;
    route = `/api/qq/stickers/${encodeURIComponent(id)}/delete`;
    progressMsg = "正在移入 7 天回收站…";
    doneMsg = () => "已移入 7 天回收站，7 天内可随时还原。";
  } else if (blacklistButton) {
    if (!window.confirm(`将这个表情移入黑名单？\n\n${item.usage || item.id}\n\n保留预览和备注，以后收到也不识别、不入库，并自动清理 QQ 收藏。可在黑名单中恢复。`)) return;
    route = `/api/qq/stickers/${encodeURIComponent(id)}/blacklist`;
    progressMsg = "正在移入黑名单…";
    doneMsg = () => "已移入黑名单，以后不再自动收录，可随时恢复。";
  } else if (restoreTrashButton) {
    route = `/api/qq/stickers/trash/${encodeURIComponent(id)}/restore`;
    progressMsg = "正在从回收站还原…";
    doneMsg = () => `已还原回表情库并加入 QQ 收藏同步队列，${agentName()}可再次使用。`;
  } else if (purgeTrashButton) {
    if (!window.confirm(`彻底删除这个表情？\n\n${item.usage || item.id}\n\n将立即删除网关记录、去重指纹和本地文件，不可还原。`)) return;
    route = `/api/qq/stickers/trash/${encodeURIComponent(id)}/purge`;
    progressMsg = "正在彻底删除…";
    doneMsg = () => "已从回收站彻底删除。";
  } else if (forgetButton) {
    if (!window.confirm(`彻底删除并忘记这个表情？\n\n${item.usage || item.id}\n\n将清除网关记录、所有去重指纹和表情库副本。下次收到会作为新表情重新识别。此操作不可撤销。`)) return;
    route = `/api/qq/stickers/${encodeURIComponent(id)}/forget`;
    progressMsg = "正在彻底删除并忘记…";
    doneMsg = () => "已彻底忘记所有指纹；下次收到会重新识别入库。";
  } else if (restoreButton) {
    if (!item.canRestore && !window.confirm("解除这个表情的黑名单？\n\n本地没有可直接恢复的完整副本。解除后，须等下次收到该表情才能恢复收录。")) return;
    route = `/api/qq/stickers/${encodeURIComponent(id)}/restore`;
    progressMsg = "正在移出黑名单…";
    doneMsg = (result) => result.result?.restored ? `已恢复到表情库并重新同步 QQ 收藏，${agentName()}可再次使用。` : "已解除黑名单；没有可直接恢复的完整副本，下次收到该表情后才能恢复收录。";
  }

  stickerActionSavingId = id;
  setStickerGalleryActionStatus(progressMsg, "progress");
  stickerGallerySignature = "";
  renderStickerGallery();
  try {
    const result = await api(route, { method: "POST", body: "{}" });
    if (result.stickers) state.qq.stickers = { ...result.stickers, labeling: state.qq.stickers?.labeling, curation: state.qq.stickers?.curation };
    if (stickerEditingId === id) {
      stickerEditingId = "";
      stickerEditDraft = "";
    }
    setStickerGalleryActionStatus(doneMsg(result), "success");
  } catch (error) {
    setStickerGalleryActionStatus(`操作失败：${error.message}`, "error");
  } finally {
    stickerActionSavingId = "";
    stickerGallerySignature = "";
    renderStickerGallery();
  }
});
els.stickerGalleryGrid.addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-sticker-edit-form]");
  if (!form) return;
  event.preventDefault();
  const id = form.dataset.stickerEditForm;
  if (!id || stickerActionSavingId) return;
  stickerEditDraft = String(new FormData(form).get("usage") || "");
  stickerActionSavingId = id;
  setStickerGalleryActionStatus("正在保存备注…", "progress");
  stickerGallerySignature = "";
  renderStickerGallery();
  try {
    const result = await api(`/api/qq/stickers/${encodeURIComponent(id)}/update`, { method: "POST", body: JSON.stringify({ usage: stickerEditDraft }) });
    state.qq.stickers = { ...result.stickers, labeling: state.qq.stickers?.labeling, curation: state.qq.stickers?.curation };
    stickerEditingId = "";
    stickerEditDraft = "";
    setStickerGalleryActionStatus("备注已保存，Agent 会立即使用新描述。", "success");
  } catch (error) {
    setStickerGalleryActionStatus(`保存失败：${error.message}`, "error");
  } finally {
    stickerActionSavingId = "";
    stickerGallerySignature = "";
    renderStickerGallery();
  }
});
window.addEventListener("hashchange", () => {
  renderView();
  restoreCurrentScroll();
});
els.replyEnabledToggle.addEventListener("change", async () => {
  const item = currentTarget();
  if (!item || replySwitchSaving) return;
  const enabled = els.replyEnabledToggle.checked;
  replySwitchSaving = true;
  els.replyEnabledToggle.disabled = true;
  try {
    const segment = item.kind === "private" ? "private" : "groups";
    const saved = await api(`/api/qq/${segment}/${encodeURIComponent(item.data.targetId)}/reply-enabled`, { method: "POST", body: JSON.stringify({ enabled }) });
    item.data.replyEnabled = saved.replyEnabled;
    await refresh();
  } catch (error) {
    showError(error);
    scheduleRefresh();
  } finally {
    replySwitchSaving = false;
    render();
  }
});
els.agentDispatchToggle.addEventListener("change", async () => {
  const enabled = els.agentDispatchToggle.checked;
  els.agentDispatchToggle.disabled = true;
  try {
    const dispatch = await api("/api/qq/agent-dispatch", { method: "POST", body: JSON.stringify({ enabled }) });
    state.agentDispatch = dispatch;
    renderServices();
    scheduleRefresh();
  } catch (error) {
    els.agentDispatchToggle.checked = !enabled;
    showError(error);
  } finally {
    els.agentDispatchToggle.disabled = false;
  }
});
for (const list of [els.groupList, els.privateList, els.sourceList]) {
  list.addEventListener("click", (event) => {
    const deleteButton = event.target.closest("[data-delete-target-key]");
    if (deleteButton) {
      event.stopPropagation();
      const target = allItems().find((candidate) => candidate.key === deleteButton.dataset.deleteTargetKey);
      if (target) openDeleteTargetDialog(target);
      return;
    }
    const button = event.target.closest("[data-target-key]");
    if (button) selectTarget(button.dataset.targetKey);
  });
}
els.conversation.addEventListener("scroll", () => {
  if (!renderedKey || !els.conversation.clientHeight) return;
  const tracker = scrollTracker(renderedKey);
  tracker.top = els.conversation.scrollTop;
  tracker.followLatest = isNearBottom();
  if (tracker.followLatest) tracker.hasNewContent = false;
  updateJumpButton();
}, { passive: true });
els.jumpToLatest.addEventListener("click", () => scrollToLatest(true));
els.sessionButton.addEventListener("click", () => postTargetAction("session").catch(showError));
els.workspace.addEventListener("click", (event) => {
  const subRetryButton = event.target.closest("[data-retry-subscription-id]");
  if (subRetryButton) {
    retrySubscription(subRetryButton.dataset.retrySubscriptionId);
    return;
  }
  const conversationRetryButton = event.target.closest("[data-retry-conversation]");
  if (conversationRetryButton) {
    retryCurrentConversation();
  }
});
document.addEventListener("click", (event) => {
  const refreshModelsButton = event.target.closest("[data-refresh-models]");
  if (refreshModelsButton) {
    refreshModelCatalog();
  }
});
els.resetButton.addEventListener("click", () => triggerResetConversation());
els.cancelButton.addEventListener("click", async () => {
  const item = currentTarget();
  if (!item) return;
  try {
    await api("/api/qq/agent/cancel", { method: "POST", body: JSON.stringify({ targetType: item.kind, targetId: item.data.targetId }) });
    scheduleRefresh();
  } catch (error) {
    showError(error);
  }
});
els.agentModel.addEventListener("change", () => {
  populateEffortOptions(null);
  markSettingsDirty();
});
els.agentReasoningEffort.addEventListener("change", markSettingsDirty);
els.agentContextTokenLimit.addEventListener("change", markSettingsDirty);
els.agentPermissionMode.addEventListener("change", markSettingsDirty);
els.agentHomeAssistantPermission.addEventListener("change", markSettingsDirty);
els.speakerGreetingRows.addEventListener("change", markSettingsDirty);
els.speakerGreetingRows.addEventListener("input", markSettingsDirty);
els.speakerGreetingRows.addEventListener("click", (event) => {
  const button = event.target.closest(".greeting-remove");
  if (!button) return;
  const row = button.closest(".speaker-greeting-row");
  const next = row.nextElementSibling || row.previousElementSibling;
  row.remove();
  markSettingsDirty();
  (next?.querySelector(".greeting-time") || els.addSpeakerGreetingButton).focus();
});
els.addSpeakerGreetingButton.addEventListener("click", () => {
  const row = appendSpeakerGreetingRow({
    id: crypto.randomUUID(), time: "", days: [0, 1, 2, 3, 4, 5, 6],
    enabled: (maintenance?.homeAssistant?.speakerReady ?? (state?.ai?.speakerGreetingsAvailable === true))
      && els.agentHomeAssistantPermission.value !== "disabled",
    weather: false
  });
  markSettingsDirty();
  row.querySelector(".greeting-time").focus();
});
els.agentCalendarRemindersEnabled.addEventListener("change", () => {
  updateParameterExplanation(currentTarget());
  markSettingsDirty();
});
els.agentGroupEssenceEnabled.addEventListener("change", () => {
  updateParameterExplanation(currentTarget());
  markSettingsDirty();
});
els.agentGroupMuteEnabled.addEventListener("change", () => {
  updateParameterExplanation(currentTarget());
  markSettingsDirty();
});
els.contextLinkGroup.addEventListener("change", () => {
  const item = currentTarget();
  if (item?.kind !== "private") return;
  const draft = contextLinkDrafts.get(item.key);
  if (!draft || draft.saving) return;
  draft.groupId = els.contextLinkGroup.value;
  draft.dirty = draft.groupId !== String(item.data.contextLink?.groupId || "");
  draft.message = draft.dirty ? "有未保存的上下文关联" : "";
  draft.error = false;
  renderContextLink(item);
});
els.discardContextLinkButton.addEventListener("click", () => {
  const item = currentTarget();
  if (item?.kind !== "private") return;
  const draft = contextLinkDrafts.get(item.key);
  if (!draft || draft.saving) return;
  draft.groupId = String(item.data.contextLink?.groupId || "");
  draft.dirty = false;
  draft.message = "";
  draft.error = false;
  renderContextLink(item);
});
els.discardAgentSettingsButton.addEventListener("click", () => {
  const item = currentTarget();
  if (!item || settingsSavingKey) return;
  settingsDirty = false;
  settingsSignature = "";
  els.agentSettingsStatus.textContent = "";
  els.agentSettingsStatus.className = "form-status";
  renderAgentSettings(item);
});
els.contextLinkForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const item = currentTarget();
  if (item?.kind !== "private") return;
  const draft = contextLinkDrafts.get(item.key);
  if (!draft?.dirty || draft.saving || settingsSavingKey) return;
  const groupId = draft.groupId || null;
  const group = groupId ? state?.qq?.groups?.[groupId] : null;
  if (groupId && !group) return;
  const warning = groupId
    ? `将此私聊加入“${group.groupName || groupId}”的上下文？\n\n双方共享模型上下文和群工作区，私聊内容可能影响群聊回复。原私聊会话搁置保留；解绑可恢复原会话，但无法抹除已进入群上下文的私聊内容。\n\n消息仍分别读取和发送，触发任务按顺序排队。文件、家居和通知自动化权限仍各自独立，不会继承群权限。`
    : "解除此私聊的群上下文关联？\n\n之后恢复搁置的原私聊会话。已进入群上下文的私聊内容仍会保留在群会话中，不能通过解绑抹除。";
  if (!window.confirm(warning)) return;
  draft.saving = true;
  draft.message = "正在保存上下文关联…";
  draft.error = false;
  renderContextLink(item);
  try {
    const response = await api(`/api/qq/private/${encodeURIComponent(item.data.targetId)}/context-link`, {
      method: "POST", body: JSON.stringify({ groupId, acknowledgeSharedContext: true })
    });
    item.data.contextLink = response.contextLink;
    item.data.contextQueue = response.contextQueue;
    draft.dirty = false;
    draft.message = groupId ? "已关联；模型上下文与群聊共享，原私聊会话保留。" : "已解绑，恢复使用原私聊会话。";
    settingsSignature = "";
    await refresh();
  } catch (error) {
    draft.message = `${error.message}。选择已保留；若相关任务尚未结束，请先终止或等待队列完成后重试。`;
    draft.error = true;
    draft.dirty = true;
  } finally {
    draft.saving = false;
    const current = currentTarget();
    if (current?.key === item.key) renderAgentSettings(current);
  }
});
els.agentSettingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const item = currentTarget();
  if (!item || settingsSavingKey || contextLinkDrafts.get(item.key)?.saving || item.data.busy || item.data.activeReply?.running || isSpeakerGreetingBusy(item.data)) return;
  const speakerGreetings = speakerGreetingDraft();
  const missingDays = speakerGreetings.findIndex((plan) => !plan.days.length);
  if (missingDays !== -1) {
    els.agentSettingsStatus.textContent = "每条播报至少要选择一个星期。";
    els.agentSettingsStatus.className = "form-status error";
    els.speakerGreetingRows.children[missingDays].querySelector(".greeting-days input").focus();
    return;
  }
  const enablingGroupFullAccess = item.kind === "group"
    && els.agentPermissionMode.value === "dangerFullAccess"
    && item.data.agentConfig?.permissionMode !== "dangerFullAccess";
  if (enablingGroupFullAccess && !window.confirm(`开启完全访问后，当前群的所有成员都能通过${agentName()}操作整台 Mac，并发送本机任意位置的文件到本群。只读通知源不会获得该权限。确认开启吗？`)) return;
  const enablingGroupHomeAccess = item.kind === "group"
    && els.agentHomeAssistantPermission.value === "group"
    && item.data.agentConfig?.homeAssistantPermission !== "group";
  if (enablingGroupHomeAccess && !window.confirm("开启全群家居权限后，本群所有成员都能请求控制已开放的设备并让小爱音箱说话。不会开放 HA 账号或系统设置，其他群不受影响。确认开启吗？")) return;
  settingsSavingKey = item.key;
  els.saveAgentSettingsButton.disabled = true;
  els.saveAgentSettingsButton.textContent = "保存中…";
  els.agentSettingsStatus.textContent = "正在保存";
  els.agentSettingsStatus.className = "form-status";
  try {
    const segment = item.kind === "private" ? "private" : "groups";
    const response = await api(`/api/qq/${segment}/${encodeURIComponent(item.data.targetId)}/config`, {
      method: "POST",
      body: JSON.stringify({
        ...(!item.data.contextLink ? {
          model: els.agentModel.value,
          reasoningEffort: els.agentReasoningEffort.value,
          contextTokenLimit: els.agentContextTokenLimit.value === "auto" ? "auto" : Number(els.agentContextTokenLimit.value)
        } : {}),
        permissionMode: els.agentPermissionMode.value,
        calendarRemindersEnabled: els.agentCalendarRemindersEnabled.checked,
        homeAssistantPermission: els.agentHomeAssistantPermission.value,
        ...(item.kind === "group" ? {
          groupEssenceEnabled: els.agentGroupEssenceEnabled.checked,
          groupMuteEnabled: els.agentGroupMuteEnabled.checked
        } : {}),
        speakerGreetings
      })
    });
    item.data.agentConfig = response.agentConfig;
    if (currentTarget()?.key === item.key) {
      settingsDirty = false;
      settingsSignature = "";
      els.agentSettingsStatus.textContent = "已保存；家居权限立即生效，其他参数下轮生效。当前 thread 保持不变。";
    }
    scheduleRefresh();
  } catch (error) {
    if (currentTarget()?.key === item.key) {
      els.agentSettingsStatus.textContent = error.message;
      els.agentSettingsStatus.className = "form-status error";
      settingsDirty = true;
    }
  } finally {
    settingsSavingKey = "";
    renderAgentSettings(currentTarget());
  }
});
els.personaNameInput.addEventListener("input", () => {
  personaNameDirty = true;
  els.personaNameStatus.textContent = "有未保存的昵称";
  els.personaNameStatus.className = "form-status";
  els.savePersonaNameButton.disabled = false;
});
els.personaNameForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!personaNameDirty) return;
  els.savePersonaNameButton.disabled = true;
  try {
    const response = await api("/api/qq/persona/name", {
      method: "POST", body: JSON.stringify({ name: els.personaNameInput.value.trim() })
    });
    state.persona = response.persona;
    personaNameDirty = false;
    els.personaNameStatus.textContent = "已保存；新消息按新昵称唤醒，下一轮模型也使用新称谓。";
    els.personaNameStatus.className = "form-status";
    render();
  } catch (error) {
    els.personaNameStatus.textContent = error.message;
    els.personaNameStatus.className = "form-status error";
    els.savePersonaNameButton.disabled = false;
  }
});
function catchphraseDraft() {
  return [...els.personaCatchphraseRows.querySelectorAll(".persona-catchphrase-row")].map((row) => ({
    text: row.querySelector('[name="catchphraseText"]').value.trim(),
    when: row.querySelector('[name="catchphraseWhen"]').value.trim()
  }));
}
function setCatchphraseDraft(entries) {
  els.personaCatchphraseRows.innerHTML = entries.map((entry, index) => catchphraseRow(entry, index)).join("")
    || '<p class="field-note">保存空列表后，下一轮回复将不再使用固定口头禅。</p>';
  personaCatchphraseDirty = true;
  els.personaCatchphraseSaveStatus.textContent = "有未保存的修改";
  els.personaCatchphraseSaveStatus.className = "form-status";
  els.savePersonaCatchphraseButton.disabled = false;
  els.addPersonaCatchphraseButton.disabled = entries.length >= 20;
}
els.personaCatchphraseRows.addEventListener("input", () => {
  personaCatchphraseDirty = true;
  els.personaCatchphraseSaveStatus.textContent = "有未保存的修改";
  els.personaCatchphraseSaveStatus.className = "form-status";
  els.savePersonaCatchphraseButton.disabled = false;
});
els.personaCatchphraseRows.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-catchphrase]");
  if (!button) return;
  const entries = catchphraseDraft();
  entries.splice(Number(button.dataset.removeCatchphrase), 1);
  setCatchphraseDraft(entries);
});
els.addPersonaCatchphraseButton.addEventListener("click", () => {
  const entries = catchphraseDraft();
  if (entries.length >= 20) return;
  entries.push({ text: "", when: "" });
  setCatchphraseDraft(entries);
  els.personaCatchphraseRows.querySelector(".persona-catchphrase-row:last-child input")?.focus();
});
els.personaCatchphraseForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!personaCatchphraseDirty) return;
  els.savePersonaCatchphraseButton.disabled = true;
  try {
    const response = await api("/api/qq/persona/catchphrases", {
      method: "POST", body: JSON.stringify({ catchphrases: catchphraseDraft() })
    });
    state.persona = response.persona;
    personaCatchphraseDirty = false;
    personaCatchphraseSignature = "";
    els.personaCatchphraseSaveStatus.textContent = "已保存；下一轮回复生效。";
    els.personaCatchphraseSaveStatus.className = "form-status";
    renderPersona(currentTarget());
  } catch (error) {
    els.personaCatchphraseSaveStatus.textContent = error.message;
    els.personaCatchphraseSaveStatus.className = "form-status error";
    els.savePersonaCatchphraseButton.disabled = false;
  }
});
els.exportPersonaButton?.addEventListener("click", async () => {
  els.exportPersonaButton.disabled = true;
  els.personaPortabilityStatus.textContent = "正在导出人格文件…";
  els.personaPortabilityStatus.className = "form-status";
  try {
    const bundle = await api("/api/qq/persona/export");
    const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    const safeName = String(bundle?.ownerStyle?.agentName || bundle?.core?.name || "agent").replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, "_");
    const blob = new Blob([`${JSON.stringify(bundle, null, 2)}\n`], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${safeName}-persona-${stamp}.laodai-persona.json`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    els.personaPortabilityStatus.textContent = `已导出（${bundle?.examples?.examples?.length || 0} 条情境示例）。`;
  } catch (error) {
    els.personaPortabilityStatus.textContent = error.message;
    els.personaPortabilityStatus.className = "form-status error";
  } finally {
    els.exportPersonaButton.disabled = false;
  }
});
els.importPersonaButton?.addEventListener("click", () => {
  els.importPersonaFileInput.value = "";
  els.importPersonaFileInput.click();
});
els.importPersonaFileInput?.addEventListener("change", async () => {
  const file = els.importPersonaFileInput.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const displayName = parsed?.ownerStyle?.agentName || parsed?.core?.name || "未命名";
    const exampleCount = Array.isArray(parsed?.examples) ? parsed.examples.length : (parsed?.examples?.examples?.length ?? 0);
    const catchphrases = parsed?.ownerStyle?.activeCatchphrases ?? parsed?.core?.catchphrases ?? [];
    if (!confirm(`确定导入人格「${displayName}」？\n来源：${parsed?.core?.source || "未知"}\n情境示例：${exampleCount} 条 · 口头禅：${catchphrases.length} 条\n导入后将覆盖当前人格，下一轮回复生效。`)) {
      return;
    }
    els.importPersonaButton.disabled = true;
    els.personaPortabilityStatus.textContent = "正在导入人格…";
    els.personaPortabilityStatus.className = "form-status";
    const result = await api("/api/qq/persona/import", {
      method: "POST",
      body: JSON.stringify(parsed)
    });
    state.persona = result.persona;
    personaNameDirty = false;
    personaCatchphraseDirty = false;
    personaCatchphraseSignature = "";
    els.personaPortabilityStatus.textContent = `已导入「${result.name}」（${result.exampleCount} 条示例，${result.catchphraseCount} 条口头禅）。`;
    renderPersona(currentTarget());
    scheduleRefresh();
  } catch (error) {
    els.personaPortabilityStatus.textContent = error.message;
    els.personaPortabilityStatus.className = "form-status error";
  } finally {
    els.importPersonaButton.disabled = false;
    els.importPersonaFileInput.value = "";
  }
});
els.resetPersonaButton?.addEventListener("click", async () => {
  if (!confirm("确定移除已导入人格并恢复为默认基础人格？")) return;
  els.resetPersonaButton.disabled = true;
  els.personaPortabilityStatus.textContent = "正在恢复默认人格…";
  els.personaPortabilityStatus.className = "form-status";
  try {
    const result = await api("/api/qq/persona/reset-imported", { method: "POST", body: "{}" });
    state.persona = result.persona;
    personaNameDirty = false;
    personaCatchphraseDirty = false;
    personaCatchphraseSignature = "";
    els.personaPortabilityStatus.textContent = "已恢复默认基础人格。";
    renderPersona(currentTarget());
    scheduleRefresh();
  } catch (error) {
    els.personaPortabilityStatus.textContent = error.message;
    els.personaPortabilityStatus.className = "form-status error";
  } finally {
    els.resetPersonaButton.disabled = false;
  }
});
els.stickerLabelModel.addEventListener("change", () => {
  stickerLabelDirty = true;
  els.stickerLabelStatus.textContent = "有未保存的修改";
  els.stickerLabelStatus.className = "form-status";
  renderStickerLabelSettings();
});
els.stickerLabelForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!stickerLabelDirty) return;
  els.saveStickerLabelButton.disabled = true;
  els.saveStickerLabelButton.textContent = "保存中…";
  els.stickerLabelStatus.textContent = "正在保存";
  els.stickerLabelStatus.className = "form-status";
  try {
    const response = await api("/api/qq/stickers/label-settings", {
      method: "POST",
      body: JSON.stringify({ model: els.stickerLabelModel.value })
    });
    state.qq.stickers.labeling = response;
    stickerLabelDirty = false;
    stickerLabelSignature = "";
    els.stickerLabelStatus.textContent = "已保存；两项任务从下次启动时使用，新旧会话模型不变。";
    renderStickerLabelSettings();
    scheduleRefresh();
  } catch (error) {
    els.stickerLabelStatus.textContent = error.message;
    els.stickerLabelStatus.className = "form-status error";
    stickerLabelDirty = true;
  } finally {
    els.saveStickerLabelButton.textContent = "保存共用模型";
    els.saveStickerLabelButton.disabled = !stickerLabelDirty;
  }
});
els.composer.addEventListener("submit", async (event) => {
  event.preventDefault();
  const item = currentTarget();
  const text = els.promptInput.value.trim();
  if (!text || !item) return;
  els.sendButton.disabled = true;
  try {
    await api("/api/qq/agent-message", { method: "POST", body: JSON.stringify({ targetType: item.kind, targetId: item.data.targetId, text }) });
    els.promptInput.value = "";
    scheduleRefresh();
  } catch (error) {
    showError(error);
  } finally {
    els.sendButton.disabled = !currentTarget();
  }
});

async function loadGroupCandidates() {
  if (groupCandidatesLoading) return;
  groupCandidatesLoading = true;
  els.groupCandidate.disabled = true;
  els.saveGroupButton.disabled = true;
  els.reloadGroupCandidatesButton.disabled = true;
  els.groupCandidate.innerHTML = '<option value="">正在读取群列表…</option>';
  els.groupFormStatus.textContent = "正在读取机器人已加入的群…";
  els.groupFormStatus.className = "form-status";
  try {
    const result = await api("/api/qq/groups/available");
    const groups = result.groups || [];
    els.groupCandidate.innerHTML = groups.length
      ? '<option value="">请选择 QQ 群</option>' + groups.map((group) => `<option value="${escapeHtml(group.groupId)}">${escapeHtml(group.groupName || "未命名群")} · ${escapeHtml(group.groupId)}</option>`).join("")
      : '<option value="">没有可加入的群</option>';
    els.groupCandidate.disabled = !groups.length;
    els.saveGroupButton.disabled = true;
    els.groupFormStatus.textContent = groups.length ? `可选择 ${groups.length} 个群；加入后立即生效。` : "机器人已加入的群都已管理，或被设为只读通知源。";
    els.groupFormStatus.className = "form-status";
  } catch (error) {
    els.groupCandidate.innerHTML = '<option value="">读取失败</option>';
    els.groupFormStatus.textContent = error.message;
    els.groupFormStatus.className = "form-status error";
  } finally {
    groupCandidatesLoading = false;
    els.reloadGroupCandidatesButton.disabled = false;
  }
}

function closeGroupForm() {
  els.groupForm.hidden = true;
  els.addGroupButton.hidden = false;
  els.groupForm.reset();
  els.groupFormStatus.textContent = "";
  els.groupFormStatus.className = "form-status";
}

els.addGroupButton.addEventListener("click", () => {
  els.groupForm.hidden = false;
  els.addGroupButton.hidden = true;
  loadGroupCandidates().catch(showError);
});
els.reloadGroupCandidatesButton.addEventListener("click", () => loadGroupCandidates().catch(showError));
els.groupCandidate.addEventListener("change", () => { els.saveGroupButton.disabled = !els.groupCandidate.value; });
els.cancelGroupButton.addEventListener("click", closeGroupForm);
els.groupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const groupId = els.groupCandidate.value;
  if (!groupId || groupCandidatesLoading) return;
  els.saveGroupButton.disabled = true;
  els.groupFormStatus.textContent = "正在加入白名单…";
  els.groupFormStatus.className = "form-status";
  try {
    await api("/api/qq/groups", { method: "POST", body: JSON.stringify({ groupId }) });
    closeGroupForm();
    selectedKey = `group:${groupId}`;
    await refresh();
  } catch (error) {
    els.groupFormStatus.textContent = error.message;
    els.groupFormStatus.className = "form-status error";
    els.saveGroupButton.disabled = false;
  }
});

let friendCandidatesLoading = false;
let availableFriendsCache = [];

async function loadFriendCandidates() {
  if (friendCandidatesLoading) return;
  friendCandidatesLoading = true;
  els.reloadFriendCandidatesButton.disabled = true;
  els.privateFriendCandidate.innerHTML = '<option value="">正在读取好友列表…</option>';
  els.privateFriendCandidate.disabled = true;
  els.privateFormStatus.textContent = "正在读取机器人好友列表…";
  els.privateFormStatus.className = "form-status";
  try {
    const result = await api("/api/qq/friends/available");
    const friends = result.friends || [];
    availableFriendsCache = friends;
    els.privateFriendCandidate.innerHTML = friends.length
      ? '<option value="">从好友列表选择（或下方手动输入）</option>' + friends.map((f) => {
          const label = f.remark && f.nickname && f.remark !== f.nickname
            ? `${f.remark}（${f.nickname}）`
            : (f.displayName || f.remark || f.nickname || "未命名好友");
          return `<option value="${escapeHtml(f.userId)}">${escapeHtml(label)} · ${escapeHtml(f.userId)}</option>`;
        }).join("")
      : '<option value="">暂无可选择的好友（可下方手动输入）</option>';
    els.privateFriendCandidate.disabled = !friends.length;
    els.privateFormStatus.textContent = friends.length ? `已加载 ${friends.length} 位好友，可选择或手动填写 QQ 号。` : "暂无可添加的 QQ 好友，请在下方手动填写 QQ 号。";
    els.privateFormStatus.className = "form-status";
  } catch (error) {
    availableFriendsCache = [];
    els.privateFriendCandidate.innerHTML = '<option value="">读取好友失败，请手动输入</option>';
    els.privateFormStatus.textContent = `${error.message}；仍可在下方手动输入 QQ 号。`;
    els.privateFormStatus.className = "form-status error";
  } finally {
    friendCandidatesLoading = false;
    els.reloadFriendCandidatesButton.disabled = false;
  }
}

els.addPrivateButton.addEventListener("click", () => {
  els.privateForm.hidden = false;
  els.addPrivateButton.hidden = true;
  els.privateFormStatus.textContent = "";
  els.privateFormStatus.className = "form-status";
  loadFriendCandidates().catch(showError);
  els.privateUserId.focus();
});
els.reloadFriendCandidatesButton.addEventListener("click", () => loadFriendCandidates().catch(showError));
els.privateFriendCandidate.addEventListener("change", () => {
  const userId = els.privateFriendCandidate.value;
  if (!userId) return;
  const friend = availableFriendsCache.find((item) => item.userId === userId);
  els.privateUserId.value = userId;
  if (friend && !els.privateDisplayName.value.trim()) {
    els.privateDisplayName.value = friend.displayName || friend.remark || friend.nickname || "";
  }
});
els.cancelPrivateButton.addEventListener("click", () => {
  els.privateForm.hidden = true;
  els.addPrivateButton.hidden = false;
  els.privateForm.reset();
  els.privateFormStatus.textContent = "";
  els.privateFormStatus.className = "form-status";
});
els.privateForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  els.savePrivateButton.disabled = true;
  els.privateFormStatus.textContent = "正在加入白名单…";
  els.privateFormStatus.className = "form-status";
  try {
    const userId = els.privateUserId.value.trim();
    await api("/api/qq/private-chats", { method: "POST", body: JSON.stringify({ userId, displayName: els.privateDisplayName.value.trim() }) });
    els.privateForm.hidden = true;
    els.addPrivateButton.hidden = false;
    els.privateForm.reset();
    selectedKey = `private:${userId}`;
    await refresh();
  } catch (error) {
    els.privateFormStatus.textContent = error.message;
    els.privateFormStatus.className = "form-status error";
  } finally {
    els.savePrivateButton.disabled = false;
  }
});

els.addSubscriptionButton.addEventListener("click", () => openSubscriptionForm());
els.cancelSubscriptionButton.addEventListener("click", closeSubscriptionForm);
els.subscriptionList.addEventListener("click", async (event) => {
  const item = currentTarget();
  if (!item) return;
  const edit = event.target.closest("[data-edit-subscription]");
  if (edit) {
    const subscription = (item.data.subscriptions || []).find((candidate) => candidate.id === edit.dataset.editSubscription);
    if (subscription) openSubscriptionForm(subscription);
    return;
  }
  const remove = event.target.closest("[data-delete-subscription]");
  if (!remove || !confirm("删除这条订阅？该目标尚未消费的来源消息也会被释放；其他目标的订阅不受影响。")) return;
  try {
    await api(`/api/qq/subscriptions/${encodeURIComponent(remove.dataset.deleteSubscription)}/delete`, { method: "POST", body: "{}" });
    closeSubscriptionForm();
    scheduleRefresh();
  } catch (error) {
    showError(error);
  }
});
els.subscriptionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const item = currentTarget();
  if (!item) return;
  try {
    await api("/api/qq/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        id: els.subscriptionId.value || undefined,
        targetType: item.kind,
        targetId: item.data.targetId,
        sourceGroupId: els.subscriptionSource.value,
        mode: "AUTO",
        intakeMode: els.subscriptionIntake.value,
        collectionDelayMinutes: Number(els.subscriptionDelay.value || 10),
        enabled: els.subscriptionEnabled.checked
      })
    });
    closeSubscriptionForm();
    scheduleRefresh();
  } catch (error) {
    showError(error);
  }
});

function showError(error) {
  const message = error?.message || String(error || "操作失败");
  els.groupError.hidden = false;
  if (els.groupErrorTitle) els.groupErrorTitle.textContent = "操作失败";
  if (els.groupErrorText) els.groupErrorText.textContent = message;
  else els.groupError.textContent = message;
  if (els.groupErrorRetryButton) {
    const item = currentTarget();
    const canRetry = Boolean(item && collectTargetErrors(item.data).hasErrors && !getActiveReply(item.data).running);
    els.groupErrorRetryButton.hidden = !canRetry;
  }
}

function setStickerGalleryActionStatus(message, tone = "") {
  els.stickerGalleryActionStatus.textContent = message;
  els.stickerGalleryActionStatus.className = `gallery-action-status ${tone}`.trim();
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString("zh-CN", { hour12: false });
}

function formatTrigger(value) {
  return ({ mention: "被 @ / 私聊触发", followup: "新消息接话", message_count: "消息数量触发", scheduled: "定时触发", subscription_auto: "自动通知订阅", "qzone-feed": "查看好友动态", "qzone-post": "发布 QQ 空间动态", retry: "重试", control: "控制指令" })[value] || "—";
}

function formatRole(value) {
  return ({ owner: "群主", admin: "管理员", member: "成员" })[value] || "成员";
}

function formatBytes(value) {
  const bytes = Number(value || 0);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function effortLabel(value) {
  return ({ auto: "自动", none: "无", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最大", ultra: "极致" })[value] || String(value || "默认");
}

function formatTokenLimit(value) {
  if (value === "auto") return "自动";
  const tokens = Number(value || 0);
  if (!tokens) return "默认";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 ? 1 : 0)}M`;
  return `${Math.round(tokens / 1000)}K`;
}

function permissionModeLabel(value) {
  return ({ readOnly: "只读", workspaceWrite: "工作区", dangerFullAccess: "完全访问" })[value] || "工作区";
}

els.lanLogoutButton?.addEventListener("click", async () => {
  try {
    await fetch(`${HUB}/api/lan-auth/logout`, { method: "POST" });
  } finally {
    location.replace("/login.html");
  }
});

applyResponsiveLayout();
if (await checkLanSession()) {
  void pollQQLoginStatus();
  await refresh();
  connectStream();
}
