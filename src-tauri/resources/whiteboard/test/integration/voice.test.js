"use strict";

require("../support/private-temp");

// Watchman Whiteboard: POST /api/voice on the real board server. Watchman's own origin with the board's token gets in
// (with its CORS answer, and the preflight answered); any other site, or no token, is refused; a page hears the voice.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { boardWithPage, until } = require("../support/mcp-harness");

// Above the live board's 47830 and clear of the other test files' ports.
const PORT = 48000 + Math.floor(Math.random() * 300) * 2;

// @purity non-pure
function request(method, urlPath, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? "" : JSON.stringify(body);
    const req = http.request({ host: "127.0.0.1", port: PORT, method, path: urlPath, headers: { ...headers, "content-length": Buffer.byteLength(data) } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(data);
  });
}

test("Watchman posts the voice to the board, and only Watchman with the board's token can", async () => {
  const { page, token, close } = await boardWithPage("voice", PORT);
  try {
    const json = { "content-type": "application/json" };
    const preflight = await request("OPTIONS", "/api/voice", { origin: "tauri://localhost", "access-control-request-method": "POST" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers["access-control-allow-origin"], "tauri://localhost");
    assert.match(preflight.headers["access-control-allow-headers"], /x-board-token/);

    const posted = await request("POST", "/api/voice", { ...json, origin: "tauri://localhost", "x-board-token": token }, { speaking: true, text: "Two and three.", name: "Rin" });
    assert.equal(posted.status, 200, posted.text);
    assert.equal(posted.headers["access-control-allow-origin"], "tauri://localhost");
    const heard = await until(() => page.received.find((m) => m.type === "voice"), 5000, "voice event");
    assert.deepEqual(heard.data, { speaking: true, text: "Two and three.", name: "Rin", picture: null });

    const otherSite = await request("POST", "/api/voice", { ...json, origin: "https://evil.example", "x-board-token": token }, { speaking: true, text: "x" });
    assert.equal(otherSite.status, 403);
    assert.equal(otherSite.headers["access-control-allow-origin"], undefined);
    const noPreflight = await request("OPTIONS", "/api/voice", { origin: "https://evil.example" });
    assert.equal(noPreflight.headers["access-control-allow-origin"], undefined);
    const noToken = await request("POST", "/api/voice", { ...json, origin: "tauri://localhost" }, { speaking: true, text: "x" });
    assert.equal(noToken.status, 403);
    const bad = await request("POST", "/api/voice", { ...json, origin: "tauri://localhost", "x-board-token": token }, { speaking: "loud" });
    assert.equal(bad.status, 400);
    assert.equal(page.received.filter((m) => m.type === "voice").length, 1, "nothing refused reached the page");
  } finally {
    assert.equal(await close(), 0);
  }
});
