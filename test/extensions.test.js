import test from "node:test";
import assert from "node:assert/strict";
import { symlink, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gatewaySystemInstructions } from "../src/security/policy.js";
import { ExtensionCatalog } from "../src/extensions/catalog.js";
import { WorkBuddyClient } from "../src/workbuddy/client.js";

const owner = "100000001", direct = "private:" + owner, group = "group:" + owner;
const context = target => ({ liveMode: true, extensionAccess: { target } });
const service = { command: "node", args: ["example.js"], env: { TEST_KEY: "hidden-value" } };
const install = { action: "install", name: "example", kind: "mcp", source: JSON.stringify(service) };

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "gateway-extensions-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const opts = { home, root: join(home, "store"), owner, targets: () => [direct, group].map(id => ({ id })) };
  const open = () => new ExtensionCatalog(opts).init();
  return { home, open, catalog: await open() };
}

test("global MCP copies hide credentials, exclude reserved integrations and survive restart", async t => {
  const { home, open, catalog } = await fixture(t);
  await mkdir(join(home, ".workbuddy"));
  const path = join(home, ".workbuddy", "mcp.json");
  const source = JSON.stringify({ mcpServers: { example: service, "local-calendar": service,
    home_assistant: service, disabled: { ...service, disabled: true } } });
  await writeFile(path, source);
  const { available } = await catalog.snapshot();
  assert.deepEqual(available, [{ kind: "mcp", name: "example", source: "workbuddy:example" }]);
  const view = await catalog.turn(context(direct));
  await catalog.tool(view, "manage_extensions", { ...available[0], action: "install" });
  assert.deepEqual(Object.keys(view.servers), []);
  assert.doesNotMatch(JSON.stringify(await catalog.snapshot()), /hidden-value|example\.js/);
  const reopened = await open();
  const next = await reopened.turn(context(direct));
  assert.deepEqual(next.servers.example, { ...service, type: "stdio" });
  assert.match(next.instructions, /manage_extensions/);
  assert.doesNotMatch(next.instructions, /hidden-value/);
  assert.deepEqual(Object.keys((await reopened.turn(context(group))).servers), []);
  await reopened.change({ ...next.list[0], action: "remove" });
  assert.equal((await reopened.turn(context(direct))).list.length, 0);
  assert.equal(await readFile(path, "utf8"), source);
  await assert.rejects(readFile(join(catalog.root, "mcp", "example", "server.json")), { code: "ENOENT" });
});

test("extension management is available across QQ triggers while installed tools follow their target scope", async t => {
  const instructions = gatewaySystemInstructions();
  assert.match(instructions, /manage_extensions.*OWNER/u);
  assert.doesNotMatch(instructions, /独立私聊|完全访问私聊/u);
  const { catalog, home } = await fixture(t);
  assert.equal(await catalog.turn(null), null);
  assert.equal(await catalog.turn(context("unknown")), null);
  const first = await catalog.turn({ ...context(group), scheduledTask: true, trigger: null });
  const { item: def } = await catalog.tool(first, "manage_extensions", install);
  assert.deepEqual(def.targets, [direct]);
  assert.equal((await catalog.turn(context(group))).list.length, 0);
  await assert.rejects(catalog.change({ ...def, action: "save", targets: ["group:999"] }));
  let item = await catalog.change({ ...def, action: "save", scope: "all", targets: [] });
  for (const flag of [{ liveMode: false }, { scheduledTask: true }, { requireSourceRead: true }, { trigger: null }]) {
    const view = await catalog.turn({ ...context(group), ...flag });
    assert.ok(view.servers.example);
    assert.equal(view.manage, true);
    assert.match(view.instructions, /mcp:example · 仅 OWNER 授权/);
    assert.doesNotMatch(JSON.stringify(await catalog.tool(view, "list_extensions")), /hidden-value|targets|revision/);
    const global = await catalog.tool(view, "list_extensions", { global: true });
    assert.equal(global.items.length, 1);
    assert.doesNotMatch(JSON.stringify(global), /hidden-value/);
  }
  item = await catalog.change({ ...item, action: "save", scope: "exclude", targets: [direct], approval: "everyone" });
  assert.match((await catalog.turn(context(group))).instructions, /mcp:example · 所有人可用/);
  assert.equal((await catalog.turn(context(direct))).list.length, 0);
  await catalog.change({ ...item, action: "save", enabled: false });
  const view = await catalog.turn({ ...context(group), requireSourceRead: true });
  assert.equal(view.list.length, 0);
  const source = join(home, "demo");
  await mkdir(source);
  await writeFile(join(source, "SKILL.md"), "---\nname: guide\ndescription: Example\n---\nDemo");
  await catalog.tool(view, "manage_extensions", { action: "install", kind: "skill", source, scope: "include", targets: [group] });
  assert.equal(view.list.length, 0);
  const next = await catalog.turn(context(group));
  assert.equal(next.list[0].name, "guide");
  assert.equal(next.list[0].approval, "owner");
  assert.equal((await catalog.turn(context(direct))).list.length, 0);
  await catalog.tool(next, "manage_extensions", { ...next.list[0], action: "remove" });
  assert.equal((await catalog.turn(context(group))).list.length, 0);
});

