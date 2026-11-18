// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<[string, unknown]> = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    calls.push([command, args]);
  }),
}));
vi.mock("../../../platform/tauri/platform", () => ({ IS_WIN: true }));

// The owner, 2026-10-29: "the pet still does one thing, running": agents at
// work outside Watchman were counted in "N working" but given no pet.
describe("the bar's pets", () => {
  it("gives the agents outside Watchman a pet each, named by their folder, after Watchman's own", async () => {
    const { barPets, BAR_PETS_MAX } = await import("./minibar");
    const own = [{ id: "w1", title: "Fix login", doing: "Editing", done: false }];
    const pets = barPets(own, [
      { sessionId: "c1", cwd: "D:\\Projects\\watchman\\", doing: "Reading" },
      { sessionId: "w1", cwd: "D:/x", doing: "Thinking" },
      { sessionId: "c2", cwd: "/home/r/site", doing: "" },
    ]);
    expect(pets).toEqual([
      own[0],
      { id: "c1", title: "watchman", doing: "Reading", done: false },
      { id: "c2", title: "site", doing: "Thinking", done: false },
    ]);
    const many = Array.from({ length: 6 }, (_, i) => ({ sessionId: `s${i}`, cwd: "/p", doing: "Editing" }));
    expect(barPets([], many)).toHaveLength(BAR_PETS_MAX);
  });

  // PARITY ROW 24 (2026-11-17): a Codex chat at work outside Watchman gets its pet too. Fails if one with no
  // folder is named for Claude Code.
  it("names an outside agent with no folder by its own CLI", async () => {
    const { barPets } = await import("./minibar");
    expect(barPets([], [{ sessionId: "x", cwd: "", doing: "Typing", harness: "codex" }])).toEqual([
      { id: "x", title: "Codex", doing: "Typing", done: false },
    ]);
    expect(barPets([], [{ sessionId: "c", cwd: "", doing: "", harness: "claude" }])[0].title).toBe("Claude Code");
  });
});

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  calls.length = 0;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

const model = () => import("./minibar");

describe("the bar's word beside its name", () => {
  const voice = (state: "idle" | "thinking" | "running" | "writing", status: string) => ({ state, status, muted: false, speaking: state === "running" });
  const none = { working: 0, doing: "" };

  it("says what voice mode is doing while it works, never idle", async () => {
    const { barLabel } = await model();
    expect(barLabel(none, voice("thinking", "Thinking"))).toBe("Thinking");
    expect(barLabel(none, voice("running", "Speaking — tap to interrupt"))).toBe("Speaking");
    expect(barLabel(none, voice("writing", "Writing what you said"))).toBe("Writing what you said");
    expect(barLabel({ working: 1, doing: "Editing" }, voice("thinking", "Thinking"))).toBe("Thinking");
  });

  it("says what the busy session is doing, or how many are busy", async () => {
    const { barLabel } = await model();
    expect(barLabel({ working: 1, doing: "Typing" }, null)).toBe("Typing");
    expect(barLabel({ working: 1, doing: "Typing" }, voice("idle", "Listening"))).toBe("Typing");
    expect(barLabel({ working: 1, doing: "" }, null)).toBe("Working");
    expect(barLabel({ working: 3, doing: "" }, null)).toBe("3 working");
  });

  it("counts a Claude Code chat at work outside Watchman, saying what it is doing", async () => {
    const { barLabel } = await model();
    const away = (doing: string) => ({ sessionId: doing, cwd: "D:\\work", doing });
    expect(barLabel(none, null, [away("Running a command")])).toBe("Running a command");
    expect(barLabel(none, voice("idle", "Listening"), [away("Typing")])).toBe("Typing");
    expect(barLabel({ working: 1, doing: "Editing" }, null, [away("Typing")])).toBe("2 working");
    expect(barLabel(none, null, [away("Typing"), away("Reading")])).toBe("2 working");
    expect(barLabel(none, voice("thinking", "Thinking"), [away("Typing")])).toBe("Thinking");
  });

  it("is idle only when nothing is going on, and listening while voice mode waits", async () => {
    const { barLabel } = await model();
    expect(barLabel(none, null)).toBe("Idle");
    expect(barLabel(none, voice("idle", "Listening"))).toBe("Listening");
    expect(barLabel(none, voice("idle", "Muted"))).toBe("Muted");
  });
});

describe("the floating bar", () => {
  it("is on by default and remembers being turned off", async () => {
    const { loadMinimizeToBar, saveMinimizeToBar } = await model();
    expect(loadMinimizeToBar()).toBe(true);
    saveMinimizeToBar(false);
    expect(loadMinimizeToBar()).toBe(false);
  });

  it("opens where the owner left it, or at its default place before they move it", async () => {
    const { goToBar, saveBarPosition } = await model();
    await goToBar();
    expect(calls.at(-1)).toEqual(["minibar_show", { x: null, y: null }]);
    saveBarPosition(40.4, 900.6);
    await goToBar();
    expect(calls.at(-1)).toEqual(["minibar_show", { x: 40, y: 901 }]);
  });

  it("reads a broken saved place as none", async () => {
    kept.set("watchman.minibarPosition", "{oops");
    const { loadBarPosition } = await model();
    expect(loadBarPosition()).toBeNull();
  });

  it("brings the workspace back from the bar", async () => {
    const { restoreFromBar } = await model();
    await restoreFromBar();
    expect(calls.at(-1)).toEqual(["minibar_restore", undefined]);
  });
});
