// Shared by the macOS and Windows uninstallers. Limit granular operations to
// the verified container, its three volumes, and its exact, unused image.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { buildDockerExecInvocation } from "./docker-command.js";
import { workbuddyContainerSpec, inspectWorkBuddyContainer } from "./workbuddy-container.js";

const execute = promisify(execFile);
const lines = value => value.trim().split(/\r?\n/u).filter(Boolean);
const unique = items => [...new Set(items)];

export async function inspectResources(connection, run = execute) {
  const spec = workbuddyContainerSpec(connection.dockerContext);
  async function docker(...args) {
    const { command, args: argv, options } = buildDockerExecInvocation({ ...connection, args });
    return (await run(command, argv, { ...options, timeout: 15000, maxBuffer: 8 << 20 })).stdout;
  }
  const names = lines(await docker("container", "ls", "-a", "--format", "{{.Names}}"));
  const volumes = lines(await docker("volume", "ls", "--format", "{{.Name}}"));
  const ourVolumes = volumes.filter(v => spec.volumes.includes(v));
  const images = lines(await docker("image", "ls", "--no-trunc", "--format", "{{.ID}}\t{{.Repository}}:{{.Tag}}"));
  const hasContainer = names.includes(spec.name);
  const others = names.filter(n => n !== spec.name);
  let conflict = "", containerId = "", imageId = "", image = "";
  if (hasContainer) {
    const meta = (await docker("container", "inspect", "-f", "{{.Id}}\t{{.Image}}\t{{.Config.Image}}", spec.name)).trim().split("\t");
    [containerId, imageId, image] = meta;
    if (!/^[a-f0-9]{64}$/u.test(containerId)) throw new Error("容器 ID 无效");
    try {
      await inspectWorkBuddyContainer({ ...connection, container: spec.name }, run);
      if ((await docker("container", "inspect", "-f", "{{.Id}}", spec.name)).trim() !== containerId)
        throw new Error("容器在扫描时发生变化");
    } catch { conflict = "同名容器归属或挂载不符，已保护现有数据。"; }
  }
  for (const volume of ourVolumes) {
    const owner = (await docker("volume", "inspect", "-f", `{{if .Labels}}{{index .Labels "${spec.label}"}}{{end}}`, volume)).trim();
    const legacy = !owner && hasContainer && !conflict && !connection.dockerContext.startsWith("wsl:");
    if (!legacy && owner !== spec.owner) conflict = "同名卷缺少本版归属标记，已保护现有数据。";
  }
  const used = others.length ? lines(await docker("container", "inspect", "-f",
    "{{.Image}}\t{{range .Mounts}}{{.Name}}|{{end}}", ...others)) : [];
  const usedImages = new Set(used.map(line => line.split("\t")[0]));
  const sharedVolumes = used.some(line => line.split("\t")[1]?.split("|").some(vol => spec.volumes.includes(vol)));
  // A lone tag without an owned container is not evidence of ownership.
  const imageShared = Boolean(imageId && usedImages.has(imageId));
  const imageEligible = Boolean(image && !imageShared && !conflict &&
    /^[\w\d][\w./:@-]+$/u.test(image) && /^sha256:[a-f0-9]{64}$/u.test(imageId) &&
    images.some(line => line === imageId + "\t" + image || line === imageId + "\t" + image + ":latest"));
  const report = {
    hasContainer, volumeCount: ourVolumes.length, image: image || "", imageEligible, imageShared,
    others, otherVolumes: volumes.length - ourVolumes.length,
    otherImages: unique(images.map(line => line.split("\t")[0])).filter(id => id !== imageId).length,
    conflict, sharedVolumes
  };
  return { report, containerId, imageId, ourVolumes, docker };
}

export async function applyCleanup(connection, selection, run = execute) {
  // Always inspect again. A previous scan is for recommendations only.
  const { report, containerId, imageId, ourVolumes, docker } = await inspectResources(connection, run);
  if (report.conflict) throw new Error(report.conflict);
  if (selection.volumes && report.sharedVolumes) throw new Error("QQ 卷仍被其他容器使用，未执行清理。");
  if (selection.image && report.image && !report.imageEligible)
    throw new Error("镜像仍被其他容器引用或标签已变化，取消勾选镜像后再试。");
  if (selection.image && report.imageEligible) {
    const current = (await docker("image", "inspect", "-f", "{{.Id}}", report.image)).trim();
    if (current !== imageId) throw new Error("镜像已更换，未执行清理。");
  }
  if (containerId && (selection.container || selection.volumes || selection.image))
    await docker("container", "rm", "-f", containerId);
  if (selection.volumes && ourVolumes.length) await docker("volume", "rm", ...ourVolumes);
  if (selection.image && report.imageEligible) await docker("image", "rm", "--no-prune", report.image);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, ...flags] = process.argv.slice(2);
  const win = process.platform === "win32";
  const connection = {
    dockerPath: win ? (process.env.SystemRoot || "C:\\Windows") + "\\System32\\wsl.exe" : "docker",
    dockerContext: win ? "wsl:WorkBuddySnowLuma" : "colima-snowluma"
  };
  try {
    if (mode === "--inspect") console.log(JSON.stringify((await inspectResources(connection)).report));
    else if (mode === "--apply" && flags.length &&
      flags.every(flag => ["--remove-container", "--remove-volumes", "--remove-images"].includes(flag))) {
      await applyCleanup(connection, { container: flags.includes("--remove-container"),
        volumes: flags.includes("--remove-volumes"), image: flags.includes("--remove-images") });
    } else throw new Error("未指定有效的清理选项");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
