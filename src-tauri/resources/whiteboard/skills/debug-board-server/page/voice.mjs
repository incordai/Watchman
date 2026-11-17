// Watchman Whiteboard: how the page shows Watchman's voice character (the owner, 2026-11-17: "the character with voice
// in hands-free is also visible on the whiteboard"). While Watchman's hands-free voice speaks for a chat in Whiteboard
// mode, Watchman posts what it says (debug-board-server/scripts/lib/board-voice.js), and every page shows the
// character's picture (or a plain mark when there is none), its name, and the sentence as a subtitle, over the board's
// corner. The pure half: app.js VoiceCharacter draws it; test/unit/board-voice.test.js loads this same file.

// After the voice stops, the character stays this long, so it does not blink out between two sentences.
export const VOICE_LINGER_MS = 1200;

const HIDDEN = Object.freeze({ shown: false, picture: null, name: "", subtitle: "", label: "" });

// What the page shows for `voice` ({ speaking, text, name, picture } from the board, or null).
export function voiceView(voice) {
  if (!voice || voice.speaking !== true) return HIDDEN;
  const name = typeof voice.name === "string" ? voice.name : "";
  return {
    shown: true,
    picture: typeof voice.picture === "string" && voice.picture.startsWith("data:image/") ? voice.picture : null,
    name,
    subtitle: typeof voice.text === "string" ? voice.text : "",
    label: name ? `${name} is speaking` : "Speaking",
  };
}
