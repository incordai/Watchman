// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessEvent } from "../../../integrations/harness/core/types";

/*
 * What voice mode's own session is really doing, from its events: the
 * character's sounds (clipSounds.ts) and its working lines (companion.ts) go by
 * this and never claim more than it knows.
 */

/**
 * What the agent is doing. The last three are waits the voice says too (the owner, 2026-11-11:
 * "the voice agent must know everything happening"): `queued`, its build or test run waits in
 * the engine's queue while another agent uses the machine; `background`, it waits on a job it
 * left running; `compacting`, Watchman compacts the conversation in the background.
 */
export type WorkPhase =
  | "testing"
  | "reading"
  | "editing"
  | "searching"
  | "web"
  | "command"
  | "helper"
  | "shipping"
  | "queued"
  | "background"
  | "compacting";

/** The engine's answer to a run it queued (`cli/run_queue.rs` queued_reason), in a tool's result. */
const QUEUED_ANSWER = "QUEUED, not refused";

/** A sign of work this recent still counts: the agent between two tools is still working. */
export const WORK_RECENT_MS = 30_000;

const TEST_RUN =
  /\b(?:vitest|jest|pytest|playwright|rspec|mocha|ctest|(?:cargo|go|dotnet|mvn|gradle|deno|bun) test|(?:npm|yarn|pnpm)(?: run)? test)\b/i;
const SHIPPING = /\bgit (?:commit|push|merge)\b/i;
const FINISHED = new Set(["completed", "success", "failed", "error", "cancelled", "canceled"]);
const WENT_WELL = new Set(["completed", "success"]);
const WENT_WRONG = new Set(["failed", "error"]);

/** The phase a tool call shows, from what it really is; null when it can't be told. */
export function phaseOfTool(tool: { kind?: string; title?: string; preview?: { kind?: string; title?: string } }): WorkPhase | null {
  const kind = `${tool.kind ?? ""} ${tool.preview?.kind ?? ""}`.toLowerCase();
  const words = `${tool.title ?? ""} ${tool.preview?.title ?? ""}`;
  const shell = /shell|bash|command|exec|terminal/.test(kind);
  if ((shell || !kind.trim()) && TEST_RUN.test(words)) return "testing";
  if ((shell || !kind.trim()) && SHIPPING.test(words)) return "shipping";
  if (/web|fetch|browser/.test(kind)) return "web";
  if (/agent|task/.test(kind)) return "helper";
  if (/edit|write|patch|diff/.test(kind)) return "editing";
  if (/search|grep|glob|find/.test(kind)) return "searching";
  if (/read|view/.test(kind)) return "reading";
  return shell ? "command" : null;
}

let busy = false;
let busySince = 0;
let lastWorkAt = -Infinity;
const tools = new Map<string, WorkPhase | null>();
let waitingOnOwner = false;
/** What the agent waits on, when it waits (`queued`, `background`, `compacting`), else null. */
let waitingOn: WorkPhase | null = null;
/**
 * The last work phase a tool showed, kept past the tool's end until another tool shows its own or
 * the turn ends (`agentPhaseHeld`). Claude's tools last a second or two, so with none out the
 * character (the owner watched it, 2026-11-12) always played its standing clips while the agent
 * worked.
 */
let heldPhase: WorkPhase | null = null;
const phaseListeners = new Set<() => void>();

/** Told when `agentPhaseHeld` changes (the character's rotation, ui/avatar/VrmAvatar.tsx). */
export function subscribeAgentPhase(listener: () => void) {
  phaseListeners.add(listener);
  return () => {
    phaseListeners.delete(listener);
  };
}

/** Runs `change` and tells the listeners when it moved `agentPhaseHeld`. */
function noticingPhase(change: () => void) {
  const before = agentPhaseHeld();
  change();
  if (agentPhaseHeld() !== before) for (const listener of phaseListeners) listener();
}

/** Voice mode's session started or ended a turn (VoiceMode.tsx, from its `busy`). */
export function setAgentBusy(next: boolean, now = Date.now()) {
  if (next === busy) return;
  noticingPhase(() => {
    busy = next;
    if (next) busySince = now;
    else {
      tools.clear();
      waitingOnOwner = false;
      lastWorkAt = -Infinity;
      heldPhase = null;
    }
  });
}

/**
 * Something the agent's work just came to, for the character to react to
 * (workGestures.ts). Only what the events really say: a test run's tool ending
 * well, not that any particular test passed.
 */
export type WorkMoment =
  | "tests_passed"
  | "tests_failed"
  | "tool_failed"
  | "edited"
  | "shipped"
  | "helper_started"
  | "asks_owner"
  | "owner_answered"
  | "long_work_done"
  | "very_long_work_done"
  | "signing_off"
  | "turn_failed";

