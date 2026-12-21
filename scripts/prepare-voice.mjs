// Build-time only. Stage the exact model and test the actual packaged native
// libraries using the upstream public sample, without shipping the sample.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const gateway = resolve(process.argv[2] || root);
const model = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17";
const cache = join(root, "build", "voice");
const archive = join(cache, model + ".tar.bz2");
const sha = "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e";
const url = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/" + model + ".tar.bz2";
const destination = join(gateway, "models", "sense-voice");

async function checksum(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

await mkdir(cache, { recursive: true });
const stage = await mkdtemp(join(cache, "stage-"));
try {
  if (await checksum(archive).catch(() => "") !== sha) {
    const download = join(stage, "download.tar.bz2");
    execFileSync("curl", ["--fail", "--location", "--proto", "=https", "--retry", "3",
      "--connect-timeout", "20", "--max-time", "600", "--silent", "--show-error",
      "--output", download, url], { stdio: "inherit" });
    assert.equal(await checksum(download), sha, "SenseVoiceSmall archive checksum mismatch");
    await rename(download, archive);
  }
  const files = ["model.int8.onnx", "tokens.txt", "LICENSE", "README.md"];
  execFileSync("tar", ["-xjf", archive, "-C", stage,
    ...[...files, "test_wavs/zh.wav"].map(name => model + "/" + name)], { stdio: "inherit" });
  await mkdir(destination, { recursive: true });
  for (const file of files) await copyFile(join(stage, model, file), join(destination, file));
  await cp(join(root, "docs", "voice-licenses"), join(destination, "licenses"), { recursive: true });

  // The staging tree can be below the checkout. Do not accidentally test
  // a developer's node_modules when the packaged native files are missing.
  const platform = process.platform === "win32" ? "win" : process.platform;
  for (const file of ["silk-wasm/lib/silk.wasm", "sherpa-onnx-node/sherpa-onnx.js",
    `sherpa-onnx-${platform}-${process.arch}/sherpa-onnx.node`]) {
    await access(join(gateway, "node_modules", file));
  }
  const inPackage = createRequire(join(gateway, "package.json"));
  const { encode } = inPackage("silk-wasm");
  const sample = await readFile(join(stage, model, "test_wavs", "zh.wav"));
  const voice = join(stage, "sample.amr");
  await writeFile(voice, (await encode(sample, 0)).data);
  const { transcribeCachedVoice } = await import(pathToFileURL(join(gateway, "src", "qq", "local-voice.js")));
  const result = await transcribeCachedVoice(voice, stage);
  assert.match(result, /开放时间.*早上.*下午/, "Packaged QQ SILK offline transcription failed");
  console.log("Verified bundled SenseVoiceSmall and SILK transcription on", process.platform, process.arch);
} finally {
  await rm(stage, { recursive: true, force: true });
}
