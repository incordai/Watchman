// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";

/*
 * HOW MUCH MEMORY EACH AGENT USES (the owner, 2026-11-15): on an 8 GB Mac,
 * RAM is the real limit on how many agents can run at once, so the sub-agent
 * limit is advised from measured numbers, not a guess.
 *
 * src-tauri/src/agent_memory.rs reads one agent's whole process tree (the
 * agent CLI, its node and other children, its MCP servers) from the child
 * harness.rs already keeps for the session, and the machine's free memory.
 * This side asks only while someone looks: every SAMPLE_MS while a session is
 * on screen (App.tsx, the active tab's panes) or Settings › Agents is open
 * (every running agent), and never while the window is hidden. With no one
 * watching, nothing runs and the last reading is dropped, so no figure is
 * shown from an old reading.
 *
 * Shown beside each session in the list (`ui/AgentMemoryFigure.tsx`) and in
 * Settings › Agents, with one line of advice next to the sub-agent limit
 * (`memoryAdvice`). It only advises: the limit is the owner's to change.
 */

/**
 * What the reading does not count, named rather than left out (the owner, 2026-11-15: every item works
 * for every agent, and what cannot is said). Every provider's chat agent is a child `harness.rs` starts
 * for its session (`HarnessHost::running_pids`), so all are counted, OpenCode 1 with its per-session
 * server, except these two (`opencodeService.ts`; `terminal_agents.rs`).
 */
export const MEMORY_NOT_COUNTED =
  "OpenCode 2 runs every session on one background service shared by all of them, not a child of the session, so its memory is not counted per session (OpenCode 1 runs a server per session and is counted). An agent run in a terminal tab belongs to the terminal, not to a session, and is not counted.";

/** How often the memory is read while someone looks. */
export const SAMPLE_MS = 5_000;
/** A watcher asking for every running agent (Settings › Agents). */
export const ALL_AGENTS = "all" as const;
/**
 * Kept free for the system and Watchman itself when the advice counts how many
 * agents fit: below this a Mac starts to swap and everything slows.
 */
export const HEADROOM_BYTES = 1024 ** 3;

export type SessionMemory = { sessionId: string; bytes: number; processes: number };
/** One reading (`agent_memory.rs` AgentMemory) and when it was taken. */
export type AgentMemoryReading = {
  sessions: SessionMemory[];
  freeBytes: number | null;
  totalBytes: number | null;
  at: number;
};
type Answer = Omit<AgentMemoryReading, "at">;

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** "410 MB" below a gigabyte, "1.2 GB" from one up. */
export function formatMemory(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < GB) return `${Math.max(1, Math.round(bytes / MB))} MB`;
  return `${(bytes / GB).toFixed(1)} GB`;
}

/** What the agents measured hold together, and the average one. */
export function memoryTotals(reading: AgentMemoryReading | null): { total: number; agents: number; average: number | null } {
  const measured = (reading?.sessions ?? []).filter((session) => session.bytes > 0);
  const total = measured.reduce((sum, session) => sum + session.bytes, 0);
  return { total, agents: measured.length, average: measured.length ? total / measured.length : null };
}

/** How many more agents of the measured average size fit in free memory, leaving HEADROOM_BYTES. */
export function agentsThatFit(average: number, freeBytes: number): number {
  if (!(average > 0)) return 0;
  return Math.max(0, Math.floor((freeBytes - HEADROOM_BYTES) / average));
}

/**
 * One line of advice beside the sub-agent limit, from the measured numbers:
 * "Each agent uses about 450 MB here; with 3.1 GB free, 2 at a time is safe."
 * With the limit, it says when the limit is above what fits. Never a change.
 */
export function memoryAdvice(reading: AgentMemoryReading | null, limit?: { value: number }): string {
  const { average } = memoryTotals(reading);
  if (average == null) return "No agent is running in this window yet, so there is nothing measured to advise from.";
  const each = `Each agent uses about ${formatMemory(average)} here`;
  if (reading?.freeBytes == null) return `${each}; the free memory could not be read.`;
  const free = formatMemory(reading.freeBytes);
  const fit = agentsThatFit(average, reading.freeBytes);
  const said =
    fit === 0
      ? `${each}; with ${free} free, one more would push this machine into swap, which slows every agent.`
      : `${each}; with ${free} free, ${fit} at a time ${fit === 1 ? "is" : "are"} safe.`;
  return limit && limit.value > fit ? `${said} The limit is ${limit.value}: lower it if this machine slows.` : said;
}

