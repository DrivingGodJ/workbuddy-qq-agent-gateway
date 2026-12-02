import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GifFrameExtractor, inspectApngBuffer, inspectAnimatedImageBuffer } from "../src/qq/gif-frames.js";
import { shouldAttachQqFaceVisual } from "../src/qq/qq-faces.js";
import { QqFaceAssetResolver } from "../src/qq/qq-face-assets.js";
import { normalizeOneBotGroupMessage } from "../src/qq/message-normalizer.js";
import { QqMediaManager } from "../src/qq/media-manager.js";
import { uniqueImagePaths } from "../src/security/subscription-input.js";
import { compactMessageContext } from "../src/security/message-context.js";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildSyntheticPng({ width = 16, height = 16, frames = null } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const chunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr)];

  const encodeRgb = (rgb) => {
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) {
      const rowStart = y * (width * 3 + 1);
      raw[rowStart] = 0;
      for (let x = 0; x < width; x += 1) {
        const px = rowStart + 1 + x * 3;
        const color = x < width / 2 ? [255, 255, 255] : rgb;
        raw[px] = color[0];
        raw[px + 1] = color[1];
        raw[px + 2] = color[2];
      }
    }
    return deflateSync(raw);
  };

  if (!Array.isArray(frames) || frames.length <= 1) {
    chunks.push(pngChunk("IDAT", encodeRgb([220, 60, 60])));
    chunks.push(pngChunk("IEND", Buffer.alloc(0)));
    return Buffer.concat(chunks);
  }

  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(frames.length, 0);
  actl.writeUInt32BE(0, 4);
  chunks.push(pngChunk("acTL", actl));

  let seq = 0;
  for (const [index, frame] of frames.entries()) {
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(seq++, 0);
    fctl.writeUInt32BE(width, 4);
    fctl.writeUInt32BE(height, 8);
    fctl.writeUInt32BE(0, 12);
    fctl.writeUInt32BE(0, 16);
    fctl.writeUInt16BE(frame.delayCs ?? 15, 20);
    fctl.writeUInt16BE(100, 22);
    fctl[24] = 0;
    fctl[25] = 0;
    chunks.push(pngChunk("fcTL", fctl));

    const compressed = encodeRgb(frame.rgb || [40, 120, 220]);
    if (index === 0) {
      chunks.push(pngChunk("IDAT", compressed));
    } else {
      const seqBuf = Buffer.alloc(4);
      seqBuf.writeUInt32BE(seq++, 0);
      chunks.push(pngChunk("fdAT", Buffer.concat([seqBuf, compressed])));
    }
  }
  chunks.push(pngChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

test("inspectApngBuffer and inspectAnimatedImageBuffer detect APNG animations vs static PNG", () => {
  const staticPng = buildSyntheticPng({ width: 16, height: 16 });
  assert.deepEqual(inspectApngBuffer(staticPng), {
    isPng: true,
    isApng: false,
    animated: false,
    frameCount: 1,
    durationMs: 0,
    width: 16,
    height: 16
  });
  assert.equal(inspectAnimatedImageBuffer(staticPng).animated, false);

  const apng = buildSyntheticPng({
    width: 24,
    height: 24,
    frames: [
      { delayCs: 10, rgb: [220, 40, 40] },
      { delayCs: 15, rgb: [40, 180, 75] },
      { delayCs: 20, rgb: [40, 90, 230] }
    ]
  });
  assert.deepEqual(inspectApngBuffer(apng), {
    isPng: true,
    isApng: true,
    animated: true,
    frameCount: 3,
    durationMs: 450,
    width: 24,
    height: 24
  });
  assert.deepEqual(inspectAnimatedImageBuffer(apng), {
    isGif: false,
    isApng: true,
    format: "apng",
    animated: true,
    frameCount: 3,
    durationMs: 450,
    width: 24,
    height: 24
  });
});

test("shouldAttachQqFaceVisual and extractImageRefs target unlisted and super emojis only", () => {
  assert.equal(shouldAttachQqFaceVisual({ id: "489" }), true);
  assert.equal(shouldAttachQqFaceVisual({ id: 363 }), true);
  assert.equal(shouldAttachQqFaceVisual({ id: 179 }), false);
  assert.equal(shouldAttachQqFaceVisual({ id: 14, raw: { faceType: 3 } }), true);

  const msg = normalizeOneBotGroupMessage({
    self_id: 10000,
    group_id: 20001,
    user_id: 30001,
    message_id: 7001,
    message: [
      { type: "face", data: { id: "179" } },
      { type: "face", data: { id: "489" } },
      { type: "face", data: { id: "489" } },
      { type: "face", data: { id: "363" } },
      { type: "face", data: { id: "490" } },
      { type: "face", data: { id: "491" } }
    ]
  });
  assert.deepEqual(msg.imageRefs.map((ref) => [ref.kind, ref.faceId, ref.isSticker]), [
    ["qq_face", "489", false],
    ["qq_face", "363", false],
    ["qq_face", "490", false]
  ]);
});

test("QqFaceAssetResolver caches extracted APNG big emojis and QqMediaManager routes storyboards without polluting media/stickers", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-face-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const apng = buildSyntheticPng({
    width: 16,
    height: 16,
    frames: [
      { delayCs: 10, rgb: [220, 40, 40] },
      { delayCs: 20, rgb: [40, 180, 75] },
      { delayCs: 20, rgb: [40, 90, 230] }
    ]
  });

  let dockerCalls = 0;
  const mockExecFile = async (_bin, args) => {
    dockerCalls += 1;
    const requestedId = args.at(-1);
    if (requestedId === "489") return { stdout: apng, stderr: Buffer.alloc(0) };
    throw new Error("not found");
  };
  const mockGifExtractor = {
    async inspect(filePath) {
      return new GifFrameExtractor().inspect(filePath);
    },
    async extract(_filePath, { outputDir }) {
      const { mkdir: mk } = await import("node:fs/promises");
      await mk(outputDir, { recursive: true });
      const sheetPath = join(outputDir, "sheet.jpg");
      await writeFile(sheetPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return {
        isGif: false,
        isApng: true,
        format: "apng",
        animated: true,
        extracted: true,
        frameCount: 3,
        durationMs: 500,
        layout: "3x1",
        sheetPath,
        frames: [
          { slot: 1, frameIndex: 0, timestampMs: 0 },
          { slot: 2, frameIndex: 1, timestampMs: 100 },
          { slot: 3, frameIndex: 2, timestampMs: 300 }
        ]
      };
    }
  };

  const cacheDir = join(root, "face-cache");
  const resolver = new QqFaceAssetResolver({
    cacheDir,
    macosQqBaseDir: null,
    execFileImpl: mockExecFile,
    gifExtractor: mockGifExtractor
  });
  await resolver.init();

  const media = new QqMediaManager({
    rootDir: join(root, "media"),
    faceAssetResolver: resolver
  });
  await media.init();

  const msg = normalizeOneBotGroupMessage({
    self_id: 10000,
    group_id: 20001,
    user_id: 30001,
    message_id: 7002,
    sender: { nickname: "群友" },
    message: [{ type: "face", data: { id: "489" } }, { type: "face", data: { id: "9999" } }]
  });
  msg.images = await media.cacheMessageImages(msg);
  assert.equal(msg.images.length, 1, "missing #9999 must skip silently without fake error item");
  assert.equal(msg.images[0].qqFaceId, "489");
  assert.equal(msg.images[0].isSticker, false);
  assert.equal(msg.images[0].gif.format, "apng");
  assert.match(msg.images[0].gif.previewSheetPath, /face-489-frames[\\/]sheet\.jpg$/);
  assert.equal(dockerCalls, 2);

  const routed = uniqueImagePaths([msg]);
  assert.deepEqual(routed, [msg.images[0].gif.previewSheetPath]);

  const contextLines = compactMessageContext([msg], [msg], routed).join("\n");
  assert.match(contextLines, /QQ大表情\(#489\) 视觉输入/);
  assert.match(contextLines, /动态APNG 3帧\/0\.5s，已默认拆出3帧拼成分镜图/);

  // Second resolution hits persistent disk cache / negative cache (no docker exec) and removeImages leaves face cache intact.
  await media.removeImages(msg.images);
  assert.ok(await stat(msg.images[0].localPath));
  const cachedAgain = await resolver.resolveFaceAsset("489");
  assert.equal(cachedAgain.gif.previewSheetPath, msg.images[0].gif.previewSheetPath);
  assert.equal(await resolver.resolveFaceAsset("9999"), null);
  assert.equal(dockerCalls, 2);
});

test("macOS native extractor extracts multi-frame APNG storyboard JPEGs", { skip: process.platform !== "darwin" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-apng-native-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const apngPath = join(root, "bigface.png");
  await writeFile(apngPath, buildSyntheticPng({
    width: 16,
    height: 16,
    frames: [
      { delayCs: 10, rgb: [220, 40, 40] },
      { delayCs: 15, rgb: [40, 180, 75] },
      { delayCs: 20, rgb: [40, 90, 230] }
    ]
  }));

  const extractor = new GifFrameExtractor();
  const sheet = await extractor.extractAsBase64(apngPath, { mode: "sheet", maxDimension: 640 });
  assert.equal(sheet.isApng, true);
  assert.equal(sheet.format, "apng");
  assert.equal(sheet.animated, true);
  assert.equal(sheet.extracted, true);
  assert.equal(sheet.frameCount, 3);
  assert.equal(sheet.durationMs, 450);
  assert.equal(sheet.layout, "3x1");
  const bytes = Buffer.from(sheet.images[0].base64, "base64");
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
});
