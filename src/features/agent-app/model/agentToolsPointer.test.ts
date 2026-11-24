// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import {
  handleAgentTool,
  watchmanToolsInstructions,
  type AgentToolsHost,
  type BrowserShot,
  type PointerAnswer,
  type Watched,
} from "./agentTools";

/*
 * What a real agent run on the Mac (a pool game, 2026-11-12) lacked: a pointer (it dispatched synthetic
 * events through browser.eval), a reload (browser.reload was "Unknown action"), opening an address in
 * a tab it already had (browser.open refused `tab`, so each reload made a tab), and a way to see motion
 * over time (it had one still picture, and could not tell that a shot had no force).
 */

const shot: BrowserShot = { view: "current", path: "/cache/current.png", width: 1640, height: 884 };
const watched: Watched = {
  frames: [
    { index: 0, atMs: 0, path: "/cache/watch-00.png", width: 1640, height: 884, value: '{"x":10}' },
    { index: 1, atMs: 210, path: "/cache/watch-01.png", width: 1640, height: 884, value: '{"x":42}' },
  ],
  sheet: "/cache/watch-sheet.png",
};

function fixture() {
  const source = newSession("codex", "/tmp/project", "codex:test");
  const browser = {
    pointer: vi.fn(async (): Promise<PointerAnswer> => ({ result: "ok: pointer down at 1,2" })),
    watch: vi.fn(async (): Promise<Watched> => watched),
    reload: vi.fn(async () => "ok"),
    navigate: vi.fn(async () => {}),
    snapshot: vi.fn(async (): Promise<BrowserShot[]> => [shot]),
    tabOf: vi.fn((named: string | undefined) => named ?? "shown-tab"),
  };
  const openBrowser = vi.fn(async (): Promise<string | null> => "new-tab");
  // The project has no secrets here: every answer passes as it is (`agentTools.ts` reply).
  const redact = async (_cwd: string, answer: unknown) => answer;
  const host = { openBrowser, wait: vi.fn(async () => {}), browser, redact } as unknown as AgentToolsHost;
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
      shape: { steps: 20 },
    });
    expect(answer).toMatchObject({ tab: "shown-tab", result: "ok: pointer down at 1,2", snapshot: shot });
  });

  it("makes a shot like a user: a click that is held, and a drag back along a path that is held at the end", async () => {
    const { source, host, browser } = fixture();
    await handleAgentTool(source, "browser.pointer", { type: "click", selector: "#shoot", hold: 800 }, host);
    await handleAgentTool(
      source,
      "browser.pointer",
      { type: "drag", from: { selector: "#cue" }, path: [{ x: 300, y: 500 }, { x: 320, y: 560 }], hold: 1500, duration: 600, steps: 24 },
      host,
    );
    expect(browser.pointer.mock.calls).toEqual([
      [undefined, { action: "click", at: { ref: undefined, selector: "#shoot" }, shape: { hold: 800 } }],
      [
        undefined,
        {
          action: "drag",
          from: { ref: undefined, selector: "#cue" },
          shape: {
            steps: 24,
            path: [
              { x: 300, y: 500 },
              { x: 320, y: 560 },
            ],
            hold: 1500,
            duration: 600,
          },
        },
      ],
    ]);
  });

  it("takes a picture once the pointer is released, clicked or dragged, not after each press or move", async () => {
    const { source, host, browser } = fixture();
    await handleAgentTool(source, "browser.pointer", { type: "down", x: 1, y: 1 }, host);
    await handleAgentTool(source, "browser.pointer", { type: "move", x: 2, y: 2 }, host);
    expect(browser.snapshot).not.toHaveBeenCalled();
    await handleAgentTool(source, "browser.pointer", { type: "up", x: 2, y: 2 }, host);
    await handleAgentTool(source, "browser.pointer", { type: "click", x: 2, y: 2 }, host);
    expect(browser.snapshot).toHaveBeenCalledTimes(2);
  });

  it("watches what happens right after, in the same call, and gives those pictures instead of one", async () => {
    const { source, host, browser } = fixture();
    browser.pointer.mockResolvedValueOnce({ result: "ok: pointer up at 5,6", watched });
    const answer = (await handleAgentTool(
      source,
      "browser.pointer",
      { type: "up", x: 5, y: 6, watch: { frames: 10, every: 150, sample: "JSON.stringify(ball)" } },
      host,
    )) as Record<string, unknown>;
    const asked = browser.pointer.mock.calls[0]![1] as { watch: unknown; devUrl?: string };
    expect(asked.watch).toEqual({ frames: 10, every: 150, sample: "JSON.stringify(ball)" });
    expect(answer.watched).toEqual(watched);
    expect(String(answer.note)).toContain("sheet");
    expect(browser.snapshot).not.toHaveBeenCalled();
  });

  it("says why there are no pictures when the watch could not be taken, and still gives the picture of the result", async () => {
    const { source, host, browser } = fixture();
    browser.pointer.mockResolvedValueOnce({ result: "ok: clicked at 1,1 held 0 ms", watchError: "That page is somewhere else." });
    const answer = await handleAgentTool(source, "browser.pointer", { type: "click", x: 1, y: 1, watch: { sample: "x" } }, host);
    expect(answer).toMatchObject({ watchError: "That page is somewhere else.", snapshot: shot });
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
    browser.pointer.mockResolvedValueOnce({ result: `ambiguous:${JSON.stringify(candidates)}` });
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
    [{ type: "down", x: 1, y: 1, hold: 10 }],
    [{ type: "click", x: 1, y: 1, hold: 5001 }],
    [{ type: "click", x: 1, y: 1, path: [] }],
    [{ type: "drag" }],
    [{ type: "drag", from: { x: 1, y: 1 } }],
    [{ type: "drag", x: 1, y: 1, from: { x: 1, y: 1 }, to: { x: 2, y: 2 } }],
    [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, steps: 0 }],
    [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, steps: 61 }],
    [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, duration: 0 }],
    [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, hold: 5001 }],
    [{ type: "drag", from: { x: 1, y: 1 }, path: [{ x: 1 }] }],
    [{ type: "drag", from: { x: 1, y: 1 }, path: [{ x: 1, y: 1, z: 1 }] }],
    [{ type: "drag", from: { x: 1, y: 1 }, path: [{ x: -1, y: 1 }] }],
    [{ type: "drag", from: { x: 1, y: 1 }, path: "x" }],
    [{ type: "drag", from: { x: 1, y: 1, tab: "t" }, to: { x: 2, y: 2 } }],
    [{ type: "drag", from: "#a", to: { x: 2, y: 2 } }],
    [{ type: "up", x: 1, y: 1, watch: 3 }],
    [{ type: "up", x: 1, y: 1, watch: { frames: 1 } }],
    [{ type: "up", x: 1, y: 1, watch: { frames: 21 } }],
    [{ type: "up", x: 1, y: 1, watch: { every: 49 } }],
    [{ type: "up", x: 1, y: 1, watch: { frames: 20, every: 2000 } }],
    [{ type: "up", x: 1, y: 1, watch: { sample: " " } }],
    [{ type: "up", x: 1, y: 1, watch: { speed: 2 } }],
  ])("refuses %j before it is sent", async (input) => {
    const { source, host, browser } = fixture();
    await expect(handleAgentTool(source, "browser.pointer", input, host)).rejects.toThrow();
    expect(browser.pointer).not.toHaveBeenCalled();
  });
});

