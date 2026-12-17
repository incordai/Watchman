// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Jarhead-Inspired Multi-Task Queued Incu Scheduler
 *
 * Bridges the 5 gaps between single-shot computer-use and true multi-tasking:
 *   1. Compound clause splitter ("open Chrome and post on X.com, then organize Downloads")
 *   2. Dual-lane scheduler (`screen` lane with exclusive Focus Lease vs `background` lane)
 *   3. Dependency chaining + halt-on-failure (dependent steps never click blindly after a failure)
 *   4. Option A/B/C pause & auto-resume (a waiting task resumes cleanly once user picks an option)
 *   5. 0-token voice/chat queue controls ("what is in the queue?", "cancel task 2", "clear queue")
 */

import { stopIncuComputerUse, tryFastIncuPlan } from "./incuClient";
import { normalizeAccentText } from "./accentNormalizer";
import {
  detectAndStoreAmbiguousRequest,
  setPendingDisambiguation,
  type DisambiguationOption,
} from "./optionDisambiguation";
import {
  getCurrentDuplexTurnId,
  isDuplexTurnLive,
  onDuplexInterrupt,
} from "../../voice/model/duplexTurnFence";

export type IncuTaskLane = "screen" | "background";

export type IncuTaskStatus =
  | "queued"
  | "running"
  | "waiting_choice"
  | "done"
  | "failed"
  | "cancelled";

export interface IncuQueuedTask {
  id: string;
  index: number;
  name: string;
  rawText: string;
  lane: IncuTaskLane;
  status: IncuTaskStatus;
  dependsOn?: string;
  /** Inherited target context from an earlier step (e.g. browser="Google Chrome"). */
  inheritedBrowser?: string;
  reply?: string;
  error?: string;
  toolsUsed: string[];
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export interface IncuQueueSnapshot {
  tasks: IncuQueuedTask[];
  runningCount: number;
  queuedCount: number;
  waitingChoiceCount: number;
}

export type TaskStepRunner = (
  task: IncuQueuedTask,
) => Promise<{
  ok: boolean;
  handled: boolean;
  reply: string;
  toolsUsed: string[];
  /** Optional clarified browser name resolved by this step for dependent tasks. */
  resolvedBrowser?: string;
}>;

const ACTION_VERB_HEAD_RE =
  /^(?:please\s+)?(?:open|launch|start|go\s+to|visit|navigate|post|tweet|draft|compose|publish|share|create|write|make|search|find|play|pause|resume|close|quit|exit|kill|organize|sort|clean|move|tile|maximize|minimize|copy|paste|type|click|scroll|switch\s+to|show|tell|send|message|check|read|edit|fix|update)\b/i;

const ATOMIC_SINGLE_TASK_PATTERNS: readonly RegExp[] = [
  /^open\s+and\s+organize\b/i,
  /^search\s+and\s+(?:open|play)\b/i,
  /^open\s+(?:chrome|brave|safari|edge|firefox|arc|google\s+chrome)(?:\s+window)?\s+and\s+(?:only\s+)?(?:x|x\.com|x\s+dot\s+com|twitter|twtter|bluesky|bsky|youtube|gmail|linkedin|reddit|github)\b/i,
  /^open\s+(?:apple\s+tv(?:\s*\+)?|tv\s+app|spotify|(?:apple\s+)?music|netflix|prime\s+video|disney\s*\+?|podcasts?|app\s+store|(?:apple\s+)?books?)\s+and\s+(?:search|find|look\s+for|browse|show|watch|play|suggest|recommend)\b/i,
  /^open\s+notes?\s+and\s+(?:create|write|make)\b/i,
  /^open\s+calendar\s+and\s+(?:add|create|schedule)\b/i,
];

const BACKGROUND_LANE_RE =
  /\b(organize|sort|clean\s+up|snapshot|restore\s+.*snapshot|clipboard|copy\s+to\s+clipboard|create\s+(?:an?\s+)?explainer|surgical\s+edit|revision|watchman\s+note|save\s+(?:a\s+)?note)\b/i;

const BROWSER_MENTION_RE =
  /\b(google\s+chrome|chrome|brave(?:\s+browser)?|safari|microsoft\s+edge|edge|firefox|arc|watchman\s+browser)\b/i;

const DEPENDENT_BROWSER_ACTION_RE =
  /\b(post|tweet|draft|compose|publish|share|x\.com|twitter|linkedin|threads|reddit|bluesky|youtube|github|gmail|search|go\s+to|visit|navigate|start\s+[a-z0-9-]+\.(?:com|org|io|ai|dev|net)|open\s+[a-z0-9-]+\.(?:com|org|io|ai|dev|net))\b/i;

/**
 * Splits a single clause that chains two spoken commands without "and"/"then"
 * (e.g. "open brave start x.com", "open chrome post on x.com", "open brave go to youtube").
 * Carefully avoids splitting inside "open Chrome browser open YouTube search Inception"
 * search queries or "open notes create a note".
 */
const CONJUNCTIONLESS_SPLIT_RE =
  /^((?:please\s+)?(?:open|launch|start|close|quit)\s+(?:(?:google\s+)?chrome|brave(?:\s+browser)?|safari|microsoft\s+edge|edge|firefox|arc|watchman(?:\s+browser)?|spotify|slack|mail|finder|calendar|notes|terminal)(?:\s+window)?)\s+((?:open|launch|start|go\s+to|visit|navigate|post|tweet|draft|compose|publish|share|organize|sort|clean|close|quit|play|search)\b.+)$/i;

function normalizeBrowserLabel(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === "chrome" || lower === "google chrome") return "Google Chrome";
  if (lower === "brave" || lower === "brave browser") return "Brave Browser";
  if (lower === "edge" || lower === "microsoft edge") return "Microsoft Edge";
  if (lower === "safari") return "Safari";
  if (lower === "firefox") return "Firefox";
  if (lower === "arc") return "Arc";
  if (lower.includes("watchman")) return "Watchman Browser";
  return raw.trim();
}

