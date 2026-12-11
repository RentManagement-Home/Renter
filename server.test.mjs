import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "./server.js";

async function withServer(fn) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("serves index.html at root", async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/html/i);
    const html = await res.text();
    assert.match(html, /KirayaHub — Renter Portal/);
  });
});

test("serves CSS and JS assets with expected MIME types", async () => {
  await withServer(async (baseUrl) => {
    const cssRes = await fetch(`${baseUrl}/css/base.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get("content-type") || "", /text\/css/i);

    const jsRes = await fetch(`${baseUrl}/js/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get("content-type") || "", /javascript/i);
  });
});

test("blocks access to server, config metadata, and dotfiles", async () => {
  await withServer(async (baseUrl) => {
    for (const blocked of [
      "/server.js",
      "/server.test.mjs",
      "/package.json",
      "/metadata.json",
      "/.env",
    ]) {
      const res = await fetch(`${baseUrl}${blocked}`);
      assert.equal(res.status, 404, `expected 404 for ${blocked}`);
    }
  });
});

test("falls back to index.html for unknown routes and returns 404 for missing asset files", async () => {
  await withServer(async (baseUrl) => {
    const routeRes = await fetch(`${baseUrl}/dashboard`);
    assert.equal(routeRes.status, 200);
    assert.match(routeRes.headers.get("content-type") || "", /text\/html/i);

    const missingAsset = await fetch(`${baseUrl}/js/does-not-exist.js`);
    assert.equal(missingAsset.status, 404);
  });
});
