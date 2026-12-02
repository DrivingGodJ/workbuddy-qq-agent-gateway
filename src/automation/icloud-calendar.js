import { createHash } from "node:crypto";
import ICAL from "ical.js";
import { SaxesParser } from "saxes";

const dav = "DAV:";
const cal = "urn:ietf:params:xml:ns:caldav";
const globalCalDav = "https://caldav.icloud.com/";
const mainlandCalDav = "https://caldav.icloud.com.cn/";
const calDavHost = /^(?:(?:[a-z0-9-]+\.)+|p\d+-)?caldav\.icloud\.com(?:\.cn)?$/i;
const names = ["学习", "社团", "活动"];
const day = 86_400_000;
const timezone = "Asia/Shanghai";
const shanghaiDate = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short" });

class ICloudAuthenticationError extends Error {}

function multistatus(xml) {
  const root = { children: [] };
  const stack = [root];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => { throw new Error("iCloud 返回了不支持的 XML 文档类型"); });
  parser.on("opentag", ({ uri, local, attributes }) => {
    const element = { uri, local, attributes, text: "", children: [] };
    stack.at(-1).children.push(element);
    stack.push(element);
  });
  for (const event of ["text", "cdata"]) parser.on(event, (text) => { stack.at(-1).text += text; });
  parser.on("closetag", () => stack.pop());
  parser.write(xml).close();
  const response = child(root, dav, "multistatus");
  if (!response) throw new Error("iCloud 返回的日历数据格式无效");
  return response.children.filter((item) => item.uri === dav && item.local === "response");
}

function child(node, uri, local) {
  return node?.children.find((item) => item.uri === uri && item.local === local);
}

function property(response, uri, local) {
  for (const group of response?.children.filter((item) => item.uri === dav && item.local === "propstat") || []) {
    if (!/\s2\d\d(?:\s|$)/.test(child(group, dav, "status")?.text || "")) continue;
    const value = child(child(group, dav, "prop"), uri, local);
    if (value) return value;
  }
  return null;
}

function xml(body) {
  return '<?xml version="1.0" encoding="UTF-8"?>' + body;
}

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
}

function davTime(date) {
  return date.toISOString().replace(/[-:]|\.\d{3}/g, "");
}

function boundary(value, end = false) {
  if (!value) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(value + "T00:00:00+08:00") : new Date(value);
  if (!Number.isFinite(date.valueOf())) throw new Error("日历查询日期无效");
  return end && value.length === 10 ? new Date(+date + day) : date;
}

function dateValue(date) {
  return date.zone === ICAL.Timezone.localTimezone
    ? new Date(date.toString().slice(0, 19) + (date.isDate ? "T00:00:00" : "") + "+08:00")
    : date.toJSDate();
}

function expandEvents(raw, calendarName, rangeStart, rangeEnd, query, limit) {
  const calendar = new ICAL.Component(ICAL.parse(raw));
  const events = calendar.getAllSubcomponents("vevent");
  const items = [];
  for (const component of events) {
    if (component.hasProperty("recurrence-id")) continue;
    const event = new ICAL.Event(component);
    if (component.getFirstPropertyValue("status") === "CANCELLED" || !event.startDate) continue;
    const append = ({ item, startDate, endDate }) => {
      if (item.component.getFirstPropertyValue("status") === "CANCELLED") return;
      const start = dateValue(startDate), end = dateValue(endDate);
      if (!(start < rangeEnd && end >= rangeStart)) return;
      if (query && ![item.summary, item.location, item.description].join("\n").toLowerCase().includes(query)) return;
      items.push({ title: item.summary || "", calendarName, start: start.toISOString(),
        end: end.toISOString(), allDay: startDate.isDate, location: item.location || "" });
    };
    if (event.isRecurring()) {
      const iterator = event.iterator();
      let current;
      // Some servers return full series even for a date-limited calendar-query.
      for (let step = 0; step < 20_000 && items.length < limit && (current = iterator.next()); step++) {
        if (dateValue(current) >= rangeEnd) break;
        append(event.getOccurrenceDetails(current));
      }
    } else {
      append({ item: event, startDate: event.startDate, endDate: event.endDate });
    }
  }
  return items;
}

export class ICloudCalendarClient {
  calendarOnly = true;

  constructor({ appleId, password, fetchImpl = fetch } = {}) {
    this.appleId = appleId;
    this.password = password;
    this.fetchImpl = fetchImpl;
  }

  async configure({ appleId, password, disconnect } = {}) {
    if (disconnect === true) {
      this.appleId = this.password = this.discovery = undefined;
      return { connected: false, calendars: [] };
    }
    if (typeof appleId !== "string" || !/^[^\s:]{1,254}$/.test(appleId.trim())
      || typeof password !== "string" || !/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i.test(password.trim())) {
      throw new Error("请填写 Apple ID 和 Apple 生成的应用专用密码");
    }
    const candidate = new ICloudCalendarClient({ appleId: appleId.trim(), password: password.trim(), fetchImpl: this.fetchImpl });
    const { calendars } = await candidate.listCalendars();
    this.appleId = candidate.appleId;
    this.password = candidate.password;
    this.discovery = candidate.discovery;
    return { connected: true, calendars: calendars.map(({ name }) => name) };
  }

