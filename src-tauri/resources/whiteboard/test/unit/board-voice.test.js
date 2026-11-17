"use strict";

// Watchman Whiteboard: the voice character on the board (the owner, 2026-11-17: "the character with voice in
// hands-free is also visible on the whiteboard"). Watchman posts what its voice says to /api/voice (lib/board-voice.js
// checks it); the hub passes it to every page; the page draws the character with the words (page/voice.mjs).

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const { AppError } = require("../../skills/debug-board-server/scripts/lib/app-error");
const { checkVoice, voiceOrigin, corsHeaders, VOICE_LIMITS } = require("../../skills/debug-board-server/scripts/lib/board-voice");
const { createBoardHub } = require("../../skills/debug-board-server/scripts/lib/board-hub");

const PAGE = path.join(__dirname, "..", "..", "skills", "debug-board-server", "page");
const PICTURE = "data:image/webp;base64,UklGRg==";

test("only Watchman's own origins may post the voice", () => {
  for (const origin of ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://localhost:1420"]) {
    assert.equal(voiceOrigin(origin), origin);
  }
  for (const origin of [undefined, "", "https://evil.example", "http://localhost:1421", "http://127.0.0.1:47830", "null"]) {
    assert.equal(voiceOrigin(origin), null, String(origin));
  }
  assert.deepEqual(corsHeaders("tauri://localhost"), {
    "access-control-allow-origin": "tauri://localhost",
    "access-control-allow-methods": "POST",
    "access-control-allow-headers": "content-type, x-board-token",
    "access-control-max-age": "600",
    vary: "Origin",
  });
});

test("checkVoice keeps what the page draws and refuses the rest", () => {
  assert.deepEqual(checkVoice({ speaking: true, text: " Two and three. ", name: "Rin", picture: PICTURE }), { speaking: true, text: "Two and three.", name: "Rin", picture: PICTURE });
  assert.deepEqual(checkVoice({ speaking: false }), { speaking: false, text: "", name: "" });
  assert.equal(checkVoice({ speaking: true, text: "x".repeat(VOICE_LIMITS.text + 50) }).text.length, VOICE_LIMITS.text);
  const refused = (body) => assert.throws(() => checkVoice(body), (error) => error instanceof AppError && error.code === "InvalidVoice");
  refused({});
  refused({ speaking: "yes" });
  refused({ speaking: true, name: "<script>" });
  refused({ speaking: true, picture: "https://example.com/a.png" });
  refused({ speaking: true, picture: "data:image/svg+xml;base64,PHN2Zz4=" });
  refused({ speaking: true, picture: `data:image/png;base64,${"A".repeat(VOICE_LIMITS.pictureChars)}` });
});

test("the hub tells every page, keeps the picture for the next sentences, and gives a new page the last voice", () => {
  const sent = [];
  const hub = createBoardHub({
    elements: new Map(), events: { emit() {} }, clock: { setTimeout, clearTimeout, now: Date.now }, jobTimeoutMs: 1000, gapPx: 10, onBoardChanged() {},
  });
  hub.addPage("pageAAAAAAAA", (type, data) => sent.push({ type, data }), true);
  assert.deepEqual(sent.find((m) => m.type === "hello").data.voice, { speaking: false, text: "", name: "", picture: null });
  hub.setVoice({ speaking: true, text: "One.", name: "Rin", picture: PICTURE });
  hub.setVoice({ speaking: true, text: "Two.", name: "Rin" });
  assert.deepEqual(sent.filter((m) => m.type === "voice").map((m) => m.data), [
    { speaking: true, text: "One.", name: "Rin", picture: PICTURE },
    { speaking: true, text: "Two.", name: "Rin", picture: PICTURE },
  ]);
  const late = [];
  hub.addPage("pageBBBBBBBB", (type, data) => late.push({ type, data }), true);
  assert.deepEqual(late.find((m) => m.type === "hello").data.voice, { speaking: true, text: "Two.", name: "Rin", picture: PICTURE });
  hub.close();
});

test("the page shows the character while it speaks, its words as a subtitle, and a plain mark with no picture", async () => {
  const { voiceView } = await import(pathToFileURL(path.join(PAGE, "voice.mjs")).href);
  assert.deepEqual(voiceView({ speaking: true, text: "The roots are two and three.", name: "Rin", picture: PICTURE }), {
    shown: true, picture: PICTURE, name: "Rin", subtitle: "The roots are two and three.", label: "Rin is speaking",
  });
  assert.deepEqual(voiceView({ speaking: true, text: "Hello.", name: "", picture: null }), {
    shown: true, picture: null, name: "", subtitle: "Hello.", label: "Speaking",
  });
  assert.equal(voiceView({ speaking: false, text: "", name: "Rin", picture: PICTURE }).shown, false);
  assert.equal(voiceView(null).shown, false);
});
