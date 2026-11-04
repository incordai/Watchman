import { describe, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import { AGENT_TOOL_ACTIONS, handleAgentTool, type AgentToolsHost, type BrowserShot } from "./agentTools";

/*
 * Pictures of a Watchman Browser page for the agent (the owner, 2026-11-04: so it
 * checks phone, iPad and desktop here, and doesn't need Playwright or even a call).
 */

const shot = (view: string): BrowserShot => ({ view, path: `/cache/${view}.png`, width: 390, height: 844 });

function fixture(snapshot: AgentToolsHost["browser"]["snapshot"]) {
  const source = newSession("codex", "/tmp/project", "codex:test");
  const host = {
    openBrowser: vi.fn(async () => {}),
    wait: vi.fn(async () => {}),
    browser: {
      read: vi.fn(async () => ({ url: "http://localhost:3000/", title: "App", text: "", elements: [] })),
      act: vi.fn(async () => "ok"),
      snapshot: vi.fn(snapshot),
    },
  } as unknown as AgentToolsHost;
  return { source, host, taken: host.browser.snapshot as ReturnType<typeof vi.fn> };
}

describe("browser.snapshot", () => {
  it("is an action an agent may call", () => {
    expect(AGENT_TOOL_ACTIONS).toContain("browser.snapshot");
  });

  it("takes phone, iPad and desktop for all", async () => {
    const { source, host, taken } = fixture(async (_tab, views) => views.map(shot));
    const answer = await handleAgentTool(source, "browser.snapshot", { views: "all" }, host);
    expect(taken).toHaveBeenCalledWith(undefined, ["phone", "ipad", "desktop"], false);
    expect(answer).toEqual({ pictures: [shot("phone"), shot("ipad"), shot("desktop")] });
  });

  it("takes the views named, and the whole page when asked", async () => {
    const { source, host, taken } = fixture(async (_tab, views) => views.map(shot));
    await handleAgentTool(source, "browser.snapshot", { tab: "t1", views: ["ipad-landscape"], full: true }, host);
    expect(taken).toHaveBeenCalledWith("t1", ["ipad-landscape"], true);
  });

  it("with no views, takes the page as it is on screen", async () => {
    const { source, host, taken } = fixture(async () => [shot("current")]);
    await handleAgentTool(source, "browser.snapshot", {}, host);
    expect(taken).toHaveBeenCalledWith(undefined, [], false);
  });

  it.each([{ views: "phone" }, { views: ["watch"] }, { views: 3 }, { full: "yes" }])("refuses %j", async (input) => {
    const { source, host, taken } = fixture(async () => []);
    await expect(handleAgentTool(source, "browser.snapshot", input, host)).rejects.toThrow();
    expect(taken).not.toHaveBeenCalled();
  });

  it("says why when the page can't be drawn", async () => {
    const { source, host } = fixture(async () => {
      throw new Error("Pictures of a page aren't available on this system yet");
    });
    await expect(handleAgentTool(source, "browser.snapshot", {}, host)).rejects.toThrow("aren't available");
  });
});

describe("browser.pick", () => {
  it("gives the picker's details for a named element, marked as page data", async () => {
    const { source, host } = fixture(async () => []);
    const element = { element: { tag: "a", selector: "nav a" } };
    host.browser.pick = vi.fn(async () => element);
    const answer = (await handleAgentTool(source, "browser.pick", { selector: "nav a" }, host)) as Record<string, unknown>;
    expect(host.browser.pick).toHaveBeenCalledWith(undefined, { selector: "nav a" });
    expect(answer.element).toEqual(element);
    expect(answer.note).toEqual(expect.stringContaining("data"));
  });

  it("needs to know which element", async () => {
    const { source, host } = fixture(async () => []);
    host.browser.pick = vi.fn(async () => ({}));
    await expect(handleAgentTool(source, "browser.pick", {}, host)).rejects.toThrow();
    expect(host.browser.pick).not.toHaveBeenCalled();
  });
});

describe("the picture that comes back on its own", () => {
  const current = async () => [shot("current")];

  it.each([
    ["browser.read", {}],
    ["browser.click", { ref: 1 }],
    ["browser.type", { ref: 1, text: "hi" }],
  ])("comes with %s", async (action, input) => {
    const { source, host } = fixture(current);
    const answer = (await handleAgentTool(source, action, input, host)) as { snapshot?: BrowserShot };
    expect(answer.snapshot).toEqual(shot("current"));
  });

  it("comes with browser.open once the new tab exists", async () => {
    let asked = 0;
    const { source, host } = fixture(async () => {
      asked += 1;
      if (asked < 3) throw new Error("No Watchman Browser page is open.");
      return [shot("current")];
    });
    const answer = await handleAgentTool(source, "browser.open", { url: "http://localhost:3000" }, host);
    expect(answer).toEqual({ opened: true, url: "http://localhost:3000", snapshot: shot("current") });
    expect(asked).toBe(3);
  });

  it("never fails the action: with no picture to be had it just has none", async () => {
    const { source, host } = fixture(async () => {
      throw new Error("Pictures of a page aren't available on this system yet");
    });
    await expect(handleAgentTool(source, "browser.click", { ref: 1 }, host)).resolves.toEqual({ result: "ok" });
    await expect(handleAgentTool(source, "browser.open", { url: "http://localhost:3000" }, host)).resolves.toEqual({
      opened: true,
      url: "http://localhost:3000",
    });
  });
});
