// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import type { WorkspaceTab } from "../../workspace/model/layout";
import { findWaitingBrowserTab, noteOpenedBrowserTab, OPEN_TAB_KNOWN_MS, openInBrowserTab } from "./browserTabs";

type OpenArgs = { url: string; request: string };

/*
 * Finding 1: an agent's browser.open must know the tab its page opened in, since
 * the tab shown last still has a page and would answer with a picture of it.
 */
describe("openInBrowserTab", () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("answers the tab the window opened, also when it says so before browser_open answers", async () => {
    mocks.invoke.mockImplementation(async (_command: string, args: OpenArgs) => {
      noteOpenedBrowserTab(args.request, "new-tab");
      return true;
    });
    await expect(openInBrowserTab("http://localhost:3000")).resolves.toBe("new-tab");
    const [command, args] = mocks.invoke.mock.calls[0] as [string, OpenArgs];
    expect(command).toBe("browser_open");
    expect(args.url).toBe("http://localhost:3000");
  });

  it("answers the tab when the window says so after browser_open answers", async () => {
    let request = "";
    mocks.invoke.mockImplementation(async (_command: string, args: OpenArgs) => {
      request = args.request;
      return true;
    });
    const opened = openInBrowserTab("http://localhost:3000");
    await vi.waitFor(() => expect(request).not.toBe(""));
    noteOpenedBrowserTab(request, "late-tab");
    await expect(opened).resolves.toBe("late-tab");
  });

  it("answers no tab when the page went to Linux's browser window, without waiting", async () => {
    vi.useFakeTimers();
    mocks.invoke.mockResolvedValue(false);
    await expect(openInBrowserTab("http://localhost:3000")).resolves.toBeNull();
  });

  it("answers no tab when the window doesn't say in time", async () => {
    vi.useFakeTimers();
    mocks.invoke.mockResolvedValue(true);
    let answer: string | null | undefined;
    void openInBrowserTab("http://localhost:3000").then((id) => (answer = id));
    await vi.advanceTimersByTimeAsync(OPEN_TAB_KNOWN_MS - 1);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
  });

  it("ignores another opening's answer", async () => {
    vi.useFakeTimers();
    mocks.invoke.mockResolvedValue(true);
    let answer: string | null | undefined;
    void openInBrowserTab("http://localhost:3000").then((id) => (answer = id));
    await vi.advanceTimersByTimeAsync(0);
    noteOpenedBrowserTab("someone-else", "wrong-tab");
    await vi.advanceTimersByTimeAsync(OPEN_TAB_KNOWN_MS);
    expect(answer).toBeNull();
  });

  it("says why when the address is refused", async () => {
    mocks.invoke.mockRejectedValue("Only http and https");
    await expect(openInBrowserTab("file:///x")).rejects.toBe("Only http and https");
  });

  // The wait counts against the reply's timeout in Rust (`control_cli.rs`).
  it("waits as long as browser.rs says it does", () => {
    const rust = readFileSync(new URL("../../../../src-tauri/src/browser.rs", import.meta.url), "utf8");
    const seconds = /OPEN_TAB_KNOWN_WAIT: Duration = Duration::from_secs\((\d+)\)/.exec(rust)?.[1];
    expect(Number(seconds) * 1000).toBe(OPEN_TAB_KNOWN_MS);
  });

  it("is told the tab by useWorkspaceBrowserAndCapture.ts, whichever way the opening went", () => {
    const app = readFileSync(new URL("../../../app/workspace/useWorkspaceBrowserAndCapture.ts", import.meta.url), "utf8");
    expect(app).toContain("noteOpenedBrowserTab(request, shown.id)");
    expect(app).toContain("noteOpenedBrowserTab(request, file.id)");
    // With the asker's folder, which places the tab (boardLook.ts boardPlacement).
    expect(app).toContain("openBrowserTabRef.current(payload.url, payload.request, payload.cwd)");
    // Listened to once: a listener added again on each change of the callback leaves gaps
    // (adding and removing are async) in which a link's one event meets nobody.
    expect(app).not.toMatch(/listen<OpenBrowserTab>\(OPEN_BROWSER_TAB_EVENT[\s\S]{0,500}\}, \[openBrowserTab\]\)/);
  });

  // "I click the icon and nothing happens": the log says whether the click got
  // to the handler (icon_clicked) and what it did (tab_new) or why it failed.
  it("logs the title-bar icon's click, the tab it made and a failure", () => {
    const app = readFileSync(new URL("../../../app/workspace/useWorkspaceBrowserAndCapture.ts", import.meta.url), "utf8");
    expect(app).toContain('appLog("browser.icon_clicked")');
    expect(app).toContain('appLog("browser.tab_new"');
    expect(app).toContain('appLog("browser.tab_failed"');
    // Pressed again while a tab is still waiting for an address: that tab, not another.
    expect(app).toContain("findWaitingBrowserTab(core.tabsRef.current, core.activeTabIdRef.current)");
    expect(app).toContain("focusBrowserAddress(waiting.fileId)");
  });

  // A second press goes back to the empty tab wherever it is, never a second empty tab.
  describe("findWaitingBrowserTab", () => {
    const file = (id: string, url: string | null) => ({ id, path: "Watchman Browser", cwd: "/p", ...(url === null ? {} : { browser: { url } }) });
    const tab = (id: string, files: ReturnType<typeof file>[], activeFileId = files[0]?.id) =>
      ({ id, editorPanes: [{ id: `${id}-pane`, files, activeFileId }] }) as unknown as WorkspaceTab;

    it("finds an empty browser tab in a tab that is not the active one", () => {
      const tabs = [tab("a", [file("f1", null)]), tab("b", [file("f2", "")])];
      expect(findWaitingBrowserTab(tabs, "a")).toEqual({ tabId: "b", paneId: "b-pane", fileId: "f2" });
    });

    it("looks in the active tab first", () => {
      const tabs = [tab("a", [file("f1", "")]), tab("b", [file("f2", "")])];
      expect(findWaitingBrowserTab(tabs, "b")?.tabId).toBe("b");
    });

    it("ignores browser tabs that have an address, other files, and an empty one that is not shown", () => {
      const tabs = [
        tab("a", [file("f1", "http://localhost:5173/")]),
        tab("b", [file("f2", null)]),
        tab("c", [file("f3", ""), file("f4", "http://x/")], "f4"),
      ];
      expect(findWaitingBrowserTab(tabs, "a")).toBeNull();
      expect(findWaitingBrowserTab([], null)).toBeNull();
    });
  });

  // The window takes the first click when Watchman is not the active app (macOS
  // swallows it unless the webview accepts it; Windows has no such step).
  it("lets the first click on an inactive window through", () => {
    const config = JSON.parse(readFileSync(new URL("../../../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
    const main = config.app.windows.find((window: { label: string }) => window.label === "main");
    expect(main.acceptFirstMouse).toBe(true);
  });
});