describe("browser.watch", () => {
  it("gives pictures over time, with the sheet and what was sampled, of the tab it is given", async () => {
    const { source, host, browser } = fixture();
    const answer = (await handleAgentTool(
      source,
      "browser.watch",
      { tab: "t1", frames: 12, every: 250, sample: "JSON.stringify(ball)" },
      host,
    )) as Record<string, unknown>;
    expect(browser.watch).toHaveBeenCalledWith("t1", { frames: 12, every: 250, sample: "JSON.stringify(ball)" }, undefined);
    expect(answer).toMatchObject({ tab: "t1", watched });
    expect(String(answer.note)).toContain("atMs");
  });

  it("asks for the defaults with nothing given", async () => {
    const { source, host, browser } = fixture();
    await handleAgentTool(source, "browser.watch", {}, host);
    expect(browser.watch).toHaveBeenCalledWith(undefined, {}, undefined);
  });

  it.each([[{ frames: 1 }], [{ frames: 21 }], [{ frames: "8" }], [{ every: 10 }], [{ frames: 20, every: 1500 }], [{ sample: "" }], [{ views: "all" }]])(
    "refuses %j before it is sent",
    async (input) => {
      const { source, host, browser } = fixture();
      await expect(handleAgentTool(source, "browser.watch", input, host)).rejects.toThrow();
      expect(browser.watch).not.toHaveBeenCalled();
    },
  );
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
    // In the session's own place: its working folder goes with it (agentTools.ts browser.open).
    expect(openBrowser).toHaveBeenCalledWith("http://localhost:5173", source.worktreeCwd ?? source.cwd);
    expect(browser.navigate).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ opened: true, tab: "new-tab" });
  });
});

