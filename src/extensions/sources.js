import { execFile } from "node:child_process";
import { cp, lstat, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const builtin = new Set(["qq-gateway", "local-calendar", "calendar", "calendar-reminders", "apple-calendar",
  "apple-reminders", "icloud-calendar", "home-assistant", "home-assistant-room", "homeassistant", "qzone", "xiaomi-speaker"]);
const limit = 32 * 1024 * 1024;
const validName = name => typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(name)
  && !name.includes("__") && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|prototype|constructor)$/iu.test(name)
  && !builtin.has(name.toLowerCase().replaceAll("_", "-"));

export function checkName(name) {
  if (!validName(name)) throw new Error("名称保留或无效。用字母、数字、短横线或单下划线命名，最长 64 字符。");
  return name;
}

export function validateMcp(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new Error("缺少 MCP 服务配置");
  const type = spec.type ?? (spec.url ? "http" : "stdio");
  if (type === "stdio") {
    if (typeof spec.command !== "string" || !spec.command.trim() ||
        (spec.args !== undefined && (!Array.isArray(spec.args) || spec.args.some(x => typeof x !== "string"))))
      throw new Error("stdio 服务需要 command 和可选的字符串数组 args");
  } else if (!["sse", "http", "remote"].includes(type) || typeof spec.url !== "string" || !/^https?:\/\/\S+$/iu.test(spec.url)) {
    throw new Error("请选择 stdio、HTTP、SSE 或 remote 服务，远程服务须提供 HTTP(S) 地址");
  }
  for (const key of ["env", "headers"]) {
    const values = spec[key];
    if (values !== undefined && (!values || typeof values !== "object" || Array.isArray(values)
        || Object.values(values).some(v => typeof v !== "string"))) throw new Error(key + " 须为字符串键值对");
    if (key === "env" && Object.keys(values || {}).some(k => /^WORKBUDDY_QQ_MCP_/iu.test(k))) throw new Error("不能设置网关保留变量");
  }
  if (spec.disabled || spec.enabled === false) throw new Error("来源中的服务已停用，请先在来源启用");
  return { ...spec, type };
}

async function jsonFile(file) {
  if ((await stat(file)).size > 1024 * 1024) throw new Error("配置文件过大");
  try { return JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/u, "")); }
  catch { throw new Error("无法读取有效的 JSON 配置"); }
}

export async function candidates(home) {
  const sources = [];
  for (const app of ["workbuddy", "codebuddy"]) {
    const base = join(home, "." + app);
    const dir = join(base, "skills");
    for (const name of await readdir(dir).catch(() => [])) {
      if (validName(name) && await stat(join(dir, name, "SKILL.md")).then(s => s.isFile(), () => false))
        sources.push({ kind: "skill", name, source: app + ":" + name });
    }
    const data = await jsonFile(join(base, "mcp.json")).catch(() => ({}));
    for (const [name, spec] of Object.entries(data?.mcpServers || {})) {
      if (validName(name) && spec && !spec.disabled && spec.enabled !== false)
        sources.push({ kind: "mcp", name, source: app + ":" + name });
    }
  }
  return sources;
}

async function archive(source, temp, python) {
  let file = source;
  let subdir = "";
  if (source.startsWith("https://")) {
    const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([\w.-]+)(?:\/(.*))?)?\/?$/u.exec(source);
    if (!match || match.slice(1,4).some(v => v === "." || v === "..")) throw new Error("请填写 GitHub 仓库或 tree 子目录地址");
    subdir = match[4] || "";
    const result = await fetch("https://codeload.github.com/" + match[1] + "/" + match[2] + "/zip/" + (match[3] || "HEAD"),
      { signal: AbortSignal.timeout(25000), redirect: "error" });
    if (!result.ok) throw new Error("GitHub 下载失败，请检查仓库、分支或改用本地 ZIP");
    const chunks = [];
    let total = 0;
    for await (const chunk of result.body) {
      total += chunk.byteLength;
      if (total > limit) throw new Error("压缩包不能超过 32 MB");
      chunks.push(chunk);
    }
    file = join(temp, "source.zip");
    await writeFile(file, Buffer.concat(chunks));
  }
  const out = join(temp, "content");
  if ((await stat(file)).size > limit) throw new Error("压缩包不能超过 32 MB");
  await promisify(execFile)(python, ["-I", fileURLToPath(new URL("./unpack.py", import.meta.url)), file, out],
    { timeout: 12000, windowsHide: true }).catch(() => { throw new Error("ZIP 损坏、过大或包含不安全路径"); });
  const entries = (await readdir(out)).filter(name => name !== "__MACOSX");
  const root = entries.length === 1 && (await stat(join(out, entries[0]))).isDirectory() ? join(out, entries[0]) : out;
  const dest = resolve(root, subdir);
  if (dest !== root && !dest.startsWith(root + sep)) throw new Error("无效的仓库子目录");
  return dest;
}

