import { describe, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import { handleAgentTool, watchmanToolsInstructions, type AgentToolsHost, type BrowserShot } from "./agentTools";

/*
 * What a real agent run on the Mac (a pool game, 2026-11-12) lacked: a pointer (it dispatched synthetic
 * events through browser.eval), a reload (browser.reload was "Unknown action"), and opening an address in
 * a tab it already had (browser.open refused `tab`, so each reload made a tab).
 */

const shot: BrowserShot = { view: "current", path: "/cache/current.png", width: 1640, height: 884 };

function fixture() {
  const source = newSession("codex", "/tmp/project", "codex:test");
  const browser = {
    pointer: vi.fn(async (): Promise<string> => "ok: pointer down at 1,2"),
    reload: vi.fn(async () => "ok"),
    navigate: vi.fn(async () => {}),
    snapshot: vi.fn(async (): Promise<BrowserShot[]> => [shot]),
    tabOf: vi.fn((named: string | undefined) => named ?? "shown-tab"),
  };
  const openBrowser = vi.fn(async (): Promise<string | null> => "new-tab");
  const host = { openBrowser, wait: vi.fn(async () => {}), browser } as unknown as AgentToolsHost;
  return { source, host, browser, openBrowser };
}

describe("browser.pointer", () => {
  it("presses, moves and releases at an element or a point, and says what it did", async () => {
    const { source, host, browser } = fixture();
    await handleAgentTool(source, "browser.pointer", { type: "down", selector: "#board" }, host);
    await handleAgentTool(source, "browser.pointer", { type: "move", x: 120, y: 300 }, host);
    await handleAgentTool(source, "browser.pointer", { type: "up", role: "button", name: "Go", tab: "t1" }, host);
    expect(browser.pointer.mock.calls).toEqual([
      [undefined, { action: "down", at: { ref: undefined, selector: "#board" } }],
      [undefined, { action: "move", at: { x: 120, y: 300 } }],
      ["t1", { action: "up", at: { ref: undefined, selector: undefined, role: "button", name: "Go" } }],
    ]);
  });

  it("drags from one place to another in steps", async () => {
    const { source, host, browser } = fixture();
    const answer = await handleAgentTool(
      source,
      "browser.pointer",
      { type: "drag", from: { x: 100, y: 200 }, to: { selector: "#pocket" }, steps: 20 },
      host,
    );
    expect(browser.pointer).toHaveBeenCalledWith(undefined, {
      action: "drag",
      from: { x: 100, y: 200 },
      to: { ref: undefined, selector: "#pocket" },
      steps: 20,
    });
    expect(answer).toMatchObject({ tab: "shown-tab", result: "ok: pointer down at 1,2", snapshot: shot });
  });

  it("takes a picture once the pointer is released or dragged, not after each press or move", async () => {
    const { source, host, browser } = fixture();
    await handleAgentTool(source, "browser.pointer", { type: "down", x: 1, y: 1 }, host);
    await handleAgentTool(source, "browser.pointer", { type: "move", x: 2, y: 2 }, host);
    expect(browser.snapshot).not.toHaveBeenCalled();
    await handleAgentTool(source, "browser.pointer", { type: "up", x: 2, y: 2 }, host);
    expect(browser.snapshot).toHaveBeenCalledTimes(1);
  });

  it("lists the candidates and does nothing more when several elements fit", async () => {
    const { source, host, browser } = fixture();
    const candidates = {
      count: 2,
      candidates: [
        { ref: 4, tag: "button", text: "Delete", rect: { x: 1, y: 2, width: 80, height: 20 } },
        { ref: 5, tag: "button", text: "Delete", rect: { x: 1, y: 40, width: 80, height: 20 } },
      ],
    };
    browser.pointer.mockResolvedValueOnce(`ambiguous:${JSON.stringify(candidates)}`);
    const answer = (await handleAgentTool(source, "browser.pointer", { type: "down", text: "Delete" }, host)) as Record<string, unknown>;
    expect(answer.ambiguous).toBeTruthy();
    expect(browser.snapshot).not.toHaveBeenCalled();
  });

  it.each([
    [{}],
    [{ type: "fling", x: 1, y: 1 }],
    [{ type: "down" }],
    [{ type: "down", x: 1 }],
    [{ type: "down", x: -1, y: 1 }],
    [{ type: "down", x: 1, y: 1, selector: "#a" }],
    [{ type: "down", x: 1, y: 1, steps: 3 }],
    [{ type: "drag" }],
    [{ type: "drag", from: { x: 1, y: 1 } }],
    [{ type: "drag", x: 1, y: 1, from: { x: 1, y: 1 }, to: { x: 2, y: 2 } }],
    [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, steps: 0 }],
    [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, steps: 61 }],
    [{ type: "drag", from: { x: 1, y: 1, tab: "t" }, to: { x: 2, y: 2 } }],
    [{ type: "drag", from: "#a", to: { x: 2, y: 2 } }],
  ])("refuses %j before it is sent", async (input) => {
    const { source, host, browser } = fixture();
    await expect(handleAgentTool(source, "browser.pointer", input, host)).rejects.toThrow();
    expect(browser.pointer).not.toHaveBeenCalled();
  });
});

describe("browser.reload and browser.open in a tab", () => {
  it("reloads the tab it is given, or the one shown, and comes back with a picture", async () => {
    const { source, host, browser } = fixture();
    const answer = await handleAgentTool(source, "browser.reload", { tab: "t1" }, host);
    expect(browser.reload).toHaveBeenCalledWith("t1");
    expect(answer).toMatchObject({ tab: "t1", result: "ok", snapshot: shot });
    await handleAgentTool(source, "browser.reload", {}, host);
    expect(browser.reload).toHaveBeenLastCalledWith(undefined);
    await expect(handleAgentTool(source, "browser.reload", { url: "http://x.test" }, host)).rejects.toThrow();
  });

  it("takes an address in a tab that is open without making a tab", async () => {
    const { source, host, browser, openBrowser } = fixture();
    const answer = await handleAgentTool(source, "browser.open", { url: "http://localhost:5173", tab: "t1" }, host);
    expect(browser.navigate).toHaveBeenCalledWith("t1", "http://localhost:5173");
    expect(openBrowser).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ opened: true, tab: "t1", snapshot: shot });
  });

  it("still makes a tab when none is named", async () => {
    const { source, host, browser, openBrowser } = fixture();
    const answer = await handleAgentTool(source, "browser.open", { url: "http://localhost:5173" }, host);
    expect(openBrowser).toHaveBeenCalledWith("http://localhost:5173");
    expect(browser.navigate).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ opened: true, tab: "new-tab" });
  });

  it("tells every agent about them", () => {
    const text = watchmanToolsInstructions("watchman app");
    expect(text).toContain("browser.reload");
    expect(text).toContain("browser.pointer");
    expect(text).toContain('"tab":"<id>"');
  });
});
