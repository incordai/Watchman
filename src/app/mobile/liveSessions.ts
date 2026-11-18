// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "../../features/sessions/model/session";
import { readSessionChange, SESSIONS_CHANGED } from "./desktopSessions";

/*
 * Which sessions have a turn running on the desktop, shown live on the phone.
 *
 * The phone reads the desktop's sessions from the store, and a stored session
 * is never busy (`sessionStore.ts` recordToSession), so a turn the desktop was
 * running looked idle there: no working state, no runner game. Only the window
 * knows its running turns, so it reports them (`usePublishLiveSessions`, wired
 * in `App.tsx` on the desktop) to `src-tauri/src/sessions_live.rs`, which the
 * phone reads (`sessions.live`, `platform/web/bridge.ts`) and hears change
 * (LIVE_CHANGED, runtime topic "sessions").
 *
 * The phone shows it without storing it (`withDesktopLive`, applied only to the
 * sessions the panes draw): its own state stays as the desktop saved it, so
 * `desktopSessions.ts` mayTakeDesktopCopy keeps taking the desktop's copies
 * while the turn runs, and the transcript follows it.
 */

export const LIVE_CHANGED = "watchman:sessions-live";

/** The ids of `sessions` with a turn running, sorted: what the window reports. */
export function liveSessionIds(sessions: readonly Session[]): string[] {
  return sessions
    .filter((session) => session.busy)
    .map((session) => session.id)
    .sort();
}

/** `sessions`, with those the desktop is running shown busy; the same array when none changes. */
export function withDesktopLive(sessions: Session[], live: ReadonlySet<string>): Session[] {
  if (live.size === 0) return sessions;
  let changed = false;
  const shown = sessions.map((session) => {
    if (session.busy || !live.has(session.id)) return session;
    changed = true;
    return { ...session, busy: true };
  });
  return changed ? shown : sessions;
}

/** The ids from a LIVE_CHANGED payload; anything else is none. */
export function readLiveIds(payload: unknown): string[] {
  const ids = payload && typeof payload === "object" ? (payload as { ids?: unknown }).ids : undefined;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** The desktop window: reports its running turns each time the set changes. */
export function usePublishLiveSessions(sessions: readonly Session[], enabled: boolean): void {
  const key = useMemo(() => liveSessionIds(sessions).join("\n"), [sessions]);
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || sent.current === key) return;
    sent.current = key;
    const ids = key ? key.split("\n") : [];
    void invoke("sessions_live_set", { ids }).catch(() => {
      // Not kept: the next change sends the whole set again.
      sent.current = null;
    });
  }, [enabled, key]);
}

/** The phone: the sessions the desktop is running, read on start and kept current. */
export function useDesktopLiveSessions(enabled: boolean): ReadonlySet<string> {
  const [live, setLive] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const unlisten: Array<() => void> = [];
    const take = (ids: string[]) => {
      if (!stopped) setLive(new Set(ids));
    };
    const read = () =>
      void invoke<string[]>("sessions_live").then(
        (ids) => take(Array.isArray(ids) ? ids : []),
        () => undefined,
      );
    const keep = (stop: () => void) => {
      if (stopped) stop();
      else unlisten.push(stop);
    };
    void listen(LIVE_CHANGED, (event) => take(readLiveIds(event.payload))).then(keep, () => undefined);
    // A change announced while the link was down is lost: read the whole set
    // again when it comes back (`linkSocket.ts` hands a resync).
    void listen(SESSIONS_CHANGED, (event) => {
      if (readSessionChange(event.payload).resync) read();
    }).then(keep, () => undefined);
    read();
    return () => {
      stopped = true;
      for (const stop of unlisten) stop();
    };
  }, [enabled]);
  return live;
}
