"use strict";

// WatchmanTab (Adapter, Watchman Whiteboard). Opens the Board in a tab of Watchman's own browser instead of the
// browser of the OS (the owner, 2026-11-17: "in the UI it should open in tabs like the browser opens").
// An agent turn that Watchman started carries WATCHMAN_APP_ENDPOINT (an address on this computer) and
// WATCHMAN_APP_TOKEN; Watchman answers one JSON line {token, action, input, requestId, namespace: "app"} on it
// with one JSON line {ok, result | error}, as `watchman app browser.open` sends it (Watchman
// src-tauri/src/control_cli.rs `send`). Called by mcp.js openBoard; tests: test/unit/watchman-tab.test.js.

const net = require("net");
const crypto = require("crypto");

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_REPLY_BYTES = 65536;

// The endpoint of this agent turn's Watchman, or null outside Watchman. Only a loopback address is
// accepted, as Watchman's own CLI does, so a changed env never sends the token to another machine.
// @purity pure
function watchmanEndpoint(env) {
  const raw = String(env.WATCHMAN_APP_ENDPOINT || "");
  const token = String(env.WATCHMAN_APP_TOKEN || "");
  if (!raw || !token) return null;
  const match = /^(?:\[([0-9a-fA-F:]+)\]|(\d{1,3}(?:\.\d{1,3}){3})):(\d{1,5})$/.exec(raw);
  if (!match) return null;
  const host = match[1] || match[2];
  const port = Number(match[3]);
  const loopback = host === "::1" || /^127\./.test(host);
  if (!loopback || port < 1 || port > 65535) return null;
  return { host, port, token };
}

// Asks Watchman to open `url` in one of its browser tabs. Resolves {ok: true} or {ok: false, error};
// never rejects, so open_board can say what happened.
// @purity non-pure
function openInWatchman(url, env, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const endpoint = watchmanEndpoint(env);
  if (!endpoint) return Promise.resolve({ ok: false, error: "not in a Watchman agent turn" });
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    const socket = net.connect({ host: endpoint.host, port: endpoint.port });
    socket.setTimeout(timeoutMs, () => finish({ ok: false, error: "no reply from Watchman in time" }));
    socket.on("error", (error) => finish({ ok: false, error: `cannot reach Watchman: ${error.code || error.message}` }));
    socket.on("connect", () => {
      const request = {
        token: endpoint.token,
        action: "browser.open",
        input: { url },
        requestId: `whiteboard-${crypto.randomUUID()}`,
        namespace: "app",
      };
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (buffer.length > MAX_REPLY_BYTES) return finish({ ok: false, error: "Watchman's reply is too large" });
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      try {
        const reply = JSON.parse(buffer.slice(0, end));
        finish(reply && reply.ok === true ? { ok: true } : { ok: false, error: String((reply && reply.error) || "Watchman refused") });
      } catch (error) {
        finish({ ok: false, error: "Watchman's reply is not JSON" });
      }
    });
    socket.on("end", () => finish({ ok: false, error: "no reply from Watchman" }));
  });
}

module.exports = { watchmanEndpoint, openInWatchman };
