import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildDockerExecInvocation,
  parseWslDockerContext,
  toWslMountPath
} from "../src/qq/docker-command.js";
import { QqFileManager } from "../src/qq/file-manager.js";
import { QqFaceAssetResolver } from "../src/qq/qq-face-assets.js";

function buildMinimalPng() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((2 * 3 + 1) * 2);
  const idat = deflateSync(raw);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    return Buffer.concat([len, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

test("parseWslDockerContext parses valid wsl:<distro> contexts, ignores others, and rejects invalid distro names", () => {
  assert.equal(parseWslDockerContext("wsl:WorkBuddySnowLuma"), "WorkBuddySnowLuma");
  assert.equal(parseWslDockerContext("wsl:Ubuntu-22.04_dev"), "Ubuntu-22.04_dev");
  assert.equal(parseWslDockerContext("colima-snowluma"), null);
  assert.equal(parseWslDockerContext("desktop-linux"), null);
  assert.equal(parseWslDockerContext(""), null);
  assert.equal(parseWslDockerContext(null), null);
  assert.equal(parseWslDockerContext(undefined), null);

  for (const invalid of ["wsl:", "wsl:bad name", "wsl:../escape", "wsl:a/b", "wsl:distro;rm"]) {
    assert.throws(() => parseWslDockerContext(invalid), /Invalid WSL docker context/);
  }
});

test("toWslMountPath converts Windows drive paths including Chinese/spaces and leaves POSIX paths untouched", () => {
  assert.equal(toWslMountPath("C:\\foo\\bar"), "/mnt/c/foo/bar");
  assert.equal(toWslMountPath("D:/a/b"), "/mnt/d/a/b");
  assert.equal(
    toWslMountPath("C:\\Users\\张三\\测试 目录\\图片 01.png"),
    "/mnt/c/Users/张三/测试 目录/图片 01.png"
  );
  assert.equal(toWslMountPath("E:\\"), "/mnt/e");
  assert.equal(toWslMountPath("C:\\\\double\\\\slash"), "/mnt/c/double/slash");

  assert.equal(toWslMountPath("/tmp/workbuddy-qq-files/payload"), "/tmp/workbuddy-qq-files/payload");
  assert.equal(toWslMountPath("/mnt/c/already/mounted"), "/mnt/c/already/mounted");
  assert.equal(toWslMountPath("relative/path.txt"), "relative/path.txt");
  assert.equal(toWslMountPath("snowluma:/tmp/workbuddy-qq-files/payload"), "snowluma:/tmp/workbuddy-qq-files/payload");
});

test("buildDockerExecInvocation builds wsl.exe invocation for exec and cp with Windows Chinese paths", () => {
  const execInvocation = buildDockerExecInvocation({
    dockerPath: "C:\\Windows\\System32\\wsl.exe",
    dockerContext: "wsl:WorkBuddySnowLuma",
    args: ["exec", "-u", "0", "snowluma", "mkdir", "-p", "--", "/tmp/workbuddy-qq-files"]
  });
  assert.equal(execInvocation.command, "C:\\Windows\\System32\\wsl.exe");
  assert.deepEqual(execInvocation.args, [
    "-d", "WorkBuddySnowLuma", "-u", "root", "--",
    "docker", "exec", "-u", "0", "snowluma", "mkdir", "-p", "--", "/tmp/workbuddy-qq-files"
  ]);
  assert.equal(execInvocation.options.windowsHide, true);
  assert.equal(execInvocation.options.env.WSL_UTF8, "1");

  const defaultCmdInvocation = buildDockerExecInvocation({
    dockerPath: "",
    dockerContext: "wsl:WorkBuddySnowLuma",
    args: ["exec", "snowluma", "echo", "C:\\stay-unmapped"]
  });
  assert.equal(defaultCmdInvocation.command, "wsl.exe");
  assert.equal(defaultCmdInvocation.args.at(-1), "C:\\stay-unmapped");

  const cpToContainer = buildDockerExecInvocation({
    dockerPath: "wsl.exe",
    dockerContext: "wsl:WorkBuddySnowLuma",
    args: ["cp", "C:\\Users\\张三\\测试 文件\\报告.pdf", "snowluma:/tmp/workbuddy-qq-files/job/payload"]
  });
  assert.deepEqual(cpToContainer.args, [
    "-d", "WorkBuddySnowLuma", "-u", "root", "--",
    "docker", "cp", "/mnt/c/Users/张三/测试 文件/报告.pdf", "snowluma:/tmp/workbuddy-qq-files/job/payload"
  ]);

  const cpFromContainer = buildDockerExecInvocation({
    dockerPath: "wsl.exe",
    dockerContext: "wsl:WorkBuddySnowLuma",
    args: ["cp", "snowluma:/tmp/out.txt", "D:/导出 目录/结果.txt"]
  });
  assert.deepEqual(cpFromContainer.args, [
    "-d", "WorkBuddySnowLuma", "-u", "root", "--",
    "docker", "cp", "snowluma:/tmp/out.txt", "/mnt/d/导出 目录/结果.txt"
  ]);
});

test("buildDockerExecInvocation preserves standard --context behavior for colima-snowluma and desktop-linux", () => {
  const macInvocation = buildDockerExecInvocation({
    dockerPath: "/opt/homebrew/bin/docker",
    dockerContext: "colima-snowluma",
    args: ["cp", "/tmp/host.png", "snowluma:/tmp/payload.png"]
  });
  assert.deepEqual(macInvocation, {
    command: "/opt/homebrew/bin/docker",
    args: ["--context", "colima-snowluma", "cp", "/tmp/host.png", "snowluma:/tmp/payload.png"],
    options: {}
  });

  const winDesktopInvocation = buildDockerExecInvocation({
    dockerPath: "docker.exe",
    dockerContext: "desktop-linux",
    args: ["exec", "-u", "0", "snowluma", "ls"]
  });
  assert.deepEqual(winDesktopInvocation, {
    command: "docker.exe",
    args: ["--context", "desktop-linux", "exec", "-u", "0", "snowluma", "ls"],
    options: {}
  });
});

test("QqFileManager routes execDocker through WSL mount path mapping and preserves non-WSL contexts", async () => {
  const wslCalls = [];
  const uploaded = [];
  const wslManager = new QqFileManager({
    oneBot: {
      async uploadGroupFile(groupId, containerPath, name) {
        uploaded.push({ groupId, containerPath, name });
        return { ok: true };
      }
    },
    dockerContext: "wsl:WorkBuddySnowLuma",
    execFileImpl: async (command, args, options) => {
      wslCalls.push({ command, args, options });
      return { stdout: "", stderr: "" };
    }
  });

  await wslManager.upload("20001", {
    sourcePath: "C:\\Users\\张三\\共享目录\\测试 文档.pdf",
    name: "测试 文档.pdf"
  });

  assert.equal(uploaded.length, 1);
  const cpCall = wslCalls.find((call) => call.args.includes("cp"));
  assert.ok(cpCall, "expected docker cp invocation");
  assert.equal(cpCall.command, "wsl.exe");
  assert.equal(cpCall.options.windowsHide, true);
  assert.equal(cpCall.options.env.WSL_UTF8, "1");
  assert.equal(cpCall.args[0], "-d");
  assert.equal(cpCall.args[1], "WorkBuddySnowLuma");
  assert.equal(cpCall.args[6], "cp");
  assert.equal(cpCall.args[7], "/mnt/c/Users/张三/共享目录/测试 文档.pdf");
  assert.match(cpCall.args[8], /^snowluma:\/tmp\/workbuddy-qq-files\/.+\/payload$/);

  const desktopCalls = [];
  const desktopManager = new QqFileManager({
    oneBot: {},
    dockerPath: "docker.exe",
    dockerContext: "desktop-linux",
    execFileImpl: async (command, args, options) => {
      desktopCalls.push({ command, args, options });
      return { stdout: "", stderr: "" };
    }
  });
  await desktopManager.execDocker("exec", "-u", "0", "snowluma", "true");
  assert.deepEqual(desktopCalls, [{
    command: "docker.exe",
    args: ["--context", "desktop-linux", "exec", "-u", "0", "snowluma", "true"],
    options: {}
  }]);
});

test("QqFaceAssetResolver preserves buffer/timeout options and resolves wsl.exe / docker.exe bins cleanly", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "qq-face-wsl-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const png = buildMinimalPng();
  const calls = [];
  const wslResolver = new QqFaceAssetResolver({
    cacheDir: join(root, "wsl-cache"),
    dockerContext: "wsl:WorkBuddySnowLuma",
    macosQqBaseDir: null,
    execFileImpl: async (command, args, options) => {
      calls.push({ command, args, options });
      return { stdout: png, stderr: Buffer.alloc(0) };
    }
  });

  const asset = await wslResolver.resolveFaceAsset("489");
  assert.equal(asset.mimeType, "image/png");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "wsl.exe");
  assert.deepEqual(calls[0].args.slice(0, 7), [
    "-d", "WorkBuddySnowLuma", "-u", "root", "--", "docker", "exec"
  ]);
  assert.equal(calls[0].args.at(-1), "489");
  assert.equal(calls[0].options.encoding, "buffer");
  assert.equal(calls[0].options.maxBuffer, 10 * 1024 * 1024);
  assert.equal(calls[0].options.timeout, 6000);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.env.WSL_UTF8, "1");

  const desktopCalls = [];
  const desktopResolver = new QqFaceAssetResolver({
    cacheDir: join(root, "desktop-cache"),
    dockerPath: "docker.exe",
    dockerContext: "desktop-linux",
    macosQqBaseDir: null,
    execFileImpl: async (command, args, options) => {
      desktopCalls.push({ command, args, options });
      return { stdout: png, stderr: Buffer.alloc(0) };
    }
  });
  await desktopResolver.resolveFaceAsset("490");
  assert.equal(desktopCalls.length, 1);
  assert.equal(desktopCalls[0].command, "docker.exe");
  assert.deepEqual(desktopCalls[0].args.slice(0, 3), ["--context", "desktop-linux", "exec"]);
  assert.deepEqual(desktopCalls[0].options, {
    encoding: "buffer",
    maxBuffer: 10 * 1024 * 1024,
    timeout: 6000
  });

  const bareWsl = new QqFaceAssetResolver({
    cacheDir: join(root, "bare-wsl"),
    dockerPath: "wsl.exe",
    dockerContext: "wsl:WorkBuddySnowLuma"
  });
  assert.equal(bareWsl.resolveDockerBin(), "wsl.exe");

  const bareDockerExe = new QqFaceAssetResolver({
    cacheDir: join(root, "bare-docker"),
    dockerPath: "docker.exe",
    dockerContext: "desktop-linux"
  });
  assert.equal(bareDockerExe.resolveDockerBin(), "docker.exe");
});
