import test from "node:test";
import assert from "node:assert/strict";
import { readPublicImage } from "../src/qq/link-reader.js";

test("Qzone image redirects check every DNS address before dispatch", async () => {
  const requests = [];
  const lookupImpl = async host => host === "cdn.example"
    ? [{ address: "93.184.216.34", family: 4 }]
    : [{ address: "93.184.216.34", family: 4 }, { address: "::1", family: 6 }];
  const requestImpl = async ({ url, addresses }, options) => {
    assert.equal(options.image, true);
    assert.equal(options.maxBytes, 8 * 1024 * 1024);
    assert.equal(addresses[0].address, "93.184.216.34");
    requests.push(url.href);
    return { status: 302, headers: { location: "https://other.example/next.png" } };
  };
  await assert.rejects(readPublicImage("https://cdn.example/a.png", { lookupImpl, requestImpl }), /非公开/);
  await assert.rejects(readPublicImage("http://localhost/p.png", { lookupImpl, requestImpl }), /内网/);
  assert.deepEqual(requests, ["https://cdn.example/a.png"]);
});

test("Qzone image requests preserve the validated URL and bytes", async () => {
  const bytes = Buffer.from("89504e470d0a1a0a", "hex");
  const requestImpl = async ({ url }) => url.pathname === "/a"
    ? { status: 301, headers: { location: "/b" } }
    : { status: 200, headers: { "content-type": "image/png" }, bytes };
  const result = await readPublicImage("https://93.184.216.34/a", { requestImpl });
  assert.equal(result.url, "https://93.184.216.34/b");
  assert.equal(result.bytes, bytes);
});
