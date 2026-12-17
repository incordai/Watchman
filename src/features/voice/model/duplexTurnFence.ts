// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Full-Duplex Turn Fencing, Mid-Turn Barge-In & Physical Takeover Killswitch
 * (Inspired by Doppio's monotonic turn counter, 96ms onset revocation, and
 * instant local physical-takeover stop).
 *
 * Guarantees:
 *   1. Every voice/chat/computer-use turn gets a strictly monotonic `turnId`.
 *      Any in-flight `incu` tool call or queued batch step bound to an older
 *      `turnId` is fenced out immediately and never dispatches a stale click.
 *   2. Double-Escape (within 750ms) or moving the human mouse >= 48px while
 *      `incu` is actively driving immediately revokes the active turn locally
 *      before any network round-trip.
 *   3. Interrupting a turn mid-reply or mid-action preserves a bounded 45-second
 *      `InterruptedTurnContext` so a follow-up correction ("Wait, keep the title,
 *      only change paragraph 2") automatically carries forward what was stopped.
 */

import { appLog } from "../../../shared/appLog";

export type DuplexInterruptReason =
  | "barge_in_onset"
  | "barge_in_command"
  | "physical_takeover_mouse"
  | "physical_takeover_esc"
  | "window_changed"
  | "manual_stop";

export type DuplexTurnSource = "voice" | "text" | "incu" | "spatial";

export interface ActiveDuplexTurn {
  turnId: number;
  summary: string;
  source: DuplexTurnSource;
  targetWindow: string | null;
  startedAt: number;
  lastSpokenSnippet: string;
  activeTool: string | null;
}

export interface InterruptedTurnContext {
  previousTurnId: number;
  summary: string;
  reason: DuplexInterruptReason;
  interruptedAt: number;
  targetWindow: string | null;
  lastSpokenSnippet: string;
  activeTool: string | null;
  detail?: string;
}

export interface DuplexInterruptEvent {
  previousTurnId: number;
  newTurnId: number;
  reason: DuplexInterruptReason;
  detail?: string;
  atMs: number;
  interrupted: InterruptedTurnContext | null;
}

export type DuplexInterruptListener = (event: DuplexInterruptEvent) => void;

const INTERRUPTED_CONTEXT_TTL_MS = 45_000;
const IMMEDIATE_BARGE_FOLLOWUP_MS = 15_000;
const DOUBLE_ESCAPE_WINDOW_MS = 750;
const POINTER_TAKEOVER_DISTANCE_PX = 48;
const POINTER_TAKEOVER_WINDOW_MS = 280;

const CORRECTION_CUE_RE =
  /^(?:wait|hold\s+on|stop|no\b|nope|actually|instead|scratch\s+that|never\s*mind|cancel\s+that|not\s+that|keep\s+the|only\s+change|change\s+only|change\s+that|make\s+it|use\s+|switch\s+to|don'?t\s+)/i;

let currentTurnId = 1;
let activeTurn: ActiveDuplexTurn | null = null;
let lastInterrupted: InterruptedTurnContext | null = null;
let incuDriving = false;
let incuDrivingWindow: string | null = null;
let syntheticInputUntilMs = 0;

let lastEscapeAtMs = 0;
let pointerAnchor: { x: number; y: number; atMs: number } | null = null;

const interruptListeners = new Set<DuplexInterruptListener>();

/** Current monotonic turn ID (increases on every new turn AND every interruption). */
export function getCurrentDuplexTurnId(): number {
  return currentTurnId;
}

/** True only if `turnId` matches the latest live unfenced turn. */
export function isDuplexTurnLive(turnId: number): boolean {
  return turnId === currentTurnId;
}

export function getActiveDuplexTurn(): ActiveDuplexTurn | null {
  return activeTurn ? { ...activeTurn } : null;
}

export function getLastInterruptedTurn(nowMs = Date.now()): InterruptedTurnContext | null {
  if (!lastInterrupted) return null;
  if (nowMs - lastInterrupted.interruptedAt > INTERRUPTED_CONTEXT_TTL_MS) {
    lastInterrupted = null;
    return null;
  }
  return { ...lastInterrupted };
}

/** Allocate a new monotonic turn ID and register its summary/source. */
export function beginDuplexTurn(params: {
  summary: string;
  source: DuplexTurnSource;
  targetWindow?: string | null;
  nowMs?: number;
}): ActiveDuplexTurn {
  const now = params.nowMs ?? Date.now();
  currentTurnId += 1;
  activeTurn = {
    turnId: currentTurnId,
    summary: params.summary.trim().slice(0, 240),
    source: params.source,
    targetWindow: params.targetWindow ?? incuDrivingWindow ?? null,
    startedAt: now,
    lastSpokenSnippet: "",
    activeTool: null,
  };
  return { ...activeTurn };
}

/** Update the currently spoken TTS snippet for the live turn (used if interrupted mid-sentence). */
export function recordTurnSpokenSnippet(snippet: string): void {
  const clean = snippet.trim().slice(0, 180);
  if (!clean) return;
  if (!activeTurn) {
    activeTurn = {
      turnId: currentTurnId,
      summary: "",
      source: "voice",
      targetWindow: incuDrivingWindow,
      startedAt: Date.now(),
      lastSpokenSnippet: clean,
      activeTool: null,
    };
    return;
  }
  activeTurn.lastSpokenSnippet = clean;
}

/** Update the active desktop tool & target window for the live turn. */
export function recordTurnTool(tool: string | null, targetWindow?: string | null): void {
  if (!activeTurn && tool) {
    activeTurn = {
      turnId: currentTurnId,
      summary: tool,
      source: "incu",
      targetWindow: targetWindow ?? incuDrivingWindow,
      startedAt: Date.now(),
      lastSpokenSnippet: "",
      activeTool: tool,
    };
    return;
  }
  if (activeTurn) {
    activeTurn.activeTool = tool;
    if (targetWindow !== undefined) activeTurn.targetWindow = targetWindow;
  }
}

/** Mark whether `incu` is actively driving desktop mouse/keyboard input. */
export function markIncuDriving(active: boolean, targetWindow?: string | null): void {
  incuDriving = active;
  if (active) {
    if (targetWindow !== undefined) incuDrivingWindow = targetWindow;
    pointerAnchor = null;
  } else {
    pointerAnchor = null;
    if (targetWindow === null) incuDrivingWindow = null;
  }
}

export function isIncuActivelyDriving(): boolean {
  return incuDriving;
}

/**
 * Suppresses physical pointer-takeover false positives during a brief window while
 * `incu` itself synthesizes a mouse move/click (default 160 ms).
 */
export function markSyntheticInputWindow(durationMs = 160, nowMs = Date.now()): void {
  const until = nowMs + Math.max(0, durationMs);
  if (until > syntheticInputUntilMs) {
    syntheticInputUntilMs = until;
  }
  pointerAnchor = null;
}

/** Subscribe to instant local turn-revocation events (TTS stop, Incu cancel, etc.). */
export function onDuplexInterrupt(listener: DuplexInterruptListener): () => void {
  interruptListeners.add(listener);
  return () => {
    interruptListeners.delete(listener);
  };
}

/**
 * Immediately revokes the active turn by advancing `currentTurnId`, captures
 * `InterruptedTurnContext` for follow-up correction carryover, and synchronously
 * notifies all cancellation hooks.
 */
export function interruptDuplexTurn(
  reason: DuplexInterruptReason,
  detail?: string,
  nowMs = Date.now(),
): DuplexInterruptEvent {
  const previousTurnId = currentTurnId;
  const hadActive = activeTurn;
  const snippet = hadActive?.lastSpokenSnippet?.trim() ?? "";
  const summary = hadActive?.summary?.trim() ?? "";
  const activeTool = hadActive?.activeTool ?? null;
  const targetWindow = hadActive?.targetWindow ?? incuDrivingWindow ?? null;

  const interrupted: InterruptedTurnContext | null =
    summary || snippet || activeTool || incuDriving
      ? {
          previousTurnId,
          summary: summary || activeTool || "previous response",
          reason,
          interruptedAt: nowMs,
          targetWindow,
          lastSpokenSnippet: snippet,
          activeTool,
          detail,
        }
      : null;

  currentTurnId += 1;
  activeTurn = null;
  incuDriving = false;
  pointerAnchor = null;
  if (interrupted) {
    lastInterrupted = interrupted;
  }

  appLog(
    "duplex.interrupt",
    `reason=${reason} prev=${previousTurnId} next=${currentTurnId} tool=${activeTool ?? "none"} win=${targetWindow ?? "none"}`,
  );

  const event: DuplexInterruptEvent = {
    previousTurnId,
    newTurnId: currentTurnId,
    reason,
    detail,
    atMs: nowMs,
    interrupted,
  };

  for (const listener of [...interruptListeners]) {
    try {
      listener(event);
    } catch {
      // One subscriber failing must never prevent other safety stops from firing.
    }
  }

  return event;
}

/**
 * If a turn was recently interrupted and the user's new utterance is a correction
 * (e.g. "Wait, keep the title, change only paragraph 2") or arrives right after
 * barge-in, consumes the interrupted context and returns a clean merged prompt.
 */
export function consumeInterruptedCorrection(
  utterance: string,
  nowMs = Date.now(),
): {
  applied: boolean;
  interrupted: InterruptedTurnContext | null;
  prompt: string;
} {
  const clean = utterance.trim();
  const ctx = getLastInterruptedTurn(nowMs);
  if (!clean || !ctx) {
    return { applied: false, interrupted: null, prompt: clean };
  }

  const ageMs = nowMs - ctx.interruptedAt;
  const isBargeFollowup =
    (ctx.reason === "barge_in_onset" || ctx.reason === "barge_in_command") &&
    ageMs <= IMMEDIATE_BARGE_FOLLOWUP_MS;
  const hasCorrectionCue = CORRECTION_CUE_RE.test(clean);

  if (!isBargeFollowup && !hasCorrectionCue) {
    return { applied: false, interrupted: null, prompt: clean };
  }

  // Consume once so later unrelated turns never inherit stale correction state.
  lastInterrupted = null;

  const parts: string[] = [`Interrupted prior turn: "${ctx.summary}"`];
  if (ctx.targetWindow) parts.push(`window="${ctx.targetWindow}"`);
  if (ctx.activeTool) parts.push(`stopped_tool="${ctx.activeTool}"`);
  if (ctx.lastSpokenSnippet) parts.push(`mid_reply="${ctx.lastSpokenSnippet}"`);
  const prompt = `[${parts.join(" | ")}]\nUser correction (check current state before continuing): ${clean}`;

  appLog("duplex.correction_merged", `prev=${ctx.previousTurnId} ageMs=${ageMs}`);
  return { applied: true, interrupted: ctx, prompt };
}

/**
 * Local Double-Escape killswitch: two Escape presses within 750 ms immediately
 * revoke the active turn & desktop control with zero network round-trip.
 */
export function recordEscapePress(nowMs = Date.now()): boolean {
  if (lastEscapeAtMs > 0 && nowMs - lastEscapeAtMs <= DOUBLE_ESCAPE_WINDOW_MS) {
    lastEscapeAtMs = 0;
    interruptDuplexTurn("physical_takeover_esc", "double-escape", nowMs);
    return true;
  }
  lastEscapeAtMs = nowMs;
  return false;
}

/**
 * Physical mouse takeover detector: if `incu` is actively driving and the human
 * moves the pointer >= 48px outside the synthetic input grace window, immediately
 * cancel desktop automation and yield control back to the human.
 */
export function recordHumanPointerMove(x: number, y: number, nowMs = Date.now()): boolean {
  if (!incuDriving) {
    pointerAnchor = null;
    return false;
  }
  if (nowMs < syntheticInputUntilMs) {
    pointerAnchor = null;
    return false;
  }
  if (!pointerAnchor || nowMs - pointerAnchor.atMs > POINTER_TAKEOVER_WINDOW_MS) {
    pointerAnchor = { x, y, atMs: nowMs };
    return false;
  }
  const dist = Math.hypot(x - pointerAnchor.x, y - pointerAnchor.y);
  if (dist >= POINTER_TAKEOVER_DISTANCE_PX) {
    pointerAnchor = null;
    interruptDuplexTurn("physical_takeover_mouse", `moved=${Math.round(dist)}px`, nowMs);
    return true;
  }
  return false;
}

let installedListenerRefCount = 0;
let teardownDomListeners: (() => void) | null = null;

/**
 * Installs ref-counted global Double-Escape + physical pointer takeover listeners
 * on `window`. Safe to call from multiple components; cleans up on last unmount.
 */
export function installDuplexTakeoverListeners(): () => void {
  if (typeof window === "undefined") return () => {};
  installedListenerRefCount += 1;
  if (!teardownDomListeners) {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !ev.repeat) {
        recordEscapePress();
      }
    };
    const onPointerMove = (ev: PointerEvent) => {
      if (incuDriving) {
        recordHumanPointerMove(ev.screenX || ev.clientX, ev.screenY || ev.clientY);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointermove", onPointerMove, { passive: true, capture: true });
    teardownDomListeners = () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointermove", onPointerMove, true);
      teardownDomListeners = null;
    };
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    installedListenerRefCount = Math.max(0, installedListenerRefCount - 1);
    if (installedListenerRefCount === 0 && teardownDomListeners) {
      teardownDomListeners();
    }
  };
}

/** Test-only reset helper. */
export function resetDuplexTurnFenceForTests(): void {
  currentTurnId = 1;
  activeTurn = null;
  lastInterrupted = null;
  incuDriving = false;
  incuDrivingWindow = null;
  syntheticInputUntilMs = 0;
  lastEscapeAtMs = 0;
  pointerAnchor = null;
  interruptListeners.clear();
}