export function classifyTaskLane(text: string): IncuTaskLane {
  return BACKGROUND_LANE_RE.test(text) ? "background" : "screen";
}

function summarizeTaskName(text: string): string {
  const clean = text.replace(/^(?:please\s+|then\s+|also\s+|and\s+)/i, "").trim();
  return clean.length > 42 ? `${clean.slice(0, 41)}…` : clean;
}

/**
 * Splits a compound multi-task voice/chat utterance into ordered sub-tasks while
 * preserving atomic single-task idioms ("open and organize downloads", "open chrome and x.com").
 * Returns `[]` if the input is a single task.
 */
export function splitCompoundIncuTasks(raw: string): string[] {
  const trimmed = normalizeAccentText(raw).replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed.length > 420) return [];
  if (ATOMIC_SINGLE_TASK_PATTERNS.some((re) => re.test(trimmed))) return [];

  // First split on strong sequential delimiters: ";", ", then", " and then ", ", and also ", " also ", comma before verb
  const primaryParts = trimmed
    .split(/\s*(?:;\s*|,\s*(?:and\s+)?then\s+|\s+and\s+then\s+|,\s*and\s+also\s+|\s+and\s+also\s+|\s+then\s+|\s+also\s+)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);

  // Then split any remaining clause on ", and " / " and " / ", " (when both sides start with an action verb)
  // OR conjunctionless adjacent spoken commands ("open brave start x.com", "open chrome post on x.com").
  const expanded: string[] = [];
  const splitAdjacent = (chunk: string) => {
    let rest = chunk.trim();
    for (let guard = 0; guard < 6; guard += 1) {
      const m = CONJUNCTIONLESS_SPLIT_RE.exec(rest);
      if (!m) break;
      expanded.push(m[1].trim());
      rest = m[2].trim();
    }
    if (rest) expanded.push(rest);
  };

  for (const part of primaryParts) {
    if (ATOMIC_SINGLE_TASK_PATTERNS.some((re) => re.test(part))) {
      expanded.push(part);
      continue;
    }
    const subParts = part
      .split(/\s*(?:,\s*and\s+|\s+and\s+|,\s+)\s*/i)
      .map((s) => s.trim())
      .filter(Boolean);
    if (subParts.length >= 2) {
      let current = subParts[0];
      for (let i = 1; i < subParts.length; i += 1) {
        const next = subParts[i];
        if (ACTION_VERB_HEAD_RE.test(current) && ACTION_VERB_HEAD_RE.test(next)) {
          splitAdjacent(current);
          current = next;
        } else {
          current = `${current} and ${next}`;
        }
      }
      splitAdjacent(current);
    } else {
      splitAdjacent(part);
    }
  }

  // Only treat as a multi-task queue if we have >= 2 distinct actionable clauses.
  const valid = expanded.filter((c) => c.length >= 3 && ACTION_VERB_HEAD_RE.test(c));
  return valid.length >= 2 ? valid.slice(0, 8) : [];
}

