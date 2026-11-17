"use strict";

// Watchman Whiteboard follows Watchman's look (the owner, 2026-11-17: "when the app is dark it's dark, with the
// same transparency as Watchman's main app"). Watchman opens the board with hash params (wm=1, theme, glass);
// page/look.mjs reads them, and the page applies them live on every hash change. Elsewhere (the system browser)
// nothing changes: Excalidraw's own theme and canvas.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const PAGE = path.join(__dirname, "..", "..", "skills", "debug-board-server", "page");
const load = () => import(pathToFileURL(path.join(PAGE, "look.mjs")).href);

test("outside Watchman the page keeps Excalidraw's own look", async () => {
  const { lookFromHash } = await load();
  for (const hash of ["", "#t=abc", "#t=abc&anim=1", "#theme=dark&glass=1"]) {
    assert.deepEqual(lookFromHash(hash), { inWatchman: false, theme: null, glass: false }, hash);
  }
});

test("in Watchman the page takes Watchman's theme and glass", async () => {
  const { lookFromHash } = await load();
  assert.deepEqual(lookFromHash("#t=abc&wm=1&theme=dark&glass=1"), { inWatchman: true, theme: "dark", glass: true });
  assert.deepEqual(lookFromHash("#wm=1&theme=light&glass=0"), { inWatchman: true, theme: "light", glass: false });
  assert.deepEqual(lookFromHash("wm=1&theme=light"), { inWatchman: true, theme: "light", glass: false }, "no leading #");
});

test("only known values are taken: a wrong theme or glass is ignored", async () => {
  const { lookFromHash } = await load();
  assert.equal(lookFromHash("#wm=1&theme=purple").theme, null);
  assert.equal(lookFromHash("#wm=1&glass=yes").glass, false, "glass only with 1");
});

test("the canvas behind the drawing: see-through with glass, Excalidraw's own without", async () => {
  const { canvasBackground } = await load();
  assert.equal(canvasBackground({ inWatchman: true, theme: "dark", glass: true }), "transparent");
  assert.equal(canvasBackground({ inWatchman: true, theme: "dark", glass: false }), "#ffffff", "its dark theme shows it dark");
  assert.equal(canvasBackground({ inWatchman: true, theme: "light", glass: false }), "#ffffff");
  assert.equal(canvasBackground({ inWatchman: false, theme: null, glass: false }), null, "outside Watchman: untouched");
});
