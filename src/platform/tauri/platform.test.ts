// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

async function platformOn(navigator: {
  platform: string;
  userAgent?: string;
  maxTouchPoints?: number;
}) {
  vi.stubGlobal("navigator", {
    userAgent: "",
    maxTouchPoints: 0,
    ...navigator,
  });
  vi.resetModules();
  return import("./platform");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("platform", () => {
  it("is a Mac on a Mac", async () => {
    const p = await platformOn({ platform: "MacIntel" });
    expect([p.IS_MAC, p.IS_IOS, p.MOD]).toEqual([true, false, "⌘"]);
  });

  it("is not a Mac on an iPhone or an iPad asking for desktop sites", async () => {
    const phone = await platformOn({ platform: "iPhone", maxTouchPoints: 5 });
    expect([phone.IS_MAC, phone.IS_IOS, phone.HAS_NATIVE_GLASS]).toEqual([
      false,
      true,
      false,
    ]);
    const pad = await platformOn({ platform: "MacIntel", maxTouchPoints: 5 });
    expect([pad.IS_MAC, pad.IS_IOS]).toEqual([false, true]);
  });

  it("is not Linux on Android", async () => {
    const p = await platformOn({
      platform: "Linux armv8l",
      userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
    });
    expect([p.IS_LINUX, p.IS_ANDROID, p.HAS_NATIVE_GLASS]).toEqual([
      false,
      true,
      false,
    ]);
    const desktop = await platformOn({ platform: "Linux x86_64" });
    expect([desktop.IS_LINUX, desktop.IS_ANDROID]).toEqual([true, false]);
  });

  it("is Windows on Windows", async () => {
    const p = await platformOn({ platform: "Win32" });
    expect([p.IS_WIN, p.IS_MAC, p.MOD]).toEqual([true, false, "Ctrl+"]);
  });
});
