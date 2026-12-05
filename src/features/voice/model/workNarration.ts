// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { backgroundModelSettings } from "../../../integrations/harness/core/backgroundEffort";
import { runHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import { pickBackgroundText } from "../../../integrations/harness/core/textHarness";
import type { HarnessEvent } from "../../../integrations/harness/core/types";
import type { HarnessId } from "../../sessions/model/session";
import { momentOfFinishedTool, phaseOfTool, type WorkMoment, type WorkPhase } from "./agentActivity";
import { isVoiceModeOpen, isWhiteboardSpeechOnly, voiceModeSessionId } from "./notificationSpeech";
import { speakableText, wordCount } from "./speakable";
import { isSpeaking } from "./speech";
import { isOwnerTalking, SPEECH_RANK, speechQueue } from "./speechQueue";
import { loadVoicePreferences } from "./voicePreferences";

/*
 * LIVE MID-TASK WORK NARRATION ("Explain work live"):
 * Combines two complementary paths so the user hears what is being built,
 * tested, and how pieces connect while a task is actively running:
 *
 *   1. Option A (`liveNarrationTurnBlock`): When hands-free voice mode is active
 *      and `liveWorkNarration` is on, attaches a compact instruction tail telling
 *      the working agent to write 1-2 plain spoken sentences between tool batches.
 *      `turnSpeech.ts` (`SentenceStream`) already streams `message.delta` live.
 *
 *   2. Option B (`createWorkNarrator` / `observeNarrationEvent`): When an agent
 *      runs tools back-to-back without writing prose (or emits reasoning + tool
 *      events), buffers recent tool actions, affected file names, test outcomes,
 *      and reasoning context, then speaks a brief educational update using the
 *      background text harness (falling back to a deterministic phase/file line).
 */

/** Origin tag for the automated voice narration tail (`sessions/model/promptOrigin.ts`). */
export const LIVE_NARRATION_ORIGIN = "automated:voice_narration" as const;

export const NARRATION_QUIET_MS = 12_000;
export const NARRATION_MILESTONE_MS = 3_500;
export const NARRATION_MIN_GAP_MS = 18_000;
export const NARRATION_TIMEOUT_MS = 12_000;
export const MAX_NARRATION_WORDS = 75;
const MAX_REASONING_CHARS = 1_200;
const MAX_BUFFERED_TOOLS = 8;
const MAX_DETAIL_CHARS = 240;

/**
 * Prompt tail added to a turn when hands-free voice mode is active on `sessionId`
 * and "Explain work live" is enabled. Returns `""` otherwise.
 */
export function liveNarrationTurnBlock(
  sessionId: string,
  options: { rawCommand?: boolean; whiteboardActive?: boolean } = {},
): string {
  if (options.rawCommand || options.whiteboardActive) return "";
  if (!isVoiceModeOpen() || voiceModeSessionId() !== sessionId || isWhiteboardSpeechOnly()) return "";
  if (loadVoicePreferences().liveWorkNarration === false) return "";
  return [
    "",
    "",
    "<voice_live_narration>",
    "Hands-free voice mode is active with live explanation on. Teach the user like a friendly senior engineer guiding an attentive student: between tool batches, write 2 to 3 clear spoken sentences naming the exact function, component, or command you are working on, explaining WHAT it does, and explaining WHY it matters (for example, how a new check prevents a security breach, race condition, or regression, or what a specific test command is proving). Never say vague filler like 'I am running a command' or 'editing files' without saying WHICH command or function and WHY. Plain spoken English only: no markdown, code blocks, full paths, or bullet lists.",
    "</voice_live_narration>",
  ].join("\n");
}

export type NarratedTool = {
  callId: string;
  phase: WorkPhase | null;
  title: string;
  target: string;
  /** Actual command string or short edit/output detail so narration explains WHAT and WHY. */
  detail?: string;
  /** Worker label when this tool ran inside an orchestration worker session. */
  worker?: string;
  status?: string;
};

export type NarrationTurnContext = {
  harness?: HarnessId;
  cwd?: string;
};

export type NarrationSnapshot = {
  tools: readonly NarratedTool[];
  reasoning: string;
  milestone: WorkMoment | null;
  phase: WorkPhase | null;
};

function baseFileName(path: string | undefined): string {
  if (!path) return "";
  const cleaned = path.split(/[\\/]/).pop()?.trim() ?? "";
  return cleaned.replace(/\s+/g, " ");
}

function targetFromEvent(event: {
  paths?: string[];
  preview?: { path?: string; fileName?: string; title?: string };
}): string {
  const fromPath = event.paths?.find((p) => p.trim().length > 0);
  if (fromPath) return baseFileName(fromPath);
  return baseFileName(event.preview?.fileName ?? event.preview?.path);
}

function detailFromEvent(event: {
  title?: string;
  detail?: string;
  preview?: { command?: string; diff?: string; after?: string; text?: string; title?: string };
  explain?: { title?: string; sentences?: readonly string[] };
}): string {
  const explainBits = [event.explain?.title, ...(event.explain?.sentences ?? [])].filter((s): s is string =>
    Boolean(s?.trim()),
  );
  if (explainBits.length) return explainBits.join(" — ").slice(0, MAX_DETAIL_CHARS);
  const raw =
    event.preview?.command?.trim() ||
    event.detail?.trim() ||
    event.preview?.text?.trim() ||
    event.preview?.diff?.trim() ||
    event.preview?.after?.trim() ||
    "";
  return raw.replace(/\s+/g, " ").slice(0, MAX_DETAIL_CHARS);
}

/** Builds a compact prompt asking the background model to explain the active work like a mentor teaching a student. */
export function buildWorkNarrationPrompt(snapshot: NarrationSnapshot): string {
  const toolLines = snapshot.tools.map((t) => {
    const parts = [
      t.worker ? `[${t.worker}]` : "",
      t.phase ?? "working",
      t.target ? `on ${t.target}` : "",
      t.title ? `(${t.title})` : "",
      t.detail ? `— ${t.detail}` : "",
      t.status ? `[${t.status}]` : "",
    ];
    return `- ${parts.filter(Boolean).join(" ")}`;
  });
  const lines = [
    "You are narrating live while a coding agent (or its orchestrator workers) works, teaching the user like a friendly senior engineer guiding an attentive student.",
    "Write 2 to 3 clear, plain spoken sentences explaining: (1) WHICH exact function, file, or command is being worked on right now (never just say 'running a command' — name the command or check), (2) WHAT it does, and (3) WHY it matters (for example: protecting against a security bug, validating types, preventing a race condition, or wiring a feature end to end).",
    "Plain spoken English only: no markdown, no code blocks, no full file paths, no bullet lists, and never claim the whole task is finished.",
    "",
    "Recent actions:",
    ...(toolLines.length ? toolLines : [`- ${snapshot.phase ?? "working"}`]),
  ];
  if (snapshot.milestone) lines.push(`Latest outcome: ${snapshot.milestone}`);
  if (snapshot.reasoning.trim()) {
    lines.push("", "Agent notes:", snapshot.reasoning.trim().slice(-MAX_REASONING_CHARS));
  }
  return lines.join("\n");
}

function explainCommandDetail(raw: string): { what: string; why: string } | null {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return null;
  const low = clean.toLowerCase();
  if (/\b(vitest|jest|pytest|cargo test|npm test|pnpm test)\b/.test(low)) {
    const runner = low.includes("vitest")
      ? "Vitest"
      : low.includes("cargo test")
        ? "Cargo test"
        : low.includes("pytest")
          ? "Pytest"
          : "the test suite";
    return {
      what: `running ${runner}`,
      why: "to prove the new logic handles edge cases without breaking existing behavior",
    };
  }
  if (/\b(tsc|typecheck|mypy|pyright|cargo check)\b/.test(low)) {
    const checker = low.includes("cargo check") ? "Cargo check" : low.includes("tsc") ? "TypeScript type checking" : "static type checking";
    return {
      what: `running ${checker}`,
      why: "to catch any mismatched types or broken imports before runtime",
    };
  }
  if (/\b(eslint|clippy|ruff|biome|lint)\b/.test(low)) {
    return {
      what: "running the linter",
      why: "to catch code-quality issues, unsafe patterns, and unused code early",
    };
  }
  if (/\b(vite build|npm run build|cargo build|next build|tauri build)\b/.test(low)) {
    return {
      what: "running a production build",
      why: "to make sure everything compiles and bundles cleanly",
    };
  }
  if (/\bgit\s+(diff|status|log)\b/.test(low)) {
    return {
      what: `inspecting git ${low.includes("diff") ? "diff" : low.includes("log") ? "history" : "status"}`,
      why: "to double-check exactly what changed before moving forward",
    };
  }
  const shortCmd = clean.split(/[;&|]/)[0]?.trim().slice(0, 60) ?? "";
  if (!shortCmd || /^(command|shell|bash|run|exec)$/i.test(shortCmd)) return null;
  return {
    what: `running ${shortCmd}`,
    why: "to verify this step against the live workspace",
  };
}

/** Deterministic fallback sentence from verified tool phases, file names, commands, and outcomes. */
export function fallbackNarrationLine(snapshot: NarrationSnapshot): string {
  const targets = [...new Set(snapshot.tools.map((t) => t.target).filter(Boolean))].slice(0, 2);
  const targetText = targets.length === 2 ? `${targets[0]} and ${targets[1]}` : targets[0] ?? "";
  const latest = snapshot.tools[snapshot.tools.length - 1];
  const actor = latest?.worker ? `${latest.worker} is` : "I'm";
  const cmdHint = explainCommandDetail(latest?.detail || latest?.title || "");

  if (snapshot.milestone === "tests_passed") {
    return targetText
      ? `The tests for ${targetText} passed, and I'm continuing with the next step.`
      : "That test run passed, and I'm moving on to the next step.";
  }
  if (snapshot.milestone === "tests_failed") {
    return targetText
      ? `The tests involving ${targetText} failed, so I'm checking what needs fixing.`
      : "A test run failed, so I'm checking what broke.";
  }
  if (snapshot.milestone === "tool_failed") {
    return cmdHint
      ? `The step ${cmdHint.what} hit an error, so I'm reading the failure to see what needs fixing.`
      : "A command hit an error, so I'm inspecting what failed.";
  }

  switch (snapshot.phase) {
    case "editing":
      return targetText
        ? `${actor} updating ${targetText} right now to wire in this change.`
        : `${actor} editing the code files right now.`;
    case "testing":
      if (targetText) return `${actor} running tests on ${targetText} to verify the behavior.`;
      if (cmdHint) return `${actor} ${cmdHint.what} ${cmdHint.why}.`;
      return `${actor} running the tests to verify the changes.`;
    case "reading":
      return targetText
        ? `${actor} reading ${targetText} to see how the parts connect.`
        : `${actor} reading through the code to check how everything connects.`;
    case "searching":
      return latest?.detail
        ? `${actor} searching the codebase for ${latest.detail.slice(0, 50)} to see everywhere this connects.`
        : `${actor} searching the codebase to locate where this connects.`;
    case "helper":
      return latest?.worker
        ? `${latest.worker} is working on ${targetText || "its assigned slice"} in parallel right now.`
        : "A helper agent is working on part of this task in parallel.";
    case "shipping":
      return cmdHint
        ? `${actor} ${cmdHint.what} ${cmdHint.why}.`
        : `${actor} checking the repository changes now.`;
    case "web":
      return `${actor} looking up documentation online for this piece.`;
    case "command":
      if (cmdHint) return `${actor} ${cmdHint.what} ${cmdHint.why}.`;
      return `${actor} running a build or check command right now.`;
    default:
      if (cmdHint) return `${actor} ${cmdHint.what} ${cmdHint.why}.`;
      return targetText
        ? `${actor} working on ${targetText} right now.`
        : "Still working through the steps on this task.";
  }
}

type TurnBuffer = {
  generation: number;
  context: NarrationTurnContext;
  startedAt: number;
  lastProseAt: number;
  lastNarrationAt: number;
  lastLine: string;
  tools: NarratedTool[];
  reasoning: string;
  milestone: WorkMoment | null;
  latestPhase: WorkPhase | null;
  dirty: boolean;
  inFlight: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

export type WorkNarratorDeps = {
  say?: (line: string) => void;
  summarize?: (prompt: string, context: NarrationTurnContext) => Promise<string>;
  isAllowed?: (sessionId: string) => boolean;
  isBusySpeaking?: () => boolean;
  now?: () => number;
};

async function defaultSummarize(prompt: string, context: NarrationTurnContext): Promise<string> {
  if (!context.harness || !context.cwd) return "";
  const target = pickBackgroundText(context.harness);
  if (!target) return "";
  return runHarnessTextPrompt({
    harness: target.harness,
    cwd: context.cwd,
    model: target.model,
    modelSettings: target.modelSettings ?? backgroundModelSettings(target.harness),
    prompt,
    intent: "plan",
    timeoutMs: NARRATION_TIMEOUT_MS,
  });
}

function cleanNarration(raw: string): string {
  const clean = speakableText(raw);
  if (!clean) return "";
  if (wordCount(clean) <= MAX_NARRATION_WORDS) return clean;
  const words = clean.split(/\s+/).slice(0, MAX_NARRATION_WORDS).join(" ");
  return `${words.replace(/[,:;]$/, "")}.`;
}

export function createWorkNarrator(deps: WorkNarratorDeps = {}) {
  const turns = new Map<string, TurnBuffer>();
  let nextGen = 1;

  const now = deps.now ?? (() => Date.now());
  const say = deps.say ?? ((line: string) => void speechQueue.say(SPEECH_RANK.progress, line));
  const summarize = deps.summarize ?? defaultSummarize;
  const isAllowed =
    deps.isAllowed ??
    ((sessionId: string) =>
      isVoiceModeOpen() &&
      voiceModeSessionId() === sessionId &&
      !isWhiteboardSpeechOnly() &&
      loadVoicePreferences().liveWorkNarration !== false);
  const isBusySpeaking =
    deps.isBusySpeaking ?? (() => isSpeaking() || isOwnerTalking() || speechQueue.busy());

  const clearTimer = (turn: TurnBuffer) => {
    if (turn.timer !== null) {
      clearTimeout(turn.timer);
      turn.timer = null;
    }
  };

  const schedule = (sessionId: string, turn: TurnBuffer) => {
    clearTimer(turn);
    if (!turn.dirty || turn.inFlight || !isAllowed(sessionId)) return;
    const t = now();
    const quietWait = turn.milestone ? NARRATION_MILESTONE_MS : NARRATION_QUIET_MS;
    const dueAfterProse = Math.max(turn.startedAt, turn.lastProseAt) + quietWait;
    const dueAfterLast = turn.lastNarrationAt + NARRATION_MIN_GAP_MS;
    const delayMs = Math.max(0, Math.max(dueAfterProse, dueAfterLast) - t);
    turn.timer = setTimeout(() => {
      turn.timer = null;
      void emit(sessionId, turn);
    }, delayMs);
  };

  const emit = async (sessionId: string, turn: TurnBuffer) => {
    const current = turns.get(sessionId);
    if (!current || current !== turn || !turn.dirty || turn.inFlight) return;
    if (!isAllowed(sessionId)) {
      turn.dirty = false;
      return;
    }
    const t = now();
    const quietWait = turn.milestone ? NARRATION_MILESTONE_MS : NARRATION_QUIET_MS;
    if (t - Math.max(turn.startedAt, turn.lastProseAt) < quietWait || t - turn.lastNarrationAt < NARRATION_MIN_GAP_MS) {
      schedule(sessionId, turn);
      return;
    }
    if (isBusySpeaking()) {
      turn.timer = setTimeout(() => {
        turn.timer = null;
        void emit(sessionId, turn);
      }, 2000);
      return;
    }

    const gen = turn.generation;
    const proseMark = turn.lastProseAt;
    const snapshot: NarrationSnapshot = {
      tools: [...turn.tools],
      reasoning: turn.reasoning,
      milestone: turn.milestone,
      phase: turn.latestPhase,
    };
    turn.tools = [];
    turn.reasoning = "";
    turn.milestone = null;
    turn.dirty = false;
    turn.inFlight = true;

    let line = "";
    try {
      const raw = await summarize(buildWorkNarrationPrompt(snapshot), turn.context);
      line = cleanNarration(raw);
    } catch {
      line = "";
    } finally {
      turn.inFlight = false;
    }

    if (!line) line = fallbackNarrationLine(snapshot);
    const active = turns.get(sessionId);
    if (!active || active !== turn || active.generation !== gen) return;
    // If real prose streamed while summarizing, or the user turned it off, drop this narration.
    if (!isAllowed(sessionId) || active.lastProseAt > proseMark) return;
    if (line && line !== active.lastLine) {
      active.lastLine = line;
      active.lastNarrationAt = now();
      say(line);
    }
    if (active.dirty) schedule(sessionId, active);
  };

  const observeIntoTurn = (
    sessionId: string,
    turn: TurnBuffer,
    event: HarnessEvent,
    workerLabel?: string,
  ) => {
    const t = now();
    switch (event.type) {
      case "message.delta":
        turn.lastProseAt = t;
        turn.tools = [];
        turn.reasoning = "";
        turn.milestone = null;
        turn.dirty = false;
        clearTimer(turn);
        break;
      case "reasoning.delta":
        if (event.text.trim()) {
          const prefix = workerLabel ? `\n${workerLabel}: ` : "";
          turn.reasoning = `${turn.reasoning}${prefix}${event.text}`.slice(-MAX_REASONING_CHARS);
          turn.dirty = true;
          schedule(sessionId, turn);
        }
        break;
      case "tool.started": {
        const phase = phaseOfTool(event);
        if (phase) turn.latestPhase = phase;
        const detail = detailFromEvent(event);
        const entry: NarratedTool = {
          callId: workerLabel ? `${workerLabel}:${event.callId}` : event.callId,
          phase,
          title: event.title,
          target: targetFromEvent(event),
          ...(detail ? { detail } : {}),
          ...(workerLabel ? { worker: workerLabel } : {}),
          status: event.status,
        };
        turn.tools = [...turn.tools.slice(-(MAX_BUFFERED_TOOLS - 1)), entry];
        turn.dirty = true;
        schedule(sessionId, turn);
        break;
      }
      case "tool.updated": {
        const key = workerLabel ? `${workerLabel}:${event.callId}` : event.callId;
        const existing = turn.tools.find((item) => item.callId === key);
        const phase = existing?.phase ?? phaseOfTool(event);
        if (phase) turn.latestPhase = phase;
        const target = targetFromEvent(event) || existing?.target || "";
        const detail = detailFromEvent(event) || existing?.detail || "";
        if (existing) {
          existing.status = event.status ?? existing.status;
          if (target) existing.target = target;
          if (event.title) existing.title = event.title;
          if (detail) existing.detail = detail;
        } else {
          turn.tools = [
            ...turn.tools.slice(-(MAX_BUFFERED_TOOLS - 1)),
            {
              callId: key,
              phase,
              title: event.title ?? "",
              target,
              ...(detail ? { detail } : {}),
              ...(workerLabel ? { worker: workerLabel } : {}),
              status: event.status,
            },
          ];
        }
        if (event.status) {
          const moment = momentOfFinishedTool(phase, event.status);
          if (moment === "tests_passed" || moment === "tests_failed" || moment === "tool_failed") {
            turn.milestone = moment;
          }
        }
        turn.dirty = true;
        schedule(sessionId, turn);
        break;
      }
      case "agent.step":
        if (event.text.trim()) {
          const who = event.agentName || workerLabel;
          const label = who ? `${who}: ${event.text}` : event.text;
          turn.reasoning = `${turn.reasoning}\n${label}`.slice(-MAX_REASONING_CHARS);
          turn.dirty = true;
          schedule(sessionId, turn);
        }
        break;
      default:
        break;
    }
  };

  return {
    beginTurn(sessionId: string, context: NarrationTurnContext = {}) {
      const existing = turns.get(sessionId);
      if (existing) clearTimer(existing);
      const t = now();
      turns.set(sessionId, {
        generation: nextGen++,
        context,
        startedAt: t,
        lastProseAt: -Infinity,
        lastNarrationAt: -Infinity,
        lastLine: "",
        tools: [],
        reasoning: "",
        milestone: null,
        latestPhase: null,
        dirty: false,
        inFlight: false,
        timer: null,
      });
    },

    observeEvent(sessionId: string, event: HarnessEvent) {
      const turn = turns.get(sessionId);
      if (!turn) return;
      observeIntoTurn(sessionId, turn, event);
    },

    /**
     * Observes events from an Orchestrator worker session and narrates them on
     * the lead session's voice line even while the lead itself is waiting for workers.
     */
    observeWorkerEvent(
      leadSessionId: string,
      workerLabel: string,
      event: HarnessEvent,
      context: NarrationTurnContext = {},
    ) {
      if (!isAllowed(leadSessionId)) return;
      let turn = turns.get(leadSessionId);
      if (!turn) {
        const t = now();
        turn = {
          generation: nextGen++,
          context,
          startedAt: t,
          lastProseAt: -Infinity,
          lastNarrationAt: -Infinity,
          lastLine: "",
          tools: [],
          reasoning: "",
          milestone: null,
          latestPhase: null,
          dirty: false,
          inFlight: false,
          timer: null,
        };
        turns.set(leadSessionId, turn);
      } else if (!turn.context.harness && context.harness) {
        turn.context = { ...turn.context, ...context };
      }
      if (event.type === "message.delta") {
        // Capture concise worker prose into reasoning context so the mentor narration
        // can explain WHY the worker is making this change, without letting workers talk over the lead.
        if (event.text.trim()) {
          const line = `${workerLabel}: ${event.text.trim()}`;
          turn.reasoning = `${turn.reasoning}\n${line}`.slice(-MAX_REASONING_CHARS);
          turn.dirty = true;
          schedule(leadSessionId, turn);
        }
        return;
      }
      observeIntoTurn(leadSessionId, turn, event, workerLabel);
    },

    endTurn(sessionId: string) {
      const turn = turns.get(sessionId);
      if (!turn) return;
      turn.generation += 1;
      clearTimer(turn);
      turns.delete(sessionId);
    },

    clearDisabled() {
      for (const [sessionId, turn] of turns.entries()) {
        if (isAllowed(sessionId)) continue;
        turn.generation += 1;
        turn.dirty = false;
        turn.tools = [];
        turn.reasoning = "";
        turn.milestone = null;
        clearTimer(turn);
      }
    },

    resetForTests() {
      for (const turn of turns.values()) clearTimer(turn);
      turns.clear();
    },
  };
}

export const workNarrator = createWorkNarrator();
