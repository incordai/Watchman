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
});
