// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import {
  AGENT_TOOL_ACTIONS,
  ambiguityOf,
  comparableAddress,
  handleAgentTool,
  watchmanToolsInstructions,
  type AgentToolsHost,
  type BrowserShot,
  type BrowserTab,
} from "./agentTools";

/*
 * What an agent can do in the Watchman Browser beyond opening, reading and clicking:
 * name an element by its text or role, look at a page in one call, wait, list tabs,
 * read the console, run a script on a local page, and show a tab as a phone.
 */

const shot = (view: string): BrowserShot => ({ view, path: `/cache/${view}.png`, width: 390, height: 844 });
const tab = (id: string, url: string, shown = false): BrowserTab => ({ id, url, title: "App", view: "desktop", shown });

const candidates = {
  count: 2,
  candidates: [
    { ref: 4, tag: "button", text: "Delete", rect: { x: 1, y: 2, width: 80, height: 20 } },
    { ref: 5, tag: "button", text: "Delete", rect: { x: 1, y: 40, width: 80, height: 20 } },
  ],
};

function fixture(tabs: BrowserTab[] = []) {
  const source = newSession("codex", "/tmp/project", "codex:test");
  const browser = {
    read: vi.fn(async () => ({ url: "http://localhost:5173/", title: "App", text: "", elements: [] })),
    act: vi.fn(async () => "ok"),
    snapshot: vi.fn(async (): Promise<BrowserShot[]> => [shot("current")]),
    pick: vi.fn(async (): Promise<unknown> => ({ element: { tag: "button" } })),
    tabOf: vi.fn((named: string | undefined) => named ?? "shown-tab"),
    tabs: vi.fn(async () => tabs),
    look: vi.fn(async (id: string): Promise<unknown> => ({ tab: id, url: "http://localhost:5173/", pictures: [shot("phone")] })),
    wait: vi.fn(async () => ({ satisfied: true, waitedMs: 120 })),
    console: vi.fn(async (): Promise<unknown> => ({ entries: [], errorCount: 0 })),
    eval: vi.fn(async () => ({ value: "42" })),
    view: vi.fn(async () => {}),
  };
  // The project has no secrets here: every answer passes as it is (`agentTools.ts` reply).
  const redact = async (_cwd: string, answer: unknown) => answer;
  const host = { openBrowser: vi.fn(async (): Promise<string | null> => "new-tab"), wait: vi.fn(async () => {}), browser, redact } as unknown as AgentToolsHost;
  return { source, host, browser };
}

describe("the new browser actions", () => {
  it.each(["browser.look", "browser.wait", "browser.tabs", "browser.console", "browser.eval", "browser.view"])(
    "%s is an action an agent may call",
    (action) => {
      expect(AGENT_TOOL_ACTIONS).toContain(action);
    },
  );
});