export type SamplerDeps = {
  /** `agent_memory`: the running agents among `ids`, or all of them for null. */
  read: (ids: string[] | null) => Promise<Answer>;
  now: () => number;
  every: (run: () => void, ms: number) => unknown;
  stop: (timer: unknown) => void;
  /** Whether the window is on screen: a hidden one is not sampled. */
  visible: () => boolean;
};

export type AgentMemorySampler = {
  /** Asks for `ids` (or every agent) under `key` until the returned function is called. */
  watch(key: string, ids: readonly string[] | typeof ALL_AGENTS): () => void;
  current(): AgentMemoryReading | null;
  subscribe(listener: () => void): () => void;
};

/** The sessions to read for the watchers now: null for every agent, [] for none. */
export function wantedIds(watchers: ReadonlyMap<string, readonly string[] | typeof ALL_AGENTS>): string[] | null {
  const ids = new Set<string>();
  for (const wanted of watchers.values()) {
    if (wanted === ALL_AGENTS) return null;
    for (const id of wanted) ids.add(id);
  }
  return [...ids];
}

const byteCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

/** An answer as a reading, whatever came back: what is not a count is left out. */
export function readingOf(answer: unknown): Answer {
  const raw = answer && typeof answer === "object" ? (answer as Record<string, unknown>) : {};
  const sessions = (Array.isArray(raw.sessions) ? raw.sessions : []).flatMap((entry): SessionMemory[] => {
    const one = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const bytes = byteCount(one.bytes);
    const processes = byteCount(one.processes);
    return typeof one.sessionId === "string" && bytes != null && processes != null
      ? [{ sessionId: one.sessionId, bytes, processes }]
      : [];
  });
  return { sessions, freeBytes: byteCount(raw.freeBytes), totalBytes: byteCount(raw.totalBytes) };
}

export function createAgentMemorySampler(deps: SamplerDeps): AgentMemorySampler {
  const watchers = new Map<string, readonly string[] | typeof ALL_AGENTS>();
  const listeners = new Set<() => void>();
  let reading: AgentMemoryReading | null = null;
  let timer: unknown = null;
  // Bumped when sampling stops or what is wanted changes, so an answer to an older ask is dropped.
  let generation = 0;
  const notify = () => listeners.forEach((listener) => listener());

  const sample = () => {
    if (!deps.visible()) return;
    const ids = wantedIds(watchers);
    if (ids !== null && ids.length === 0) return;
    const asked = generation;
    deps.read(ids).then(
      (answer) => {
        if (asked !== generation) return;
        reading = { ...readingOf(answer), at: deps.now() };
        notify();
      },
      () => undefined,
    );
  };

  const changed = () => {
    generation += 1;
    const ids = wantedIds(watchers);
    const anyone = ids === null || ids.length > 0;
    if (!anyone) {
      if (timer != null) deps.stop(timer);
      timer = null;
      if (reading) {
        reading = null;
        notify();
      }
      return;
    }
    sample();
    if (timer == null) timer = deps.every(sample, SAMPLE_MS);
  };

  return {
    watch(key, ids) {
      watchers.set(key, ids === ALL_AGENTS ? ALL_AGENTS : [...ids]);
      changed();
      return () => {
        watchers.delete(key);
        changed();
      };
    },
    current: () => reading,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** This window's sampler, over `agent_memory`. */
export const agentMemory = createAgentMemorySampler({
  read: (ids) => invoke<Answer>("agent_memory", { sessionIds: ids }),
  now: () => Date.now(),
  every: (run, ms) => window.setInterval(run, ms),
  stop: (timer) => window.clearInterval(timer as number),
  visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
});

/** Keeps `ids` (or every agent) sampled while the caller is mounted and `on`. */
export function useAgentMemoryWatch(key: string, ids: readonly string[] | typeof ALL_AGENTS, on = true): void {
  // The ids as one string, so a new array with the same ids does not restart the watch.
  const wanted = ids === ALL_AGENTS ? ALL_AGENTS : [...ids].sort().join("\n");
  useEffect(() => {
    if (!on) return;
    return agentMemory.watch(key, wanted === ALL_AGENTS ? ALL_AGENTS : wanted ? wanted.split("\n") : []);
  }, [key, wanted, on]);
}

export function useAgentMemory(): AgentMemoryReading | null {
  return useSyncExternalStore(agentMemory.subscribe, agentMemory.current);
}

/** The last reading of one session, while it is sampled. */
export function useSessionMemory(sessionId: string): SessionMemory | null {
  return useAgentMemory()?.sessions.find((session) => session.sessionId === sessionId) ?? null;
}