  async request(url, method, { body, depth, headers = {}, status = [207] } = {}) {
    if (!this.appleId || !this.password) throw new Error("请先在设置 → 智能家居与权限中连接 iCloud 日历");
    const authorization = "Basic " + Buffer.from(this.appleId + ":" + this.password).toString("base64");
    const signal = AbortSignal.timeout(12_000);
    for (let redirects = 0; redirects < 5; redirects++) {
      const target = new URL(url);
      if (target.protocol !== "https:" || target.username || target.password || target.port || !calDavHost.test(target.hostname)) {
        throw new Error("iCloud 返回的日历地址无效");
      }
      const response = await this.fetchImpl(target, { method, body, redirect: "manual", signal,
        headers: { authorization, ...(body ? { "content-type": "application/xml; charset=utf-8" } : {}),
          ...(depth == null ? {} : { depth: String(depth) }), ...headers } });
      if ([301, 302, 307, 308].includes(response.status) && response.headers.has("location")) {
        url = new URL(response.headers.get("location"), target);
        await response.body?.cancel();
        continue;
      }
      if (status.includes(response.status)) return { response, target };
      await response.body?.cancel();
      if (response.status === 401) throw new ICloudAuthenticationError("iCloud 登录失败，请检查 Apple ID 和应用专用密码");
      if (response.status === 403) throw new Error("iCloud 拒绝访问此日历，请检查日历权限");
      throw new Error("iCloud 日历请求失败（HTTP " + response.status + "）");
    }
    throw new Error("iCloud 日历重定向次数过多");
  }

  async propfind(url, properties, depth = 0) {
    const { response, target } = await this.request(url, "PROPFIND", { depth, body: xml(
      '<d:propfind xmlns:d="DAV:" xmlns:c="' + cal + '"><d:prop>' + properties + '</d:prop></d:propfind>') });
    return { target, rows: multistatus(await response.text()) };
  }

  async discoverHome() {
    const discoveryProperty = "<d:current-user-principal/>";
    let root;
    try {
      root = await this.propfind(globalCalDav, discoveryProperty);
    } catch (error) {
      if (!(error instanceof ICloudAuthenticationError)) throw error;
      root = await this.propfind(mainlandCalDav, discoveryProperty);
    }
    const { target, rows } = root;
    const principal = child(property(rows[0], dav, "current-user-principal"), dav, "href")?.text.trim();
    if (!principal) throw new Error("iCloud 未返回日历账号地址");
    const result = await this.propfind(new URL(principal, target), "<c:calendar-home-set/>");
    const home = child(property(result.rows[0], cal, "calendar-home-set"), dav, "href")?.text.trim();
    if (!home) throw new Error("iCloud 未返回日历集合地址");
    const url = new URL(home, result.target);
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url;
  }

  async listCalendars() {
    this.discovery ??= this.discoverHome().catch((error) => { this.discovery = undefined; throw error; });
    const home = await this.discovery;
    const { target, rows } = await this.propfind(home,
      "<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/>", 1);
    const calendars = rows.flatMap((row) => {
      if (!child(property(row, dav, "resourcetype"), cal, "calendar")) return [];
      const types = property(row, cal, "supported-calendar-component-set");
      if (types && !types.children.some((type) => type.attributes.name?.value === "VEVENT")) return [];
      const path = child(row, dav, "href")?.text.trim();
      const name = property(row, dav, "displayname")?.text.trim();
      if (!path || !name) return [];
      const url = new URL(path, target);
      if (!url.pathname.endsWith("/")) url.pathname += "/";
      return [{ name, url }];
    });
    return { home, calendars };
  }

