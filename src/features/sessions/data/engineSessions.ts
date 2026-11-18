// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import { SESSION_ID_PREFIX } from "../model/sessionMemory";
import type { SessionMemoryLink } from "../model/session";

/*
 * THE ENGINE'S TITLES FOR WATCHMAN'S SESSIONS (the owner, 2026-10-24: "ONE
 * system — where the memory engine has an API, Watchman uses it"): the
 * project's session records, read from `GET /v1/memory/sessions` (engine
 * `api/session_api.rs` list_sessions), are used for one thing only: a
 * Watchman session the engine keeps a record for wears the engine's title
 * (`sessionTitle.ts` engineTitleUpdate, applied by App.tsx `onEngineSessions`).
 * Records of sessions Watchman did not open are not listed (the owner,
 * 2026-10-25: they cannot be used); a session's own link to memory is shown on
 * its row instead (`app/shell/Sidebar.tsx` SessionCard).
 *
 * Wired to: `app/shell/Sidebar.tsx` (reads them through `useEngineSessions`)
 * and App.tsx `onEngineSessions` (matches them by `engineIdsOf`).
 */

/** How many of the project's newest engine sessions are read (the engine caps a listing at 50). */
export const ENGINE_SESSION_LIMIT = 20;

export type EngineSessionRecord = {
  /** The agent's own session id: the engine's key, and the conversation id of its turns. */
  id: string;
  /** The engine's title, empty until its title job has run. */
  title: string;
};

/** A `GET /v1/memory/sessions` answer as records, newest first; a row without an id is skipped. */
export function parseEngineSessions(body: unknown): EngineSessionRecord[] {
  return list(record(body).sessions).flatMap((raw) => {
    const row = record(raw);
    const id = typeof row.agent_session === "string" ? row.agent_session.trim() : "";
    if (!id) return [];
    const title = typeof row.title === "string" ? row.title.replace(/\s+/g, " ").trim() : "";
    return [{ id, title }];
  });
}

export async function fetchEngineSessions(cwd: string, limit = ENGINE_SESSION_LIMIT): Promise<EngineSessionRecord[]> {
  return parseEngineSessions(await engineJson(ENGINE_API.memory.sessions({ cwd }, limit)));
}

/** What ties a Watchman session to engine records: its agent's id, its link's ids and its own `wsession-` id. */
export type EngineLinkedSession = {
  id: string;
  providerSessionId?: string;
  memoryLink?: Pick<SessionMemoryLink, "sessions">;
};

/** The engine ids a Watchman session is known by in memory. */
export function engineIdsOf(session: EngineLinkedSession): string[] {
  return [
    `${SESSION_ID_PREFIX}${session.id}`,
    ...(session.providerSessionId ? [session.providerSessionId] : []),
    ...(session.memoryLink?.sessions ?? []),
  ];
}

/**
 * The project's engine session records for `cwd`, read when the sidebar shows
 * the project (`enabled`) and again when `refreshKey` changes (Watchman's own
 * list reloaded); null until the first read answers. A read that fails keeps
 * the last records: the only cost is that a session keeps Watchman's
 * placeholder title until the engine answers again.
 */
export function useEngineSessions(
  cwd: string,
  enabled: boolean,
  refreshKey: unknown,
): readonly EngineSessionRecord[] | null {
  const [records, setRecords] = useState<readonly EngineSessionRecord[] | null>(null);
  // Another project's records never apply under this one, even for a moment.
  useEffect(() => {
    setRecords(null);
  }, [cwd]);
  useEffect(() => {
    if (!enabled || !cwd || cwd === "~") return;
    let live = true;
    fetchEngineSessions(cwd)
      .then((next) => {
        if (live) setRecords(next);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [cwd, enabled, refreshKey]);
  return records;
}