const momentListeners = new Set<(moment: WorkMoment) => void>();
/** Told each moment as it happens (ui/VoiceMode.tsx). */
export function subscribeWorkMoments(listener: (moment: WorkMoment) => void) {
  momentListeners.add(listener);
  return () => {
    momentListeners.delete(listener);
  };
}
/** Tells the listeners; also called by turnSpeech.ts when a turn ends. */
export function announceWorkMoment(moment: WorkMoment) {
  for (const listener of momentListeners) listener(moment);
}

/** What a tool in `phase` ending with `status` comes to; null for what isn't worth reacting to. */
export function momentOfFinishedTool(phase: WorkPhase | null, status: string): WorkMoment | null {
  if (WENT_WRONG.has(status)) return phase === "testing" ? "tests_failed" : "tool_failed";
  if (!WENT_WELL.has(status)) return null;
  if (phase === "testing") return "tests_passed";
  if (phase === "editing") return "edited";
  if (phase === "shipping") return "shipped";
  return null;
}

/** An event of voice mode's session. */
export function noteAgentEvent(event: HarnessEvent, now = Date.now()) {
  noticingPhase(() => applyAgentEvent(event, now));
}

function applyAgentEvent(event: HarnessEvent, now: number) {
  switch (event.type) {
    case "tool.started": {
      lastWorkAt = now;
      const phase = phaseOfTool(event);
      tools.set(event.callId, phase);
      // A tool whose kind can't be told leaves the phase before it standing.
      if (phase) heldPhase = phase;
      // A job left running in the background is a wait; any other tool is work again.
      waitingOn = event.background ? "background" : null;
      if (phase === "helper") announceWorkMoment("helper_started");
      break;
    }
    case "tool.updated":
      lastWorkAt = now;
      if (event.detail?.includes(QUEUED_ANSWER)) {
        // Not a failure: the engine queued the run behind another agent's.
        tools.delete(event.callId);
        waitingOn = "queued";
        break;
      }
      if (event.status && FINISHED.has(event.status)) {
        const moment = momentOfFinishedTool(tools.get(event.callId) ?? null, event.status);
        tools.delete(event.callId);
        if (moment) announceWorkMoment(moment);
      } else if (event.title || event.kind) {
        const phase = phaseOfTool(event);
        tools.set(event.callId, phase);
        if (phase) heldPhase = phase;
      }
      break;
    case "agent.step":
    case "reasoning.delta":
      lastWorkAt = now;
      break;
    case "message.delta":
      // The agent is writing again: the tools it was waiting on have answered.
      tools.clear();
      waitingOn = null;
      break;
    case "background.updated":
      // The jobs left running: waiting on them while any is, not once all are done.
      if (event.tasks.length > 0) waitingOn = "background";
      else if (waitingOn === "background") waitingOn = null;
      break;
    case "status":
      // Watchman's own compaction (`useHandoffAndCompact.ts`) says when it starts and ends.
      if (event.text.startsWith("Compacting")) waitingOn = "compacting";
      else if (event.text === "Compacted context" && waitingOn === "compacting") waitingOn = null;
      break;
    case "approval.requested":
      waitingOnOwner = true;
      announceWorkMoment("asks_owner");
      break;
    case "approval.resolved":
      waitingOnOwner = false;
      lastWorkAt = now;
      announceWorkMoment("owner_answered");
      break;
    default:
      break;
  }
}

export const isAgentBusy = () => busy;
export const agentBusyFor = (now = Date.now()) => (busy ? now - busySince : 0);
/** The agent waits for the owner's answer to an approval, so it is not working. */
export const agentWaitsOnOwner = () => waitingOnOwner;

/** Working right now: a turn is running, and a tool is out or the agent showed work moments ago. */
export function agentWorkingNow(now = Date.now()): boolean {
  if (!busy || waitingOnOwner) return false;
  return tools.size > 0 || now - lastWorkAt < WORK_RECENT_MS;
}

/** What the agent waits on, else the phase of the newest tool out, when it can be told. */
export function agentPhase(): WorkPhase | null {
  if (waitingOnOwner) return null;
  return waitingOn ?? [...tools.values()].pop() ?? null;
}

/**
 * What the character plays its work by: what the agent waits on, else the newest tool's phase, else
 * the last phase a tool showed this turn (`heldPhase`). Null before any tool, after the turn, and
 * while the agent waits for the owner. Speech and sounds go by `agentPhase`, which claims no more
 * than a tool in flight shows.
 */
export function agentPhaseHeld(): WorkPhase | null {
  if (waitingOnOwner) return null;
  return agentPhase() ?? (busy ? heldPhase : null);
}

export function resetAgentActivityForTests() {
  heldPhase = null;
  phaseListeners.clear();
  busy = false;
  busySince = 0;
  lastWorkAt = -Infinity;
  tools.clear();
  waitingOnOwner = false;
  waitingOn = null;
}
