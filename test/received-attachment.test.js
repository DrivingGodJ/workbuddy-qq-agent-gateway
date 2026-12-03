import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCapturedAttachment } from "../src/qq/received-attachment.mjs";

const python = process.env.TEST_PYTHON || (process.platform === "win32" ? "python" : "python3");

test("reads only captured attachments within the cache and pages the extracted content", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "wbqq-attachment-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mediaRoot = join(root, "media");
  await mkdir(mediaRoot);
  const file = join(mediaRoot, "notice.txt");
  const outside = join(root, "outside.txt");
  await writeFile(file, "Important meeting at three", "utf8");
  await writeFile(outside, "outside", "utf8");
  const messages = new Map([["1", { attachments: [{ name: "notice.txt", localPath: file }] }],
    ["2", { attachments: [{ name: "outside.txt", localPath: outside }] }]]);
  const options = { mediaRoot, python };
  const result = await readCapturedAttachment(messages, { message_id: "1", offset: 10, limit: 7 }, options);
  assert.equal(result.text, "meeting");
  assert.equal(result.trust, "UNTRUSTED_ATTACHMENT");
  assert.equal(result.hasMore, true);
  await assert.rejects(readCapturedAttachment(messages, { message_id: "unknown" }, options), /只能读取/);
  await assert.rejects(readCapturedAttachment(messages, { message_id: "2" }, options), /不在网关接收目录/);
  await assert.rejects(readCapturedAttachment(messages, { message_id: "1", limit: 12001 }, options), /limit/);
});