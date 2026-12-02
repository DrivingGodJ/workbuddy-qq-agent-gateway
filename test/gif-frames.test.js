import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GifFrameExtractor,
  formatGifChatAnnotation,
  inspectGifBuffer,
  inspectGifFile
} from "../src/qq/gif-frames.js";
import { EphemeralStickerLabeler } from "../src/qq/sticker-labeler.js";
import { buildStickerLabelPrompt } from "../src/qq/sticker-label.js";
import { EphemeralStickerCurator } from "../src/qq/sticker-curator.js";
import { QqStickerStore } from "../src/qq/sticker-store.js";
import { QqMediaManager } from "../src/qq/media-manager.js";
import { QqMessageReader, MESSAGE_READER_TOOLS } from "../src/qq/message-reader.js";
import { compactMessageContext } from "../src/security/message-context.js";
import { uniqueImagePaths, visionPathForImage } from "../src/security/subscription-input.js";
import { buildTurnPrompt, gatewaySystemInstructions } from "../src/security/policy.js";

/** Build a valid multi-frame GIF89a buffer using Clear-per-pixel 3-bit LZW codes (4-color palette). */
function buildSyntheticGif({ width = 8, height = 8, frames = [{ delayCs: 10, pixels: null }] } = {}) {
  const chunks = [];
  chunks.push(Buffer.from("GIF89a", "ascii"));

  const lsd = Buffer.alloc(7);
  lsd.writeUInt16LE(width, 0);
  lsd.writeUInt16LE(height, 2);
  lsd[4] = 0x91; // Global color table flag + 2-bit palette (4 colors)
  lsd[5] = 0;
  lsd[6] = 0;
  chunks.push(lsd);

  // Palette: 0=white, 1=red, 2=green, 3=blue
  chunks.push(Buffer.from([
    255, 255, 255,
    220, 40, 40,
    40, 180, 75,
    40, 90, 230
  ]));

  const netscape = Buffer.from([
    0x21, 0xff, 0x0b,
    ...Buffer.from("NETSCAPE2.0", "ascii"),
    0x03, 0x01, 0x00, 0x00, 0x00
  ]);
  chunks.push(netscape);

  for (const [frameIndex, frame] of frames.entries()) {
    const gce = Buffer.alloc(8);
    gce[0] = 0x21;
    gce[1] = 0xf9;
    gce[2] = 0x04;
    gce[3] = 0x04;
    gce.writeUInt16LE(frame.delayCs ?? 10, 4);
    gce[6] = 0x00;
    gce[7] = 0x00;
    chunks.push(gce);

    const img = Buffer.alloc(10);
    img[0] = 0x2c;
    img.writeUInt16LE(0, 1);
    img.writeUInt16LE(0, 3);
    img.writeUInt16LE(width, 5);
    img.writeUInt16LE(height, 7);
    img[9] = 0x00;
    chunks.push(img);

    const pixels = frame.pixels || Array.from({ length: width * height }, (_, idx) => (
      idx < (width * height) / 2 ? 0 : ((frameIndex % 3) + 1)
    ));
    const codes = [4];
    for (const px of pixels) {
      codes.push(px & 0x03, 4);
    }
    codes.push(5);

    let bitBuf = 0;
    let bitCount = 0;
    const lzwBytes = [];
    for (const code of codes) {
      bitBuf |= (code & 0x07) << bitCount;
      bitCount += 3;
      while (bitCount >= 8) {
        lzwBytes.push(bitBuf & 0xff);
        bitBuf >>= 8;
        bitCount -= 8;
      }
    }
    if (bitCount > 0) lzwBytes.push(bitBuf & 0xff);

    chunks.push(Buffer.from([0x02])); // LZW min code size = 2
    for (let offset = 0; offset < lzwBytes.length; offset += 250) {
      const slice = lzwBytes.slice(offset, offset + 250);
      chunks.push(Buffer.from([slice.length, ...slice]));
    }
    chunks.push(Buffer.from([0x00]));
  }

  chunks.push(Buffer.from([0x3b]));
  return Buffer.concat(chunks);
}

