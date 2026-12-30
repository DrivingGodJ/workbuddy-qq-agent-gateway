import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const source = path => readFileSync(new URL("../modules/" + path, import.meta.url), "utf8");

test("Windows setup reuses its own WSL, rejects nonempty disks, and never unregisters during install", () => {
  const wsl = source("windows-app/WslEngineSetup.cs");
  const install = wsl.slice(wsl.indexOf("Task<string> InstallEngineAsync"), wsl.indexOf("Task<bool> EnsureRunningAsync"));
  assert.match(install, /HasDistroAsync[\s\S]+HasOwnedEngineDirectory\(\)[\s\S]+EnsureRunningCoreAsync[\s\S]+return .*WorkBuddySnowLuma/u);
  assert.ok(install.indexOf("Directory.EnumerateFileSystemEntries") > 0);
  assert.ok(install.indexOf("Directory.EnumerateFileSystemEntries") < install.indexOf('"--import"'));
  assert.doesNotMatch(install, /--unregister|--uninstall|UninstallAsync|CleanEngineDirectory|Directory\.Delete/u);
  const unregister = wsl.indexOf('"--unregister"');
  assert.ok(unregister > wsl.indexOf("Task UninstallAsync(") && unregister < wsl.indexOf("Task UninstallSystemWslAsync("));
  assert.equal(wsl.lastIndexOf('"--unregister"'), unregister);
  assert.doesNotMatch(wsl, /kernel\.core_pattern|\/proc\/sys\/kernel\/core_pattern|--shutdown/u);
  assert.match(source("windows-app/GatewayRuntime.SnowLumaSetup.cs"), /"core=0:0"/u);
  const installer = source("windows-app/Installer.iss");
  assert.match(installer, /SelectedComponents := 0;\s+if UninstallSilent/u);
  assert.match(installer, /ExitCode > 543/u);
  assert.doesNotMatch(installer, /--unregister|--uninstall|wsl\.exe/u);
});

test("macOS dry runs keep app data, settings, login volumes and shared VM independent", {
  skip: process.platform !== "darwin"
}, () => {
  const script = fileURLToPath(new URL("../modules/macos-app/Scripts/uninstall.command", import.meta.url));
  const preview = (...flags) => execFileSync("/bin/zsh", [script, "--dry-run", ...flags], { encoding: "utf8" });
  assert.match(preview("--remove-app"), /应用 1 +偏好设置 0 +工作区及应用数据 0 +钥匙串 0\s+QQ 容器 0/u);
  assert.match(preview("--remove-volumes"), /QQ 容器 1 +QQ 数据卷 1 +镜像 0 +整个 snowluma 虚拟机 0/u);
  assert.match(preview("--remove-images"), /QQ 容器 1 +QQ 数据卷 0 +镜像 1 +整个 snowluma 虚拟机 0/u);
  assert.match(preview("--remove-colima"), /QQ 容器 1 +QQ 数据卷 1 +镜像 1 +整个 snowluma 虚拟机 1[\s\S]+豆包/u);
});
