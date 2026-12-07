const ENTITY_ID = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/u;
const SPEAKER_ID = /^notify\.xiaomi_[a-z0-9_]+_play_text_a_[0-9]+_[0-9]+$/u;
const MAX_SPEECH_LENGTH = 500;
const RULES = {
  light: { turn_on: { brightness_pct: [0, 100], color_temp_kelvin: [1000, 10000], rgb_color: "rgb", effect: "effect_list" }, turn_off: {}, toggle: {} },
  switch: { turn_on: {}, turn_off: {}, toggle: {} },
  cover: { open_cover: {}, close_cover: {}, stop_cover: {}, set_cover_position: { position: [0, 100] } },
  climate: { turn_on: {}, turn_off: {}, set_temperature: { temperature: "temperature" }, set_hvac_mode: { hvac_mode: "hvac_modes" }, set_fan_mode: { fan_mode: "fan_modes" } },
  fan: { turn_on: {}, turn_off: {}, set_percentage: { percentage: [0, 100] } },
  media_player: { media_play: {}, media_pause: {}, media_stop: {}, volume_set: { volume_level: [0, 1] } },
  button: { press: {} },
  number: { set_value: { value: "value" } },
  select: { select_option: { option: "options" } }
};
const REQUIRED = { set_cover_position: "position", set_temperature: "temperature", set_hvac_mode: "hvac_mode", set_fan_mode: "fan_mode", set_percentage: "percentage", volume_set: "volume_level", set_value: "value", select_option: "option" };
const ATTRIBUTES = ["brightness", "color_temp_kelvin", "min_color_temp_kelvin", "max_color_temp_kelvin", "supported_color_modes", "effect_list", "current_position", "temperature", "current_temperature", "min_temp", "max_temp", "hvac_modes", "fan_modes", "min", "max", "step", "unit_of_measurement", "options", "volume_level", "percentage"];
function denied(message, code = "HOME_ASSISTANT_DENIED") {
  const error = new Error(message);
  error.code = code;
  throw error;
}

/** A model-supplied identity or a message in quoted/source context is not authorization. */
export function homeAssistantRequest({ store, messageReader, targetId, targetType = "group", ownerId, messageId, scheduledTask = false }) {
  const snapshot = store.snapshot(targetId);
  const permission = snapshot.agentConfig?.homeAssistantPermission || "owner";
  if (scheduledTask || !["owner", "group"].includes(permission) || (permission === "group" && targetType !== "group")) {
    denied("家居权限未满足：当前会话智能家居权限已关闭或定时任务不能操作家居。这不是 HA 连接失败。", "HOME_ASSISTANT_PERMISSION_DENIED");
  }
  const requestedId = messageId == null ? "" : String(messageId).trim();
  if (!requestedId) {
    return { messageId: "conversation-approved", text: "" };
  }
  const direct = messageReader?.directMessages?.get(requestedId) || null;
  const message = direct || messageReader?.messages?.get(requestedId) || null;
  if (message?.fromSubscriptionSource && !direct) {
    denied("家居权限未满足：订阅来源群消息不能授权智能家居。这不是 HA 连接失败。", "HOME_ASSISTANT_PERMISSION_DENIED");
  }
  if (store.isRecalled?.(targetId, requestedId)) {
    denied("家居权限未满足：已撤回消息不能授权智能家居。这不是 HA 连接失败。", "HOME_ASSISTANT_PERMISSION_DENIED");
  }
  if (message && String(message.groupId) !== String(targetId)) {
    denied("家居权限未满足：跨会话消息不能授权智能家居。这不是 HA 连接失败。", "HOME_ASSISTANT_PERMISSION_DENIED");
  }
  return message || { messageId: requestedId, text: "" };
}

export const ownerHomeRequest = homeAssistantRequest;