  async execute(action, { sourceGroupId, sourceGroupName } = {}) {
    if (action.type !== "calendar") throw new Error("Windows 版支持 iCloud 日历事件");
    if (!names.includes(action.calendarName)) throw new Error("日历须选择学习、社团或活动");
    // Each operation uses one account snapshot, even if settings change in flight.
    const account = new ICloudCalendarClient(this);
    account.discovery = this.discovery;
    const { home, calendars } = await account.listCalendars();
    let calendarUrl = calendars.find(({ name }) => name === action.calendarName)?.url;
    if (!calendarUrl) {
      calendarUrl = new URL("workbuddy-qq-" + names.indexOf(action.calendarName) + "/", home);
      const { response } = await account.request(calendarUrl, "MKCALENDAR", { status: [201, 405],
        body: xml('<c:mkcalendar xmlns:d="DAV:" xmlns:c="' + cal + '"><d:set><d:prop><d:displayname>'
          + escapeXml(action.calendarName) + '</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/>'
          + '</c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>') });
      if (response.status === 405 && !(await account.listCalendars()).calendars
        .some(({ name, url }) => name === action.calendarName && url.href === calendarUrl.href)) {
        throw new Error("请先在 iCloud 创建“" + action.calendarName + "”日历");
      }
    }
    const uid = createHash("sha256").update(String(action.actionId)).digest("hex") + "@workbuddy-qq";
    const event = new ICAL.Event();
    event.uid = uid;
    event.summary = action.title;
    if (action.location) event.location = action.location;
    event.description = [action.notes, "[WorkBuddyQQ:" + action.actionId + "]",
      "来源：" + (sourceGroupName || "QQ 会话") + (sourceGroupId ? " (" + sourceGroupId + ")" : "")].filter(Boolean).join("\n");
    const start = new Date(action.start);
    const end = action.end ? new Date(action.end) : new Date(+start + (action.allDay ? 0 : 3_600_000));
    event.startDate = action.allDay ? ICAL.Time.fromDateString(shanghaiDate.format(start)) : ICAL.Time.fromJSDate(start, true);
    const lastDay = shanghaiDate.format(end);
    const exclusive = +new Date(lastDay + "T00:00:00+08:00") === +end && +end > +start
      ? end : new Date(+end + day);
    event.endDate = action.allDay ? ICAL.Time.fromDateString(shanghaiDate.format(exclusive)) : ICAL.Time.fromJSDate(end, true);
    event.component.addPropertyWithValue("dtstamp", ICAL.Time.now().convertToZone(ICAL.Timezone.utcTimezone));
    if (!action.allDay) {
      const alarm = new ICAL.Component("valarm");
      alarm.addPropertyWithValue("action", "DISPLAY");
      alarm.addPropertyWithValue("description", action.title);
      alarm.addPropertyWithValue("trigger", ICAL.Duration.fromString("-PT15M"));
      event.component.addSubcomponent(alarm);
    }
    const document = new ICAL.Component("vcalendar");
    document.addPropertyWithValue("version", "2.0");
    document.addPropertyWithValue("prodid", "-//WorkBuddy QQ Gateway//iCloud Calendar//EN");
    document.addSubcomponent(event.component);
    const resource = new URL(uid + ".ics", calendarUrl);
    const { response } = await account.request(resource, "PUT", {
      body: document.toString() + "\r\n", status: [201, 204, 412],
      headers: { "content-type": "text/calendar; charset=utf-8", "if-none-match": "*" }
    });
    return { externalItemId: uid, result: response.status === 412 ? "日历已存在" : "日历已写入", targetList: action.calendarName };
  }

  async getContext({ horizonDays = 30, limit = 20, now = new Date(), scope = "calendar",
    startDate, endDate, calendarName = null, query = null } = {}) {
    if (scope === "reminders") throw new Error("Windows 版支持查询 iCloud 日历事件");
    const account = new ICloudCalendarClient(this);
    account.discovery = this.discovery;
    const { calendars } = await account.listCalendars();
    const start = boundary(startDate) || now;
    const end = boundary(endDate, true) || new Date(+start + horizonDays * day);
    const rangeStart = start < end ? start : end;
    const rangeEnd = start < end ? end : start;
    if (+rangeEnd - +rangeStart > 366 * day) throw new Error("一次最多查询 366 天的日历");
    const report = xml('<c:calendar-query xmlns:d="DAV:" xmlns:c="' + cal + '"><d:prop><c:calendar-data/>'
      + '</d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="'
      + davTime(rangeStart) + '" end="' + davTime(rangeEnd) + '"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>');
    const selected = calendars.filter(({ name }) => !calendarName || name.toLowerCase() === calendarName.toLowerCase());
    const results = await Promise.allSettled(selected.map(async ({ name, url }) => {
      const { response } = await account.request(url, "REPORT", { depth: 1, body: report });
      return multistatus(await response.text()).flatMap((row) => {
        const data = property(row, cal, "calendar-data")?.text;
        return data ? expandEvents(data, name, rangeStart, rangeEnd, query?.toLowerCase(), limit) : [];
      });
    }));
    if (results.length && results.every(({ status }) => status === "rejected")) throw results[0].reason;
    const warnings = results.flatMap((result, index) => result.status === "rejected"
      ? ["无法读取“" + selected[index].name + "”日历"] : []);
    return { now: now.toISOString(), timezone, scope: "calendar", startDate: rangeStart.toISOString(),
      endDate: rangeEnd.toISOString(), calendarName, query, calendarAuthorized: true, remindersAuthorized: false,
      calendars: calendars.map(({ name }) => name), reminderLists: [], warnings, reminders: [],
      calendar: results.flatMap((result) => result.value || []).sort((a, b) => a.start.localeCompare(b.start)).slice(0, limit) };
  }
}
