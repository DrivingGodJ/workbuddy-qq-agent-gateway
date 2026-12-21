import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./voice-worker.mjs", import.meta.url));
const maxBytes = 2 * 1024 * 1024;
let tail = Promise.resolve();
let pending = 0;

// Keep the native model outside the Hub process. Serialize CPU work across chats
// and give each job a deadline including queue time. Never log paths or text.
export async function transcribeCachedVoice(path, directory) {
  if (pending >= 6 || dirname(resolve(path)) !== resolve(directory)) return "";
  const deadline = Date.now() + 15_000;
  pending++;
  const job = tail.then(async () => {
    const info = await lstat(path);
    if (!info.isFile() || !info.size || info.size > maxBytes) return "";
    const local = await realpath(path);
    if (dirname(local) !== await realpath(directory)) return "";
    const timeout = deadline - Date.now();
    if (timeout <= 0) return "";
    // Pass only platform settings. The decoder never needs bot or model credentials.
    const env = {};
    for (const key of ["SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    return new Promise(resolveText => {
      execFile(process.execPath, [worker, local], {
        windowsHide: true, timeout, killSignal: "SIGKILL", maxBuffer: 64 * 1024, env
      }, (error, stdout) => {
        if (error) console.warn("Local QQ voice transcription failed:", error.killed ? "timeout" : "decoder unavailable");
        resolveText(error ? "" : stdout.trim());
      });
    });
  });
  tail = job.catch(() => {});
  try {
    return await job;
  } finally {
    pending--;
  }
}