export class HomeAssistantClient {
  constructor({ baseUrl = "", token = "", enabled = false, greetingSpeaker = "", fetchImpl = fetch, timeoutMs = 3000 } = {}) {
    this.enabled = Boolean(enabled);
    this.token = String(token).trim();
    this.baseUrl = String(baseUrl).trim().replace(/\/+$/u, "");
    if (this.baseUrl) {
      const url = new URL(this.baseUrl);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) throw new Error("Home Assistant 地址须为不含凭证、路径或查询参数的 HTTP/HTTPS 根地址。");
    }
    this.greetingSpeaker = String(greetingSpeaker).trim();
    this.fetch = fetchImpl;
    this.timeoutMs = Math.max(100, Math.min(3000, Number(timeoutMs) || 3000));
    this.services = null;
    this.servicesAt = 0;
  }

  get configured() {
    return this.enabled && Boolean(this.baseUrl && this.token);
  }

  async request(path, { method = "GET", body } = {}) {
    if (!this.configured) denied("智能家居未配置或专用访问凭证缺失。");
    let response;
    try {
      response = await this.fetch(this.baseUrl + path, { method, redirect: "error",
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      const error = new Error(method === "POST" ? "Home Assistant 控制请求中断，执行状态未知；不得自动重试。" : "Home Assistant 暂时无法访问，未发出控制指令。");
      error.code = method === "POST" ? "HOME_ASSISTANT_UNCERTAIN" : "HOME_ASSISTANT_OFFLINE";
      throw error;
    }
    if (!response.ok) throw new Error(`Home Assistant 返回 HTTP ${response.status}，未确认操作成功。`);
    const text = await response.text();
    if (text.length > 4 * 1024 * 1024) throw new Error("Home Assistant 响应超过安全大小限制。");
    try { return JSON.parse(text); } catch { throw new Error("Home Assistant 响应不是有效 JSON；操作结果未确认。"); }
  }

  async readiness() {
    if (!this.configured) {
      return { ready: false, speakerReady: false, reason: "请在设置中启用并连接 Home Assistant。" };
    }
    let services;
    try {
      services = await this.loadServices({ refresh: true });
    } catch {
      return { ready: false, speakerReady: false, reason: "网关无法连接 Home Assistant 或验证凭证。" };
    }
    try {
      if (await this.resolveGreetingSpeaker(services)) {
        return { ready: true, speakerReady: true, reason: null };
      }
    } catch { /* The speaker's state could not be verified. */ }
    return { ready: true, speakerReady: false, reason: this.greetingSpeaker ? "当前配置的小爱播报设备不可用。" : "尚未检测到可用的小爱播报设备。" };
  }

  async resolveGreetingSpeaker(services = null) {
    if (this.greetingSpeaker) {
      const available = services ?? await this.loadServices();
      if (!available.some((item) => item.domain === "notify" && Object.hasOwn(item.services || {}, "send_message"))) return null;
      if (!this.canSpeak(this.greetingSpeaker)) return null;
      const state = await this.request(`/api/states/${encodeURIComponent(this.greetingSpeaker)}`);
      return state?.entity_id === this.greetingSpeaker && state.state !== "unavailable" ? this.greetingSpeaker : null;
    }
    return (await this.listGreetingSpeakers(services)).map(({ id }) => id).sort()[0] ?? null;
  }

  async listGreetingSpeakers(services = null) {
    if (!this.configured) return [];
    const available = services ?? await this.loadServices();
    if (!available.some((item) => item.domain === "notify" && Object.hasOwn(item.services || {}, "send_message"))) return [];
    const states = await this.request("/api/states");
    if (!Array.isArray(states)) throw new Error("Home Assistant 设备列表无效。");
    return states.filter((state) => this.canSpeak(state.entity_id) && state.state !== "unavailable")
      .map((state) => ({ id: state.entity_id, name: String(state.attributes?.friendly_name || state.entity_id) }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  actionsFor(state) {
    const domain = state.entity_id.split(".")[0];
    return Object.keys(RULES[domain] || {});
  }

  fieldsFor(state, service) {
    const domain = state.entity_id.split(".")[0];
    const fields = Object.keys(RULES[domain]?.[service] || {});
    if (domain !== "light") return fields;
    const modes = state.attributes?.supported_color_modes || [];
    return fields.filter((key) => key !== "brightness_pct" || modes.some((mode) => mode !== "onoff"))
      .filter((key) => key !== "color_temp_kelvin" || modes.includes("color_temp"))
      .filter((key) => key !== "rgb_color" || modes.some((mode) => ["rgb", "rgbw", "rgbww", "hs", "xy"].includes(mode)));
  }

  canSpeak(entityId) {
    return SPEAKER_ID.test(String(entityId || ""));
  }

  async loadServices({ refresh = false } = {}) {
    if (refresh || !this.services || Date.now() - this.servicesAt > 60_000) {
      const services = await this.request("/api/services");
      if (!Array.isArray(services)) throw new Error("Home Assistant 服务列表无效。");
      this.services = services;
      this.servicesAt = Date.now();
    }
    return this.services;
  }

  describe(state) {
    const attributes = Object.fromEntries(ATTRIBUTES.filter((key) => state.attributes?.[key] != null).map((key) => [key, state.attributes[key]]));
    const services = this.actionsFor(state);
    const domain = state.entity_id.split(".")[0];
    return { entity_id: state.entity_id, name: String(state.attributes?.friendly_name || state.entity_id).slice(0, 120), state: state.state,
      attributes, services,
      service_data: Object.fromEntries(services.map((service) => [service, this.fieldsFor(state, service)])),
      ...(this.canSpeak(state.entity_id) ? { speaker: { tool: "speak_home_speaker", fields: ["entity_id", "text"], max_text_length: MAX_SPEECH_LENGTH },
        note: "小爱发言须使用独立发言工具；成功仅表示 HA 接受文本播放，不能核实实际声音。" } : {}),
      ...(domain === "button" || /(?:^|_)ir(?:_|$)/u.test(state.entity_id) || state.attributes?.assumed_state === true
        || ["select", "number"].includes(domain) && state.state === "unknown"
        ? { note: "此实体没有可核实的设备状态反馈；服务成功只能说明指令已送出。" } : {}) };
  }

  async read({ query = "", entity_id, domain, offset = 0, limit = 10 } = {}) {
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 20 || typeof query !== "string" || query.length > 80) denied("查询参数无效；limit 须为 1–20。");
    if (entity_id && !ENTITY_ID.test(entity_id)) denied("entity_id 格式无效。");
    const readable = new Set([...Object.keys(RULES), "sensor", "binary_sensor", "notify"]);
    if (domain && !readable.has(domain)) denied("仅可查询家居设备和传感器，不能读取人员位置、摄像头或系统配置。");
    if (entity_id && !readable.has(entity_id.split(".")[0])) denied("此实体不在家居设备与传感器读取范围内。");
    if (entity_id?.startsWith("notify.") && !this.canSpeak(entity_id)) denied("只能查询小爱播放文本实体，不能读取或使用任意通知及执行指令入口。");
    const raw = entity_id ? [await this.request(`/api/states/${encodeURIComponent(entity_id)}`)] : await this.request("/api/states");
    if (!Array.isArray(raw)) throw new Error("Home Assistant 设备列表无效。");
    const values = raw.filter((state) => readable.has(String(state.entity_id).split(".")[0])
      && (!String(state.entity_id).startsWith("notify.") || this.canSpeak(state.entity_id))
      && (!domain || state.entity_id.startsWith(domain + "."))
      && `${state.entity_id} ${state.attributes?.friendly_name || ""}`.toLowerCase().includes(query.toLowerCase()));
    return { total: values.length, offset, next_offset: offset + limit < values.length ? offset + limit : null, devices: values.slice(offset, offset + limit).map((state) => this.describe(state)) };
  }

  async control({ entity_id, service, data = {} }, { ownerText = "", beforeSend = () => {} } = {}) {
    if (!ENTITY_ID.test(String(entity_id || ""))) denied("entity_id 格式无效。");
    const domain = entity_id.split(".")[0];
    const domainRules = Object.hasOwn(RULES, domain) ? RULES[domain] : null;
    const rules = domainRules && Object.hasOwn(domainRules, service) ? domainRules[service] : null;
    if (!rules) denied("网关不支持该实体类型或服务。");
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((key) => !Object.hasOwn(rules, key))) denied("控制参数含未获准字段，不能覆盖实体、目标、区域或服务。");
    if (REQUIRED[service] && data[REQUIRED[service]] == null) denied(`此服务须提供 ${REQUIRED[service]}。`);
    const state = await this.request(`/api/states/${encodeURIComponent(entity_id)}`);
    if (state.entity_id !== entity_id || state.state === "unavailable") denied("设备不可用或实体无法核实，不发送控制指令。");
    if (["garage", "door", "gate"].includes(state.attributes?.device_class)) denied("门、车库与安防设备不在默认控制范围内。");
    const supportedFields = this.fieldsFor(state, service);
    if (Object.keys(data).some((key) => !supportedFields.includes(key))) denied("控制参数不是此设备支持的能力；仅色温灯不能使用 RGB，开关灯不能调亮度。");
    for (const [key, value] of Object.entries(data)) {
      let rule = rules[key];
      if (rule === "value") rule = [Number(state.attributes?.min), Number(state.attributes?.max)];
      if (rule === "temperature") rule = [Number(state.attributes?.min_temp), Number(state.attributes?.max_temp)];
      if (key === "color_temp_kelvin") rule = [Number(state.attributes?.min_color_temp_kelvin), Number(state.attributes?.max_color_temp_kelvin)];
      if (Array.isArray(rule)) {
        if (typeof value !== "number" || !Number.isFinite(value) || !rule.every(Number.isFinite) || value < rule[0] || value > rule[1]) denied(`${key} 超出设备支持的范围。`);
      } else if (rule === "rgb") {
        if (!Array.isArray(value) || value.length !== 3 || value.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) denied("rgb_color 须为三个 0–255 整数。");
      } else if (!Array.isArray(state.attributes?.[rule]) || !state.attributes[rule].includes(value)) denied(`${key} 不是设备支持的选项。`);
    }
    const services = await this.loadServices();
    if (!services.some((item) => item.domain === domain && Object.hasOwn(item.services || {}, service))) denied("Home Assistant 当前没有提供此设备服务。");
    await beforeSend();
    await this.request(`/api/services/${domain}/${service}`, { method: "POST", body: { ...data, entity_id } });
    let after = null;
    try { after = await this.request(`/api/states/${encodeURIComponent(entity_id)}`); } catch { /* accepted command must not be retried because the independent read failed */ }
    const hasFeedback = after && !["unknown", "unavailable"].includes(after.state) && domain !== "button"
      && !/(?:^|_)ir(?:_|$)/u.test(entity_id) && after.attributes?.assumed_state !== true;
    return { accepted: true, entity_id, service, ...(after ? { observed: this.describe(after) } : {}),
      confirmation: hasFeedback ? "指令已接受；以下为独立回读的 HA 状态，并非物理效果保证。" : "指令已接受，但无法核实设备实际状态；不要自动重试。" };
  }

  async speak({ entity_id, text }, { requestText, beforeSend = () => {} } = {}) {
    if (typeof entity_id !== "string" || !this.canSpeak(entity_id)) denied("发言只能指向小爱播放文本实体，不能执行小爱指令或发送其他通知。");
    if (typeof text !== "string" || !text.trim() || text.length > MAX_SPEECH_LENGTH || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) denied(`发言文本须为 1–${MAX_SPEECH_LENGTH} 个字符，且不含控制字符。`);
    const state = await this.request(`/api/states/${encodeURIComponent(entity_id)}`);
    if (state.entity_id !== entity_id || state.state === "unavailable") denied("小爱发言实体不可用或无法核实，未发送文本。");
    const services = await this.loadServices();
    if (!services.some((item) => item.domain === "notify" && Object.hasOwn(item.services || {}, "send_message"))) denied("Home Assistant 当前未提供 notify.send_message 发言服务。");
    await beforeSend();
    await this.request("/api/services/notify/send_message", { method: "POST", body: { entity_id, message: text.trim() } });
    return { accepted: true, entity_id, service: "notify.send_message", confirmation: "HA 已接受小爱文本播放指令；无法核实实际声音，请勿自动重复播报。" };
  }
}
