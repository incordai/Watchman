// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { applyRemotePrefs, isSyncedPrefKey, resetPrefsSyncForTests } from "./prefsSync";

afterEach(() => {
  resetPrefsSyncForTests();
  vi.unstubAllGlobals();
});

describe("desktop-mobile synced preferences", () => {
  it("syncs settings keys while excluding device-local tokens and UI chrome", () => {
    expect(isSyncedPrefKey("watchman.maskPrivate")).toBe(true);
    expect(isSyncedPrefKey("watchman.heartbeatMinutes")).toBe(true);
    expect(isSyncedPrefKey("watchman.designModels.v1")).toBe(true);
    expect(isSyncedPrefKey("watchman.research")).toBe(true);
    expect(isSyncedPrefKey("watchman.spaces.v1")).toBe(true);
    expect(isSyncedPrefKey("watchman.defaultModel.claude")).toBe(true);

    expect(isSyncedPrefKey("watchman.web.token")).toBe(false);
    expect(isSyncedPrefKey("watchman.link.secret")).toBe(false);
    expect(isSyncedPrefKey("watchman.orchestrationHostId")).toBe(false);
    expect(isSyncedPrefKey("watchman.settingsSection")).toBe(false);
    expect(isSyncedPrefKey("other.app.key")).toBe(false);
  });

  it("applies incoming remote preference updates and ignores disallowed keys", () => {
    const store = new Map<string, string>();
    const dispatched: string[] = [];
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    vi.stubGlobal("window", {
      localStorage: fakeStorage,
      dispatchEvent: (ev: Event) => {
        dispatched.push(ev.type);
        return true;
      },
    });

    const changed = applyRemotePrefs({
      "watchman.maskPrivate": "0",
      "watchman.heartbeatMinutes": "15",
      "watchman.web.token": "should-be-ignored",
    });

    expect(changed).toBe(2);
    expect(store.get("watchman.maskPrivate")).toBe("0");
    expect(store.get("watchman.heartbeatMinutes")).toBe("15");
    expect(store.has("watchman.web.token")).toBe(false);
    expect(dispatched).toContain("watchman:maskemailschange");
    expect(dispatched).toContain("watchman:agent-settings-change");

    const removed = applyRemotePrefs({ "watchman.heartbeatMinutes": null });
    expect(removed).toBe(1);
    expect(store.has("watchman.heartbeatMinutes")).toBe(false);
  });
});
