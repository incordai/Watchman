// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Native Watchman Live screen & open-window listing + frame capture.
 *
 * Talks directly to Watchman's own Rust backend (`live_list_screen_sources`,
 * `live_capture_screen_source`) instead of spawning `incu`, so Live Screen Share:
 *  - never opens a duplicate Watchman icon in the macOS Dock,
 *  - uses Watchman's own Screen Recording permission directly,
 *  - detects all real open app windows (Chrome, Calendar, Notes, etc.) with
 *    live thumbnail previews, excluding Watchman itself and desktop widgets.
 */

import { invoke, isTauri } from "@tauri-apps/api/core";

export interface LiveScreenSource {
  id: string;
  kind: "display" | "window";
  app: string;
  title: string;
  width: number;
  height: number;
  onScreen: boolean;
  thumbnailDataUrl?: string | null;
}

export interface LiveScreenFrame {
  data: string;
  mimeType: "image/jpeg" | "image/png";
  sourceId: string;
}

export function formatLiveScreenSourceLabel(src: Pick<LiveScreenSource, "id" | "kind" | "app" | "title">): string {
  const app = src.app.trim();
  const title = src.title.trim();
  if (src.kind === "display") {
    return app || "Entire Screen";
  }
  if (app && title && title.toLowerCase() !== app.toLowerCase()) {
    const short = title.length > 34 ? `${title.slice(0, 34)}…` : title;
    return `${app} — ${short}`;
  }
  return app || title || src.id;
}

export async function listNativeLiveScreenSources(includeThumbnails = true): Promise<LiveScreenSource[]> {
  if (!isTauri()) return [];
  try {
    const raw = await invoke<LiveScreenSource[]>("live_list_screen_sources", {
      includeThumbnails,
    });
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => item && typeof item.id === "string" && item.id.length > 0);
  } catch {
    return [];
  }
}

export async function captureNativeLiveScreenFrame(
  sourceId?: string,
  maxEdge = 1280,
): Promise<LiveScreenFrame | null> {
  if (!isTauri()) return null;
  try {
    const frame = await invoke<{ data?: string; mimeType?: string; sourceId?: string }>(
      "live_capture_screen_source",
      {
        sourceId: sourceId?.trim() || "display:1",
        maxEdge,
      },
    );
    if (!frame || typeof frame.data !== "string" || !frame.data.length) return null;
    return {
      data: frame.data,
      mimeType: frame.mimeType === "image/png" ? "image/png" : "image/jpeg",
      sourceId: typeof frame.sourceId === "string" ? frame.sourceId : sourceId || "display:1",
    };
  } catch {
    return null;
  }
}
