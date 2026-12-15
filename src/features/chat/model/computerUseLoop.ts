// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * MULTI-TURN COMPUTER-USE LOOP GUARD:
 * - Stuck-loop repeat-action streak detector (catches identical no-op loops)
 * - Closed-loop `step_done` verifier (checks real screen luma/window change)
 * - Hybrid Grounding resolver (AX/UIA element ID first -> Set-of-Mark grid fallback)
 * - Line-by-line streaming action dispatcher with instant AbortSignal cancellation
 */

import type { LiveScreenSource } from "../../live/model/liveScreenSources";

export interface RecordedTurnAction {
  signature: string;
  screenChanged: boolean;
  atMs: number;
}

export class StuckLoopDetector {
  private history: RecordedTurnAction[] = [];
  private repeatStreak = 0;
  private readonly maxNoOpStreak: number;

  constructor(maxNoOpStreak = 3) {
    this.maxNoOpStreak = Math.max(2, maxNoOpStreak);
  }

  reset(): void {
    this.history = [];
    this.repeatStreak = 0;
  }

  /**
   * Records a dispatched action signature (`tool + normalized args`) and whether
   * the screen changed after settling. Returns a stuck error message once the
   * same action repeats `maxNoOpStreak` times with zero screen change.
   */
  record(tool: string, args: Record<string, unknown>, screenChanged: boolean): {
    stuck: boolean;
    streak: number;
    reason: string | null;
  } {
    const sig = `${tool.trim().toLowerCase()}:${JSON.stringify(args ?? {})}`;
    const prev = this.history[this.history.length - 1];
    if (prev && prev.signature === sig && !screenChanged) {
      this.repeatStreak += 1;
    } else if (!screenChanged) {
      // Also count repeating 2-step oscillation (A -> B -> A -> B) with no screen change
      const prev2 = this.history[this.history.length - 2];
      if (prev2 && prev2.signature === sig && !prev?.screenChanged) {
        this.repeatStreak += 1;
      } else {
        this.repeatStreak = 1;
      }
    } else {
      this.repeatStreak = 0;
    }
    this.history.push({ signature: sig, screenChanged, atMs: Date.now() });
    if (this.history.length > 30) {
      this.history.shift();
    }
    if (this.repeatStreak >= this.maxNoOpStreak) {
      return {
        stuck: true,
        streak: this.repeatStreak,
        reason: `Stuck loop detected: "${sig.slice(0, 120)}" repeated ${this.repeatStreak} times with no screen change. Re-capture or ask the user.`,
      };
    }
    return { stuck: false, streak: this.repeatStreak, reason: null };
  }
}

export interface GroundingMark {
  markId: string;
  source: "ax" | "som_grid";
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Hybrid Grounding: uses native AX/UIA elements when available; falls back to
 * a clean numbered Set-of-Mark spatial grid (`#1..#N`) for apps that expose no
 * accessibility tree (Electron canvases, PDFs, games, webgl apps).
 */
export function buildHybridGroundingMarks(params: {
  axElements?: Array<{ id: number; role: string; name: string; x: number; y: number; width: number; height: number }>;
  windowRect?: { x: number; y: number; width: number; height: number };
  cols?: number;
  rows?: number;
}): GroundingMark[] {
  const ax = params.axElements ?? [];
  if (ax.length > 0) {
    return ax.slice(0, 60).map((el) => ({
      markId: `e${el.id}`,
      source: "ax",
      label: `${el.role} "${el.name}"`.trim(),
      x: Math.round(el.x + el.width / 2),
      y: Math.round(el.y + el.height / 2),
      width: Math.round(el.width),
      height: Math.round(el.height),
    }));
  }
  const rect = params.windowRect;
  if (!rect || rect.width <= 0 || rect.height <= 0) return [];
  const cols = Math.max(2, Math.min(8, params.cols ?? 4));
  const rows = Math.max(2, Math.min(6, params.rows ?? 3));
  const cellW = rect.width / cols;
  const cellH = rect.height / rows;
  const marks: GroundingMark[] = [];
  let idx = 1;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      marks.push({
        markId: `#${idx}`,
        source: "som_grid",
        label: `Grid R${r + 1}C${c + 1}`,
        x: Math.round(rect.x + c * cellW + cellW / 2),
        y: Math.round(rect.y + r * cellH + cellH / 2),
        width: Math.round(cellW),
        height: Math.round(cellH),
      });
      idx += 1;
    }
  }
  return marks;
}