test("empty chat and scheduled turns share SDK options, while management and grants take effect immediately", async t => {
  const { catalog } = await fixture(t);
  const client = new WorkBuddyClient({ extensions: catalog, systemPrompt: "fixed" });
  client.ensureProcess = async () => {};
  const run = async (qqToolContext, prompt = "chat") => {
    let start;
    client.request = async (method, params) => {
      assert.equal(method, "turn/start");
      start = params;
      setImmediate(() => client.handleMessage({ method: "turn/completed", params: { threadId: params.threadId,
        turn: { id: "test-turn", status: "completed", items: [] } } }));
      return { turn: { id: "test-turn", toolTracking: true } };
    };
    await client.runTurn({ groupId: "fixture", threadId: "same-thread", prompt, qqToolContext,
      turnSandbox: { type: "dangerFullAccess" } });
    const { prompt: submitted, ...settings } = start;
    assert.equal(submitted, prompt);
    return settings;
  };
  const empty = await run(context(group));
  assert.equal(empty.extensions.manage, true);
  assert.equal(empty.turnSandbox.type, "dangerFullAccess");
  assert.deepEqual(await run({ ...context(group), scheduledTask: true }, "scheduled"), empty);
  assert.deepEqual(await run({ ...context(group), requireSourceRead: true, sourceReadCalled: true }, "notice"), empty);
  const admin = await run(context(direct));
  assert.equal(admin.extensions.manage, true);
  assert.match(admin.extensions.instructions, /manage_extensions/);

  const item = await catalog.change(install);
  assert.deepEqual(await run(context(group)), empty, "a grant elsewhere must not change this thread");
  const assigned = await catalog.change({ ...item, action: "save", targets: [group] });
  const enabled = await run(context(group));
  assert.equal(enabled.extensions.servers.example.command, "node");
  assert.match(enabled.extensions.instructions, /仅 OWNER 授权/);
  assert.deepEqual(await run({ ...context(group), scheduledTask: true }), enabled);
  await catalog.change({ ...assigned, action: "remove" });
  assert.deepEqual(await run(context(group)), empty);
});

test("equivalent catalogs serialize tool definitions and prompt instructions in stable order", async t => {
  const { catalog, open } = await fixture(t);
  await catalog.change({ ...install, name: "z-last" });
  await catalog.change({ ...install, name: "a-first" });
  const before = await catalog.turn(context(direct));
  await writeFile(catalog.file, JSON.stringify([...catalog.items].reverse()));
  const after = await (await open()).turn(context(direct));
  assert.equal(before.instructions, after.instructions);
  assert.equal(before.revision, after.revision);
  assert.equal(JSON.stringify(before.servers), JSON.stringify(after.servers));
});

test("replacement preserves grants, rejects stale revisions and rolls back on save failure", async t => {
  const { catalog } = await fixture(t);
  const initial = await catalog.change(install);
  const prev = await catalog.change({ ...initial, action: "save", targets: [group] });
  const update = { ...prev, action: "update", source: JSON.stringify({ url: "https://example.org/mcp" }) };
  const persist = catalog.persist;
  catalog.persist = async () => { throw new Error("disk full"); };
  await assert.rejects(catalog.change(update), /disk full/);
  catalog.persist = persist;
  assert.equal((await catalog.turn(context(group))).servers.example.command, "node");
  const updated = await catalog.change(update);
  assert.deepEqual(updated.targets, [group]);
  assert.equal((await catalog.turn(context(group))).servers.example.type, "http");
  await assert.rejects(catalog.change({ ...prev, action: "remove" }), /刷新/);
  const refreshed = await catalog.change({ ...updated, action: "reload" });
  assert.notEqual(refreshed.revision, updated.revision);
  for (const name of ["qq_gateway", "local-calendar", "../escape", "bad__name", "CON"])
    await assert.rejects(catalog.change({ ...install, name }));
});

test("a Skill is read from its own copy, with relative resources and revocation", async t => {
  const { home, catalog } = await fixture(t);
  const source = join(home, "original");
  await mkdir(source);
  const body = "---\nname: guide\ndescription: Useful notes\n---\nRead notes.txt";
  await writeFile(join(source, "SKILL.md"), body);
  await writeFile(join(source, "notes.txt"), "original");
  const item = await catalog.change({ action: "install", kind: "skill", source });
  assert.equal(item.detail, "Useful notes");
  await writeFile(join(source, "notes.txt"), "changed");
  const view = await catalog.turn(context(direct));
  const read = (path, scope = view) => catalog.tool(scope, "read_extension_skill", { name: "guide", path });
  assert.equal((await read()).text, body);
  assert.equal((await read("notes.txt")).text, "original");
  await assert.rejects(read("../../permissions.json"), /仅可/);
  await assert.rejects(read("notes.txt", await catalog.turn(context(group))));
  await catalog.change({ ...item, action: "remove" });
  await assert.rejects(read("notes.txt"));
  assert.equal(await readFile(join(source, "notes.txt"), "utf8"), "changed");
});

test("an unreadable grant file suspends extensions without overwriting user data", async t => {
  const { catalog, open } = await fixture(t);
  await writeFile(catalog.file, "{");
  const broken = await open();
  assert.equal(await broken.turn(context(direct)), null);
  await assert.rejects(broken.snapshot(), /permissions.json/);
  await assert.rejects(broken.change(install), /permissions.json/);
  assert.equal(await readFile(catalog.file, "utf8"), "{");
});

test("a replaced MCP config cannot redirect to another extension's file", async t => {
  const { home, catalog } = await fixture(t);
  await catalog.change(install);
  const file = join(home, "store", "mcp", "example", "server.json");
  const alternate = join(home, "other.json");
  await writeFile(alternate, JSON.stringify(service));
  await rm(file);
  try { await symlink(alternate, file); }
  catch (e) { if (e.code === "EPERM") return t.skip("Symlink privilege unavailable"); throw e; }
  const view = await catalog.turn(context(direct));
  assert.deepEqual(Object.keys(view.servers), []);
  assert.equal(view.list.length, 0);
});
