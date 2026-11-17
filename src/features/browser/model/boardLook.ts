import type { ColorScheme } from "../../settings/model/appearance";

/*
 * Watchman Whiteboard follows Watchman's look (the owner, 2026-11-17: "when the app is dark it's dark, with the
 * same transparency as Watchman's main app"). The board asks Watchman to show its link with `wm=1` in the hash
 * (src-tauri/resources/whiteboard/skills/talk-on-board/scripts/lib/watchman-tab.js `watchmanLink`). Watchman adds
 * `theme` (its colour scheme) and `glass` (1: the tab's page is see-through, so the board shows the app behind it:
 * its glass, or its plain colour when glass is off), and sends the link again when the scheme changes. The board
 * page reads both (page/look.mjs). A hash never reaches the board's server, and the board only gets what it asked
 * for: no link of another site is changed.
 */

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A board link: http(s) on this computer whose hash says `wm=1`. */
export function isBoardLink(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (!LOOPBACK.has(parsed.hostname)) return false;
  return new URLSearchParams(parsed.hash.slice(1)).get("wm") === "1";
}

/** `url` with Watchman's theme and see-through flag in its hash when it is a board link; any other link as it is. */
export function withBoardLook(url: string, scheme: ColorScheme, seeThrough: boolean): string {
  if (!isBoardLink(url)) return url;
  const at = url.indexOf("#");
  const params = new URLSearchParams(url.slice(at + 1));
  params.set("theme", scheme);
  params.set("glass", seeThrough ? "1" : "0");
  return `${url.slice(0, at)}#${params.toString()}`;
}