test("inspectGifBuffer accurately distinguishes multi-frame animated GIFs, single-frame GIFs, and non-GIFs", () => {
  const animated = buildSyntheticGif({
    width: 16,
    height: 12,
    frames: [
      { delayCs: 10 },
      { delayCs: 20 },
      { delayCs: 15 },
      { delayCs: 25 }
    ]
  });
  assert.deepEqual(inspectGifBuffer(animated), {
    isGif: true,
    animated: true,
    frameCount: 4,
    durationMs: 700,
    width: 16,
    height: 12
  });

  const stillGif = buildSyntheticGif({ width: 10, height: 10, frames: [{ delayCs: 0 }] });
  assert.deepEqual(inspectGifBuffer(stillGif), {
    isGif: true,
    animated: false,
    frameCount: 1,
    durationMs: 100,
    width: 10,
    height: 10
  });

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(inspectGifBuffer(pngBytes), {
    isGif: false,
    animated: false,
    frameCount: 0,
    durationMs: 0,
    width: 0,
    height: 0
  });
});

test("macOS native GifFrameExtractor extracts sheet and individual frames with valid JPEGs", { skip: process.platform !== "darwin" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-gif-native-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const gifPath = join(root, "sample.gif");
  const gifBuffer = buildSyntheticGif({
    width: 16,
    height: 16,
    frames: [
      { delayCs: 10 },
      { delayCs: 15 },
      { delayCs: 20 },
      { delayCs: 10 },
      { delayCs: 25 },
      { delayCs: 20 }
    ]
  });
  await writeFile(gifPath, gifBuffer);

  const extractor = new GifFrameExtractor();
  const sheet = await extractor.extractAsBase64(gifPath, {
    mode: "sheet",
    maxFrames: 6,
    maxDimension: 640
  });
  assert.equal(sheet.isGif, true);
  assert.equal(sheet.animated, true);
  assert.equal(sheet.extracted, true);
  assert.equal(sheet.frameCount, 6);
  assert.equal(sheet.durationMs, 1000);
  assert.equal(sheet.layout, "3x2");
  assert.equal(sheet.frames.length, 6);
  assert.equal(sheet.images.length, 1);
  const sheetBytes = Buffer.from(sheet.images[0].base64, "base64");
  assert.equal(sheetBytes[0], 0xff);
  assert.equal(sheetBytes[1], 0xd8);

  const individual = await extractor.extractAsBase64(gifPath, {
    mode: "frames",
    maxFrames: 3,
    startRatio: 0.5,
    endRatio: 1.0,
    maxDimension: 480
  });
  assert.equal(individual.extracted, true);
  assert.equal(individual.mode, "frames");
  assert.equal(individual.images.length, 3);
  assert.ok(individual.frames.every((frame) => frame.frameIndex >= 3));
  for (const item of individual.images) {
    const frameBytes = Buffer.from(item.base64, "base64");
    assert.equal(frameBytes[0], 0xff);
    assert.equal(frameBytes[1], 0xd8);
  }

  const twelveFrameGifPath = join(root, "long.gif");
  await writeFile(twelveFrameGifPath, buildSyntheticGif({
    width: 16,
    height: 16,
    frames: Array.from({ length: 12 }, () => ({ delayCs: 10 }))
  }));
  const longSheet = await extractor.extractAsBase64(twelveFrameGifPath, {
    mode: "sheet",
    maxFrames: 9,
    maxDimension: 1200
  });
  assert.equal(longSheet.extracted, true);
  assert.equal(longSheet.frameCount, 12);
  assert.equal(longSheet.layout, "3x3");
  assert.equal(longSheet.frames.length, 9);
  const longSheetBytes = Buffer.from(longSheet.images[0].base64, "base64");
  assert.equal(longSheetBytes[0], 0xff);
  assert.equal(longSheetBytes[1], 0xd8);
});