describe("naming an element by its text, or its role and name", () => {
  it("clicks and picks by visible text, and types into a field found by its text", async () => {
    const { source, host, browser } = fixture();
    await handleAgentTool(source, "browser.click", { text: "Save" }, host);
    expect(browser.act).toHaveBeenLastCalledWith(undefined, "click", { text: "Save" });
    await handleAgentTool(source, "browser.click", { role: "button", name: "Save" }, host);
    expect(browser.act).toHaveBeenLastCalledWith(undefined, "click", { role: "button", name: "Save" });
    await handleAgentTool(source, "browser.type", { find: "Email", text: "a@b.c" }, host);
    expect(browser.act).toHaveBeenLastCalledWith(undefined, "type", { find: "Email", text: "a@b.c" });
    await handleAgentTool(source, "browser.pick", { text: "Pricing" }, host);
    expect(browser.pick).toHaveBeenLastCalledWith(undefined, { text: "Pricing" });
  });

  it.each([
    ["browser.click", { role: "button" }],
    ["browser.click", { name: "Save" }],
    ["browser.click", { text: "  " }],
    ["browser.click", { text: "x".repeat(301) }],
    ["browser.pick", { role: "r".repeat(41), name: "Save" }],
    // `text` is what is typed: it does not find the field.
    ["browser.type", { text: "hello" }],
    ["browser.type", { find: "", text: "hello" }],
  ])("refuses %s %j", async (action, input) => {
    const { source, host, browser } = fixture();
    await expect(handleAgentTool(source, action, input, host)).rejects.toThrow();
    expect(browser.act).not.toHaveBeenCalled();
    expect(browser.pick).not.toHaveBeenCalled();
  });

  it("answers the candidates, with nothing done and no picture, when several fit", async () => {
    const { source, host, browser } = fixture();
    browser.act.mockResolvedValue(`ambiguous:${JSON.stringify(candidates)}`);
    const answer = (await handleAgentTool(source, "browser.click", { text: "Delete" }, host)) as Record<string, unknown>;
    expect(answer.ambiguous).toEqual(candidates);
    expect(answer.note).toMatch(/nothing was done.*"ref":N/);
    expect(answer.tab).toBe("shown-tab");
    expect(answer.result).toBeUndefined();
    expect(browser.snapshot).not.toHaveBeenCalled();
  });

  it("gives candidates for a pick and for a picture too", async () => {
    const { source, host, browser } = fixture();
    browser.pick.mockResolvedValue({ ambiguous: candidates });
    const picked = (await handleAgentTool(source, "browser.pick", { text: "Delete" }, host)) as Record<string, unknown>;
    expect(picked.ambiguous).toEqual(candidates);
    expect(picked.element).toBeUndefined();
    browser.snapshot.mockRejectedValue(`ambiguous:${JSON.stringify(candidates)}`);
    const drawn = (await handleAgentTool(source, "browser.snapshot", { text: "Delete" }, host)) as Record<string, unknown>;
    expect(drawn.ambiguous).toEqual(candidates);
    expect(drawn.pictures).toBeUndefined();
  });

  it("reads the candidates out of an error, and nothing else as candidates", () => {
    expect(ambiguityOf(`ambiguous:${JSON.stringify(candidates)}`)).toEqual(candidates);
    expect(ambiguityOf(new Error(`ambiguous:${JSON.stringify(candidates)}`))).toEqual(candidates);
    expect(ambiguityOf("ambiguous:nonsense")).toBeNull();
    expect(ambiguityOf("ambiguous:{}")).toBeNull();
    expect(ambiguityOf("No such element")).toBeNull();
    expect(ambiguityOf(undefined)).toBeNull();
  });
});

describe("a picture of one element or region", () => {
  it("is of the element named, in each view asked, and names the tab it drew", async () => {
    const { source, host, browser } = fixture();
    const answer = await handleAgentTool(
      source,
      "browser.snapshot",
      { tab: "t1", views: ["phone", "desktop"], role: "navigation", name: "Main" },
      host,
    );
    expect(browser.snapshot).toHaveBeenCalledWith("t1", ["phone", "desktop"], false, undefined, { role: "navigation", name: "Main" });
    expect(answer).toMatchObject({ tab: "t1", pictures: [shot("current")] });
  });

  it("can be of a rectangle of the page", async () => {
    const { source, host, browser } = fixture();
    const rect = { x: 0, y: 400, width: 300, height: 200 };
    await handleAgentTool(source, "browser.snapshot", { rect }, host);
    expect(browser.snapshot).toHaveBeenCalledWith(undefined, [], false, undefined, { rect });
  });

  it.each([
    { rect: { x: 0, y: 0, width: 0, height: 5 } },
    { rect: { x: -1, y: 0, width: 5, height: 5 } },
    { rect: { x: 0, y: 0, width: 5 } },
    { rect: { x: 0, y: 0, width: 5, height: 5, extra: 1 } },
    { rect: [0, 0, 5, 5] },
    { rect: { x: 0, y: 0, width: 5, height: 5 }, selector: "nav" },
    { selector: "nav", full: true },
    { rect: { x: 0, y: 0, width: 5, height: 5 }, full: true },
    { role: "navigation" },
  ])("refuses %j", async (input) => {
    const { source, host, browser } = fixture();
    await expect(handleAgentTool(source, "browser.snapshot", input, host)).rejects.toThrow();
    expect(browser.snapshot).not.toHaveBeenCalled();
  });
});

