import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WorkBuddyClient } from "../src/workbuddy/client.js";

test("WorkBuddyClient handles models/updated notification and listModelsCatalog({ force })", async () => {
  const updatedPayloads = [];
  const client = new WorkBuddyClient({
    cwd: process.cwd(),
    onModelsUpdated: (params) => updatedPayloads.push(params)
  });

  client.handleStdout(JSON.stringify({
    jsonrpc: "2.0",
    method: "models/updated",
    params: { count: 17, source: "live", updatedAt: "2026-12-02T12:40:00Z" }
  }) + "\n");

  assert.equal(updatedPayloads.length, 1);
  assert.equal(updatedPayloads[0].count, 17);
  assert.equal(updatedPayloads[0].source, "live");

  const requests = [];
  client.ensureProcess = async () => {};
  client.request = async (method, params) => {
    requests.push({ method, params });
    return {
      data: [{ model: "hy4std" }, { model: "glm-5.4" }],
      source: "live",
      updatedAt: "2026-12-02T12:41:00Z"
    };
  };

  const catalog = await client.listModelsCatalog({ force: true });
  assert.deepEqual(requests, [{ method: "model/list", params: { force: true } }]);
  assert.equal(catalog.source, "live");
  assert.equal(catalog.updatedAt, "2026-12-02T12:41:00Z");
  assert.deepEqual(catalog.data.map((item) => item.model), ["hy4std", "glm-5.4"]);

  const plain = await client.listModels();
  assert.deepEqual(requests[1], { method: "model/list", params: { force: false } });
  assert.deepEqual(plain.map((item) => item.model), ["hy4std", "glm-5.4"]);
});

test("server.js wires periodic model refresh, boot retry, refresh route, and state metadata", async () => {
  const source = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  assert.match(source, /onModelsUpdated:\s*\(\)\s*=>/);
  assert.match(source, /url\.pathname === "\/api\/ai\/models\/refresh"/);
  assert.match(source, /const bootModelCatalogTimer = setInterval/);
  assert.match(source, /const modelCatalogTimer = setInterval/);
  assert.match(source, /clearInterval\(bootModelCatalogTimer\)/);
  assert.match(source, /clearInterval\(modelCatalogTimer\)/);
  assert.match(source, /modelCatalogSource/);
  assert.match(source, /modelCatalogUpdatedAt/);
  assert.match(source, /modelCatalogAutoRefreshMinutes/);
});
