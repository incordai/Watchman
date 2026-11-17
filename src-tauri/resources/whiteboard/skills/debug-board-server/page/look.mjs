// Watchman Whiteboard follows Watchman's look (see ../../../UPSTREAM; the owner, 2026-11-17: "when the app is dark
// it's dark, with the same transparency as Watchman's main app"). The pure half: what the hash params Watchman
// adds to the board link say. app.js applies it, again on every hash change; test/unit/look.test.js loads this file.
//
//   wm=1               opened in a Watchman tab (without it, nothing here applies: Excalidraw's own look)
//   theme=dark|light   Watchman's colour scheme
//   glass=1            Watchman's glass is on: the tab's page is see-through, so the canvas is too

export function lookFromHash(hash) {
  const params = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  if (params.get("wm") !== "1") return { inWatchman: false, theme: null, glass: false };
  const theme = params.get("theme");
  return {
    inWatchman: true,
    theme: theme === "dark" || theme === "light" ? theme : null,
    glass: params.get("glass") === "1",
  };
}

// The canvas behind the drawing: see-through with glass; without it Excalidraw's own white, which its dark theme
// shows dark (it inverts the whole canvas, background included, so a dark colour here would show light).
// null outside Watchman: the board's canvas stays as it is.
export function canvasBackground(look) {
  if (!look.inWatchman) return null;
  return look.glass ? "transparent" : "#ffffff";
}
