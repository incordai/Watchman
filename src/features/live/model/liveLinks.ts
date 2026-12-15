// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Room IDs and shareable join links for Watchman Live (MoQ / hang.live).
 *
 * In Team Chat, the team's ID is the room identifier and share link so any
 * teammate opens the exact same spatial room inside Watchman or on the web.
 */

import { hosts, watchman } from "../../../../src-tauri/memory-engine.json";

export type WatchmanLiveMode = "team" | "uma";

const DEFAULT_LIVE_ORIGIN = (watchman.live_origin || hosts.pair_page).replace(/\/+$/, "");
const LIVE_ORIGIN_KEY = "watchman:live:origin";

/** Reads the configured Watchman Live origin (defaults to `https://live.incord.ai`). */
export function getWatchmanLiveOrigin(): string {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(LIVE_ORIGIN_KEY)?.trim() : "";
    if (saved && /^https?:\/\//i.test(saved)) return saved.replace(/\/+$/, "");
  } catch {
    // Ignore restricted storage contexts.
  }
  const envOrigin = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_WATCHMAN_LIVE_URL?.trim();
  if (envOrigin && /^https?:\/\//i.test(envOrigin)) return envOrigin.replace(/\/+$/, "");
  return DEFAULT_LIVE_ORIGIN;
}

/** Persists a custom Watchman Live relay/web origin (empty resets to default). */
export function setWatchmanLiveOrigin(origin: string): void {
  try {
    const clean = origin.trim().replace(/\/+$/, "");
    if (!clean) {
      localStorage.removeItem(LIVE_ORIGIN_KEY);
    } else {
      localStorage.setItem(LIVE_ORIGIN_KEY, clean);
    }
  } catch {
    // Ignore storage errors.
  }
}

/** Normalizes a team ID or session ID into a URL-safe MoQ room slug. */
export function sanitizeLiveRoomSlug(raw: string, fallback = "default"): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

/** Builds the canonical room ID for a Team Chat live call using the team's ID. */
export function teamLiveRoomId(teamId: string): string {
  return `team-${sanitizeLiveRoomSlug(teamId, "local")}`;
}

/** Builds the shareable join link for teammates using `teamId`. */
export function teamLiveShareUrl(teamId: string, origin = getWatchmanLiveOrigin()): string {
  const slug = sanitizeLiveRoomSlug(teamId, "local");
  return `${origin.replace(/\/+$/, "")}/team/${encodeURIComponent(slug)}`;
}

/** Builds the canonical room ID for an Uma live spatial session. */
export function umaLiveRoomId(chatId?: string | null): string {
  return `uma-${sanitizeLiveRoomSlug(chatId ?? "personal", "personal")}`;
}

/** Builds the public shareable meeting join link for an Uma Live meeting room. */
export function umaLiveShareUrl(roomId: string, origin = getWatchmanLiveOrigin()): string {
  const slug = sanitizeLiveRoomSlug(roomId.replace(/^uma-/i, ""), "meeting");
  return `${origin.replace(/\/+$/, "")}/uma/${encodeURIComponent(slug)}`;
}

/**
 * Resolves the exact canonical MoQ room name shared by Watchman Desktop and
 * `https://live.incord.ai` (`uma-<slug>` for `/uma/<slug>`, `team-<slug>` for `/team/<slug>`).
 */
export function resolveMoqRoomName(mode: WatchmanLiveMode, roomId: string): string {
  if (mode === "uma") {
    const slug = sanitizeLiveRoomSlug(roomId.replace(/^uma-/i, ""), "meeting");
    return `uma-${slug}`;
  }
  const slug = sanitizeLiveRoomSlug(roomId, "local");
  return `team-${slug}`;
}

/** Builds an embeddable Watchman Live URL (auto-join + local inmem origin for Uma decode). */
export function buildWatchmanLiveEmbedUrl(params: {
  mode: WatchmanLiveMode;
  roomSlug: string;
  inmemOrigin?: string;
  origin?: string;
}): string {
  const base = (params.origin ?? getWatchmanLiveOrigin()).replace(/\/+$/, "");
  const slug = sanitizeLiveRoomSlug(params.roomSlug, params.mode === "team" ? "local" : "personal");
  const path = params.mode === "team" ? `/team/${encodeURIComponent(slug)}` : `/uma/${encodeURIComponent(slug)}`;
  const query = new URLSearchParams({ autojoin: "1", embed: "1" });
  if (params.inmemOrigin) query.set("inmem", params.inmemOrigin);
  return `${base}${path}?${query.toString()}`;
}

/** Parses a Watchman Live or hang.live join URL back into `{ mode, roomSlug }`. */
export function parseLiveShareUrl(raw: string): { mode: WatchmanLiveMode; roomSlug: string } | null {
  try {
    const url = new URL(raw.trim());
    const p = url.pathname.replace(/\/+$/, "");
    if (p.startsWith("/team/")) {
      const slug = decodeURIComponent(p.slice(6)).trim();
      return slug ? { mode: "team", roomSlug: sanitizeLiveRoomSlug(slug) } : null;
    }
    if (p === "/uma" || p.startsWith("/uma/")) {
      const slug = p.startsWith("/uma/") ? decodeURIComponent(p.slice(5)).trim() : "personal";
      return { mode: "uma", roomSlug: sanitizeLiveRoomSlug(slug || "personal", "personal") };
    }
    if (p.startsWith("/@")) {
      const slug = decodeURIComponent(p.slice(2)).trim();
      const mode: WatchmanLiveMode = url.searchParams.get("mode") === "uma" ? "uma" : "team";
      return slug ? { mode, roomSlug: sanitizeLiveRoomSlug(slug) } : null;
    }
    return null;
  } catch {
    return null;
  }
}
