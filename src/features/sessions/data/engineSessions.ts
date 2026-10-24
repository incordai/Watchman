import { useEffect, useState } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import { SESSION_ID_PREFIX } from "../model/sessionMemory";
import type { SessionMemoryLink } from "../model/session";

/*
 * THE PROJECT'S SESSIONS AS MEMORY KNOWS THEM (the owner, 2026-10-24: "ONE
 * system — where the memory engine has an API, Watchman uses it"): every
 * agent session the engine captured for the project, including those Watchman
 * did not open (a Claude Code terminal, another app), read from
 * `GET /v1/memory/sessions` (engine `api/session_api.rs` list_sessions).
 *
 * Transcripts stay in Watchman's own store: an engine-only session is shown
 * read-only, with its record, never a transcript Watchman does not have. A
 * session in both is shown once, as Watchman's (`engineOnlySessions`), and
 * its engine title wins over Watchman's placeholder (`sessionTitle.ts`
 * engineTitleUpdate, applied by App.tsx `onEngineSessions`).
 *
 * Wired to: `app/shell/Sidebar.tsx` (the sessions list, through
 * `useEngineSessions` and `ui/EngineSessionsSection.tsx`).
 */

/** How many of the project's engine sessions the sidebar lists (the engine caps a listing at 50). */
export const ENGINE_SESSION_LIMIT = 20;
/** Record lines shown when an engine-only session is opened. */
const RECORD_LINES_SHOWN = 12;

export type EngineSessionRecord = {
  /** The agent's own session id: the engine's key, and the conversation id of its turns. */
  id: string;
  title: string;
  /** The folder the session declared. */
  workspace: string;
  /** Last write, epoch ms. */
  touchedAt: number;
  /** What the record says, as `[category] line`, Pending, State, Decision and Finding first. */
  lines: { category: string; line: string }[];
};

const RECORD_ORDER = ["Pending", "State", "Decision", "Finding", "Done", "Touched"];

/** A `GET /v1/memory/sessions` answer as records, newest first; a malformed row is skipped. */
export function parseEngineSessions(body: unknown): EngineSessionRecord[] {
  return list(record(body).sessions).flatMap((raw) => {
    const row = record(raw);
    const id = typeof row.agent_session === "string" ? row.agent_session.trim() : "";
    if (!id) return [];
    const touched = typeof row.touched === "number" && Number.isFinite(row.touched) ? row.touched : 0;
    const lines = list(row.entries)
      .map((entry) => {
        const item = record(entry);
        return {
          category: typeof item.category === "string" ? item.category : "",
          line: typeof item.line === "string" ? item.line.replace(/\s+/g, " ").trim() : "",
        };
      })
      .filter((entry) => entry.line)
      .sort((a, b) => rank(a.category) - rank(b.category))
      .slice(0, RECORD_LINES_SHOWN);
    return [
      {
        id,
        title: typeof row.title === "string" ? row.title.replace(/\s+/g, " ").trim() : "",
        workspace: typeof row.workspace === "string" ? row.workspace : "",
        // The engine stamps `touched` in seconds (`session_store.rs` now_secs).
        touchedAt: touched * 1000,
        lines,
      },
    ];
  });
}

function rank(category: string): number {
  const at = RECORD_ORDER.indexOf(category);
  return at < 0 ? RECORD_ORDER.length : at;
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

/** The Watchman session an engine record belongs to, or undefined when Watchman did not open it. */
export function watchmanSessionFor<T extends EngineLinkedSession>(
  engineId: string,
  sessions: readonly T[],
): T | undefined {
  return sessions.find((session) => engineIdsOf(session).includes(engineId));
}

/** The records no Watchman session already shows: each session is listed once, as Watchman's. */
export function engineOnlySessions(
  records: readonly EngineSessionRecord[],
  sessions: readonly EngineLinkedSession[],
): EngineSessionRecord[] {
  const known = new Set(sessions.flatMap(engineIdsOf));
  return records.filter((entry) => !known.has(entry.id));
}

export type EngineSessionsState =
  | { status: "loading"; records: EngineSessionRecord[] }
  | { status: "ready"; records: EngineSessionRecord[] }
  | { status: "unavailable"; records: EngineSessionRecord[]; reason: string };

/**
 * The project's engine sessions for `cwd`, read when the sidebar shows the
 * project (`enabled`) and again when `refreshKey` changes (Watchman's own list
 * reloaded). A read that fails keeps the last records and says so
 * ("unavailable"), never silence.
 */
export function useEngineSessions(cwd: string, enabled: boolean, refreshKey: unknown): EngineSessionsState {
  const [state, setState] = useState<EngineSessionsState>({ status: "loading", records: [] });
  // Another project's records never show under this one, even for a moment.
  useEffect(() => {
    setState({ status: "loading", records: [] });
  }, [cwd]);
  useEffect(() => {
    if (!enabled || !cwd || cwd === "~") return;
    let live = true;
    fetchEngineSessions(cwd)
      .then((records) => {
        if (live) setState({ status: "ready", records });
      })
      .catch((error: unknown) => {
        if (!live) return;
        const reason = error instanceof Error ? error.message : String(error);
        setState((prev) => ({ status: "unavailable", records: prev.records, reason }));
      });
    return () => {
      live = false;
    };
  }, [cwd, enabled, refreshKey]);
  return state;
}