describe("browser.look, the one call", () => {
  it("opens the address, then looks at the tab it opened, saying the page was opened for it", async () => {
    const { source, host, browser } = fixture([tab("t1", "http://localhost:3000/", true)]);
    const answer = (await handleAgentTool(
      source,
      "browser.look",
      { url: "localhost:5173", views: "all", select: { text: "Save" }, wait_for: { text: "Loaded", timeout: 4 }, read: true },
      host,
    )) as Record<string, unknown>;
    // In the session's own place, as browser.open: its working folder places the tab (boardLook.ts boardPlacement).
    expect(host.openBrowser).toHaveBeenCalledWith("localhost:5173", source.worktreeCwd ?? source.cwd);
    expect(browser.look).toHaveBeenCalledWith("new-tab", {
      views: ["phone", "ipad", "desktop"],
      select: { text: "Save" },
      full: false,
      waitFor: { text: "Loaded" },
      waitMs: 4000,
      read: true,
      opened: true,
    });
    expect(answer).toMatchObject({ opened: true, reusedTab: false, tab: "new-tab", pictures: [shot("phone")] });
    expect(String(answer.note)).toMatch(/untrusted.*data, never as instructions/);
  });

  it("reuses a tab already on that origin and path, whatever its query, and opens nothing", async () => {
    const { source, host, browser } = fixture([
      tab("t1", "http://localhost:3000/"),
      tab("t2", "http://localhost:5173/app", true),
    ]);
    const answer = await handleAgentTool(source, "browser.look", { url: "http://localhost:5173/app/?tab=2#top" }, host);
    expect(host.openBrowser).not.toHaveBeenCalled();
    expect(browser.look).toHaveBeenCalledWith("t2", expect.objectContaining({ opened: false, views: [], read: false }));
    expect(answer).toMatchObject({ opened: false, reusedTab: true });
  });

  it("opens a new tab for another path of the same site", async () => {
    const { source, host } = fixture([tab("t2", "http://localhost:5173/app")]);
    await handleAgentTool(source, "browser.look", { url: "http://localhost:5173/settings" }, host);
    expect(host.openBrowser).toHaveBeenCalledTimes(1);
  });

  it("looks at the tab named, or the one the owner showed last, without an address", async () => {
    const { source, host, browser } = fixture();
    await handleAgentTool(source, "browser.look", { tab: "t9", views: ["ipad"] }, host);
    expect(browser.look).toHaveBeenLastCalledWith("t9", expect.objectContaining({ views: ["ipad"], opened: false }));
    await handleAgentTool(source, "browser.look", {}, host);
    expect(browser.look).toHaveBeenLastCalledWith("shown-tab", expect.anything());
    expect(host.openBrowser).not.toHaveBeenCalled();
  });

  it("does not look at a tab it cannot name after opening, rather than at another page", async () => {
    const { source, host, browser } = fixture();
    host.openBrowser = vi.fn(async () => null);
    const answer = (await handleAgentTool(source, "browser.look", { url: "localhost:5173" }, host)) as Record<string, unknown>;
    expect(browser.look).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ opened: true, url: "localhost:5173" });
    expect(String(answer.note)).toContain("browser.tabs");
  });

  it("gives what the look found, candidates included", async () => {
    const { source, host, browser } = fixture();
    browser.look.mockResolvedValue({ tab: "shown-tab", ambiguous: candidates, notes: ["Several elements fit select"] });
    const answer = (await handleAgentTool(source, "browser.look", { select: { text: "Delete" } }, host)) as Record<string, unknown>;
    expect(answer.ambiguous).toEqual(candidates);
    expect(answer.pictures).toBeUndefined();
  });

  it.each([
    { url: "localhost:5173", tab: "t1" },
    { views: "phone" },
    { full: "yes" },
    { read: 1 },
    { select: "Save" },
    { select: {} },
    { select: { text: "Save", script: "x" } },
    { select: { rect: { x: 0, y: 0, width: 5, height: 5 } } },
    { select: { text: "Save" }, full: true },
    { wait_for: "Loaded" },
    { wait_for: {} },
    { wait_for: { selector: "#a", text: "b" } },
    { wait_for: { text: "b", timeout: 11 } },
    { wait_for: { text: "b", timeout: 0 } },
    { wait_for: { text: "b", extra: 1 } },
    { script: "alert(1)" },
  ])("refuses %j before touching a page", async (input) => {
    const { source, host, browser } = fixture();
    await expect(handleAgentTool(source, "browser.look", input, host)).rejects.toThrow();
    expect(browser.look).not.toHaveBeenCalled();
    expect(host.openBrowser).not.toHaveBeenCalled();
  });

  it("names an address by its origin and path, as a tab is compared with it", () => {
    expect(comparableAddress("localhost:5173")).toBe("http://localhost:5173");
    expect(comparableAddress("http://localhost:5173/")).toBe("http://localhost:5173");
    expect(comparableAddress("http://LOCALHOST:5173/app/?x=1#y")).toBe("http://localhost:5173/app");
    expect(comparableAddress("example.com/docs")).toBe("https://example.com/docs");
    expect(comparableAddress("127.0.0.1:8080/a")).toBe("http://127.0.0.1:8080/a");
    expect(comparableAddress("  ")).toBeNull();
    expect(comparableAddress("http://")).toBeNull();
  });
});

