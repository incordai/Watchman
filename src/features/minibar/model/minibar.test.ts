import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<[string, unknown]> = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    calls.push([command, args]);
  }),
}));
vi.mock("../../../platform/tauri/platform", () => ({ IS_WIN: true }));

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