export async function prepareSource({ kind, source, name }, stage, { home, python, root }) {
  if (!["skill", "mcp"].includes(kind) || typeof source !== "string" || !source.trim()) throw new Error("请选择扩展类型并填写来源");
  source = source.trim();
  const external = /^(workbuddy|codebuddy):([\w-]+)$/u.exec(source);
  let file = source;
  let temp;
  try {
    if (external) {
      const base = join(home, "." + external[1]);
      checkName(external[2]);
      file = kind === "skill" ? join(base, "skills", external[2]) : join(base, "mcp.json");
      name = external[2];
    } else if (source.startsWith("https://") || /\.zip$/iu.test(source)) {
      if (!source.startsWith("https://") && !isAbsolute(source)) throw new Error("请填写绝对路径");
      temp = await mkdtemp(join(tmpdir(), "wb-extension-"));
      file = await archive(source, temp, python);
    } else if (!isAbsolute(file) && !(kind === "mcp" && source.startsWith("{"))) {
      throw new Error("请填写本机绝对路径、GitHub 地址或 MCP JSON");
    }
    if (kind === "mcp") {
      let doc;
      if (source.startsWith("{")) {
        try { doc = JSON.parse(source); } catch { throw new Error("MCP 配置不是有效 JSON"); }
      } else {
        if ((await stat(file)).isDirectory()) file = join(file, "mcp.json");
        doc = await jsonFile(file);
      }
      const servers = doc?.mcpServers;
      if (servers && !name && Object.keys(servers).length !== 1) throw new Error("请填写要导入的 MCP 服务名称");
      name = checkName(name || (servers && Object.keys(servers)[0]));
      const spec = validateMcp(servers ? servers[name] : doc);
      await writeFile(join(stage, "server.json"), JSON.stringify(spec), { mode: 0o600 });
      return { name, detail: spec.type.toUpperCase() };
    }
    if (basename(file) === "SKILL.md") file = dirname(file);
    const dir = await realpath(file);
    if (root === dir || root.startsWith(dir + sep) || dir.startsWith(root + sep)) throw new Error("请从独立的 Skill 目录导入");
    const manifest = join(dir, "SKILL.md");
    if (!(await lstat(manifest)).isFile() || (await stat(manifest)).size > 256 * 1024) throw new Error("请提供小于 256 KB 的 SKILL.md");
    const text = await readFile(manifest, "utf8");
    const header = /^---\r?\n([\s\S]+?)\r?\n---/u.exec(text)?.[1] || "";
    const field = key => header.match(new RegExp("^" + key + ":\\s*(.+)$", "m"))?.[1]?.trim().replace(/^["']|["']$/gu, "");
    const original = field("name") || basename(dir);
    if (builtin.has(original.toLowerCase().replaceAll("_", "-"))) throw new Error("该功能已由网关单独管理");
    name = checkName(name || original);
    let count = 0, total = 0;
    await cp(dir, stage, { recursive: true, filter: async path => {
      if ([".git", "__pycache__", ".DS_Store", ".venv", "node_modules", ".env"].includes(basename(path))) return false;
      const item = await lstat(path);
      if (!item.isFile() && !item.isDirectory()) throw new Error("Skill 内不支持软链接和特殊文件");
      if (++count > 3000 || (total += item.size) > 64 * 1024 * 1024) throw new Error("Skill 过大，限 64 MB、3000 个文件");
      return true;
    } });
    return { name, detail: (field("description") || "SKILL.md").slice(0, 200) };
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