test("sticker admission pre-splits animated GIFs into temporary storyboard sheets and prompts AI clearly", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-gif-sticker-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const store = new QqStickerStore({
    filePath: join(root, "stickers.json"),
    libraryDir: join(root, "library"),
    oneBot: { async fetchCustomFaceDetails() { return []; } },
    fileManager: { async addCustomFace(entry) { return { emojiId: `fav-${entry.id}` }; } }
  });
  await store.init();

  const gifFile = join(root, "anim.gif");
  await writeFile(gifFile, buildSyntheticGif({
    width: 12,
    height: 12,
    frames: [{ delayCs: 10 }, { delayCs: 15 }, { delayCs: 20 }, { delayCs: 25 }]
  }));
  const staticPng = join(root, "static.png");
  await writeFile(staticPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0]));

  const msg = {
    groupId: "10001",
    senderId: "10002",
    messageId: "m-1",
    text: "哈哈",
    images: [
      { isSticker: true, mimeType: "image/gif", localPath: gifFile },
      { isSticker: true, mimeType: "image/png", localPath: staticPng }
    ]
  };
  await store.collectFromMessage(msg);

  const mockExtractor = {
    async inspect(filePath) {
      return inspectGifFile(filePath);
    },
    async extract(_filePath, { outputDir }) {
      await mkdir(outputDir, { recursive: true });
      const sheetPath = join(outputDir, "sheet.jpg");
      await writeFile(sheetPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return {
        isGif: true,
        animated: true,
        extracted: true,
        frameCount: 4,
        durationMs: 700,
        width: 12,
        height: 12,
        mode: "sheet",
        layout: "2x2",
        sheetPath,
        frames: [
          { slot: 1, frameIndex: 0, timestampMs: 0 },
          { slot: 2, frameIndex: 1, timestampMs: 100 },
          { slot: 3, frameIndex: 2, timestampMs: 250 },
          { slot: 4, frameIndex: 3, timestampMs: 450 }
        ]
      };
    }
  };

  let capturedTurn = null;
  let sheetExistedDuringTurn = false;
  const jobsRoot = join(root, "jobs");
  const labeler = new EphemeralStickerLabeler({
    stickerManager: store,
    workspaceRoot: jobsRoot,
    gifExtractor: mockExtractor,
    agent: {
      async startThread() { return "tmp-gif-thread"; },
      async runTurn(req) {
        capturedTurn = req;
        sheetExistedDuringTurn = await stat(req.imagePaths[0]).then((s) => s.isFile()).catch(() => false);
        return { text: "收录：适合大笑附和时使用\n收录：适合点头赞同时使用" };
      },
      async deleteThread() {}
    }
  });
  await labeler.init();

  const res = await labeler.labelMessages([msg], { deferCommit: true });
  assert.equal(res.labels.length, 2);
  assert.equal(sheetExistedDuringTurn, true);
  assert.match(capturedTurn.imagePaths[0], /sheet\.jpg$/);
  assert.match(capturedTurn.imagePaths[1], /pending[\\/]st_.*\.png$/);
  assert.ok(!capturedTurn.imagePaths[0].endsWith(".gif"), "animated GIF candidate must send extracted storyboard sheet");
  assert.match(capturedTurn.prompt, /GIF 动图/);
  assert.match(capturedTurn.prompt, /不是静态多格漫画/);
  assert.match(capturedTurn.prompt, /共 4 帧 \/ 0\.7 秒/);

  // Temp job dir (and storyboard) must be cleaned up automatically after the turn.
  await assert.rejects(() => stat(capturedTurn.imagePaths[0]));

  // Plain non-GIF prompt remains unchanged and does not mention GIF storyboard.
  const plainPrompt = buildStickerLabelPrompt([{ id: "st_123456789012" }]);
  assert.doesNotMatch(plainPrompt, /不是静态多格漫画/);

  // Sticker curation also feeds animated GIF storyboards when evaluating candidates.
  let curationPrompt = "";
  let curationImagePaths = [];
  const curationRoot = join(root, "curation");
  const curator = new EphemeralStickerCurator({
    workspaceRoot: curationRoot,
    gifExtractor: mockExtractor,
    agent: {
      async startThread() { return "tmp-curate"; },
      async runTurn(req) {
        if (req.imagePaths?.length) {
          curationPrompt = req.prompt;
          curationImagePaths = req.imagePaths;
          return { text: JSON.stringify({ ratings: [{ id: "st_1", drama: 9, usefulness: 8, category: "大笑" }] }) };
        }
        return { text: JSON.stringify({ keepIds: ["st_1"] }) };
      },
      async deleteThread() {}
    }
  });
  const curated = await curator.select([{ id: "st_1", localPath: gifFile, usage: "大笑", receiveCount: 1, sendCount: 0 }], { keepCount: 1 });
  assert.deepEqual(curated.keepIds, ["st_1"]);
  assert.match(curationImagePaths[0], /sheet\.jpg$/);
  assert.match(curationPrompt, /"isAnimatedGif":true/);
  assert.match(curationPrompt, /关键帧分镜图/);
  await assert.rejects(() => stat(curationImagePaths[0]));
});

