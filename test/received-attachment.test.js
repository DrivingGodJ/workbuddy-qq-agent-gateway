import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  READABLE_ATTACHMENT_EXTENSIONS,
  readCapturedAttachment
} from "../src/qq/received-attachment.mjs";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function resolvePython() {
  const candidates = [
    process.env.TEST_PYTHON,
    process.env.WORKBUDDY_QQ_WB_PYTHON,
    join(
      projectRoot,
      "modules",
      "workbuddy-agent",
      ".venv",
      process.platform === "win32" ? "Scripts" : "bin",
      process.platform === "win32" ? "python.exe" : "python"
    ),
    join(projectRoot, "build", "windows-python", "venv", "Scripts", "python.exe"),
    process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, "WorkBuddy QQ Gateway", "python", "venv", "Scripts", "python.exe")
      : null,
    process.platform === "win32" ? "python" : "python3",
    "python3",
    "python"
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes("\\") || candidate.includes("/")) {
      if (existsSync(candidate)) return candidate;
      continue;
    }
    const probe = spawnSync(candidate, ["--version"], { windowsHide: true, stdio: "ignore" });
    if (probe.status === 0) return candidate;
  }
  return process.platform === "win32" ? "python" : "python3";
}

function makeZipBuffer(python, entries) {
  const script = [
    "import base64, io, json, sys, zipfile",
    "entries = json.loads(sys.stdin.read())",
    "buf = io.BytesIO()",
    "with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:",
    "    for name, content in entries.items():",
    "        z.writestr(name, content.encode('utf-8'))",
    "sys.stdout.write(base64.b64encode(buf.getvalue()).decode('ascii'))"
  ].join("\n");
  return new Promise((resolve, reject) => {
    const child = spawn(python, ["-c", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const chunks = [];
    const errChunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => errChunks.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`makeZipBuffer failed (${code}): ${Buffer.concat(errChunks).toString("utf8")}`));
        return;
      }
      resolve(Buffer.from(Buffer.concat(chunks).toString("utf8").trim(), "base64"));
    });
    child.stdin.end(JSON.stringify(entries));
  });
}

test("READABLE_ATTACHMENT_EXTENSIONS includes supported text, DOCX, and XLSX extensions", () => {
  for (const ext of [".txt", ".md", ".csv", ".tsv", ".json", ".log", ".yaml", ".yml", ".docx", ".xlsx"]) {
    assert.equal(READABLE_ATTACHMENT_EXTENSIONS.has(ext), true);
  }
  assert.equal(READABLE_ATTACHMENT_EXTENSIONS.has(".exe"), false);
});

