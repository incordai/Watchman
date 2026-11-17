// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isBoardLink, withBoardLook } from "./boardLook";

/*
 * Watchman Whiteboard follows Watchman's look (the owner, 2026-11-17: "when the app is dark it's dark, with the
 * same transparency as Watchman's main app"). The board asks Watchman to show its link with `wm=1` in the hash
 * (resources/whiteboard .../lib/watchman-tab.js watchmanLink); Watchman adds its theme and whether the tab shows
 * what is behind it, and the board page applies both (page/look.mjs).
 */
describe("the board link", () => {
  it("is a page on this computer whose hash says wm=1", () => {
    expect(isBoardLink("http://127.0.0.1:47830/#t=TOK&wm=1")).toBe(true);
    expect(isBoardLink("http://localhost:47830/#wm=1")).toBe(true);
    expect(isBoardLink("http://[::1]:47830/#t=x&wm=1")).toBe(true);
    expect(isBoardLink("http://127.0.0.1:47830/#t=TOK")).toBe(false);
    expect(isBoardLink("https://example.com/#wm=1")).toBe(false);
    expect(isBoardLink("http://192.168.1.4:47830/#wm=1")).toBe(false);
    expect(isBoardLink("not a link")).toBe(false);
  });

  it("gets Watchman's theme and see-through flag, replacing any it had, keeping the token", () => {
    expect(withBoardLook("http://127.0.0.1:47830/#t=TOK&wm=1", "dark", true)).toBe(
      "http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=1",
    );
    expect(withBoardLook("http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=1", "light", false)).toBe(
      "http://127.0.0.1:47830/#t=TOK&wm=1&theme=light&glass=0",
    );
  });

  it("leaves every other link as it is", () => {
    expect(withBoardLook("https://example.com/#a=1", "dark", true)).toBe("https://example.com/#a=1");
    expect(withBoardLook("http://127.0.0.1:5173/", "dark", true)).toBe("http://127.0.0.1:5173/");
  });
});

/*
 * Every tab page is built see-through (src-tauri/src/browser/tabs.rs), so the board shows the app behind it. The
 * start script `opaque_pages.js` gives every OTHER page the browser's normal background, first in the page, so a
 * site's own background still wins and no site is ever see-through.
 */
describe("the tab page's start script", () => {
  const script = readFileSync(join(__dirname, "../../../../src-tauri/src/browser/opaque_pages.js"), "utf8");
  const run = (href: string) => {
    for (const old of document.querySelectorAll("style[data-watchman-opaque]")) old.remove();
    const location = new URL(href);
    // The script reads `location`; jsdom's can't change origin, so it gets a stand-in.
    new Function("location", "window", "document", script)(location, window, document);
    return document.querySelector("style[data-watchman-opaque]");
  };

  it("gives a site the normal background, first in the page", () => {
    const style = run("https://example.com/");
    expect(style?.textContent).toBe(":root{background:Canvas}");
    expect(document.documentElement.firstChild).toBe(style);
  });

  it("leaves the board see-through when Watchman's tab shows what's behind it", () => {
    expect(run("http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=1")).toBeNull();
  });

  it("keeps the normal background for the board without glass, and for a local page that is not the board", () => {
    expect(run("http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=0")).not.toBeNull();
    expect(run("http://127.0.0.1:5173/#glass=1")).not.toBeNull();
  });
});
