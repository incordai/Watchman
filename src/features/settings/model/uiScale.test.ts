// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import {
  defaultUiScale,
  loadUiScale,
  normalizeUiScale,
  phoneViewport,
  saveUiScale,
  UI_SCALE_DEFAULT,
  UI_SCALE_PHONE_DEFAULT,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  UI_SCALE_PERCENTS,
  uiScaleCommand,
  zoomInUiScale,
  zoomOutUiScale,
} from "./uiScale";

describe("ui scale", () => {
  it("clamps to the supported range and rounds to one decimal", () => {
    expect(normalizeUiScale(1)).toBe(1);
    expect(normalizeUiScale(1.05)).toBe(1.1);
    expect(normalizeUiScale(0)).toBe(UI_SCALE_MIN);
    expect(normalizeUiScale(99)).toBe(UI_SCALE_MAX);
    expect(normalizeUiScale(Number.NaN)).toBe(UI_SCALE_DEFAULT);
    expect(normalizeUiScale("junk")).toBe(UI_SCALE_DEFAULT);
  });

  it("steps in and out without float drift", () => {
    expect(zoomInUiScale(1)).toBe(1.1);
    expect(zoomOutUiScale(1.1)).toBe(1);
    // 10 steps up from 1 lands exactly on 2, not 1.9999999
    let scale = 1;
    for (let i = 0; i < 10; i += 1) scale = zoomInUiScale(scale);
    expect(scale).toBe(UI_SCALE_MAX);
    expect(zoomInUiScale(UI_SCALE_MAX)).toBe(UI_SCALE_MAX);
    expect(zoomOutUiScale(UI_SCALE_MIN)).toBe(UI_SCALE_MIN);
  });

  it("maps browser-standard zoom keys", () => {
    expect(uiScaleCommand({ key: "+", code: "Equal" })).toBe("zoom-in");
    expect(uiScaleCommand({ key: "=", code: "Equal" })).toBe("zoom-in");
    expect(uiScaleCommand({ key: "Add", code: "NumpadAdd" })).toBe("zoom-in");
    expect(uiScaleCommand({ key: "-", code: "Minus" })).toBe("zoom-out");
    expect(uiScaleCommand({ key: "_", code: "Minus" })).toBe("zoom-out");
    expect(
      uiScaleCommand({ key: "Subtract", code: "NumpadSubtract" }),
    ).toBe("zoom-out");
    expect(uiScaleCommand({ key: "0", code: "Digit0" })).toBe("zoom-reset");
    expect(uiScaleCommand({ key: "0", code: "Numpad0" })).toBe("zoom-reset");
    expect(uiScaleCommand({ key: "p", code: "KeyP" })).toBeNull();
  });

  it("starts a phone larger until the owner picks a scale, which then wins", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    });
    try {
      expect(loadUiScale(true)).toBe(UI_SCALE_PHONE_DEFAULT);
      expect(loadUiScale(false)).toBe(UI_SCALE_DEFAULT);
      expect(UI_SCALE_PERCENTS).toContain(Math.round(UI_SCALE_PHONE_DEFAULT * 100));
      saveUiScale(0.9);
      expect(loadUiScale(true)).toBe(0.9);
      expect(defaultUiScale(true)).toBe(UI_SCALE_PHONE_DEFAULT);
      expect(defaultUiScale(false)).toBe(UI_SCALE_DEFAULT);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("scales a phone by narrowing its viewport, by the side it is held on", () => {
    const iphone = { width: 390, height: 844 };
    expect(phoneViewport(1, iphone, false)).toBe("width=device-width, initial-scale=1.0, viewport-fit=cover");
    expect(phoneViewport(1.2, iphone, false)).toBe("width=325, initial-scale=1.2, viewport-fit=cover");
    // iOS keeps reporting the upright size when the phone is turned.
    expect(phoneViewport(1.2, iphone, true)).toBe("width=703, initial-scale=1.2, viewport-fit=cover");
    expect(phoneViewport(1.2, { width: 844, height: 390 }, true)).toBe(
      "width=703, initial-scale=1.2, viewport-fit=cover",
    );
  });

  it("lists every supported percent step", () => {
    expect(UI_SCALE_PERCENTS[0]).toBe(Math.round(UI_SCALE_MIN * 100));
    expect(UI_SCALE_PERCENTS).toContain(Math.round(UI_SCALE_DEFAULT * 100));
    expect(UI_SCALE_PERCENTS.at(-1)).toBe(Math.round(UI_SCALE_MAX * 100));
    expect(UI_SCALE_PERCENTS).toHaveLength(16);
  });
});