const MAX_RETAINED_TASKS = 40;

export class IncuTaskQueue {
  private tasks: IncuQueuedTask[] = [];
  private seq = 0;
  private listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  private trimFinished(): void {
    if (this.tasks.length <= MAX_RETAINED_TASKS) return;
    const active = this.tasks.filter(
      (t) => t.status === "queued" || t.status === "running" || t.status === "waiting_choice",
    );
    const done = this.tasks.filter(
      (t) => t.status === "done" || t.status === "failed" || t.status === "cancelled",
    );
    const keepDone = done.slice(-Math.max(8, MAX_RETAINED_TASKS - active.length));
    this.tasks = [...keepDone, ...active].sort((a, b) => a.index - b.index);
  }

  snapshot(): IncuQueueSnapshot {
    const tasks = this.tasks.map((t) => ({ ...t, toolsUsed: [...t.toolsUsed] }));
    return {
      tasks,
      runningCount: tasks.filter((t) => t.status === "running").length,
      queuedCount: tasks.filter((t) => t.status === "queued").length,
      waitingChoiceCount: tasks.filter((t) => t.status === "waiting_choice").length,
    };
  }

  hasActiveTasks(): boolean {
    return this.tasks.some(
      (t) => t.status === "queued" || t.status === "running" || t.status === "waiting_choice",
    );
  }

  /** Enqueue one or more ordered tasks, auto-wiring screen-lane dependencies & inherited browser hints. */
  enqueueClauses(clauses: readonly string[]): IncuQueuedTask[] {
    const created: IncuQueuedTask[] = [];
    let lastScreenTask: IncuQueuedTask | undefined = [...this.tasks]
      .reverse()
      .find((t) => t.lane === "screen" && (t.status === "queued" || t.status === "running" || t.status === "waiting_choice"));
    let lastDeclaredBrowser: string | undefined;

    for (const rawClause of clauses) {
      const clean = rawClause.trim();
      if (!clean) continue;
      const lane = classifyTaskLane(clean);
      const browserMatch = BROWSER_MENTION_RE.exec(clean);
      if (browserMatch?.[1]) {
        lastDeclaredBrowser = normalizeBrowserLabel(browserMatch[1]);
      }

      const id = `incu-task-${++this.seq}`;
      const task: IncuQueuedTask = {
        id,
        index: this.seq,
        name: summarizeTaskName(clean),
        rawText: clean,
        lane,
        status: "queued",
        dependsOn: lane === "screen" && lastScreenTask ? lastScreenTask.id : undefined,
        inheritedBrowser:
          !browserMatch && lastDeclaredBrowser && DEPENDENT_BROWSER_ACTION_RE.test(clean)
            ? lastDeclaredBrowser
            : undefined,
        toolsUsed: [],
        createdAt: Date.now(),
      };
      this.tasks.push(task);
      created.push(task);
      if (lane === "screen") {
        lastScreenTask = task;
      }
    }

    this.trimFinished();
    this.notify();
    return created;
  }

