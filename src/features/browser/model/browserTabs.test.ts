import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import { noteOpenedBrowserTab, OPEN_TAB_KNOWN_MS, openInBrowserTab } from "./browserTabs";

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

  it("is told the tab by App.tsx, whichever way the opening went", () => {
    const app = readFileSync(new URL("../../../app/App.tsx", import.meta.url), "utf8");
    expect(app).toContain("noteOpenedBrowserTab(request, shown.id)");
    expect(app).toContain("noteOpenedBrowserTab(request, file.id)");
    expect(app).toContain("openBrowserTab(payload.url, payload.request)");
  });

  // "I click the icon and nothing happens": the log says whether the click got
  // to the handler (icon_clicked) and what it did (tab_new) or why it failed.
  it("logs the title-bar icon's click, the tab it made and a failure", () => {
    const app = readFileSync(new URL("../../../app/App.tsx", import.meta.url), "utf8");
    expect(app).toContain('appLog("browser.icon_clicked")');
    expect(app).toContain('appLog("browser.tab_new"');
    expect(app).toContain('appLog("browser.tab_failed"');
    // Pressed again while a tab is still waiting for an address: that tab, not another.
    expect(app).toContain("if (!url && shown?.browser && !shown.browser.url)");
    expect(app).toContain("focusBrowserAddress(shown.id)");
  });

  // The window takes the first click when Watchman is not the active app (macOS
  // swallows it unless the webview accepts it; Windows has no such step).
  it("lets the first click on an inactive window through", () => {
    const config = JSON.parse(readFileSync(new URL("../../../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
    const main = config.app.windows.find((window: { label: string }) => window.label === "main");
    expect(main.acceptFirstMouse).toBe(true);
  });
});
