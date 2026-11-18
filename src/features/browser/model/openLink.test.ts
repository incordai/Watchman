// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
  openUrl: vi.fn(async (_url: string) => undefined),
  webClient: false,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("../../../platform/web/mode", () => ({ isWebClient: () => mocks.webClient }));

import { saveOpenLinksInWatchman } from "../../settings/model/displayPrefs";
import { noteOpenedBrowserTab, OPEN_TAB_KNOWN_MS } from "./browserTabs";
import { openLink } from "./openLink";

type BrowserOpenArgs = { url: string; request: string };

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(undefined);
  mocks.openUrl.mockClear();
  mocks.webClient = false;
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

const browserOpens = () => mocks.invoke.mock.calls.filter(([command]) => command === "browser_open");
/** The lines the app log got: `[event, detail]`. */
const logged = () =>
  mocks.invoke.mock.calls
    .filter(([command]) => command === "app_log")
    .map(([, args]) => [(args as { event: string }).event, (args as { detail: string }).detail]);
/** `browser_open` answers `toTab`, and (when `tab`) the window says which tab it made. */
const browserOpensAs = (toTab: boolean, tab?: string) =>
  mocks.invoke.mockImplementation(async (command: unknown, args?: unknown) => {
    if (command !== "browser_open") return undefined;
    const { request } = args as BrowserOpenArgs;
    if (tab) noteOpenedBrowserTab(request, tab);
    return toTab;
  });

describe("openLink", () => {
  it("opens a web link in Watchman Browser by default", async () => {
    expect(await openLink(" https://example.com/a ")).toBe("watchman-browser");
    expect(browserOpens()).toEqual([["browser_open", { url: "https://example.com/a", request: expect.any(String) }]]);
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it("uses the system browser when the setting is off", async () => {
    saveOpenLinksInWatchman(false);
    expect(await openLink("http://localhost:5173")).toBe("system");
    expect(mocks.openUrl).toHaveBeenCalledWith("http://localhost:5173");
    expect(browserOpens()).toEqual([]);
  });

  it("uses the system browser in the phone/web client, which has no Watchman Browser", async () => {
    mocks.webClient = true;
    expect(await openLink("https://example.com")).toBe("system");
    expect(mocks.openUrl).toHaveBeenCalledWith("https://example.com");
    expect(browserOpens()).toEqual([]);
  });

  // The owner, 2026-11-17: our browser first; the system's default only when ours is not available.
  // A Watchman Browser that refuses is asked once more before the system browser opens the link.
  it("asks Watchman Browser twice, then falls back to the system browser", async () => {
    mocks.invoke.mockImplementation(async (command: unknown) => {
      if (command === "browser_open") throw "could not open the browser";
      return undefined;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await openLink("https://example.com")).toBe("system");
    expect(browserOpens()).toHaveLength(2);
    expect(mocks.openUrl).toHaveBeenCalledWith("https://example.com");
    warn.mockRestore();
  });

  it("sends mailto: to the system and opens nothing for other schemes", async () => {
    expect(await openLink("mailto:owner@example.com")).toBe("system");
    expect(mocks.openUrl).toHaveBeenCalledWith("mailto:owner@example.com");
    mocks.openUrl.mockClear();
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "https://", "notes.md"]) {
      expect(await openLink(url)).toBe("none");
    }
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(browserOpens()).toEqual([]);
  });

  // A click that did nothing at all on macOS: the request reached a window that never made the tab.
  // Watchman is asked once more; then the system browser, so a link always opens (the owner, 2026-11-17).
  it("asks Watchman again when no tab answers, then uses the system browser", async () => {
    vi.useFakeTimers();
    browserOpensAs(true);
    const opened = openLink("https://news.example.com/story?id=1");
    await vi.advanceTimersByTimeAsync(2 * OPEN_TAB_KNOWN_MS + 2);
    expect(await opened).toBe("system");
    expect(browserOpens()).toHaveLength(2);
    expect(mocks.openUrl).toHaveBeenCalledWith("https://news.example.com/story?id=1");
    expect(logged().map(([event]) => event)).toEqual(["link.clicked", "link.unconfirmed", "link.unconfirmed", "link.opened"]);
  });

  it("keeps the link in Watchman when the second ask answers", async () => {
    let asks = 0;
    mocks.invoke.mockImplementation(async (command: unknown, args?: unknown) => {
      if (command !== "browser_open") return undefined;
      asks += 1;
      if (asks === 1) throw "busy";
      noteOpenedBrowserTab((args as BrowserOpenArgs).request, "tab-2");
      return true;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await openLink("https://example.com/b")).toBe("watchman-browser");
    expect(mocks.openUrl).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps the link in Watchman when the tab answers, and when the page went to its own window", async () => {
    browserOpensAs(true, "tab-9");
    expect(await openLink("https://news.example.com/story")).toBe("watchman-browser");
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(logged()).toContainEqual(["link.opened", "https://news.example.com in=watchman-tab"]);

    browserOpensAs(false);
    expect(await openLink("https://news.example.com/other")).toBe("watchman-browser");
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(logged()).toContainEqual(["link.opened", "https://news.example.com in=watchman-window"]);
  });

  it("logs the click and where it went, with the site only and never a path or a query", async () => {
    browserOpensAs(true, "tab-1");
    await openLink("https://news.example.com/2026/secret-title?token=hunter2&q=private");
    saveOpenLinksInWatchman(false);
    await openLink("https://other.example.org/path?key=abc");
    expect(logged()).toEqual([
      ["link.clicked", "https://news.example.com"],
      ["link.opened", "https://news.example.com in=watchman-tab"],
      ["link.clicked", "https://other.example.org"],
      ["link.opened", "https://other.example.org in=system"],
    ]);
    expect(JSON.stringify(logged())).not.toMatch(/hunter2|private|secret-title|abc|token/);
  });

  it("logs why a link failed without the link's own text", async () => {
    const link = "https://news.example.com/story?token=hunter2";
    mocks.invoke.mockImplementation(async (command: unknown) => {
      if (command === "browser_open") throw `${link} is not an address: invalid`;
      return undefined;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await openLink(link);
    warn.mockRestore();
    const failed = logged().find(([event]) => event === "link.failed");
    expect(failed?.[1]).toContain("(link) is not an address");
    expect(JSON.stringify(logged())).not.toMatch(/hunter2|story/);
  });

  it("logs a system browser that would not open, and still tells the caller", async () => {
    saveOpenLinksInWatchman(false);
    mocks.openUrl.mockRejectedValueOnce(new Error("not allowed"));
    await expect(openLink("https://example.com/x?y=1")).rejects.toThrow("not allowed");
    expect(logged()).toContainEqual(["link.failed", "https://example.com system browser: not allowed"]);
  });

  it("logs a link it refuses", async () => {
    expect(await openLink("javascript:alert(1)")).toBe("none");
    expect(logged().map(([event]) => event)).toEqual(["link.clicked", "link.refused"]);
  });
});
