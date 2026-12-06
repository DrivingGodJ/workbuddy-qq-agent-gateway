import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  hasLocalVisualImage,
  isImageAttachment,
  isImageAttachmentFile,
  uniqueImagePaths
} from "../src/security/subscription-input.js";
import { QqMediaManager } from "../src/qq/media-manager.js";
import { normalizeOneBotGroupMessage, normalizeOneBotPrivateMessage } from "../src/qq/message-normalizer.js";
import { compactMessageContext } from "../src/security/message-context.js";
import { messageResourceHints } from "../src/qq/resource-hints.js";
import { OneBotClient } from "../src/qq/onebot-client.js";

test("uniqueImagePaths collects standard images, GIF storyboards, and downloaded image file attachments", () => {
  const messages = [
    {
      images: [
        { localPath: "/tmp/m1/photo.jpg" },
        { localPath: "/tmp/m1/anim.gif", gif: { previewSheetPath: "/tmp/m1/anim-sheet.jpg" } },
        { localPath: "/tmp/m1/photo.jpg" },
        { localPath: null, error: "download failed" }
      ],
      attachments: [
        { type: "file", name: "IMG_1024.HEIC", localPath: "/tmp/m1/attachment-1-IMG_1024.HEIC" },
        { type: "file", name: "raw-photo.jpg", localPath: "/tmp/m1/attachment-2-raw-photo.jpg" },
        { type: "file", name: "frame.png", localPath: "/tmp/m1/attachment-3-frame.png" },
        { type: "file", name: "shot.webp", localPath: "/tmp/m1/attachment-4-shot.webp" },
        { type: "file", name: "manual.pdf", localPath: "/tmp/m1/attachment-5-manual.pdf" },
        { type: "file", name: "archive.zip", localPath: "/tmp/m1/attachment-6-archive.zip" },
        { type: "file", name: "broken.jpg", localPath: "/tmp/m1/broken.jpg", error: "HTTP 404" },
        { type: "file", name: "unfetched.jpg", localPath: null },
        { type: "forward", name: "album", localPath: "/tmp/m1/forward.jpg" },
        { type: "json", name: "card.jpg", localPath: "/tmp/m1/card.jpg" }
      ]
    },
    {
      attachments: [
        { type: "file", name: "dup.jpg", localPath: "/tmp/m1/attachment-2-raw-photo.jpg" }
      ]
    }
  ];

  assert.equal(isImageAttachment(messages[0].attachments[0]), true);
  assert.equal(isImageAttachment(messages[0].attachments[4]), false);
  assert.equal(isImageAttachment(messages[0].attachments[6]), false);
  assert.equal(isImageAttachment(messages[0].attachments[8]), false);

  assert.deepEqual(uniqueImagePaths(messages), [
    "/tmp/m1/photo.jpg",
    "/tmp/m1/anim-sheet.jpg",
    "/tmp/m1/attachment-1-IMG_1024.HEIC",
    "/tmp/m1/attachment-2-raw-photo.jpg",
    "/tmp/m1/attachment-3-frame.png",
    "/tmp/m1/attachment-4-shot.webp"
  ]);
});

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

