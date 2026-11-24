// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
    // The project has no secrets here: every answer passes as it is (`agentTools.ts` reply).
    redact: async (_cwd: string, answer: unknown) => answer,
    openBrowser: vi.fn(async (): Promise<string | null> => "new-tab"),
    wait: vi.fn(async () => {}),
    browser: {
      read: vi.fn(async () => ({ url: "http://localhost:3000/", title: "App", text: "", elements: [] })),
      act: vi.fn(async () => "ok"),
      snapshot: vi.fn(snapshot),
      tabOf: vi.fn((tab: string | undefined) => tab ?? "shown-tab"),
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
    expect(answer).toEqual({ tab: "shown-tab", pictures: [shot("phone"), shot("ipad"), shot("desktop")] });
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

  // Finding 1: the picture is of the tab the page opened in, never the tab shown
  // last, which still has a page. Finding 8: asked once, with one bound in Rust
  // (`snapshot.rs` Moment::budget), not four tries of up to 10 s each.
  it("comes with browser.open, of the tab the page opened in", async () => {
    const { source, host, taken } = fixture(async (tab) => (tab === "new-tab" ? [shot("current")] : [shot("wrong")]));
    const answer = await handleAgentTool(source, "browser.open", { url: "http://localhost:3000" }, host);
    expect(answer).toMatchObject({ opened: true, url: "http://localhost:3000", tab: "new-tab", snapshot: shot("current") });
    expect(taken).toHaveBeenCalledTimes(1);
    expect(taken).toHaveBeenCalledWith("new-tab", [], false, "opened");
  });

  // Finding 1: no picture rather than a wrong one.
  it("is not taken of any tab when browser.open can't say which tab it opened", async () => {
    const { source, host, taken } = fixture(async () => [shot("wrong")]);
    host.openBrowser = vi.fn(async () => null);
    const answer = await handleAgentTool(source, "browser.open", { url: "http://localhost:3000" }, host);
    expect(answer).toMatchObject({ opened: true, url: "http://localhost:3000" });
    expect(answer).not.toHaveProperty("tab");
    expect(answer).not.toHaveProperty("snapshot");
    expect(taken).not.toHaveBeenCalled();
  });

  // Finding 4: Rust waits for what the action started (`snapshot.rs` wait_for_action).
  it.each([
    ["browser.click", { ref: 1 }],
    ["browser.type", { ref: 1, text: "hi" }],
  ])("after %s, waits for what it started", async (action, input) => {
    const { source, host, taken } = fixture(current);
    await handleAgentTool(source, action, input, host);
    expect(taken).toHaveBeenCalledWith(undefined, [], false, "acted");
  });

  it("after browser.read, is of the page as it is", async () => {
    const { source, host, taken } = fixture(current);
    await handleAgentTool(source, "browser.read", {}, host);
    expect(taken).toHaveBeenCalledWith(undefined, [], false, "now");
  });

  it("never fails the action: with no picture to be had it just has none", async () => {
    const { source, host } = fixture(async () => {
      throw new Error("Pictures of a page aren't available on this system yet");
    });
    await expect(handleAgentTool(source, "browser.click", { ref: 1 }, host)).resolves.toEqual({ tab: "shown-tab", result: "ok" });
    const opened = await handleAgentTool(source, "browser.open", { url: "http://localhost:3000" }, host);
    expect(opened).toMatchObject({ opened: true, url: "http://localhost:3000", tab: "new-tab" });
    expect(opened).not.toHaveProperty("snapshot");
  });
});

// Finding 9, on this side of the CLI (`control_cli.rs` validate_tool).
describe("browser.type", () => {
  it("clears a field with empty text", async () => {
    const { source, host } = fixture(async () => []);
    await handleAgentTool(source, "browser.type", { ref: 5, text: "" }, host);
    expect(host.browser.act).toHaveBeenCalledWith(undefined, "type", { ref: 5, selector: undefined, text: "" });
  });
});
