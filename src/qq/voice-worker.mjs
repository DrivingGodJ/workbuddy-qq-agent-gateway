// One short-lived, offline ASR process. Only the cleaned transcript goes to stdout.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { decode, isSilk } from "silk-wasm";

const rate = 16000;
const maxSeconds = 90;
// Use relative model names even when the Windows profile path contains non-ASCII characters.
const modelDir = fileURLToPath(new URL("../../models/sense-voice/", import.meta.url));

function validSilk(bytes) {
  if (!isSilk(bytes)) return false;
  // QQ commonly sends 0x02 + #!SILK_V3 inside a file ending in .amr.
  let pos = bytes[0] === 2 ? 10 : 9;
  let frames = 0;
  while (pos + 2 <= bytes.length) {
    const size = bytes.readInt16LE(pos);
    pos += 2;
    if (size === -1) break;
    if (size <= 0 || size > 1250 || ++frames > maxSeconds * 50) return false;
    pos += size;
  }
  return frames > 0 && pos === bytes.length;
}

// Keep each inference below 25 s. Prefer a quiet boundary near the end.
function* sections(samples) {
  const step = rate / 50;
  for (let start = 0; start < samples.length;) {
    let end = samples.length;
    if (end - start > 25 * rate) {
      let best = Infinity;
      for (let pos = start + 21 * rate; pos < start + 24 * rate; pos += step) {
        let energy = 0;
        for (let i = pos; i < pos + step; i++) energy += samples[i] ** 2;
        if (energy < best) { best = energy; end = pos + step / 2; }
      }
    }
    yield samples.slice(start, end);
    start = end;
  }
}

async function recognize(bytes) {
  if (!validSilk(bytes)) return "";
  const { data } = await decode(bytes, rate);
  if (!data.length || data.length > maxSeconds * rate * 2) return "";
  const pcm = new Int16Array(data.buffer, data.byteOffset, data.length / 2);
  const audio = Float32Array.from(pcm, value => value / 32768);
  process.chdir(modelDir);
  const { OfflineRecognizer } = createRequire(import.meta.url)("sherpa-onnx-node");
  const recognizer = new OfflineRecognizer({
    featConfig: { sampleRate: rate, featureDim: 80 },
    modelConfig: {
      tokens: "tokens.txt", numThreads: 2, provider: "cpu",
      senseVoice: { model: "model.int8.onnx", language: "auto", useInverseTextNormalization: 1 }
    }
  });
  const parts = [];
  for (const samples of sections(audio)) {
    if (!samples.some(x => Math.abs(x) > 0.003)) continue;
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples, sampleRate: rate });
    recognizer.decode(stream);
    const text = recognizer.getResult(stream).text.replace(/<\|[^|]*\|>/gu, "").trim();
    if (text) parts.push(text);
  }
  return parts.join(" ");
}

try {
  const text = await recognize(await readFile(process.argv[2]));
  process.stdout.write(text);
} catch {
  process.exitCode = 1;
}
