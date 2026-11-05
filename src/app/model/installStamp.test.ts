import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { INSTALL_STAMP_KEY, reconcileStamp } from "./installStamp";

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    clear: () => data.clear(),
  };
}

describe("install stamp", () => {
  it("adopts a store that has no stamp yet and keeps its state", () => {
    const store = memoryStore({ "watchman.recentProjects": "[1]" });
    expect(reconcileStamp("a", store)).toBe("first");
    expect(store.data.get("watchman.recentProjects")).toBe("[1]");
    expect(store.data.get(INSTALL_STAMP_KEY)).toBe("a");
  });

  it("leaves the state alone while the stamps match", () => {
    const store = memoryStore({ [INSTALL_STAMP_KEY]: "a", "watchman.recentProjects": "[1]" });
    expect(reconcileStamp("a", store)).toBe("same");
    expect(store.data.get("watchman.recentProjects")).toBe("[1]");
  });

  it("is checked by the main window before anything else starts", () => {
    const main = readFileSync(new URL("../../main.tsx", import.meta.url), "utf8");
    expect(main).toMatch(/settleInstallStamp\(\)\.then\(\(reloading\) => \{\s*if \(!reloading\) bootDesktop\(\);/);
    const rust = readFileSync(new URL("../../../src-tauri/src/lib.rs", import.meta.url), "utf8");
    expect(rust).toContain("install_stamp::install_stamp,");
  });

  // App data removed and reinstalled, the webview's folder kept: the old recents go.
  it("drops the state of an install whose app data is gone", () => {
    const store = memoryStore({ [INSTALL_STAMP_KEY]: "old", "watchman.recentProjects": "[1]", "notes.draft": "x" });
    expect(reconcileStamp("new", store)).toBe("cleared");
    expect([...store.data.keys()]).toEqual([INSTALL_STAMP_KEY]);
    expect(store.data.get(INSTALL_STAMP_KEY)).toBe("new");
    expect(reconcileStamp("new", store)).toBe("same");
  });
});
