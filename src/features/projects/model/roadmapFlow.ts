// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import { loadRoadmapContinuation } from "../../settings/model/agentSettings";
import type { HarnessId } from "../../sessions/model/session";

/*
 * THE ROADMAP FLOW (the owner, 2026-11-13: the agent never stops until the project's roadmap is done).
 * The memory engine holds the roadmap (docs/ROADMAP.md) and decides, from one route:
 * `POST /v1/memory/project/roadmap` (engine `roadmap-flow`). An agent whose CLI has the engine's Stop hook
 * (Claude Code, Codex, Antigravity) is continued by that hook; Watchman does the same for every other agent:
 *
 *   - at each turn end of a session in a project: `turn_end`. "continue" sends the engine's reason into the
 *     SAME session as an automated prompt (`automated:roadmap`: never saved or counted as the owner's
 *     words); "allow" and "ask" send nothing (an "ask" already raised the owner's card);
 *   - the Stop button (every stop, whatever the agent) and an owner message that says stop: `stop`; the
 *     owner's next message that does not say stop: `resume`;
 *   - the project's header shows where the roadmap is: `status`.
 *
 * Called by `app/hooks/useSubmitSession.ts` (turn end, the owner's messages and the continue listener) and
 * `app/hooks/useTurnControls.ts` (Stop); shown by `features/projects/ui/RoadmapProgress.tsx`. The engine
 * keeps the loop guard: two sent-on rounds with no change raise its card and answer "ask".
 */

/** The event a turn end raises to send a continue prompt; `useSubmitSession` sends it with its own submit. */
export const ROADMAP_CONTINUE_EVENT = "watchman-roadmap-continue";

/** Who wrote the continue prompt: Watchman, never the owner (`promptOrigin.ts`). */
export const ROADMAP_ORIGIN = "automated:roadmap" as const;

export type RoadmapAsk = "turn_end" | "status" | "stop" | "resume";

export type MilestoneStatus = "pending" | "in progress" | "done" | "committed";

export type Milestone = { id: string; title: string; status: MilestoneStatus; body: string };

/** Where a project's roadmap stands (the engine's answer to status, stop and resume). */
export type RoadmapView = {
  registered: boolean;
  setupDone: boolean;
  milestones: Milestone[];
  next: string | null;
  finished: boolean;
  stopped: boolean;
};

export type TurnEndAction = "continue" | "allow" | "ask";

export type TurnEndAnswer = { action: TurnEndAction; reason: string; milestone: string | null };

/**
 * Agents whose own CLI runs the engine's Stop hook, which continues them: Watchman sending a continue
 * for these too would send it twice. Antigravity since 2026-11-17: agy 1.5.10's Stop takes
 * `{"decision":"continue"}`, which the engine prints only on a normal stop (engine
 * `providers/agy` `is_normal_stop`), never after an error, a limit or the owner's cancel.
 */
const CONTINUED_BY_THE_ENGINE_HOOK: readonly HarnessId[] = ["claude", "codex", "antigravity"];

export const engineContinues = (harness: HarnessId): boolean => CONTINUED_BY_THE_ENGINE_HOOK.includes(harness);

/**
 * Topic: roadmap stop detection
 * A message that asks the agent to stop or hold local changes without committing
 * ("stop", "please stop", "stop it now", "wait", "wait keep it local for now", "don't commit").
 */
export function isStopMessage(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 || words.length > 8) return false;
  const joined = words.join(" ");
  if (
    words.includes("until") ||
    words.includes("unless") ||
    joined.includes("don't stop") ||
    joined.includes("do not stop")
  ) {
    return false;
  }
  if (
    [
      "keep it local",
      "leave it local",
      "don't commit",
      "do not commit",
      "no commit",
      "without committing",
    ].some((phrase) => joined.includes(phrase))
  ) {
    return true;
  }
  const leadIn = new Set(["please", "pls", "ok", "okay", "hey", "just", "now"]);
  let start = 0;
  while (start < words.length && leadIn.has(words[start])) start += 1;
  const rest = words.slice(start);
  if (rest.length === 0) return false;
  const first = rest[0];
  if (
    (first === "stop" || first === "wait" || first === "hold") &&
    (rest[1] === "using" || rest.slice(1).includes("and"))
  ) {
    return false;
  }
  const filler = new Set(["please", "pls", "now", "it", "here", "all", "that", "right", "just", "for", "me", "on"]);
  const core = rest.filter((word) => !filler.has(word));
  return (
    core.length === 1 &&
    ["stop", "pause", "halt", "cancel", "abort", "enough", "wait", "hold"].includes(core[0])
  );
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const STATUSES: readonly MilestoneStatus[] = ["pending", "in progress", "done", "committed"];

export function parseView(value: unknown): RoadmapView {
  const view = record(value);
  return {
    registered: view.registered === true,
    setupDone: view.setup_done === true,
    milestones: list(view.milestones).map((entry) => {
      const milestone = record(entry);
      const status = str(milestone.status);
      return {
        id: str(milestone.id),
        title: str(milestone.title),
        status: (STATUSES as readonly string[]).includes(status) ? (status as MilestoneStatus) : "pending",
        body: str(milestone.body),
      };
    }),
    next: typeof view.next === "string" ? view.next : null,
    finished: view.finished === true,
    stopped: view.stopped === true,
  };
}

