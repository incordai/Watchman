// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  buildSpatialWindowMapPrompt,
  classifyComputerUseActivity,
  computeAdaptiveFpsProfile,
  computeLumaGridDiff,
  parseWindowGeometryCommand,
} from "./computerUseVision";

describe("6-tier adaptive FPS computer-use vision scheduler", () => {
  it("drops to 0 FPS when nothing changes", () => {
    const profile = computeAdaptiveFpsProfile({
      activeApp: "Google Chrome",
      lastDiffRatio: 0.001,
      consecutiveStaticCount: 3,
      consecutiveFastMotionCount: 0,
    });
    expect(profile.mode).toBe("idle_static");
    expect(profile.targetFps).toBe(0);
    expect(profile.onChangeOnly).toBe(true);
  });

  it("uses on-change mode when reading a document", () => {
    const profile = computeAdaptiveFpsProfile({
      activeApp: "Preview",
      activeTitle: "Q4_Report.pdf",
      lastDiffRatio: 0.01,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(profile.mode).toBe("reading_document");
    expect(profile.targetFps).toBe(0);
    expect(profile.onChangeOnly).toBe(true);
  });

  it("runs at 0.5–1 FPS when writing code", () => {
    const slowCode = computeAdaptiveFpsProfile({
      activeApp: "Visual Studio Code",
      activeTitle: "main.ts",
      lastDiffRatio: 0.01,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(slowCode.mode).toBe("writing_code");
    expect(slowCode.targetFps).toBe(0.5);

    const activeCode = computeAdaptiveFpsProfile({
      activeApp: "Cursor",
      lastDiffRatio: 0.04,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(activeCode.mode).toBe("writing_code");
    expect(activeCode.targetFps).toBe(1);
  });

  it("runs at 1–2 FPS when browsing websites", () => {
    const browse = computeAdaptiveFpsProfile({
      activeApp: "Google Chrome",
      activeTitle: "Hacker News",
      lastDiffRatio: 0.02,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(browse.mode).toBe("browsing_web");
    expect(browse.targetFps).toBe(1);

    const scrolling = computeAdaptiveFpsProfile({
      activeApp: "Safari",
      lastDiffRatio: 0.06,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(scrolling.mode).toBe("browsing_web");
    expect(scrolling.targetFps).toBe(2);
  });

  it("boosts to 2–5 FPS during active computer control", () => {
    const active = computeAdaptiveFpsProfile({
      activeApp: "Notes",
      activeComputerControl: true,
      lastDiffRatio: 0.08,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
      emaCaptureMs: 30,
      hardwareCores: 10,
    });
    expect(active.mode).toBe("active_control");
    expect(active.targetFps).toBeGreaterThanOrEqual(2);
    expect(active.targetFps).toBeLessThanOrEqual(5);
  });

  it("scales to 5–10 FPS on fast-moving visual content only if hardware permits", () => {
    const fastHw = computeAdaptiveFpsProfile({
      activeApp: "YouTube",
      lastDiffRatio: 0.3,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 3,
      emaCaptureMs: 25,
      hardwareCores: 12,
    });
    expect(fastHw.mode).toBe("fast_visual");
    expect(fastHw.targetFps).toBe(10);

    const constrainedHw = computeAdaptiveFpsProfile({
      activeApp: "YouTube",
      lastDiffRatio: 0.3,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 3,
      emaCaptureMs: 85,
      hardwareCores: 4,
    });
    expect(constrainedHw.mode).toBe("fast_visual");
    expect(constrainedHw.targetFps).toBe(5);
  });

  it("computes luma diff accurately for static vs changed frames", () => {
    const a = new Uint8Array(64).fill(100);
    const b = new Uint8Array(64).fill(100);
    expect(computeLumaGridDiff(a, b)).toBe(0);
    b.fill(200, 0, 32);
    expect(computeLumaGridDiff(a, b)).toBeGreaterThan(0.4);
  });
});

describe("Set-of-Mark spatial window grounding & geometry commands", () => {
  it("formats live windows with coordinates and visibility", () => {
    const prompt = buildSpatialWindowMapPrompt([
      { id: "display:1", kind: "display", app: "Entire Screen", title: "1920 × 1080", x: 0, y: 0, width: 1920, height: 1080, onScreen: true },
      { id: "window:101", kind: "window", app: "Google Chrome", title: "YouTube", x: 0, y: 28, width: 960, height: 1052, onScreen: true },
      { id: "window:202", kind: "window", app: "Calendar", title: "Calendar", x: 960, y: 28, width: 960, height: 1052, onScreen: true },
    ]);
    expect(prompt).toContain("[#1] Google Chrome");
    expect(prompt).toContain("(0,28) 960×1052");
    expect(prompt).toContain("[#2] Calendar");
  });

  it("parses spatial window arrangement commands including behind-another-window", () => {
    expect(parseWindowGeometryCommand("move Chrome left behind Calendar")).toEqual({
      action: "tile_left",
      app: "Google Chrome",
      behindApp: "Calendar",
    });
    expect(parseWindowGeometryCommand("put Finder behind Safari")).toEqual({
      action: "send_behind",
      app: "Finder",
      behindApp: "Safari",
    });
    expect(parseWindowGeometryCommand("tile Notes right")).toEqual({
      action: "tile_right",
      app: "Notes",
    });
    expect(parseWindowGeometryCommand("maximize Chrome")).toEqual({
      action: "maximize",
      app: "Google Chrome",
    });
    expect(classifyComputerUseActivity({ activeApp: "Safari", lastDiffRatio: 0.02, consecutiveStaticCount: 0, consecutiveFastMotionCount: 0 })).toBe("browsing_web");
  });
});
