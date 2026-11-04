import type { HarnessEvent } from "../../../integrations/harness/core/types";

/*
 * What voice mode's own session is really doing, from its events: the
 * character's sounds (clipSounds.ts) and its working lines (companion.ts) go by
 * this and never claim more than it knows.
 */

export type WorkPhase = "testing" | "reading" | "editing" | "searching" | "web" | "command" | "helper" | "shipping";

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

/** Voice mode's session started or ended a turn (VoiceMode.tsx, from its `busy`). */
export function setAgentBusy(next: boolean, now = Date.now()) {
  if (next === busy) return;
  busy = next;
  if (next) busySince = now;
  else {
    tools.clear();
    waitingOnOwner = false;
    lastWorkAt = -Infinity;
  }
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
  switch (event.type) {
    case "tool.started": {
      lastWorkAt = now;
      const phase = phaseOfTool(event);
      tools.set(event.callId, phase);
      if (phase === "helper") announceWorkMoment("helper_started");
      break;
    }
    case "tool.updated":
      lastWorkAt = now;
      if (event.status && FINISHED.has(event.status)) {
        const moment = momentOfFinishedTool(tools.get(event.callId) ?? null, event.status);
        tools.delete(event.callId);
        if (moment) announceWorkMoment(moment);
      } else if (event.title || event.kind) tools.set(event.callId, phaseOfTool(event));
      break;
    case "agent.step":
    case "reasoning.delta":
      lastWorkAt = now;
      break;
    case "message.delta":
      // The agent is writing again: the tools it was waiting on have answered.
      tools.clear();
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

/** The phase of the newest tool out, when there is one and it can be told. */
export function agentPhase(): WorkPhase | null {
  if (waitingOnOwner) return null;
  return [...tools.values()].pop() ?? null;
}

export function resetAgentActivityForTests() {
  busy = false;
  busySince = 0;
  lastWorkAt = -Infinity;
  tools.clear();
  waitingOnOwner = false;
}
