// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// Tests `engineGate.ts`, and what `main.tsx` bootDesktop waits on before it renders.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiName, loadingText, percentReady, whenMemoryReady, type EngineReady } from "./engineGate";

const state = (over: Partial<EngineReady>): EngineReady => ({ ready: false, waiting: ["/a", "/b"], total: 3, overdue: false, ...over });

/**
 * No engine step, no models, and no easing: these tests look at the check itself, each real value at once.
 * Spec change (2026-11-10): "no models" is an engine that lists none (`[]`); `null`, a model list that
 * could not be read, now keeps the gate waiting (`a model list that could not be read never opens the app`).
 */
const plain = { easeMs: 0, askEngine: async () => null, askModels: async () => [] };

const flush = () => new Promise<void>((done) => setTimeout(done, 0));
const statusText = () => document.getElementById("boot-splash-status")?.textContent;
const openButton = () => document.getElementById("boot-splash-open") as HTMLButtonElement;

/**
 * A gate the test moves one round at a time: `answers` in turn, the last repeating,
 * and no further round until `next()`. So a state stays on screen long enough to
 * look at, and a gate that never settles is stopped by the test that made it.
 */
function gate(answers: EngineReady[]) {
  let at = 0;
  let wake: (() => void) | null = null;
  let settled = false;
  let last: EngineReady | null = null;
  const ask = vi.fn(async () => {
    last = answers[Math.min(at++, answers.length - 1)];
    return last;
  });
  // Only a round still waiting is held; the wave at the end runs through.
  const hold = () => (last?.ready ? Promise.resolve() : new Promise<void>((go) => (wake = go)));
  const done = whenMemoryReady(ask, hold, plain).then(() => {
    settled = true;
  });
  return {
    ask,
    done,
    isSettled: () => settled,
    next: async () => {
      wake?.();
      wake = null;
      await flush();
    },
  };
}

