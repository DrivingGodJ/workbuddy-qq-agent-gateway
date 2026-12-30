import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { buildDockerExecInvocation, parseWslDockerContext } from "./docker-command.js";

const docker = promisify(execFile);
const mac = {
  name: "snowluma",
  label: "local.workbuddy.qq-agent-gateway.owner",
  owner: "1",
  volumes: ["snowluma-data", "snowluma-qq-config", "snowluma-qq-data"]
};
const windows = {
  name: "workbuddy-qq-snowluma",
  label: "org.workbuddy.qq-gateway",
  owner: "windows",
  volumes: ["workbuddy-qq-snowluma-data", "workbuddy-qq-snowluma-config", "workbuddy-qq-snowluma-home"]
};
const destinations = ["/app/data", "/app/.config", "/app/.local/share"];

export function workbuddyContainerSpec(dockerContext) {
  return parseWslDockerContext(dockerContext) ? windows : mac;
}

export async function inspectWorkBuddyContainer({ dockerPath, dockerContext, container }, run = docker) {
  const spec = workbuddyContainerSpec(dockerContext);
  if (container !== spec.name) throw new Error("拒绝访问其他版本的 QQ 容器");
  const format = `{{if .Config.Labels}}{{index .Config.Labels "${spec.label}"}}{{end}}:{{.State.Running}}|{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}}|{{end}}`;
  const { command, args, options } = buildDockerExecInvocation({
    dockerPath, dockerContext, args: ["container", "inspect", "-f", format, container]
  });
  const { stdout } = await run(command, args, { ...options, timeout: 5000 });
  const [state, ...mounts] = stdout.trim().split("|");
  const expected = spec.volumes.map((name, i) => `volume:${name}:${destinations[i]}`);
  // Upgrade pre-label macOS installs only with the exact historical mount set.
  const legacy = spec === mac && [":true", ":false"].includes(state);
  if ((!legacy && ![spec.owner + ":true", spec.owner + ":false"].includes(state)) ||
      mounts.pop() !== "" || mounts.length !== expected.length || !expected.every(m => mounts.includes(m))) {
    throw new Error("QQ 容器归属或数据卷挂载与WB 版不符，已拒绝操作");
  }
  return state.endsWith(":true");
}

// Share one probe within a burst of OneBot and attachment requests. Never cache failure.
export function createContainerGuard(connection, run) {
  let pending, validUntil = 0;
  return async function verifyContainer() {
    if (Date.now() < validUntil) return;
    pending ??= inspectWorkBuddyContainer(connection, run).then(running => {
      if (!running) throw new Error("WB 版 QQ 容器未运行");
      validUntil = Date.now() + 2000;
    }).finally(() => { pending = undefined; });
    await pending;
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , dockerPath, dockerContext, container] = process.argv;
  try {
    console.log(await inspectWorkBuddyContainer({ dockerPath, dockerContext, container }) ? "running" : "stopped");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
