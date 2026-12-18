// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Doppio Upgrade #3 — App-Wide Click-Through Visual Guidance Overlay Client
 *
 * Draws transparent, non-focus-stealing, click-through visual rings, Option A/B/C badges,
 * and step callouts directly over real desktop windows (Apple TV, Chrome, Brave, Settings,
 * Finder, etc.) via Tauri's `spatial_guidance_show` / `spatial_guidance_clear`.
 *
 * Works identically across Chat, Voice Mode, MiniBar, Air Menu, and `incu` Computer Use:
 *   - Never blocks user mouse clicks (`set_ignore_cursor_events(true)`).
 *   - Never steals OS keyboard focus (`focused(false)`).
 *   - Automatically flashes a brief target ring when Uma clicks coordinates on screen.
 */

import { invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../../../platform/web/mode";

export interface VisualGuidanceCueInput {
  /** Screen X coordinate: normalized `0..1` OR logical screen pixels (`> 1`). */
  x: number;
  /** Screen Y coordinate: normalized `0..1` OR logical screen pixels (`> 1`). */
  y: number;
  /** Optional width/height (pixels or normalized) to draw a rounded highlight box instead of a ring. */
  width?: number;
  height?: number;
  /** Short badge (e.g. `"A"`, `"B"`, `"C"`, `"1"`, `"Click"`). */
  badge?: string;
  /** Concise caption next to the highlight (e.g. `"Play Severance"`, `"Search"`). */
  label?: string;
  /** Accent hex color (defaults to crisp cyan/emerald/amber per index). */
  color?: string;
}

export interface NormalizedVisualGuidanceCue {
  /** Normalized horizontal position `0..1` across the overlay viewport. */
  nx: number;
  /** Normalized vertical position `0..1` across the overlay viewport. */
  ny: number;
  /** Optional normalized box width `0..1`. */
  nw?: number;
  /** Optional normalized box height `0..1`. */
  nh?: number;
  badge: string;
  label: string;
  color: string;
}

export interface VisualGuidancePayload {
  cues: NormalizedVisualGuidanceCue[];
  headline?: string;
  ttlMs: number;
}

const DEFAULT_BADGES = ["A", "B", "C", "D", "E", "F"];
const DEFAULT_COLORS = ["#22D3EE", "#34D399", "#FBBF24", "#F472B6", "#A78BFA", "#60A5FA"];

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0.5;
  return Math.max(0.02, Math.min(0.98, n));
}

/**
 * Normalizes mixed pixel/normalized cue coordinates into `0..1` viewport coordinates so the
 * transparent click-through overlay positions highlights accurately on Retina and multi-DPI displays.
 */
export function normalizeGuidanceCues(
  cues: readonly VisualGuidanceCueInput[],
  screenWidth = 1920,
  screenHeight = 1080,
): NormalizedVisualGuidanceCue[] {
  const sw = Math.max(320, screenWidth || 1920);
  const sh = Math.max(240, screenHeight || 1080);
  return cues.slice(0, 8).map((c, idx) => {
    const nx = clamp01(c.x >= 0 && c.x <= 1 ? c.x : c.x / sw);
    const ny = clamp01(c.y >= 0 && c.y <= 1 ? c.y : c.y / sh);
    const nw =
      typeof c.width === "number" && c.width > 0
        ? Math.max(0.02, Math.min(0.95, c.width <= 1 ? c.width : c.width / sw))
        : undefined;
    const nh =
      typeof c.height === "number" && c.height > 0
        ? Math.max(0.02, Math.min(0.95, c.height <= 1 ? c.height : c.height / sh))
        : undefined;
    return {
      nx,
      ny,
      ...(nw !== undefined ? { nw } : {}),
      ...(nh !== undefined ? { nh } : {}),
      badge: (c.badge ?? DEFAULT_BADGES[idx] ?? String(idx + 1)).trim().slice(0, 12),
      label: (c.label ?? "").trim().slice(0, 64),
      color: (c.color ?? DEFAULT_COLORS[idx % DEFAULT_COLORS.length]!).trim(),
    };
  });
}

type GuidanceTestDriver = {
  show: (payload: VisualGuidancePayload) => Promise<boolean>;
  clear: () => Promise<boolean>;
};

let testDriver: GuidanceTestDriver | null = null;
let lastShownGuidance: VisualGuidancePayload | null = null;

export function setVisualGuidanceTestDriver(driver: GuidanceTestDriver | null): void {
  testDriver = driver;
}

export function getLastVisualGuidance(): VisualGuidancePayload | null {
  return lastShownGuidance;
}

function hasTauriRuntime(): boolean {
  if (isWebClient() || typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window;
}

/**
 * Displays click-through visual rings / Option A-B-C callouts directly over the live desktop.
 */
export async function showVisualGuidance(opts: {
  cues: readonly VisualGuidanceCueInput[];
  headline?: string;
  ttlMs?: number;
  screenWidth?: number;
  screenHeight?: number;
}): Promise<boolean> {
  const normalized = normalizeGuidanceCues(opts.cues, opts.screenWidth, opts.screenHeight);
  if (normalized.length === 0) return false;
  const payload: VisualGuidancePayload = {
    cues: normalized,
    headline: opts.headline?.trim().slice(0, 96) || undefined,
    ttlMs: Math.max(600, Math.min(30_000, Math.round(opts.ttlMs ?? 10_000))),
  };
  lastShownGuidance = payload;

  if (testDriver) {
    return testDriver.show(payload);
  }
  if (!hasTauriRuntime()) return false;
  try {
    await invoke("spatial_guidance_show", { payload });
    return true;
  } catch {
    return false;
  }
}

/** Flashes a brief click-through target ring right at a computer-use click point `(x, y)`. */
export async function flashClickGuidance(opts: {
  x: number;
  y: number;
  label?: string;
  screenWidth?: number;
  screenHeight?: number;
}): Promise<boolean> {
  return showVisualGuidance({
    cues: [
      {
        x: opts.x,
        y: opts.y,
        badge: "•",
        label: opts.label ?? "Clicking",
        color: "#22D3EE",
      },
    ],
    ttlMs: 1_400,
    screenWidth: opts.screenWidth,
    screenHeight: opts.screenHeight,
  });
}

/** Immediately hides and clears the click-through desktop visual guidance overlay. */
export async function clearVisualGuidance(): Promise<boolean> {
  lastShownGuidance = null;
  if (testDriver) {
    return testDriver.clear();
  }
  if (!hasTauriRuntime()) return false;
  try {
    await invoke("spatial_guidance_clear");
    return true;
  } catch {
    return false;
  }
}