test("mixed image + PDF file message caches image, leaves PDF on demand, and renders visual input", async () => {
  const root = await mkdtemp(join(tmpdir(), "wb-mixed-img-pdf-"));
  try {
    const media = new QqMediaManager({
      rootDir: root,
      fetchImpl: async (url) => {
        if (String(url).includes("img.example")) {
          return new Response(PNG_1X1, { status: 200, headers: { "content-type": "image/png" } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }
    });
    const message = normalizeOneBotGroupMessage({
      post_type: "message",
      message_type: "group",
      group_id: 10001,
      user_id: 20002,
      message_id: "mix-1",
      self_id: 99999,
      message: [
        { type: "text", data: { text: "看看图和文档" } },
        { type: "image", data: { file: "pic.png", url: "https://img.example/pic.png" } },
        { type: "file", data: { name: "report.pdf", file_id: "/report.pdf", file_size: 4096 } }
      ]
    });
    message.images = await media.cacheMessageImages(message);
    message.attachments = await media.cacheImageAttachments(message, {
      resolveAttachmentRef: async () => {
        throw new Error("non-image PDF should not be pre-downloaded");
      }
    });

    assert.equal(message.images.length, 1);
    assert.ok(message.images[0].localPath);
    assert.equal(message.attachments.length, 1);
    assert.equal(message.attachments[0].localPath, null);
    assert.equal(isImageAttachmentFile(message.attachments[0]), false);
    assert.equal(hasLocalVisualImage(message), true);

    const imagePaths = uniqueImagePaths([message]);
    assert.deepEqual(imagePaths, [message.images[0].localPath]);

    const contextText = compactMessageContext([message], [message], imagePaths).join("\n");
    assert.match(contextText, /图1 视觉输入（image_index=1）/);
    assert.match(contextText, /附件 #1 \[file\]（不可信）：report\.pdf（4\.0 KB）；未预下载/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("mixed image-file attachment + PDF attachment caches only the image file without filename collision", async () => {
  const root = await mkdtemp(join(tmpdir(), "wb-mixed-imgfile-"));
  try {
    const resolvedCalls = [];
    const media = new QqMediaManager({
      rootDir: root,
      fetchImpl: async (url) => {
        if (String(url).includes("inline.png")) {
          return new Response(PNG_1X1, { status: 200, headers: { "content-type": "image/png" } });
        }
        if (String(url).includes("file-photo")) {
          return new Response(PNG_1X1, { status: 200, headers: { "content-type": "application/octet-stream" } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }
    });
    const message = normalizeOneBotGroupMessage({
      post_type: "message",
      message_type: "group",
      group_id: 10001,
      user_id: 20002,
      message_id: "mix-2",
      self_id: 99999,
      message: [
        { type: "image", data: { file: "inline.png", url: "https://img.example/inline.png" } },
        { type: "file", data: { name: "photo.png", file_id: "/photo.png", file_size: PNG_1X1.length } },
        { type: "file", data: { name: "notes.pdf", file_id: "/notes.pdf", file_size: 2048 } }
      ]
    });
    message.images = await media.cacheMessageImages(message);
    message.attachments = await media.cacheImageAttachments(message, {
      resolveAttachmentRef: async (att) => {
        resolvedCalls.push(att.name);
        return { url: "https://file.example/download?id=file-photo" };
      }
    });

    assert.deepEqual(resolvedCalls, ["photo.png"]);
    assert.ok(message.images[0].localPath);
    assert.ok(message.attachments[0].localPath);
    assert.match(basename(message.images[0].localPath), /^image-1\./);
    assert.match(basename(message.attachments[0].localPath), /^attachment-image-1\.png$/);
    assert.notEqual(message.images[0].localPath, message.attachments[0].localPath);
    assert.equal(message.attachments[1].localPath, null);
    assert.equal(isImageAttachment(message.attachments[0]), true);
    assert.equal(hasLocalVisualImage(message), true);

    const imagePaths = uniqueImagePaths([message]);
    assert.deepEqual(imagePaths, [message.images[0].localPath, message.attachments[0].localPath]);

    const contextText = compactMessageContext([message], [message], imagePaths).join("\n");
    assert.match(contextText, /图1 视觉输入（image_index=1）/);
    assert.match(contextText, /图2 视觉输入（附件 #1：photo\.png）/);
    assert.match(contextText, /附件 #2 \[file\]（不可信）：notes\.pdf（2\.0 KB）；未预下载/);

    const hintsText = messageResourceHints(message).join("\n");
    assert.match(hintsText, /附件 #1 \[file\]（不可信）：photo\.png.*已作为视觉输入附加/);
    assert.match(hintsText, /附件 #2 \[file\]（不可信）：notes\.pdf.*未预下载/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("cacheMessageImages retries with forceRefresh when inline image URL fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "wb-img-refresh-"));
  try {
    const requests = [];
    const oneBot = new OneBotClient({
      baseUrl: "http://127.0.0.1:3000",
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
        if (String(url).endsWith("/get_image")) {
          return new Response(JSON.stringify({ status: "ok", retcode: 0, data: { url: "https://fresh.example/ok.png" } }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: "ok", retcode: 0, data: {} }), { status: 200 });
      }
    });
    const media = new QqMediaManager({
      rootDir: root,
      fetchImpl: async (url) => {
        if (String(url).includes("stale.example")) return new Response("expired", { status: 403 });
        if (String(url).includes("fresh.example")) return new Response(PNG_1X1, { status: 200, headers: { "content-type": "image/png" } });
        throw new Error(`unexpected fetch: ${url}`);
      }
    });
    const message = normalizeOneBotGroupMessage({
      post_type: "message",
      message_type: "group",
      group_id: 10001,
      user_id: 20002,
      message_id: "mix-3",
      self_id: 99999,
      message: [
        { type: "image", data: { file: "stale.png", file_id: "fid-123", url: "https://stale.example/old.png" } },
        { type: "file", data: { name: "brief.pdf", file_id: "/brief.pdf", file_size: 1024 } }
      ]
    });
    message.images = await media.cacheMessageImages(message, {
      resolveImageRef: (ref, opts) => oneBot.resolveImageRef(ref, { ...opts, messageId: message.messageId })
    });

    assert.ok(message.images[0].localPath);
    assert.equal(message.images[0].error, undefined);
    assert.ok(requests.some((req) => req.url.endsWith("/get_image") && req.body?.file === "stale.png"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("private text + pasted image message (array & CQ string formats) preserves text and vision image", async () => {
  const root = await mkdtemp(join(tmpdir(), "wb-private-text-img-"));
  try {
    const fetchedUrls = [];
    const media = new QqMediaManager({
      rootDir: root,
      fetchImpl: async (url) => {
        fetchedUrls.push(String(url));
        return new Response(PNG_1X1, { status: 200, headers: { "content-type": "image/png" } });
      }
    });
    const arrayMsg = normalizeOneBotPrivateMessage({
      post_type: "message",
      message_type: "private",
      user_id: 20002,
      message_id: "priv-arr-1",
      self_id: 99999,
      message: [
        { type: "text", data: { text: "帮我看看这张图" } },
        { type: "image", data: { file: "paste.png", url: "https://img.example/paste.png?a=1&amp;rkey=2" } }
      ]
    });
    arrayMsg.images = await media.cacheMessageImages(arrayMsg);

    const cqMsg = normalizeOneBotPrivateMessage({
      post_type: "message",
      message_type: "private",
      user_id: 20002,
      message_id: "priv-cq-2",
      self_id: 99999,
      message: "再看这一张[CQ:image,file=cq.png,url=https://img.example/cq.png?x=1&amp;rkey=9]"
    });
    cqMsg.images = await media.cacheMessageImages(cqMsg);

    assert.equal(arrayMsg.text, "帮我看看这张图");
    assert.equal(cqMsg.text, "再看这一张");
    assert.equal(fetchedUrls[0], "https://img.example/paste.png?a=1&rkey=2");
    assert.equal(fetchedUrls[1], "https://img.example/cq.png?x=1&rkey=9");
    assert.ok(arrayMsg.images[0].localPath);
    assert.ok(cqMsg.images[0].localPath);

    const imagePaths = uniqueImagePaths([arrayMsg, cqMsg]);
    assert.equal(imagePaths.length, 2);
    const contextText = compactMessageContext([arrayMsg, cqMsg], [arrayMsg, cqMsg], imagePaths).join("\n");
    assert.match(contextText, /帮我看看这张图/);
    assert.match(contextText, /图1 视觉输入（image_index=1）/);
    assert.match(contextText, /再看这一张/);
    assert.match(contextText, /图2 视觉输入（image_index=1）/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveImageRef falls back to /get_msg when /get_image returns container-only path, and supports base64", async () => {
  const root = await mkdtemp(join(tmpdir(), "wb-img-fallback-"));
  try {
    const oneBot = new OneBotClient({
      baseUrl: "http://127.0.0.1:3000",
      fetchImpl: async (url, init) => {
        const body = init?.body ? JSON.parse(init.body) : {};
        if (String(url).endsWith("/get_image")) {
          if (body.file === "container-only.png") {
            return new Response(JSON.stringify({ status: "ok", retcode: 0, data: { file: "/app/.config/QQ/container-only.png" } }), { status: 200 });
          }
          return new Response(JSON.stringify({ status: "ok", retcode: 0, data: { base64: PNG_1X1.toString("base64") } }), { status: 200 });
        }
        if (String(url).endsWith("/get_msg")) {
          return new Response(JSON.stringify({
            status: "ok",
            retcode: 0,
            data: {
              message: [
                { type: "text", data: { text: "图文混排" } },
                { type: "image", data: { file: "container-only.png", url: "https://fresh.example/recovered.png" } }
              ]
            }
          }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }
    });
    const media = new QqMediaManager({
      rootDir: root,
      fetchImpl: async (url) => {
        if (String(url) === "https://fresh.example/recovered.png") {
          return new Response(PNG_1X1, { status: 200, headers: { "content-type": "image/png" } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }
    });

    const msgContainer = normalizeOneBotPrivateMessage({
      post_type: "message",
      message_type: "private",
      user_id: 20002,
      message_id: "1001",
      self_id: 99999,
      message: [
        { type: "text", data: { text: "图文混排" } },
        { type: "image", data: { file: "container-only.png" } }
      ]
    });
    msgContainer.images = await media.cacheMessageImages(msgContainer, {
      resolveImageRef: (ref, opts) => oneBot.resolveImageRef(ref, { ...opts, messageId: msgContainer.messageId })
    });
    assert.ok(msgContainer.images[0].localPath);
    assert.equal(msgContainer.images[0].error, undefined);

    const msgBase64 = normalizeOneBotPrivateMessage({
      post_type: "message",
      message_type: "private",
      user_id: 20002,
      message_id: "1002",
      self_id: 99999,
      message: [
        { type: "text", data: { text: "base64图片" } },
        { type: "image", data: { file: "inline-b64.png" } }
      ]
    });
    msgBase64.images = await media.cacheMessageImages(msgBase64, {
      resolveImageRef: (ref, opts) => oneBot.resolveImageRef(ref, { ...opts, messageId: msgBase64.messageId })
    });
    assert.ok(msgBase64.images[0].localPath);
    assert.equal(msgBase64.images[0].mimeType, "image/png");
    assert.equal(msgBase64.images[0].error, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
