import test from "node:test";
import assert from "node:assert/strict";
import { inspectResources, applyCleanup } from "../src/qq/docker-cleanup.js";
import { workbuddyContainerSpec } from "../src/qq/workbuddy-container.js";

const image = "snowluma-local:v1.14.15";
const imageId = "sha256:" + "1".repeat(64), containerId = "2".repeat(64), another = "sha256:" + "3".repeat(64);
const mac = { dockerContext: "colima-snowluma", dockerPath: "docker" };
const win = { dockerContext: "wsl:WorkBuddySnowLuma", dockerPath: "wsl.exe" };

function fakeDocker(connection, opt = {}) {
  const spec = workbuddyContainerSpec(connection.dockerContext);
  const changes = [];
  const run = async (cmd, argv) => {
    assert.equal(cmd, connection.dockerPath);
    const expected = connection === win ? ["-d", "WorkBuddySnowLuma", "-u", "root", "--", "docker"]
      : ["--context", "colima-snowluma"];
    assert.deepEqual(argv.slice(0, expected.length), expected);
    const args = argv.slice(expected.length);
    const [kind, action, , fmt, name] = args;
    if (action === "rm") {
      changes.push(args);
      return { stdout: "" };
    }
    let stdout;
    if (kind === "container" && action === "ls") {
      assert.ok(args.includes("-a"), "include stopped containers");
      stdout = [opt.absent ? "" : spec.name, opt.other && "snowluma-doubao"].filter(Boolean).join("\n");
    } else if (kind === "volume" && action === "ls") {
      stdout = [...spec.volumes, "snowluma-doubao-data", "snowluma-doubao-qq-config", "snowluma-doubao-qq-data"].join("\n");
    } else if (kind === "image" && action === "ls") {
      stdout = imageId + "\t" + image + (opt.secondImage ? "\n" + another + "\tsnowluma:v2" : "");
    } else if (kind === "container" && action === "inspect" && name === spec.name) {
      if (fmt.includes("Config.Image")) stdout = [containerId, imageId, image].join("\t");
      else if (fmt.includes("State.Running")) {
        const paths = ["/app/data", "/app/.config", "/app/.local/share"];
        stdout = (opt.legacy ? "" : spec.owner) + ":false|" + spec.volumes.map((v, i) =>
          `volume:${opt.wrongMount ? "snowluma-doubao-data" : v}:${paths[i]}|`).join("");
      } else stdout = opt.replaced ? "a".repeat(64) : containerId;
    } else if (kind === "container" && action === "inspect" && name === "snowluma-doubao") {
      stdout = (opt.sameImage ? imageId : another) + "\t" + (opt.shareVolume ? spec.volumes[0] : "snowluma-doubao-data") + "|";
    } else if (kind === "volume" && action === "inspect") {
      assert.ok(spec.volumes.includes(name));
      stdout = opt.unlabelled ? "" : spec.owner;
    } else if (kind === "image" && action === "inspect") {
      assert.equal(name, image);
      stdout = opt.retagged ? another : imageId;
    } else throw new Error("Unexpected command " + args.join(" "));
    return { stdout: stdout + "\n" };
  };
  return { run, changes };
}

for (const connection of [mac, win]) {
  test(connection.dockerContext + " keeps all, removes container, or removes selected volumes/image only", async () => {
    const own = workbuddyContainerSpec(connection.dockerContext);
    for (const selection of [{}, { container: true }, { volumes: true }, { image: true }, { image: true, volumes: true }]) {
      const { run, changes } = fakeDocker(connection);
      const { report } = await inspectResources(connection, run);
      assert.deepEqual(changes, []);
      assert.equal(report.otherVolumes, 3);
      assert.equal(report.volumeCount, 3);
      await applyCleanup(connection, selection, run);
      const expected = Object.keys(selection).length ? [["container", "rm", "-f", containerId]] : [];
      if (selection.volumes) expected.push(["volume", "rm", ...own.volumes]);
      if (selection.image) expected.push(["image", "rm", "--no-prune", image]);
      assert.deepEqual(changes, expected);
    }
  });

  test(connection.dockerContext + " checks ownership and all references before the first removal", async () => {
    for (const opt of [{ wrongMount: true }, { unlabelled: true, absent: true }, { replaced: true }, { retagged: true },
      { other: true, sameImage: true }, { other: true, shareVolume: true }]) {
      const { run, changes } = fakeDocker(connection, opt);
      await assert.rejects(applyCleanup(connection, { volumes: true, image: true }, run), /保[护留]|使用|引用|更换/u);
      assert.deepEqual(changes, []);
    }
  });
}

test("shared 豆包 image is protected while WorkBuddy volumes are independently removable", async () => {
  const { run, changes } = fakeDocker(mac, { other: true, sameImage: true });
  const report = await applyCleanup(mac, { volumes: true }, run);
  assert.deepEqual(report.others, ["snowluma-doubao"]);
  assert.equal(report.imageEligible, false);
  assert.equal(report.imageShared, true);
  assert.deepEqual(changes, [["container", "rm", "-f", containerId], ["volume", "rm", ...workbuddyContainerSpec(mac.dockerContext).volumes]]);
});

test("with no container, never guess between SnowLuma tags or remove 豆包's in-use image", async () => {
  for (const opt of [{ secondImage: true }, { sameImage: true, other: true }]) {
    const { run, changes } = fakeDocker(mac, { ...opt, absent: true });
    const { report } = await inspectResources(mac, run);
    assert.equal(report.imageEligible, false);
    if (report.imageShared) await assert.rejects(applyCleanup(mac, { image: true }, run), /引用/u);
    else await applyCleanup(mac, { image: true }, run);
    assert.deepEqual(changes, []);
  }
});

test("legacy WB requires original mounts and cannot adopt an orphaned volume", async () => {
  const legacy = fakeDocker(mac, { legacy: true, unlabelled: true, other: true });
  await applyCleanup(mac, { volumes: true }, legacy.run);
  assert.equal(legacy.changes.length, 2);
  for (const connection of [mac, win]) {
    const blocked = fakeDocker(connection, { legacy: true, unlabelled: true, wrongMount: connection === mac });
    await assert.rejects(applyCleanup(connection, { volumes: true }, blocked.run));
    assert.deepEqual(blocked.changes, []);
  }
});
