// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  INSTALL_STAMP_KEY,
  isStamp,
  reconcileStamp,
  settleInstallStamp,
  STALE_KEYS,
  STALE_PREFIXES,
} from "./installStamp";

const OLD = "0b9e3c1a-5d2f-4e7a-9c11-3a8f6d2e4b70";
const NEW = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

/** What a window holds: stale state, and the things that must survive. */
const stateOf = () => ({
  "watchman.recentProjects": '[{"path":"/old/project"}]',
  "watchman.projectRailOrder": '["/old/project"]',
  "watchman:tab-group:labels": '{"g":"Old"}',
  "watchman.ciRepairs.v1.abc": '{"id":"abc"}',
  "watchman.colorScheme": "dark",
  "watchman.voice.personalPhrases": '["sleep"]',
  "watchman.chat.v1": '[{"id":"c1","secret-chat-text":"hello"}]',
  "watchman.sounds": "on",
});

describe("install stamp", () => {
  it("adopts a store that has no stamp yet and keeps all of its state", () => {
    const store = memoryStore(stateOf());
    expect(reconcileStamp(NEW, store)).toEqual({ outcome: "first" });
    expect(store.data.size).toBe(Object.keys(stateOf()).length + 1);
    expect(store.data.get(INSTALL_STAMP_KEY)).toBe(NEW);
  });

  // An app update or a repair over the same app data keeps its stamp.
  it("leaves everything alone while the stamps match, as after an update", () => {
    const store = memoryStore({ [INSTALL_STAMP_KEY]: NEW, ...stateOf() });
    const before = new Map(store.data);
    expect(reconcileStamp(NEW, store)).toEqual({ outcome: "same" });
    expect(store.data).toEqual(before);
  });

  // App data removed and reinstalled, the webview's folder kept: the stale project state goes, only that.
  it("clears only the stale project and session state on a proven mismatch", () => {
    const store = memoryStore({ [INSTALL_STAMP_KEY]: OLD, ...stateOf() });
    expect(reconcileStamp(NEW, store)).toEqual({ outcome: "cleared", keys: 4 });
    expect([...store.data.keys()].sort()).toEqual(
      [INSTALL_STAMP_KEY, "watchman.colorScheme", "watchman.voice.personalPhrases", "watchman.chat.v1", "watchman.sounds"].sort(),
    );
    expect(store.data.get(INSTALL_STAMP_KEY)).toBe(NEW);
    expect(reconcileStamp(NEW, store)).toEqual({ outcome: "same" });
  });

  it("clears nothing when the folder's stamp could not be read, and writes no copy", () => {
    for (const bad of [undefined, null, "", "  ", "undefined", "not-a-stamp", 42, OLD.slice(0, 20)]) {
      const store = memoryStore({ [INSTALL_STAMP_KEY]: OLD, ...stateOf() });
      const before = new Map(store.data);
      expect(reconcileStamp(bad, store)).toEqual({ outcome: "unreadable" });
      expect(store.data).toEqual(before);
    }
    const fresh = memoryStore(stateOf());
    expect(reconcileStamp("", fresh)).toEqual({ outcome: "unreadable" });
    expect(fresh.data.has(INSTALL_STAMP_KEY)).toBe(false);
  });

  it("replaces a stored copy that is not a stamp without clearing anything", () => {
    const store = memoryStore({ [INSTALL_STAMP_KEY]: "garbage", ...stateOf() });
    expect(reconcileStamp(NEW, store)).toEqual({ outcome: "adopted" });
    expect(store.data.size).toBe(Object.keys(stateOf()).length + 1);
    expect(store.data.get(INSTALL_STAMP_KEY)).toBe(NEW);
  });

  it("knows what a stamp is", () => {
    expect(isStamp(OLD)).toBe(true);
    expect(isStamp(OLD.toUpperCase())).toBe(true);
    expect(isStamp("")).toBe(false);
    expect(isStamp(undefined)).toBe(false);
  });

  describe("settleInstallStamp", () => {
    const run = (store: ReturnType<typeof memoryStore>, ask: () => Promise<unknown>) => {
      const reload = vi.fn();
      const log = vi.fn();
      return { reload, log, done: settleInstallStamp({ ask, store, reload, log }) };
    };

    it("reloads once for one mismatch, and never again for it", async () => {
      const store = memoryStore({ [INSTALL_STAMP_KEY]: OLD, ...stateOf() });
      const first = run(store, async () => NEW);
      expect(await first.done).toBe(true);
      expect(first.reload).toHaveBeenCalledTimes(1);
      // The page that follows the reload asks again and finds the same stamp.
      const second = run(store, async () => NEW);
      expect(await second.done).toBe(false);
      expect(second.reload).not.toHaveBeenCalled();
      expect(second.log).not.toHaveBeenCalled();
    });

    it("clears nothing and does not reload when the stamp cannot be asked for", async () => {
      const store = memoryStore({ [INSTALL_STAMP_KEY]: OLD, ...stateOf() });
      const before = new Map(store.data);
      for (const ask of [async () => Promise.reject(new Error("no app data yet")), async () => "", async () => undefined]) {
        const attempt = run(store, ask);
        expect(await attempt.done).toBe(false);
        expect(attempt.reload).not.toHaveBeenCalled();
        expect(store.data).toEqual(before);
      }
    });

    it("writes no copy of a stamp it could not read", async () => {
      const store = memoryStore(stateOf());
      const attempt = run(store, async () => Promise.reject(new Error("engine still starting")));
      expect(await attempt.done).toBe(false);
      expect(store.data.has(INSTALL_STAMP_KEY)).toBe(false);
    });

    it("does not reload when the mismatch found nothing stale to drop", async () => {
      const store = memoryStore({ [INSTALL_STAMP_KEY]: OLD, "watchman.colorScheme": "dark" });
      const attempt = run(store, async () => NEW);
      expect(await attempt.done).toBe(false);
      expect(attempt.reload).not.toHaveBeenCalled();
      expect(store.data.get(INSTALL_STAMP_KEY)).toBe(NEW);
      expect(attempt.log).toHaveBeenCalledWith("install.stale_state_cleared", "reason=stamp-mismatch keys=0");
    });

    it("logs one line when it clears, with the reason and the count, never the values", async () => {
      const store = memoryStore({ [INSTALL_STAMP_KEY]: OLD, ...stateOf() });
      const attempt = run(store, async () => NEW);
      await attempt.done;
      expect(attempt.log).toHaveBeenCalledTimes(1);
      const [event, detail] = attempt.log.mock.calls[0] as [string, string];
      expect(event).toBe("install.stale_state_cleared");
      expect(detail).toBe("reason=stamp-mismatch keys=4");
      expect(JSON.stringify(attempt.log.mock.calls)).not.toMatch(/old\/project|secret-chat-text|Old|abc/);
    });

    it("says in the log that the stamp could not be read", async () => {
      const attempt = run(memoryStore(stateOf()), async () => "");
      await attempt.done;
      expect(attempt.log).toHaveBeenCalledWith("install.stamp_unreadable", expect.any(String));
    });
  });

  describe("what is cleared", () => {
    function* sources(dir: URL): Generator<string> {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".backups" || entry.name === "node_modules") continue;
        const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
        if (entry.isDirectory()) yield* sources(child);
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && entry.name !== "installStamp.ts") {
          yield readFileSync(child, "utf8");
        }
      }
    }

    // It reads every source file under src, so like the other whole-tree scans (`noHardcodedAddresses.test.ts`) it has a
    // minute: in the full parallel run the reads took 16.5 s against the 5 s default and failed with nothing wrong in the
    // code (2026-11-22); alone it takes 0.3 s.
    it("lists only keys the app really writes, so a typo cannot hide stale state", () => {
      const code = [...sources(new URL("../../", import.meta.url))].join("\n");
      for (const key of STALE_KEYS) expect(code, key).toContain(`"${key}"`);
      for (const prefix of STALE_PREFIXES) expect(code, prefix).toContain(prefix.slice(0, -1));
    }, 60_000);

    it("keeps settings, taught voice phrases and chats out of it", () => {
      for (const kept of ["watchman.colorScheme", "watchman.voice.personalPhrases", "watchman.chat.v1", "watchman.sounds", "watchman.keybindingOverrides"]) {
        expect(STALE_KEYS).not.toContain(kept);
      }
    });
  });

  it("is checked by the main window before anything else starts", () => {
    const main = readFileSync(new URL("../../main.tsx", import.meta.url), "utf8");
    expect(main).toMatch(/settleInstallStamp\(\)\.then\(\(reloading\) => \{\s*if \(!reloading\) bootDesktop\(\);/);
    const rust = readFileSync(new URL("../../../src-tauri/src/app/app_commands.rs", import.meta.url), "utf8");
    expect(rust).toContain("install_stamp::install_stamp,");
  });
});