  /** Cancel a single task by number (`2`), id, or keyword (`"x post"`, `"chrome"`). */
  cancelByQuery(query: string): IncuQueuedTask | null {
    const q = query.trim().toLowerCase();
    const numMatch = /^(?:task\s*#?|#)?(\d+)$/.exec(q);
    let target: IncuQueuedTask | undefined;
    if (numMatch) {
      const idx = Number.parseInt(numMatch[1], 10);
      target = this.tasks.find(
        (t) =>
          t.index === idx &&
          (t.status === "queued" || t.status === "running" || t.status === "waiting_choice"),
      );
    }
    if (!target) {
      target = this.tasks.find(
        (t) =>
          (t.status === "queued" || t.status === "running" || t.status === "waiting_choice") &&
          (t.id.toLowerCase() === q ||
            t.name.toLowerCase().includes(q) ||
            t.rawText.toLowerCase().includes(q)),
      );
    }
    if (!target) return null;
    target.status = "cancelled";
    target.error = "Cancelled by user";
    target.finishedAt = Date.now();
    this.cancelDependentsOf(target.id, `Skipped because "${target.name}" was cancelled`);
    this.notify();
    return target;
  }

  /** Cancel all pending, running, and waiting tasks. */
  cancelAll(reason = "Cleared by user"): number {
    let count = 0;
    const now = Date.now();
    for (const t of this.tasks) {
      if (t.status === "queued" || t.status === "running" || t.status === "waiting_choice") {
        t.status = "cancelled";
        t.error = reason;
        t.finishedAt = now;
        count += 1;
      }
    }
    this.notify();
    return count;
  }

  clearAll(): void {
    this.tasks = [];
    this.seq = 0;
    this.notify();
  }

  private cancelDependentsOf(parentId: string, reason: string): void {
    const now = Date.now();
    for (const t of this.tasks) {
      if (t.dependsOn === parentId && (t.status === "queued" || t.status === "waiting_choice")) {
        t.status = "cancelled";
        t.error = reason;
        t.finishedAt = now;
        this.cancelDependentsOf(t.id, reason);
      }
    }
  }

  /** Format a concise voice- & UI-ready summary of the current queue (0 tokens). */
  formatStatusSummary(): string {
    const active = this.tasks.filter(
      (t) => t.status === "running" || t.status === "waiting_choice" || t.status === "queued",
    );
    const recentDone = this.tasks
      .filter((t) => t.status === "done" || t.status === "failed")
      .slice(-4);
    if (active.length === 0 && recentDone.length === 0) {
      return "The Incu task queue is empty.";
    }
    const lines: string[] = [];
    if (active.length > 0) {
      lines.push(`Active Incu queue (${active.length}):`);
      for (const t of active) {
        lines.push(`- #${t.index} [${t.lane} · ${t.status}] ${t.name}`);
      }
    }
    if (recentDone.length > 0) {
      lines.push("Recent completed:");
      for (const t of recentDone) {
        lines.push(`- #${t.index} [${t.status}] ${t.name}${t.error ? ` (${t.error})` : ""}`);
      }
    }
    return lines.join("\n");
  }

  /**
   * Executes a batch of queued tasks respecting lanes, dependencies, halt-on-failure,
   * and Option A/B/C disambiguation pauses.
   *
   * - `background` tasks without unsatisfied dependencies run concurrently alongside the `screen` lane.
   * - `screen` tasks run strictly in order (Focus Lease), carrying forward resolved browser context.
   * - If a step requires an LLM (not handled by fast Incu) or hits Option A/B/C ambiguity, returns
   *   a structured handoff (`llmHandoffPrompt` or `disambiguationReply`) while keeping remaining
   *   steps cleanly tracked!
   */
  async runBatch(params: {
    chatId: string;
    tasks: IncuQueuedTask[];
    runner?: TaskStepRunner;
  }): Promise<{
    completed: IncuQueuedTask[];
    failed: IncuQueuedTask[];
    waitingChoice?: { task: IncuQueuedTask; reply: string };
    remainingForLlm: IncuQueuedTask[];
    summaryReply: string;
    toolsUsed: string[];
  }> {
    const stepRunner: TaskStepRunner =
      params.runner ??
      (async (task) => {
        const promptText = task.inheritedBrowser
          ? `${task.rawText} in ${task.inheritedBrowser}`
          : task.rawText;
        const fast = await tryFastIncuPlan(promptText);
        if (fast.matched) {
          const bMatch = BROWSER_MENTION_RE.exec(promptText);
          return {
            ok: fast.ok,
            handled: true,
            reply: fast.reply,
            toolsUsed: fast.toolsUsed,
            resolvedBrowser: bMatch?.[1] ? normalizeBrowserLabel(bMatch[1]) : task.inheritedBrowser,
          };
        }
        return {
          ok: true,
          handled: false,
          reply: "",
          toolsUsed: [],
          resolvedBrowser: task.inheritedBrowser,
        };
      });

    const toolsUsed: string[] = [];
    const completed: IncuQueuedTask[] = [];
    const failed: IncuQueuedTask[] = [];
    const remainingForLlm: IncuQueuedTask[] = [];
    let waitingChoice: { task: IncuQueuedTask; reply: string } | undefined;

    const bgTasks = params.tasks.filter((t) => t.lane === "background" && !t.dependsOn);
    const screenTasks = params.tasks.filter((t) => t.lane === "screen" || Boolean(t.dependsOn));
    const batchTurnId = getCurrentDuplexTurnId();

    const runOne = async (task: IncuQueuedTask, inheritedBrowser?: string): Promise<string | undefined> => {
      if (task.status !== "queued") return inheritedBrowser;
      if (!isDuplexTurnLive(batchTurnId)) {
        task.status = "cancelled";
        task.error = "Interrupted by user takeover / barge-in";
        task.finishedAt = Date.now();
        this.notify();
        return inheritedBrowser;
      }
      if (inheritedBrowser && !task.inheritedBrowser && DEPENDENT_BROWSER_ACTION_RE.test(task.rawText)) {
        task.inheritedBrowser = inheritedBrowser;
      }

      // Check Option A/B/C disambiguation before executing a step that has NO explicit/inherited browser
      if (!task.inheritedBrowser) {
        const ambig = detectAndStoreAmbiguousRequest({
          chatId: params.chatId,
          userText: task.rawText,
        });
        if (ambig) {
          task.status = "waiting_choice";
          // Enhance stored pending options so picking Option A/B/C remembers any remaining queued tasks too
          const queuedAfter = screenTasks.filter((s) => s.index > task.index && s.status === "queued");
          if (queuedAfter.length > 0) {
            const tailSummary = queuedAfter.map((q) => q.rawText).join("; then ");
            const updatedOptions: DisambiguationOption[] = ambig.pending.options.map((opt) => ({
              ...opt,
              clarifiedPrompt: `${opt.clarifiedPrompt}\n\nAfter finishing this step, continue the remaining queued tasks in order: ${tailSummary}`,
            }));
            setPendingDisambiguation({ ...ambig.pending, options: updatedOptions });
          }
          waitingChoice = { task, reply: ambig.reply };
          this.notify();
          return inheritedBrowser;
        }
      }

      task.status = "running";
      task.startedAt = Date.now();
      this.notify();

      try {
        const res = await stepRunner(task);
        for (const tool of res.toolsUsed) {
          if (!toolsUsed.includes(tool)) toolsUsed.push(tool);
        }
        if (!res.handled) {
          // Hand off to LLM with full resolved context from prior completed steps!
          task.status = "queued";
          remainingForLlm.push(task);
          this.notify();
          return res.resolvedBrowser ?? inheritedBrowser;
        }
        task.toolsUsed = res.toolsUsed;
        task.reply = res.reply;
        task.finishedAt = Date.now();
        if (res.ok) {
          task.status = "done";
          completed.push(task);
          this.notify();
          return res.resolvedBrowser ?? inheritedBrowser;
        }
        task.status = "failed";
        task.error = res.reply || "Step failed";
        failed.push(task);
        this.cancelDependentsOf(task.id, `Skipped because step #${task.index} failed`);
        this.notify();
        return inheritedBrowser;
      } catch (err) {
        task.status = "failed";
        task.error = err instanceof Error ? err.message : String(err);
        task.finishedAt = Date.now();
        failed.push(task);
        this.cancelDependentsOf(task.id, `Skipped because step #${task.index} failed`);
        this.notify();
        return inheritedBrowser;
      }
    };

    // Launch independent background-lane tasks concurrently while running the screen-lane sequence in order!
    const bgPromise = Promise.all(bgTasks.map((t) => runOne(t)));

    let carriedBrowser: string | undefined;
    for (const task of screenTasks) {
      if (waitingChoice || !isDuplexTurnLive(batchTurnId)) {
        if (!isDuplexTurnLive(batchTurnId) && task.status === "queued") {
          task.status = "cancelled";
          task.error = "Interrupted by user takeover / barge-in";
          task.finishedAt = Date.now();
        }
        continue;
      }
      if (task.status !== "queued") continue;
      carriedBrowser = await runOne(task, carriedBrowser);
      if (failed.includes(task)) break;
    }

    await bgPromise;

    const lines: string[] = [];
    for (const t of completed) {
      lines.push(`✓ #${t.index} ${t.name}${t.reply ? ` — ${t.reply}` : ""}`);
    }
    for (const t of failed) {
      lines.push(`✗ #${t.index} ${t.name} — ${t.error ?? "failed"}`);
    }
    if (waitingChoice) {
      lines.push("", waitingChoice.reply);
    }

    return {
      completed,
      failed,
      waitingChoice,
      remainingForLlm,
      summaryReply: lines.join("\n").trim(),
      toolsUsed,
    };
  }
}

export const incuTaskQueue = new IncuTaskQueue();

// Instant local takeover / barge-in revocation: cancel queued Incu tasks immediately
// whenever the user double-presses Escape, physically grabs the mouse, or barges in.
onDuplexInterrupt((ev) => {
  if (
    incuTaskQueue.hasActiveTasks() &&
    (ev.reason === "physical_takeover_esc" ||
      ev.reason === "physical_takeover_mouse" ||
      ev.reason === "barge_in_onset" ||
      ev.reason === "barge_in_command")
  ) {
    incuTaskQueue.cancelAll(`Interrupted (${ev.reason})`);
  }
});

/**
 * 0-token voice/chat queue commands ("what is in the queue?", "incu status", "cancel task 2", "clear queue").
 */
export async function tryHandleIncuQueueCommand(
  raw: string,
): Promise<{ matched: boolean; reply: string; toolsUsed: string[] }> {
  const clean = raw.trim();
  if (!clean || clean.length > 100) {
    return { matched: false, reply: "", toolsUsed: [] };
  }

  if (
    /^(?:please\s+)?(?:what(?:'s|\s+is)\s+(?:in\s+the\s+queue|incu\s+doing|running|queued)|show\s+(?:the\s+)?(?:incu\s+)?(?:task\s+)?queue|incu\s+(?:queue|status|tasks)|task\s+queue\s+status)[?.!]*$/i.test(
      clean,
    )
  ) {
    return {
      matched: true,
      reply: incuTaskQueue.formatStatusSummary(),
      toolsUsed: ["incu.queue.status"],
    };
  }

  if (
    /^(?:please\s+)?(?:clear|cancel\s+all|stop\s+all)\s+(?:the\s+)?(?:incu\s+)?(?:task\s+)?(?:queue|tasks)[.!?]*$/i.test(
      clean,
    )
  ) {
    const cancelled = incuTaskQueue.cancelAll();
    await stopIncuComputerUse().catch(() => false);
    return {
      matched: true,
      reply:
        cancelled > 0
          ? `Cleared ${cancelled} task(s) from the Incu queue.`
          : "The Incu task queue was already empty.",
      toolsUsed: ["incu.queue.clear"],
    };
  }

  const cancelOne =
    /^(?:please\s+)?(?:cancel|stop|remove|drop)\s+(?:the\s+)?(?:incu\s+)?task\s+(.+?)[.!?]*$/i.exec(
      clean,
    );
  if (cancelOne?.[1]) {
    const removed = incuTaskQueue.cancelByQuery(cancelOne[1]);
    return {
      matched: true,
      reply: removed
        ? `Cancelled task #${removed.index} (${removed.name}).`
        : `No active queued task matched "${cancelOne[1]}".`,
      toolsUsed: ["incu.queue.cancel"],
    };
  }

  return { matched: false, reply: "", toolsUsed: [] };
}
