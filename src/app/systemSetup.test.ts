// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<[string, unknown]> = [];
const engine = { enabled: false, refuse: false };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    calls.push([command, args]);
    if (command === "autostart_enabled") return engine.enabled;
    if (command === "autostart_set" && engine.refuse) throw new Error("debug build");
    return undefined;
  }),
}));
const notifications = { saved: [] as boolean[], asked: 0 };
vi.mock("../features/notifications/model/notifications", () => ({
  saveNotificationsEnabled: (on: boolean) => {
    notifications.saved.push(on);
    kept.set("watchman.notifications", on ? "1" : "0");
  },
  requestNotificationPermission: async () => {
    notifications.asked += 1;
    return "granted";
  },
}));
vi.mock("../platform/tauri/platform", () => ({ IS_MAC: false }));
/** Sends a status as the desktop's `memory-engine-status` event would; set by the mocked listener. */
let emit: ((status: unknown) => void) | null = null;
vi.mock("../features/account/model/engineHost", async (actual) => {
  const real = await actual<typeof import("../features/account/model/engineHost")>();
  return {
    ...real,
    fetchEngineHostStatus: async () => null,
    onEngineHostStatus: async (handler: (status: unknown) => void) => {
      emit = (status) => handler(real.parseEngineHostStatus(status));
      return () => undefined;
    },
  };
});
const cards = { reported: [] as Array<[string, string, string]>, cleared: [] as string[] };
vi.mock("../features/notifications/model/errorNotices", () => ({
  reportError: (key: string, title: string, detail: string) => void cards.reported.push([key, title, detail]),
  clearError: (key: string) => void cards.cleared.push(key),
}));

let kept: Map<string, string>;

beforeEach(() => {
  kept = new Map();
  calls.length = 0;
  engine.enabled = false;
  engine.refuse = false;
  notifications.saved = [];
  notifications.asked = 0;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
  vi.stubGlobal("navigator", {});
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());

const setup = async () => (await import("./systemSetup")).runSystemSetup();

describe("the first launch's system setup", () => {
  it("starts Watchman with the computer and turns notifications on, asking the system", async () => {
    await setup();
    expect(calls).toContainEqual(["autostart_set", { on: true }]);
    expect(notifications.saved).toEqual([true]);
    expect(notifications.asked).toBe(1);
  });

  it("runs once: a second launch asks nothing", async () => {
    await setup();
    calls.length = 0;
    await setup();
    expect(calls).toEqual([]);
    expect(notifications.asked).toBe(1);
  });

  it("leaves notifications the owner already switched off", async () => {
    kept.set("watchman.notifications", "0");
    await setup();
    expect(notifications.saved).toEqual([]);
    expect(notifications.asked).toBe(0);
  });

  it("does not register again when it already starts with the computer", async () => {
    engine.enabled = true;
    await setup();
    expect(calls.some(([command]) => command === "autostart_set")).toBe(false);
  });

  it("still sets up notifications when starting with the computer is refused", async () => {
    engine.refuse = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await setup();
    warn.mockRestore();
    expect(notifications.saved).toEqual([true]);
  });

  it("tries starting with the computer again at the next launch after a refusal", async () => {
    engine.refuse = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await setup();
    warn.mockRestore();
    engine.refuse = false;
    calls.length = 0;
    await setup();
    expect(calls).toContainEqual(["autostart_set", { on: true }]);
    expect(notifications.asked).toBe(1);
  });

  it("registers an install whose one-time setup already ran without it", async () => {
    kept.set("watchman.systemSetup", "1");
    await setup();
    expect(calls).toContainEqual(["autostart_set", { on: true }]);
    expect(notifications.asked).toBe(0);
  });

  it("never overrides the owner switching it off in Settings", async () => {
    kept.set("watchman.systemSetup", "1");
    (await import("./systemSetup")).saveAutostartChoice(false);
    await setup();
    expect(calls).toEqual([]);
  });
});

describe("the engine's launch setup, watched", () => {
  const status = (stage: string, steps: Array<{ step: string; label: string; status: string; detail: string }>) => ({ stage, steps });
  const modFailed = { step: "claude-plugin:.claude", label: "Claude mod (.claude)", status: "failed", detail: "marketplace add: JSON Parse error" };

  it("names a step that failed once the pass is done, and clears the card on a clean pass", async () => {
    emit = null;
    cards.reported = [];
    cards.cleared = [];
    await (await import("./systemSetup")).watchEngineSetup();
    await vi.waitFor(() => expect(emit).not.toBeNull());

    emit!(status("provisioning", [modFailed]));
    expect(cards.reported).toEqual([]);

    emit!(status("ready", [{ step: "hooks:codex", label: "Codex hooks", status: "ok", detail: "wired" }, modFailed]));
    expect(cards.reported).toEqual([
      [
        "engine:setup",
        "An agent was not fully connected to Incord",
        {
          say: "Some of your coding agents are not set up to work with Incord yet. Open Settings, then Account, to see each step and fix it.",
          details: "Claude mod (.claude): marketplace add: JSON Parse error",
        },
      ],
    ]);

    emit!(status("ready", [{ step: "claude-plugin:.claude", label: "Claude mod (.claude)", status: "ok", detail: "installed" }]));
    expect(cards.cleared).toEqual(["engine:setup"]);
  });
});