test("reads captured attachments from mediaRoot and workspaceDir with pagination and containment", async (t) => {
  const python = resolvePython();
  const root = await mkdtemp(join(tmpdir(), "wbqq-attachment-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const mediaRoot = join(root, "media");
  const workspaceDir = join(root, "workspace");
  await mkdir(mediaRoot);
  await mkdir(join(workspaceDir, "downloads"), { recursive: true });

  const mediaFile = join(mediaRoot, "notice.txt");
  const wsFile = join(workspaceDir, "downloads", "spec.md");
  const outsideFile = join(root, "outside.txt");
  const escapedLink = join(workspaceDir, "downloads", "escape.txt");
  await writeFile(mediaFile, "Important meeting at three", "utf8");
  await writeFile(wsFile, "# Plan\nShip feature safely.", "utf8");
  await writeFile(outsideFile, "top secret", "utf8");
  await symlink(outsideFile, escapedLink);

  const messages = new Map([
    ["1", {
      messageId: "1",
      attachments: [
        { type: "forward", fileId: "fwd-1" },
        { type: "json", name: "card" },
        { type: "file", name: "notice.txt", localPath: mediaFile }
      ]
    }],
    ["2", { messageId: "2", attachments: [{ type: "file", name: "outside.txt", localPath: outsideFile }] }],
    ["3", { messageId: "3", attachments: [{ type: "file", name: "escape.txt", localPath: escapedLink }] }],
    ["4", { messageId: "4", attachments: [{ type: "file", name: "spec.md", localPath: wsFile }] }]
  ]);

  const options = { mediaRoot, workspaceDir, python };

  // Skips forward & json when indexing attachment_index=1
  const paged = await readCapturedAttachment(messages, { message_id: "1", attachment_index: 1, offset: 10, limit: 7 }, options);
  assert.equal(paged.trust, "UNTRUSTED_ATTACHMENT");
  assert.equal(paged.format, "txt");
  assert.equal(paged.text, "meeting");
  assert.equal(paged.offset, 10);
  assert.equal(paged.nextOffset, 17);
  assert.equal(paged.hasMore, true);

  const wsResult = await readCapturedAttachment(messages, { message_id: "4" }, options);
  assert.equal(wsResult.format, "md");
  assert.match(wsResult.text, /Ship feature safely/);

  await assert.rejects(readCapturedAttachment(messages, { message_id: "unknown" }, options), /只能读取/);
  await assert.rejects(readCapturedAttachment(messages, { message_id: "2" }, options), /不在网关接收目录/);
  await assert.rejects(readCapturedAttachment(messages, { message_id: "3" }, options), /不在网关接收目录/);
  await assert.rejects(readCapturedAttachment(messages, { message_id: "1", limit: 12001 }, options), /limit/);
  await assert.rejects(readCapturedAttachment(messages, { message_id: "1", offset: -1 }, options), /offset/);
});

test("on-demand in-memory attachment download leaves zero temp files and enforces 10 MiB limit", async (t) => {
  const python = resolvePython();
  const root = await mkdtemp(join(tmpdir(), "wbqq-att-mem-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspaceDir = join(root, "workspace");
  const mediaRoot = join(root, "media");
  await mkdir(workspaceDir);
  await mkdir(mediaRoot);

  const resolveCalls = [];
  const oneBot = {
    async resolveMediaRef(params) {
      resolveCalls.push(params);
      return { url: "https://cdn.example.invalid/files/report.csv" };
    }
  };

  const fetchImpl = async () => new Response("name,score\nalice,99\n", {
    status: 200,
    headers: { "content-type": "text/csv" }
  });

  const messages = new Map([
    ["m1", {
      messageId: "m1",
      rawType: "private",
      groupId: "123456",
      attachments: [{ type: "file", name: "report.csv", fileId: "f-1", size: 20 }]
    }],
    ["m2", {
      messageId: "m2",
      fromSubscriptionSource: true,
      _sourceGroupId: "777888",
      groupId: "111222",
      attachments: [{ type: "file", name: "huge.txt", fileId: "f-2", size: 10 * 1024 * 1024 + 1 }]
    }],
    ["m3", {
      messageId: "m3",
      attachments: [{ type: "file", name: "stream-huge.txt", fileId: "f-3", size: 100 }]
    }]
  ]);

  const result = await readCapturedAttachment(messages, { message_id: "m1" }, {
    oneBot,
    workspaceDir,
    mediaRoot,
    python,
    fetchImpl
  });
  assert.equal(result.format, "csv");
  assert.equal(result.text, "name,score\nalice,99\n");
  assert.equal(resolveCalls.length, 1);
  assert.equal(resolveCalls[0].targetType, "private");
  assert.equal(resolveCalls[0].forceRefresh, true);

  // Zero temp files written to workspaceDir or mediaRoot
  assert.deepEqual(await readdir(workspaceDir), []);
  assert.deepEqual(await readdir(mediaRoot), []);

  // Declared > 10 MiB blocked before download
  await assert.rejects(
    readCapturedAttachment(messages, { message_id: "m2" }, { oneBot, workspaceDir, mediaRoot, python, fetchImpl }),
    /10 MiB/
  );

  // Streaming overflow > 10 MiB aborted cleanly
  const oversizedFetch = async () => new Response(new Uint8Array(10 * 1024 * 1024 + 64), { status: 200 });
  await assert.rejects(
    readCapturedAttachment(messages, { message_id: "m3" }, { oneBot, workspaceDir, mediaRoot, python, fetchImpl: oversizedFetch }),
    /10 MiB/
  );
});

test("extracts DOCX and XLSX attachments and rejects XXE entities", async (t) => {
  const python = resolvePython();
  const root = await mkdtemp(join(tmpdir(), "wbqq-att-office-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mediaRoot = join(root, "media");
  await mkdir(mediaRoot);

  const docxBytes = await makeZipBuffer(python, {
    "word/document.xml":
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      "<w:body><w:p><w:r><w:t>Hello DOCX</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:body>" +
      "</w:document>"
  });
  const xlsxBytes = await makeZipBuffer(python, {
    "xl/workbook.xml":
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Schedule" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml":
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Math</t></si></sst>',
    "xl/worksheets/sheet1.xml":
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>101</v></c></row></sheetData></worksheet>'
  });
  const xxeDocxBytes = await makeZipBuffer(python, {
    "word/document.xml":
      '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>'
  });

  const docxPath = join(mediaRoot, "memo.docx");
  const xlsxPath = join(mediaRoot, "plan.xlsx");
  const xxePath = join(mediaRoot, "evil.docx");
  await writeFile(docxPath, docxBytes);
  await writeFile(xlsxPath, xlsxBytes);
  await writeFile(xxePath, xxeDocxBytes);

  const messages = new Map([
    ["d1", { messageId: "d1", attachments: [{ type: "file", name: "memo.docx", localPath: docxPath }] }],
    ["x1", { messageId: "x1", attachments: [{ type: "file", name: "plan.xlsx", localPath: xlsxPath }] }],
    ["e1", { messageId: "e1", attachments: [{ type: "file", name: "evil.docx", localPath: xxePath }] }]
  ]);

  const docxResult = await readCapturedAttachment(messages, { message_id: "d1" }, { mediaRoot, python });
  assert.equal(docxResult.format, "docx");
  assert.equal(docxResult.text, "Hello DOCX\nSecond line");

  const xlsxResult = await readCapturedAttachment(messages, { message_id: "x1" }, { mediaRoot, python });
  assert.equal(xlsxResult.format, "xlsx");
  assert.match(xlsxResult.text, /\[Sheet: Schedule\]/);
  assert.match(xlsxResult.text, /A1=Math \| B1=101/);

  await assert.rejects(
    readCapturedAttachment(messages, { message_id: "e1" }, { mediaRoot, python }),
    /entities are not supported/
  );
});
