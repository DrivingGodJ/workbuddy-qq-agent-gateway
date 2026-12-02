import test from "node:test";
import assert from "node:assert/strict";
import { ICloudCalendarClient } from "../src/automation/icloud-calendar.js";

const server = "p27-caldav.icloud.com";
const calendarXml = '<d:resourcetype><c:calendar/></d:resourcetype><d:displayname>学习</d:displayname>'
  + '<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>';
function multistatus(path, properties) {
  return new Response('<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
    + '<d:response><d:href>' + path + '</d:href><d:propstat><d:prop>' + properties
    + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>', { status: 207 });
}
const iCalendar = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:a", "DTSTART:20261202T010000Z",
  "DTEND:20261202T020000Z", "RRULE:FREQ=DAILY;COUNT=3", "SUMMARY:实验课", "LOCATION:实验室",
  "END:VEVENT", "END:VCALENDAR"
].join("\r\n");

test("iCloud calendar discovers the Apple account, queries events and makes writes idempotent", async () => {
  const calls = [];
  const client = new ICloudCalendarClient({ fetchImpl: async (url, request) => {
    calls.push([url, request]);
    assert.equal(request.headers.authorization, "Basic " + Buffer.from("sample@example.invalid:abcd-efgh-ijkl-mnop").toString("base64"));
    if (url.host === "caldav.icloud.com") return new Response(null, { status: 307, headers: { location: "https://" + server + "/" } });
    if (url.pathname === "/") return multistatus("/", "<d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal>");
    if (url.pathname === "/123/principal/") return multistatus(url.pathname, "<c:calendar-home-set><d:href>/123/calendars/</d:href></c:calendar-home-set>");
    if (url.pathname === "/123/calendars/") return multistatus("/123/calendars/learn/", calendarXml);
    if (request.method === "REPORT") {
      assert.match(request.body, /start="20261202T160000Z"/);
      return multistatus(url.pathname + "a.ics", "<c:calendar-data><![CDATA[" + iCalendar + "]]></c:calendar-data>");
    }
    assert.equal(request.method, "PUT");
    assert.equal(request.headers["if-none-match"], "*");
    assert.match(request.body, /SUMMARY:讨论/);
    assert.match(request.body, /DTSTART:20261204T020000Z/);
    assert.match(request.body, /DTEND:20261204T030000Z/);
    assert.match(request.body, /TRIGGER:-PT15M/);
    const attempts = calls.filter(([, options]) => options.method === "PUT");
    return new Response(null, { status: attempts.length === 1 ? 201 : 412 });
  } });
  assert.deepEqual(await client.configure({ appleId: "sample@example.invalid", password: "abcd-efgh-ijkl-mnop" }),
    { connected: true, calendars: ["学习"] });
  const agenda = await client.getContext({ scope: "both", startDate: "2026-12-03", endDate: "2026-12-04", query: "实验" });
  assert.equal(agenda.scope, "calendar");
  assert.deepEqual(agenda.calendar.map(({ start }) => start), ["2026-12-03T01:00:00.000Z", "2026-12-04T01:00:00.000Z"]);
  const action = { actionId: "demo-event", type: "calendar", title: "讨论", calendarName: "学习", start: "2026-12-04T10:00:00+08:00" };
  const first = await client.execute(action);
  const duplicate = await client.execute(action);
  assert.equal(first.externalItemId, duplicate.externalItemId);
  assert.equal(duplicate.result, "日历已存在");
  await assert.rejects(client.execute({ type: "reminder" }), /日历事件/);
  await client.configure({ disconnect: true });
  await assert.rejects(client.getContext(), /连接 iCloud/);
});

test("iCloud credentials only follow approved Apple CalDAV hosts", async () => {
  for (const location of [
    "https://icloud.com.example.invalid/login",
    "https://p171-caldav.icloud.com.cn.example.invalid/login",
    "https://p171-caldav.icloud.com.cn:8443/",
    "https://p171-caldav.icloud.com.cn@wrong.example.invalid/",
    "http://p171-caldav.icloud.com.cn/"
  ]) {
    const hosts = [];
    const client = new ICloudCalendarClient({ fetchImpl: async (url) => {
      hosts.push(url.host);
      return new Response(null, { status: 302, headers: { location } });
    } });
    await assert.rejects(client.configure({ appleId: "sample@example.invalid", password: "abcd-efgh-ijkl-mnop" }), /地址无效/);
    assert.deepEqual(hosts, ["caldav.icloud.com"]);
  }
});

test("iCloud accepts mainland partition URLs from the global calendar service", async () => {
  const hosts = [];
  const region = "p171-caldav.icloud.com.cn";
  const client = new ICloudCalendarClient({ fetchImpl: async (url) => {
    hosts.push(url.host);
    if (url.pathname === "/")
      return multistatus("/", "<d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal>");
    if (url.pathname === "/123/principal/")
      return multistatus(url.pathname, "<c:calendar-home-set><d:href>https://" + region + ":443/123/calendars/</d:href></c:calendar-home-set>");
    return multistatus("/123/calendars/learn/", calendarXml);
  } });
  const result = await client.configure({ appleId: "sample@example.invalid", password: "abcd-efgh-ijkl-mnop" });
  assert.deepEqual(result.calendars, ["学习"]);
  assert.deepEqual(hosts, ["caldav.icloud.com", "caldav.icloud.com", region]);
});

test("iCloud tries mainland discovery when the global service rejects authentication", async () => {
  const hosts = [];
  const region = "p171-caldav.icloud.com.cn";
  const client = new ICloudCalendarClient({ fetchImpl: async (url) => {
    hosts.push(url.host);
    if (url.host === "caldav.icloud.com") return new Response(null, { status: 401 });
    if (url.host === "caldav.icloud.com.cn")
      return new Response(null, { status: 307, headers: { location: "https://" + region + "/" } });
    if (url.pathname === "/")
      return multistatus("/", "<d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal>");
    if (url.pathname === "/123/principal/")
      return multistatus(url.pathname, "<c:calendar-home-set><d:href>/123/calendars/</d:href></c:calendar-home-set>");
    return multistatus("/123/calendars/learn/", calendarXml);
  } });
  const result = await client.configure({ appleId: "sample@example.invalid", password: "abcd-efgh-ijkl-mnop" });
  assert.deepEqual(result.calendars, ["学习"]);
  assert.deepEqual(hosts, ["caldav.icloud.com", "caldav.icloud.com.cn", region, region, region]);
});