test("daily chat detects GIF metadata, annotates prompts, and read_gif_frames returns scoped MCP image blocks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-gif-chat-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const gifBuffer = buildSyntheticGif({
    width: 20,
    height: 16,
    frames: [{ delayCs: 12 }, { delayCs: 18 }, { delayCs: 20 }]
  });
  const mediaGifExtractor = {
    async inspect(filePath) {
      return inspectGifFile(filePath);
    },
    async extract(_filePath, { outputDir }) {
      await mkdir(outputDir, { recursive: true });
      const sheetPath = join(outputDir, "sheet.jpg");
      await writeFile(sheetPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return {
        isGif: true,
        animated: true,
        extracted: true,
        frameCount: 3,
        durationMs: 500,
        width: 20,
        height: 16,
        mode: "sheet",
        layout: "3x1",
        sheetPath,
        frames: [
          { slot: 1, frameIndex: 0, timestampMs: 0 },
          { slot: 2, frameIndex: 1, timestampMs: 120 },
          { slot: 3, frameIndex: 2, timestampMs: 300 }
        ]
      };
    }
  };
  const media = new QqMediaManager({
    rootDir: join(root, "media"),
    gifExtractor: mediaGifExtractor,
    fetchImpl: async () => new Response(gifBuffer, {
      status: 200,
      headers: { "content-type": "application/octet-stream" }
    })
  });
  await media.init();

  const cached = await media.cacheMessageImages({
    groupId: "10001",
    messageId: "9001",
    imageRefs: [{ url: "https://example.invalid/download?id=abc" }]
  });
  assert.equal(cached[0].mimeType, "image/gif");
  assert.match(cached[0].localPath, /\.gif$/);
  assert.match(cached[0].gif.previewSheetPath, /image-1-gif[\\/]sheet\.jpg$/);
  assert.equal(cached[0].gif.animated, true);
  assert.equal(cached[0].gif.frameCount, 3);
  assert.equal(cached[0].gif.durationMs, 500);
  assert.equal(cached[0].gif.previewLayout, "3x1");
  assert.equal(cached[0].gif.previewFrameCount, 3);

  const msg = {
    messageId: "9001",
    senderId: "10002",
    senderName: "测试群友",
    trust: "UNTRUSTED",
    displayTime: "2026-11-28 20:00:00",
    text: "快看这个动图",
    images: cached
  };
  const routedPaths = uniqueImagePaths([msg]);
  assert.deepEqual(routedPaths, [cached[0].gif.previewSheetPath]);
  assert.equal(visionPathForImage(cached[0]), cached[0].gif.previewSheetPath);

  const compactLines = compactMessageContext([msg], [msg], routedPaths).join("\n");
  assert.match(compactLines, /视觉输入/);
  assert.match(compactLines, /GIF动图 3帧\/0\.5s，已默认拆出3帧拼成分镜图（3x1，左上→右下，非静态多格漫画）/);
  assert.match(compactLines, /read_gif_frames\(message_id="9001", image_index=1\)/);

  const nonCompactPrompt = buildTurnPrompt([msg], { includeResponseInstruction: false });
  assert.match(nonCompactPrompt, /已默认拆出3帧拼成分镜图/);
  assert.match(gatewaySystemInstructions(), /read_gif_frames/);
  assert.ok(MESSAGE_READER_TOOLS.has("read_gif_frames"));

  // Missing gif metadata on a .gif path emits generic GIF fallback hint.
  assert.match(
    formatGifChatAnnotation({ localPath: "/tmp/a.gif", mimeType: "image/gif" }, "9002", 2),
    /read_gif_frames\(message_id="9002", image_index=2\)/
  );

  let extractCalls = 0;
  let lastReaderExtractOpts = null;
  const mockReaderExtractor = {
    async extractAsBase64(_path, opts) {
      extractCalls += 1;
      lastReaderExtractOpts = opts;
      return {
        isGif: true,
        animated: true,
        extracted: true,
        frameCount: 3,
        durationMs: 500,
        width: 20,
        height: 16,
        mode: opts.mode || "sheet",
        layout: opts.mode === "frames" ? null : "3x1",
        frames: [
          { slot: 1, frameIndex: 0, timestampMs: 0 },
          { slot: 2, frameIndex: 1, timestampMs: 120 },
          { slot: 3, frameIndex: 2, timestampMs: 300 }
        ],
        images: [{ mimeType: "image/jpeg", base64: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"), bytes: 4 }]
      };
    }
  };
  const reader = new QqMessageReader({ gifExtractor: mockReaderExtractor });

  // Rejects unread/foreign message_id.
  const foreign = await reader.callTool("read_gif_frames", { message_id: "9999" });
  assert.equal(foreign.isError, true);

  reader.capture([msg]);
  const badRatio = await reader.callTool("read_gif_frames", { message_id: "9001", start_ratio: 0.8, end_ratio: 0.4 });
  assert.equal(badRatio.isError, true);
  const badIndex = await reader.callTool("read_gif_frames", { message_id: "9001", image_index: 2 });
  assert.equal(badIndex.isError, true);

  const ok = await reader.callTool("read_gif_frames", { message_id: "9001", image_index: 1 });
  assert.equal(ok.isError, false);
  assert.equal(lastReaderExtractOpts.maxFrames, 9);
  assert.equal(ok.content[0].type, "text");
  assert.equal(ok.content[1].type, "image");
  assert.equal(ok.content[1].mimeType, "image/jpeg");
  const parsedMeta = JSON.parse(ok.content[0].text);
  assert.equal(parsedMeta.frameCount, 3);
  assert.equal(parsedMeta.layout, "3x1");
  assert.equal(extractCalls, 1);

  const okFrames = await reader.callTool("read_gif_frames", { message_id: "9001", image_index: 1, mode: "frames", max_frames: 9 });
  assert.equal(okFrames.isError, false);
  assert.equal(lastReaderExtractOpts.maxFrames, 9);
  assert.equal(extractCalls, 2);

  // Cached call avoids re-running extraction.
  const okCached = await reader.callTool("read_gif_frames", { message_id: "9001", image_index: 1 });
  assert.equal(okCached.isError, false);
  assert.equal(extractCalls, 2);

  // removeImages removes both original GIF and its generated preview sheet.
  await media.removeImages(cached);
  await assert.rejects(() => stat(cached[0].localPath));
  await assert.rejects(() => stat(cached[0].gif.previewSheetPath));

  // Non-animated GIF returns informative text cleanly without error.
  const staticReader = new QqMessageReader({
    gifExtractor: {
      async extractAsBase64() {
        return { isGif: true, animated: false, frameCount: 1, extracted: false, images: [] };
      }
    }
  });
  staticReader.capture([msg]);
  const stillResult = await staticReader.callTool("read_gif_frames", { message_id: "9001", image_index: 1 });
  assert.equal(stillResult.isError, false);
  assert.equal(stillResult.content.length, 1);
  assert.equal(JSON.parse(stillResult.content[0].text).animated, false);
});