describe("the app waits for memory (engineGate.ts)", () => {
  beforeEach(() => {
    document.body.innerHTML = `<div id="boot-splash"><div id="boot-ring"></div><div id="boot-ring-percent"></div><p id="boot-splash-status"></p><button id="boot-splash-open" hidden></button></div>`;
  });

  const lit = () => document.querySelectorAll(".boot-ring-active").length;
  const percentShown = () => document.getElementById("boot-ring-percent")?.textContent;
  const checking = () => document.getElementById("boot-splash")?.classList.contains("boot-checking");

  it("settles only when every API has answered, and shows the real count until then", async () => {
    const g = gate([state({}), state({ waiting: ["/v1/memory/b"] }), state({ ready: true, waiting: [] })]);
    await flush();
    // SPEC CHANGED (the owner, 2026-11-21): one line like code running, what is happening and which step of how many.
    expect(statusText()).toBe("checking a… 5/6");
    // Every step is an equal share: the 3 start stages (behind it, no health check is
    // waiting) and the 3 APIs = 6 steps; 4 are done. SPEC CHANGED 2026-11-10 (found
    // 2026-11-11, when this file first ran on the Mac): `plain` answers an engine that lists
    // no models (`[]`), which adds no step; before, an unread list counted the 5 listed models.
    expect(percentShown(), "4 of 6 steps").toBe("66%");
    expect(lit(), "66% of the ring").toBe(39);
    expect(checking(), "the ring shows, not the logo").toBe(true);
    expect(g.isSettled(), "two APIs still waiting").toBe(false);

    await g.next();
    expect(statusText()).toBe("checking b… 6/6");
    expect(percentShown(), "5 of 6 steps").toBe("83%");
    expect(g.isSettled(), "one API still waiting").toBe(false);

    await g.next();
    await g.done;
    expect(g.isSettled()).toBe(true);
    expect(g.ask).toHaveBeenCalledTimes(3);
  });

  it("runs the green wave at 100%, then gives the screen back to the logo", async () => {
    const seen: string[] = [];
    let at = 0;
    const answers = [state({}), state({ ready: true, waiting: [] })];
    await whenMemoryReady(
      async () => answers[Math.min(at++, 1)],
      async () => {
        seen.push(`${percentShown()}|${statusText()}|${document.querySelectorAll(".boot-ring-done").length}`);
      },
      plain,
    );
    const wave = seen.filter((s) => s.startsWith("100%|All good|"));
    expect(wave.length, "one step per line, and the pause after").toBe(61);
    expect(wave[0]).toBe("100%|All good|1");
    expect(wave[59]).toBe("100%|All good|60");
    expect(checking(), "the logo is back for the app's own loading").toBe(false);
    expect(statusText()).toBe("");
  });

  it("goes straight to the logo when memory is already up", async () => {
    await whenMemoryReady(async () => state({ ready: true, waiting: [] }), async () => undefined, plain);
    expect(document.querySelectorAll(".boot-ring-done").length, "no check to show").toBe(0);
    expect(checking()).toBe(false);
    expect(percentShown()).toBe("");
  });

  it("names an API by its last word, and counts the percent from what answered", () => {
    expect(apiName("/v1/memory/user/profile")).toBe("profile");
    expect(apiName("/v1/owner/proxy?x=1")).toBe("proxy");
    // 3 stages + 4 APIs + 5 models = 12 steps, 6 done.
    expect(percentReady(state({ waiting: ["/a"], total: 4 }))).toBe(50);
    expect(percentReady(state({ waiting: [], total: 0 }))).toBe(100);
    expect(percentReady(state({ ready: true, waiting: [] }))).toBe(100);
  });

  it("a model list that could not be read never opens the app: it is asked again until every model is in place", async () => {
    // The Mac's clean install, 2026-11-10: one status request ran out while the new engine was busy,
    // and the app opened with three models still downloading.
    const ready = { id: "voice", label: "The voice model", download: { state: "ready", receivedBytes: 1, totalBytes: 1 } };
    const coming = { ...ready, download: { state: "downloading", receivedBytes: 1, totalBytes: 2 } };
    const reads = [null, null, [coming], [ready]] as const;
    let at = 0;
    const askModels = vi.fn(async () => {
      const r = reads[Math.min(at++, reads.length - 1)];
      if (r === null) throw new Error("the request ran out");
      return r as never;
    });
    let settled = false;
    // Each look waits a real tick, as the app's own pause does: with a pause that returned at
    // once the gate ran through all four answers before the test could look (found 2026-11-11).
    const done = whenMemoryReady(async () => state({ ready: true, waiting: [] }), flush, { ...plain, askModels: async () => askModels().catch(() => null) }).then(() => {
      settled = true;
    });
    for (let i = 0; i < 20 && askModels.mock.calls.length < 3; i += 1) await flush();
    expect(settled, "two unread lists and a model still downloading: still waiting").toBe(false);
    expect(Number.parseInt(percentShown() ?? "0", 10)).toBeLessThan(100);
    await done;
    expect(askModels.mock.calls.length, "it opened only once every model was in place").toBe(4);
  });

  it("never opens by itself while memory is down", async () => {
    const g = gate([state({ overdue: true })]);
    await flush();
    for (let round = 0; round < 6; round += 1) await g.next();
    expect(g.ask.mock.calls.length).toBeGreaterThan(5);
    expect(g.isSettled(), "overdue only says so").toBe(false);
    openButton().click();
    await g.done;
  });

  it("names what is not answering when overdue, and the button opens anyway", async () => {
    const g = gate([state({}), state({ overdue: true })]);
    await flush();
    expect(openButton().hidden, "hidden before it is overdue").toBe(true);

    await g.next();
    expect(openButton().hidden).toBe(false);
    expect(statusText()).toBe("Memory isn't answering: a, b. Still trying.");
    expect(g.isSettled(), "only the owner's press opens it").toBe(false);

    openButton().click();
    await g.done;
    expect(g.isSettled()).toBe(true);
  });

  it("keeps the button away until it is overdue", async () => {
    const g = gate([state({}), state({ ready: true, waiting: [] })]);
    await flush();
    await g.next();
    await g.done;
    expect(openButton().hidden).toBe(true);
  });

  it("stops asking once the owner opened anyway", async () => {
    const g = gate([state({ overdue: true })]);
    await flush();
    openButton().click();
    await g.done;
    const asked = g.ask.mock.calls.length;
    await g.next();
    await g.next();
    expect(g.ask.mock.calls.length).toBe(asked);
  });

  it("opens rather than hold the app shut when the command cannot be asked", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await whenMemoryReady(
      async () => {
        throw new Error("no such command");
      },
      undefined,
      plain,
    );
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });

  it("says all good once ready", () => {
    expect(loadingText(state({ ready: true, waiting: [] }))).toBe("All good");
  });
});