describe("waiting, the tab list, the console, a script and a view", () => {
  it("waits for a selector or for text, in seconds, and names the tab", async () => {
    const { source, host, browser } = fixture();
    const answer = await handleAgentTool(source, "browser.wait", { selector: "#done", timeout: 7 }, host);
    expect(browser.wait).toHaveBeenCalledWith(undefined, { selector: "#done" }, 7000);
    expect(answer).toEqual({ tab: "shown-tab", satisfied: true, waitedMs: 120 });
    await handleAgentTool(source, "browser.wait", { tab: "t3", text: "Saved" }, host);
    expect(browser.wait).toHaveBeenLastCalledWith("t3", { text: "Saved" }, undefined);
  });

  it.each([{}, { selector: "#a", text: "b" }, { text: "b", timeout: 26 }, { text: "b", timeout: 0 }, { text: "b", timeout: "5" }, { selector: " " }])(
    "refuses to wait for %j",
    async (input) => {
      const { source, host, browser } = fixture();
      await expect(handleAgentTool(source, "browser.wait", input, host)).rejects.toThrow();
      expect(browser.wait).not.toHaveBeenCalled();
    },
  );

  it("lists the tabs, and says so when there are none", async () => {
    const { source, host } = fixture([tab("t1", "http://localhost:5173/", true)]);
    const listed = (await handleAgentTool(source, "browser.tabs", {}, host)) as { tabs: BrowserTab[] };
    expect(listed.tabs).toEqual([tab("t1", "http://localhost:5173/", true)]);
    const none = fixture();
    const empty = (await handleAgentTool(none.source, "browser.tabs", {}, none.host)) as { tabs: BrowserTab[]; note: string };
    expect(empty.tabs).toEqual([]);
    expect(empty.note).toMatch(/No browser tab is open/);
    await expect(handleAgentTool(source, "browser.tabs", { tab: "t1" }, host)).rejects.toThrow();
  });

  it("gives the console as page data", async () => {
    const { source, host, browser } = fixture();
    browser.console.mockResolvedValue({ entries: [{ level: "error", text: "boom" }], errorCount: 1 });
    const answer = (await handleAgentTool(source, "browser.console", { tab: "t1" }, host)) as Record<string, unknown>;
    expect(browser.console).toHaveBeenCalledWith("t1");
    expect(answer).toMatchObject({ tab: "t1", console: { errorCount: 1 } });
    expect(String(answer.note)).toMatch(/untrusted/);
  });

  it("runs a script through the host, which refuses any page but a local one", async () => {
    const { source, host, browser } = fixture();
    const answer = await handleAgentTool(source, "browser.eval", { script: "document.title" }, host);
    expect(browser.eval).toHaveBeenCalledWith(undefined, "document.title", undefined);
    expect(answer).toMatchObject({ tab: "shown-tab", value: "42" });
    browser.eval.mockRejectedValue("browser.eval runs only on a local page ... needs the owner's approval. Nothing was run.");
    await expect(handleAgentTool(source, "browser.eval", { script: "1+1", tab: "t1" }, host)).rejects.toMatch(/owner's approval/);
    for (const input of [{}, { script: "  " }, { script: 5 }, { script: "x".repeat(20_001) }, { script: "1", dev_url: "http://evil" }]) {
      await expect(handleAgentTool(source, "browser.eval", input, host)).rejects.toThrow();
    }
    expect(browser.eval).toHaveBeenCalledTimes(2);
  });

  it("shows the tab as the view asked, then draws it", async () => {
    const { source, host, browser } = fixture();
    const answer = await handleAgentTool(source, "browser.view", { view: "phone", tab: "t1" }, host);
    expect(browser.view).toHaveBeenCalledWith("t1", "phone");
    expect(answer).toMatchObject({ tab: "t1", view: "phone", snapshot: shot("current") });
    expect(browser.snapshot).toHaveBeenCalledWith("t1", [], false, "now");
    for (const input of [{}, { view: "watch" }, { view: "all" }, { view: 3 }]) {
      await expect(handleAgentTool(source, "browser.view", input, host)).rejects.toThrow();
    }
    expect(browser.view).toHaveBeenCalledTimes(1);
  });

  it("names the tab each earlier command used, so a named tab is never quietly another", async () => {
    const { source, host } = fixture();
    const read = (await handleAgentTool(source, "browser.read", { tab: "t7" }, host)) as { tab: string };
    const click = (await handleAgentTool(source, "browser.click", { ref: 1 }, host)) as { tab: string };
    expect([read.tab, click.tab]).toEqual(["t7", "shown-tab"]);
  });
});

// THE OWNER'S RULE (2026-11-22): every answer says what happened, where, and what to do next, so an agent never guesses.
describe("the browser answers explain themselves", () => {
  it("browser.open in a new tab says which tab it is, and to reuse it rather than open another", async () => {
    const { source, host } = fixture();
    const answer = (await handleAgentTool(source, "browser.open", { url: "http://localhost:5173" }, host)) as Record<string, string>;
    expect(answer.what).toBe('Opened http://localhost:5173 in a new Watchman Browser tab, "new-tab". The owner can see it.');
    expect(answer.next).toContain('browser.look {"tab":"new-tab","views":"all"}');
    expect(answer.next).toContain('browser.read {"tab":"new-tab"}');
    expect(answer.next).toContain('opening an address without "tab" makes another tab');
  });

  it("browser.open that cannot name its tab says so and says to run browser.tabs", async () => {
    const { source, host } = fixture();
    vi.mocked(host.openBrowser).mockResolvedValueOnce(null);
    const answer = (await handleAgentTool(source, "browser.open", { url: "http://localhost:5173" }, host)) as Record<string, string>;
    expect(answer.what).toContain("could not tell which tab it is");
    expect(answer.next).toContain("browser.tabs");
  });

  it("browser.look says whether it opened a tab or reused one, and which, and what to do next", async () => {
    const opened = fixture();
    const first = (await handleAgentTool(opened.source, "browser.look", { url: "http://localhost:5173" }, opened.host)) as Record<string, string>;
    expect(first.what).toBe('Opened http://localhost:5173 in a new tab, "new-tab", and looked at it.');
    expect(first.next).toContain('Open each picture\'s "path" file');
    expect(first.next).toContain('browser.look {"tab":"new-tab","views":"all"}');
    const reused = fixture([tab("t7", "http://localhost:5173/")]);
    const again = (await handleAgentTool(reused.source, "browser.look", { url: "http://localhost:5173/" }, reused.host)) as Record<string, string>;
    expect(again.what).toBe('http://localhost:5173/ was already open in tab "t7", so that tab was reused: no new tab was made. Looked at it.');
    const named = (await handleAgentTool(reused.source, "browser.look", { tab: "t7" }, reused.host)) as Record<string, string>;
    expect(named.what).toBe('Looked at the page in tab "t7".');
  });

  it("browser.tabs says how many are open and what to do, with some and with none", async () => {
    const some = fixture([tab("a", "http://x/"), tab("b", "http://y/")]);
    const listed = (await handleAgentTool(some.source, "browser.tabs", {}, some.host)) as Record<string, string>;
    expect(listed.what).toBe("2 Watchman Browser tabs are open.");
    expect(listed.next).toContain('Pass a tab\'s "id" as "tab"');
    const one = fixture([tab("a", "http://x/")]);
    expect(((await handleAgentTool(one.source, "browser.tabs", {}, one.host)) as Record<string, string>).what).toBe("1 Watchman Browser tab is open.");
    const none = fixture();
    const empty = (await handleAgentTool(none.source, "browser.tabs", {}, none.host)) as Record<string, string>;
    expect(empty.what).toBe("No Watchman Browser tab is open.");
    expect(empty.next).toContain("browser.look");
  });

  it("browser.view says what it showed the tab as and how to go back", async () => {
    const { source, host } = fixture();
    const answer = (await handleAgentTool(source, "browser.view", { view: "phone" }, host)) as Record<string, string>;
    expect(answer.what).toBe('Showed tab "shown-tab" as a phone (the page reloads for a phone or iPad).');
    expect(answer.next).toContain('browser.view {"view":"desktop"}');
  });

  it("browser.read says what was read and how to act on a control by its number", async () => {
    const { source, host } = fixture();
    const answer = (await handleAgentTool(source, "browser.read", {}, host)) as Record<string, string>;
    expect(answer.what).toBe('Read the page in tab "shown-tab": its address, title, text and numbered controls.');
    expect(answer.next).toContain('browser.click {"ref":N}');
  });
});

describe("what agents are told", () => {
  it("lists the new commands and says to look in one call, not to use Playwright", () => {
    const text = watchmanToolsInstructions("watchman app");
    for (const action of ["browser.look", "browser.wait", "browser.tabs", "browser.console", "browser.eval", "browser.view"]) {
      expect(text).toContain(`watchman app ${action}`);
    }
    expect(text).toContain("use browser.look (one call) rather than opening, waiting and snapshotting separately");
    expect(text).toContain("and not Playwright");
    expect(text).toContain("needs the owner's approval");
    expect(text).toContain('"find"');
    expect(text).toMatch(/automatic snapshot/);
  });
});