export function parseTurnEnd(value: unknown): TurnEndAnswer {
  const answer = record(value);
  const action = str(answer.action);
  return {
    action: action === "continue" || action === "ask" ? action : "allow",
    reason: str(answer.reason),
    milestone: typeof answer.milestone === "string" ? answer.milestone : null,
  };
}

/** One call to the roadmap route. `cwd` is a folder inside the project (the session's own is fine). */
async function ask(body: {
  cwd: string;
  ask: RoadmapAsk;
  session?: string;
  last_words?: string;
  orchestration_lead?: boolean;
}): Promise<unknown> {
  return engineJson(ENGINE_API.memory.projectRoadmap, { json: body, timeoutMs: 15_000 });
}

/** The engine's decision for a turn that just ended; "allow" when the engine cannot be asked. */
export async function roadmapTurnEnd(
  cwd: string,
  sessionId: string,
  lastWords: string,
  orchestrationLead = false,
): Promise<TurnEndAnswer> {
  try {
    return parseTurnEnd(
      await ask({
        cwd,
        ask: "turn_end",
        session: sessionId,
        last_words: lastWords,
        ...(orchestrationLead ? { orchestration_lead: true } : {}),
      }),
    );
  } catch {
    return { action: "allow", reason: "the engine did not answer", milestone: null };
  }
}

/** Where the project's roadmap stands, or null when the engine cannot be asked. */
export async function roadmapStatus(cwd: string): Promise<RoadmapView | null> {
  try {
    return parseView(await ask({ cwd, ask: "status" }));
  } catch {
    return null;
  }
}

/** The owner stopped (the Stop button, or a message that says stop): the roadmap holds until they speak again. */
export async function roadmapStop(cwd: string): Promise<void> {
  await ask({ cwd, ask: "stop" }).catch(() => undefined);
}

/** The owner spoke again, not to stop: the roadmap goes on. */
export async function roadmapResume(cwd: string): Promise<void> {
  await ask({ cwd, ask: "resume" }).catch(() => undefined);
}

/**
 * What the owner's message means for the roadmap: a message that says stop stops it, any other lets it
 * go on. The send path calls this for every message the owner writes (`origin: "owner"`).
 */
export async function roadmapOwnerMessage(cwd: string, words: string): Promise<void> {
  if (isStopMessage(words)) await roadmapStop(cwd);
  else await roadmapResume(cwd);
}

/** When Watchman last sent each session on through its roadmap, by session id (epoch ms). */
const continuedAt = new Map<string, number>();

/**
 * When Watchman last sent `sessionId` a roadmap continue, or undefined. The heartbeat reads it so it never
 * sends a second continue right behind one (`sessions/model/heartbeat.ts`).
 */
export function roadmapContinuedAt(sessionId: string): number | undefined {
  return continuedAt.get(sessionId);
}

/** Notes a roadmap continue sent into `sessionId` now (also the heartbeat's own roadmap nudge). */
export function noteRoadmapContinue(sessionId: string, now = Date.now()): void {
  continuedAt.set(sessionId, now);
}

/**
 * A turn ended in `cwd` for an agent the engine's hook does not continue: asks the engine, and when it says
 * continue, raises the event that sends its reason into the same session as an automated prompt. Nothing is
 * sent for "allow" or "ask", and nothing at all while the owner has roadmap continuation off (Settings ›
 * Agents). Returns the answer.
 */
export async function continueRoadmap(
  session: { id: string; harness: HarnessId; orchestrationLead?: boolean },
  cwd: string,
  lastWords: string,
  raise: (sessionId: string, prompt: string) => void = raiseContinue,
): Promise<TurnEndAnswer | null> {
  if (engineContinues(session.harness) || !loadRoadmapContinuation()) return null;
  const answer = await roadmapTurnEnd(cwd, session.id, lastWords, Boolean(session.orchestrationLead));
  if (answer.action === "continue" && answer.reason.trim()) {
    noteRoadmapContinue(session.id);
    raise(session.id, answer.reason);
  }
  return answer;
}

/** What the small roadmap line says, or null when the project has no roadmap to show. */
export type RoadmapSummary = {
  done: number;
  total: number;
  /** The one line: where the roadmap is. */
  line: string;
  /** Every milestone with its state, for the hover. */
  detail: string;
  /** Held because the owner stopped it. */
  held: boolean;
};

export function roadmapSummary(view: RoadmapView | null): RoadmapSummary | null {
  if (!view || !view.registered || !view.setupDone || view.milestones.length === 0) return null;
  const total = view.milestones.length;
  const done = view.milestones.filter((milestone) => milestone.status === "done" || milestone.status === "committed").length;
  const next = view.milestones.find((milestone) => milestone.id === view.next);
  const line = view.finished
    ? `Roadmap done: ${total} of ${total} milestones`
    : view.stopped
      ? `Roadmap held, you stopped it: ${done} of ${total} done. Send a message to go on.`
      : `Roadmap: ${done} of ${total} done${next ? `, next ${next.id} ${next.title}` : ""}`;
  const mark: Record<MilestoneStatus, string> = { pending: "to do", "in progress": "in progress", done: "done", committed: "committed" };
  const detail = view.milestones.map((milestone) => `${milestone.id} ${milestone.title}: ${mark[milestone.status]}`).join("\n");
  return { done, total, line, detail, held: view.stopped && !view.finished };
}

function raiseContinue(sessionId: string, prompt: string): void {
  window.dispatchEvent(new CustomEvent(ROADMAP_CONTINUE_EVENT, { detail: { sessionId, prompt } }));
}