describe("what every agent is told", () => {
  const text = watchmanToolsInstructions("watchman app");

  it("names the new actions and how to use them", () => {
    for (const wanted of ["browser.reload", "browser.pointer", "browser.watch", '"tab":"<id>"', '"hold":800', '"path"', '"watch"', "sheet"]) {
      expect(text, wanted).toContain(wanted);
    }
  });

  it("tells an agent to use what it built like a user, check it over time, and say what it could not verify", () => {
    expect(text).toContain("USE IT LIKE A USER");
    expect(text).toContain("browser.watch");
    expect(text).toContain("Never call something done that you could not check");
    expect(text).toContain("say what you could not verify");
    expect(text).toContain("write down what works and what does not");
  });
});

// THE OWNER'S RULE (2026-11-22): every answer says what happened, where, and what to do next.
describe("the pointer, watch and navigation answers explain themselves", () => {
  it("browser.open into a tab says no new tab was made, and how to see the page", async () => {
    const { source, host } = fixture();
    const answer = (await handleAgentTool(source, "browser.open", { url: "http://localhost:5173/about", tab: "t3" }, host)) as Record<string, string>;
    expect(answer.what).toBe('Went to http://localhost:5173/about in tab "t3", the tab you already had. No new tab was made.');
    expect(answer.next).toContain('browser.look {"tab":"t3","views":"all"}');
  });

  it("browser.pointer says what it sent and, for a finished gesture, where the picture is", async () => {
    const { source, host } = fixture();
    const click = (await handleAgentTool(source, "browser.pointer", { type: "click", selector: "canvas" }, host)) as Record<string, string>;
    expect(click.what).toBe('Sent a pointer "click" to the page in tab "shown-tab", as a user\'s mouse would.');
    expect(click.next).toContain('The page after it is in "snapshot"');
    const down = (await handleAgentTool(source, "browser.pointer", { type: "down", selector: "canvas" }, host)) as Record<string, string>;
    expect(down.next).toContain('finish with {"type":"up"}');
  });

  it("browser.pointer with a watch points at the pictures under watched", async () => {
    const { source, host, browser } = fixture();
    browser.pointer.mockResolvedValueOnce({ result: "ok: drag", watched });
    const answer = (await handleAgentTool(
      source,
      "browser.pointer",
      { type: "drag", from: { x: 1, y: 2 }, to: { x: 30, y: 40 }, watch: { frames: 2, every: 200 } },
      host,
    )) as Record<string, string>;
    expect(answer.next).toContain('pictures under "watched"');
  });

  it("browser.watch says what it took and what to do if nothing moved", async () => {
    const { source, host } = fixture();
    const answer = (await handleAgentTool(source, "browser.watch", { frames: 2, every: 200 }, host)) as Record<string, string>;
    expect(answer.what).toBe('Took pictures of the page in tab "shown-tab" over time, to see motion.');
    expect(answer.next).toContain("browser.console");
  });
});
