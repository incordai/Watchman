"use strict";

// Watchman Whiteboard: open_board shows the board in a Watchman tab (the owner, 2026-11-17: "in the UI it
// should open in tabs like the browser opens"), through the agent turn's own Watchman app endpoint, the
// same one `watchman app browser.open` uses (Watchman src-tauri/src/control_cli.rs `send`).

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const { watchmanEndpoint, openInWatchman } = require("../../skills/talk-on-board/scripts/lib/watchman-tab");

test("the endpoint comes from the agent turn's env, on this computer only", () => {
  assert.deepEqual(watchmanEndpoint({ WATCHMAN_APP_ENDPOINT: "127.0.0.1:5123", WATCHMAN_APP_TOKEN: "tok" }), { host: "127.0.0.1", port: 5123, token: "tok" });
  assert.deepEqual(watchmanEndpoint({ WATCHMAN_APP_ENDPOINT: "[::1]:5123", WATCHMAN_APP_TOKEN: "tok" }), { host: "::1", port: 5123, token: "tok" });
  assert.equal(watchmanEndpoint({}), null, "outside Watchman: no endpoint");
  assert.equal(watchmanEndpoint({ WATCHMAN_APP_ENDPOINT: "127.0.0.1:5123" }), null, "no token");
  assert.equal(watchmanEndpoint({ WATCHMAN_APP_ENDPOINT: "10.0.0.2:5123", WATCHMAN_APP_TOKEN: "tok" }), null, "never another machine");
  assert.equal(watchmanEndpoint({ WATCHMAN_APP_ENDPOINT: "localhost:5123", WATCHMAN_APP_TOKEN: "tok" }), null, "an address, not a name");
  assert.equal(watchmanEndpoint({ WATCHMAN_APP_ENDPOINT: "127.0.0.1:99999", WATCHMAN_APP_TOKEN: "tok" }), null, "a real port");
});

// A stand-in for Watchman's app endpoint: reads one JSON line, answers with `reply`.
function fakeWatchman(reply) {
  return new Promise((resolve) => {
    const seen = [];
    const server = net.createServer((socket) => {
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk;
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        seen.push(JSON.parse(buffer.slice(0, end)));
        if (reply !== null) socket.end(`${JSON.stringify(reply)}\n`);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port }));
  });
}

test("open_board asks Watchman to open the board in a tab, with the turn's token", async () => {
  const { server, seen, port } = await fakeWatchman({ ok: true, result: { id: "t1" } });
  try {
    const env = { WATCHMAN_APP_ENDPOINT: `127.0.0.1:${port}`, WATCHMAN_APP_TOKEN: "secret" };
    const result = await openInWatchman("http://127.0.0.1:47830/#t=TOK", env);
    assert.deepEqual(result, { ok: true });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].token, "secret");
    assert.equal(seen[0].namespace, "app");
    assert.equal(seen[0].action, "browser.open");
    assert.deepEqual(seen[0].input, { url: "http://127.0.0.1:47830/#t=TOK" });
    assert.match(seen[0].requestId, /^whiteboard-/);
  } finally {
    server.close();
  }
});

test("a refusal, a silent Watchman and no Watchman each come back as a reason, never a throw", async () => {
  const refused = await fakeWatchman({ ok: false, error: "browser is closed" });
  try {
    const env = { WATCHMAN_APP_ENDPOINT: `127.0.0.1:${refused.port}`, WATCHMAN_APP_TOKEN: "t" };
    assert.deepEqual(await openInWatchman("http://127.0.0.1:47830/", env), { ok: false, error: "browser is closed" });
  } finally {
    refused.server.close();
  }
  const silent = await fakeWatchman(null);
  try {
    const env = { WATCHMAN_APP_ENDPOINT: `127.0.0.1:${silent.port}`, WATCHMAN_APP_TOKEN: "t" };
    const result = await openInWatchman("http://127.0.0.1:47830/", env, { timeoutMs: 200 });
    assert.equal(result.ok, false);
    assert.match(result.error, /no reply/);
  } finally {
    silent.server.close();
  }
  assert.deepEqual(await openInWatchman("http://127.0.0.1:47830/", {}), { ok: false, error: "not in a Watchman agent turn" });
});
