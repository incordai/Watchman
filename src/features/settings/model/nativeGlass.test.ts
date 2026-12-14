// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  activateWindowAppearance,
  applyThemePreference,
  syncNativeGlass,
} from "./appearance";

const platform = vi.hoisted(() => ({ isLinux: false }));
vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../platform/tauri/platform")
  >()),
  get IS_LINUX() {
    return platform.isLinux;
  },
}));

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));

const setTheme = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/window")>()),
  getCurrentWindow: () => ({ setTheme }),
}));

const BODY_GLASS_KEY = "watchman.bodyGlass";

function hasGlass() {
  return document.documentElement.classList.contains("has-native-glass");
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  setTheme.mockReset();
  setTheme.mockResolvedValue(undefined);
  platform.isLinux = false;
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.style.cssText = "";
  // The real token, so the tests below exercise the deferred window call rather
  // than an unparseable duration that would collapse it to zero.
  document.documentElement.style.setProperty(
    "--motion-feedback-duration",
    "120ms",
  );
});

describe("native glass", () => {
  it("turns glass on and marks the page translucent in dark mode", async () => {
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));
    expect(invoke).toHaveBeenCalledWith(
      "set_window_glass_enabled",
      expect.objectContaining({ enabled: true }),
    );
  });

  // The owner, 2026-10-25: "When I change to the light colour, the
  // transparency of the UI is gone."
  it("keeps the window glass on in the light theme", async () => {
    document.documentElement.classList.add("theme-light");
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));
    expect(invoke).toHaveBeenCalledWith(
      "set_window_glass_enabled",
      expect.objectContaining({ enabled: true }),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "set_window_glass_enabled",
      expect.objectContaining({ enabled: false }),
    );
  });

  it("keeps glass on when the theme switches to light", async () => {
    activateWindowAppearance();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));
    invoke.mockClear();
    applyThemePreference("light");
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "set_window_glass_enabled",
        expect.objectContaining({ enabled: true }),
      ),
    );
    expect(hasGlass()).toBe(true);
  });

  it("pins the window's own theme to a chosen one and frees it for system", () => {
    activateWindowAppearance();
    applyThemePreference("light");
    expect(setTheme).toHaveBeenLastCalledWith("light");
    applyThemePreference("dark");
    expect(setTheme).toHaveBeenLastCalledWith("dark");
    applyThemePreference("system");
    expect(setTheme).toHaveBeenLastCalledWith(null);
  });

  it("fills an opaque window with the themed colour, not a fixed light one", async () => {
    platform.isLinux = true;
    localStorage.setItem(BODY_GLASS_KEY, "0");
    document.documentElement.classList.add("theme-light");
    document.documentElement.style.setProperty("--background-lightness", "20%");
    syncNativeGlass();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("set_window_glass_enabled", {
        enabled: false,
        background: { r: 51, g: 51, b: 51 },
      }),
    );
  });

  it("keeps the dark theme opaque on Linux when main pane glass is off", async () => {
    platform.isLinux = true;
    localStorage.setItem(BODY_GLASS_KEY, "0");
    syncNativeGlass();
    expect(hasGlass()).toBe(false);
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("set_window_glass_enabled", {
        enabled: false,
        background: { r: 23, g: 23, b: 23 },
      }),
    );
  });

  it("enables glass on Linux once main pane glass is on", async () => {
    platform.isLinux = true;
    localStorage.setItem(BODY_GLASS_KEY, "1");
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));
    expect(invoke).toHaveBeenCalledWith(
      "set_window_glass_enabled",
      expect.objectContaining({ enabled: true }),
    );
  });

  it("waits for the window to settle before the page changes", async () => {
    let settle = () => {};
    invoke.mockReturnValue(
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
    );
    syncNativeGlass();
    await Promise.resolve();
    expect(hasGlass()).toBe(false);
    settle();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));
  });

  it("fades the page opaque before the window stops being transparent", async () => {
    platform.isLinux = true;
    localStorage.setItem(BODY_GLASS_KEY, "1");
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));

    invoke.mockClear();
    localStorage.setItem(BODY_GLASS_KEY, "0");
    syncNativeGlass();
    expect(hasGlass()).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("set_window_glass_enabled", {
        enabled: false,
        background: { r: 23, g: 23, b: 23 },
      }),
    );
  });

  it("drops a fade still owed to glass that is back on", async () => {
    platform.isLinux = true;
    localStorage.setItem(BODY_GLASS_KEY, "1");
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));

    invoke.mockClear();
    localStorage.setItem(BODY_GLASS_KEY, "0");
    syncNativeGlass();
    localStorage.setItem(BODY_GLASS_KEY, "1");
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      "set_window_glass_enabled",
      expect.objectContaining({ enabled: true }),
    );
  });

  it("ignores an enable that a newer disable has overtaken", async () => {
    let settle = () => {};
    invoke.mockReturnValue(
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
    );

    platform.isLinux = true;
    localStorage.setItem(BODY_GLASS_KEY, "1");
    syncNativeGlass();
    localStorage.setItem(BODY_GLASS_KEY, "0");
    syncNativeGlass();
    expect(hasGlass()).toBe(false);

    settle();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(hasGlass()).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith(
      "set_window_glass_enabled",
      expect.objectContaining({ enabled: false }),
    );
  });

  it("still flips the page when the window call fails", async () => {
    platform.isLinux = true;
    localStorage.setItem(BODY_GLASS_KEY, "0");
    invoke.mockRejectedValue(new Error("no window"));
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(false));
    localStorage.setItem(BODY_GLASS_KEY, "1");
    invoke.mockRejectedValue(new Error("no window"));
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));
  });

  it("toggles native window glass OFF and back ON on macOS/Windows (non-Linux)", async () => {
    platform.isLinux = false;
    localStorage.setItem(BODY_GLASS_KEY, "0");
    syncNativeGlass();
    expect(hasGlass()).toBe(false);
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("set_window_glass_enabled", {
        enabled: false,
        background: { r: 23, g: 23, b: 23 },
      }),
    );

    invoke.mockClear();
    localStorage.setItem(BODY_GLASS_KEY, "1");
    syncNativeGlass();
    await vi.waitFor(() => expect(hasGlass()).toBe(true));
    expect(invoke).toHaveBeenCalledWith(
      "set_window_glass_enabled",
      expect.objectContaining({ enabled: true }),
    );
  });
});
