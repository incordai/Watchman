"use strict";

// BoardVoice (Entity), Watchman Whiteboard. The voice character on the board (the owner, 2026-11-17: "the character
// with voice in hands-free is also visible on the whiteboard"). The board is a page in Watchman's child webview, which
// Watchman's own drawing cannot cover, so the page draws the character itself: while Watchman's hands-free voice
// speaks for a chat in Whiteboard mode, Watchman posts { speaking, text, name, picture } to POST /api/voice
// (board-api.js), from its own window only (voiceOrigin) and with the board's Token; the hub passes it to every page
// (board-hub.js setVoice), which draws it (page/voice.mjs). Watchman's side: src/features/whiteboard/model/boardVoice.ts.

const { AppError } = require("./app-error");

// Watchman's own window: the built app (macOS and Linux tauri://, Windows http(s)://tauri.localhost) and its dev server.
const VOICE_ORIGINS = Object.freeze(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://localhost:1420"]);
const VOICE_LIMITS = Object.freeze({ text: 400, name: 40, pictureChars: 700000 });
const NAME_PATTERN = /^[\p{L}\p{N} ._'-]*$/u;
const PICTURE_PATTERN = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

// `origin` when it is Watchman's own window, else null.
// @purity pure
function voiceOrigin(origin) {
  return typeof origin === "string" && VOICE_ORIGINS.includes(origin) ? origin : null;
}

// The CORS answer for Watchman's own origin.
// @purity pure
function corsHeaders(origin) {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST",
    "access-control-allow-headers": "content-type, x-board-token",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

// The voice as the page draws it: { speaking, text, name, picture? }. Throws InvalidVoice (400).
// @purity pure
function checkVoice(body) {
  const invalid = (message) => new AppError("InvalidVoice", 400, message);
  if (!body || typeof body !== "object" || typeof body.speaking !== "boolean") throw invalid("speaking must be true or false");
  const text = typeof body.text === "string" ? body.text.trim().slice(0, VOICE_LIMITS.text) : "";
  const name = body.name === undefined ? "" : body.name;
  if (typeof name !== "string" || name.length > VOICE_LIMITS.name || !NAME_PATTERN.test(name)) throw invalid("name must be a short plain name");
  const voice = { speaking: body.speaking, text, name };
  if (body.picture !== undefined) {
    const picture = body.picture;
    if (typeof picture !== "string" || picture.length > VOICE_LIMITS.pictureChars || !PICTURE_PATTERN.test(picture)) {
      throw invalid("picture must be a small PNG, JPEG, WebP or GIF data: URL");
    }
    voice.picture = picture;
  }
  return voice;
}

module.exports = { checkVoice, voiceOrigin, corsHeaders, VOICE_ORIGINS, VOICE_LIMITS };