/**
 * Verifies a model's claimed `done` against actual pre/post observation deltas
 * (luma diff OR window geometry change). Returns `ok: false` if nothing changed
 * on a mutating turn so the loop can re-prompt instead of hallucinating success.
 */
export function verifyStepDone(params: {
  mutated: boolean;
  lumaDiff: number;
  beforeWindows: LiveScreenSource[];
  afterWindows: LiveScreenSource[];
  minLumaDelta?: number;
}): { verified: boolean; confidence: number; feedback: string | null } {
  if (!params.mutated) {
    return { verified: true, confidence: 1.0, feedback: null };
  }
  const minDelta = params.minLumaDelta ?? 0.008;
  const beforeSig = params.beforeWindows
    .map((w) => `${w.id}:${w.x},${w.y},${w.width}x${w.height}:${w.title}`)
    .join("|");
  const afterSig = params.afterWindows
    .map((w) => `${w.id}:${w.x},${w.y},${w.width}x${w.height}:${w.title}`)
    .join("|");
  const windowChanged = beforeSig !== afterSig && (beforeSig.length > 0 || afterSig.length > 0);
  const visualChanged = params.lumaDiff >= minDelta;
  if (visualChanged || windowChanged) {
    const confidence = Math.min(1, 0.65 + (visualChanged ? 0.25 : 0) + (windowChanged ? 0.1 : 0));
    return { verified: true, confidence, feedback: null };
  }
  return {
    verified: false,
    confidence: 0.2,
    feedback:
      "Verifier detected zero visual or window-state change after the claimed action. Re-check the target window and retry or confirm before finishing.",
  };
}

export interface StreamedActionLine {
  tool: string;
  arguments: Record<string, unknown>;
}

/**
 * Parses streamed JSONL or `tool arg` action chunks incrementally and executes
 * each complete line as it arrives, stopping immediately if `signal.aborted`.
 */
export class StreamingActionDispatcher {
  private buffer = "";
  private queue: Promise<void> = Promise.resolve();
  private executedCount = 0;

  constructor(
    private readonly execute: (line: StreamedActionLine) => Promise<void>,
    private readonly signal?: AbortSignal,
  ) {}

  pushChunk(chunk: string): void {
    if (this.signal?.aborted) return;
    this.buffer += chunk;
    let nl = this.buffer.indexOf("\n");
    while (nl >= 0) {
      const rawLine = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (rawLine) {
        this.enqueueLine(rawLine);
      }
      nl = this.buffer.indexOf("\n");
    }
  }

  async flush(): Promise<number> {
    const tail = this.buffer.trim();
    this.buffer = "";
    if (tail && !this.signal?.aborted) {
      this.enqueueLine(tail);
    }
    await this.queue;
    return this.executedCount;
  }

  private enqueueLine(rawLine: string): void {
    const parsed = parseActionLine(rawLine);
    if (!parsed) return;
    this.queue = this.queue.then(async () => {
      if (this.signal?.aborted) return;
      await this.execute(parsed);
      this.executedCount += 1;
    });
  }
}

export function parseActionLine(rawLine: string): StreamedActionLine | null {
  const s = rawLine.trim();
  if (!s || s.startsWith("#") || s.startsWith("//")) return null;
  if (s.startsWith("{") && s.endsWith("}")) {
    try {
      const obj = JSON.parse(s) as { tool?: unknown; arguments?: unknown; args?: unknown };
      if (typeof obj.tool === "string" && obj.tool.trim()) {
        const a = (obj.arguments ?? obj.args ?? {}) as Record<string, unknown>;
        return { tool: obj.tool.trim(), arguments: typeof a === "object" && a ? a : {} };
      }
    } catch {
      return null;
    }
  }
  return null;
}
