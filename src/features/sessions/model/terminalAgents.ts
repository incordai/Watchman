// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN, engineJson, list, record } from "../../memory/model/memoryEngine";

/*
 * Agents running in a terminal on this machine (a Claude Code or Codex session
 * started outside Watchman), followed live: the owner's prompt, each tool call,
 * the reply. Read from the engine's live feed (engine `agent_live.rs`, route
 * config/engineApi.ts `owner.terminalAgents`) when the app opens, then kept
 * current by the owner stream's `agent_live` event, which reaches the phone
 * over the link like the rest of that stream (`platform/link/linkSocket.ts`).
 *
 * Shown in the phone's Workers (`app/mobile/PhoneWorkers.tsx`). Watchman's
 * own sessions stream through `app/mobile/sessionStream.ts` instead.
 */

export type TerminalKind = "prompt" | "tool" | "reply";
export type TerminalItem = { atMs: number; kind: TerminalKind; text: string };
export type TerminalSession = { session: string; cwd: string; lastMs: number; items: TerminalItem[] };
type LiveItem = TerminalItem & { session: string; cwd: string };

/** Items kept per session, as the engine keeps them (`agent_live.rs` MAX_ITEMS). */
export const MAX_ITEMS = 40;
/** A session with nothing new for this long reads as idle. */
export const ACTIVE_MS = 2 * 60_000;
/** How often the kept feed is read again while the app is on screen, for what a dropped link missed. */
const REFRESH_MS = 60_000;

const KINDS: ReadonlySet<string> = new Set<TerminalKind>(["prompt", "tool", "reply"]);

/** One item as the engine sends it, or null when it isn't one. */
export function parseItem(raw: unknown): LiveItem | null {
  const r = record(raw);
  const kind = String(r.kind);
  if (typeof r.session !== "string" || !r.session || !KINDS.has(kind) || typeof r.text !== "string") return null;
  return {
    session: r.session,
    cwd: typeof r.cwd === "string" ? r.cwd : "",
    atMs: Number(r.at_ms) || 0,
    kind: kind as TerminalKind,
    text: r.text,
  };
}

/** `GET /v1/agents/live` → the sessions, as the engine orders them. */
export function parseSessions(raw: unknown): TerminalSession[] {
  return list(record(raw).sessions).flatMap((entry) => {
    const r = record(entry);
    if (typeof r.session !== "string" || !r.session) return [];
    const items = list(r.items)
      .map(parseItem)
      .filter((item): item is LiveItem => item !== null)
      .map(({ atMs, kind, text }) => ({ atMs, kind, text }));
    return [{ session: r.session, cwd: typeof r.cwd === "string" ? r.cwd : "", lastMs: Number(r.last_ms) || 0, items }];
  });
}

/**
 * `sessions` with one item added: its session moves to the top and keeps its
 * newest MAX_ITEMS. An item already there (a read of the kept feed and the live
 * event both carrying it) changes nothing.
 */
export function mergeItem(sessions: TerminalSession[], item: LiveItem): TerminalSession[] {
  const current = sessions.find((s) => s.session === item.session);
  const items = current?.items ?? [];
  if (items.some((i) => i.atMs === item.atMs && i.kind === item.kind && i.text === item.text)) return sessions;
  const next: TerminalSession = {
    session: item.session,
    cwd: item.cwd || current?.cwd || "",
    lastMs: Math.max(item.atMs, current?.lastMs ?? 0),
    items: [...items, { atMs: item.atMs, kind: item.kind, text: item.text }]
      .sort((a, b) => a.atMs - b.atMs)
      .slice(-MAX_ITEMS),
  };
  return [next, ...sessions.filter((s) => s.session !== item.session)];
}

/** A fresh read of the kept feed, with anything that arrived live meanwhile kept. */
export function combine(read: TerminalSession[], seen: TerminalSession[]): TerminalSession[] {
  let out = read;
  for (const s of [...seen].reverse()) {
    for (const i of s.items) out = mergeItem(out, { ...i, session: s.session, cwd: s.cwd });
  }
  return [...out].sort((a, b) => b.lastMs - a.lastMs);
}

/** The folder a session runs in, by its last part. */
export function folderName(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
}

/** The terminal sessions, kept live while the component using it is mounted. */
export function useTerminalAgents(): TerminalSession[] {
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  useEffect(() => {
    let alive = true;
    const read = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      engineJson(ENGINE_API.owner.terminalAgents)
        .then((raw) => alive && setSessions((seen) => combine(parseSessions(raw), seen)))
        // Unread, what is shown stays; the next read or event brings it up to date.
        .catch(() => undefined);
    };
    read();
    const timer = window.setInterval(read, REFRESH_MS);
    document.addEventListener("visibilitychange", read);
    const stream = typeof EventSource !== "undefined" ? new EventSource(`${MEMORY_ENGINE_ORIGIN}${ENGINE_API.owner.stream}`) : null;
    stream?.addEventListener("agent_live", (event) => {
      let raw: unknown;
      try {
        raw = JSON.parse((event as MessageEvent<string>).data);
      } catch {
        return;
      }
      const item = parseItem(raw);
      if (item && alive) setSessions((current) => mergeItem(current, item));
    });
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
      stream?.close();
    };
  }, []);
  return sessions;
}
