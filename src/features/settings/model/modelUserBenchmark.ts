// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Real working User Task Benchmark engine for Settings › Agents › Models.
 *
 * Runs the user's OWN prompts head-to-head against models from Watchman's live
 * model table via the local memory engine (`POST /v1/memory/chat` with `raw: true`),
 * measures real latency, provider-reported tokens/cache, and accurate split-cache
 * cost, records every real measurement into Watchman's embedded `Inmetric` engine,
 * and runs live Engine Self-Benchmark probes (Inmem, Inveda, Rules budget, Inmetric).
 */

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";
import type { EngineModelRow } from "../../orchestration/engine/orchEngine";
import {
  fetchInsightsSnapshot,
  recordInmetricEvent,
  type InsightsSnapshot,
} from "../../insights/model/inmetricClient";

export interface BenchmarkModelChoice {
  agent: string;
  model: string;
  priceIn: number | null;
  priceOut: number | null;
}

export interface BenchmarkRunOutcome {
  id: string;
  createdAtMs: number;
  taskTitle: string;
  prompt: string;
  expectedContains: string;
  agent: string;
  model: string;
  latencyMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  answer: string;
  error: string | null;
  /** "pass" | "fail" | "ungraded" — auto-graded if expectedContains is set, or user-verified. */
  verdict: "pass" | "fail" | "ungraded";
}

export interface EngineSelfProbe {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  latencyMs: number;
  detail: string;
}

export interface ModelLeaderboardEntry {
  key: string;
  agent: string;
  model: string;
  runs: number;
  passed: number;
  failed: number;
  avgLatencyMs: number;
  totalCostUsd: number;
  totalTokens: number;
  cacheHitRatio: number;
  passRate: number | null;
}

const STORAGE_KEY = "watchman.modelUserBenchmarks.v1";
const MAX_STORED_RUNS = 80;

export const STARTER_USER_TASKS: { title: string; prompt: string; expectedContains: string }[] = [
  {
    title: "Edge-case bug hunt",
    prompt:
      "Review this TypeScript snippet and list concrete bugs only (max 5 bullets):\n" +
      "function calcCost(inTok: number, cachedTok: number, rateIn: number) {\n" +
      "  const uncached = Math.max(0, inTok - cachedTok);\n" +
      "  return (uncached / 1e6) * rateIn + (cachedTok / 1e6) * (rateIn * 0.1);\n" +
      "}",
    expectedContains: "uncached",
  },
  {
    title: "Strict JSON extraction",
    prompt:
      'Extract {"service":"inmem","port":9180,"healthy":true} as a single valid minified JSON object with no markdown fences and no extra text.',
    expectedContains: '{"service":"inmem","port":9180,"healthy":true}',
  },
  {
    title: "SQLite migration safety",
    prompt:
      "Give a 4-line checklist to safely add a NOT NULL column with a default to an existing SQLite table without locking production writes.",
    expectedContains: "DEFAULT",
  },
];

/** Accurate split-cache cost estimation (W14): cached reads priced at 10% of input rate. */
export function computeBenchmarkCostUsd(
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number,
  priceInPerM: number | null,
  priceOutPerM: number | null,
): number {
  const rateIn = priceInPerM ?? 0;
  const rateOut = priceOutPerM ?? 0;
  const rateCached = rateIn * 0.1;
  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * rateIn +
    (Math.max(0, cachedInputTokens) / 1_000_000) * rateCached +
    (Math.max(0, outputTokens) / 1_000_000) * rateOut;
  return Number(cost.toFixed(6));
}

/** Auto-grade an answer against an optional expected substring (case-insensitive). */
export function evaluateBenchmarkAnswer(
  answer: string,
  error: string | null,
  expectedContains: string,
): "pass" | "fail" | "ungraded" {
  if (error || !answer.trim()) return "fail";
  const needle = expectedContains.trim();
  if (!needle) return "ungraded";
  return answer.toLowerCase().includes(needle.toLowerCase()) ? "pass" : "fail";
}

export function loadBenchmarkHistory(): BenchmarkRunOutcome[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BenchmarkRunOutcome[]) : [];
  } catch {
    return [];
  }
}

export function saveBenchmarkHistory(runs: readonly BenchmarkRunOutcome[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(runs.slice(0, MAX_STORED_RUNS)));
  } catch {
    // Ignore storage quota errors in restricted environments.
  }
}

export function modelChoicesFromTable(rows: readonly EngineModelRow[]): BenchmarkModelChoice[] {
  const seen = new Set<string>();
  const out: BenchmarkModelChoice[] = [];
  for (const row of rows) {
    if (row.deprecated) continue;
    const key = `${row.agent}/${row.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      agent: row.agent,
      model: row.model,
      priceIn: row.price_in,
      priceOut: row.price_out,
    });
  }
  return out;
}

/** Aggregate per-model leaderboard strictly from the user's real recorded benchmark runs. */
export function buildUserLeaderboard(runs: readonly BenchmarkRunOutcome[]): ModelLeaderboardEntry[] {
  const byModel = new Map<
    string,
    {
      agent: string;
      model: string;
      runs: number;
      passed: number;
      failed: number;
      totalLatencyMs: number;
      totalCostUsd: number;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
    }
  >();

  for (const r of runs) {
    const key = `${r.agent}/${r.model}`;
    const cur = byModel.get(key) ?? {
      agent: r.agent,
      model: r.model,
      runs: 0,
      passed: 0,
      failed: 0,
      totalLatencyMs: 0,
      totalCostUsd: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
    };
    cur.runs += 1;
    if (r.verdict === "pass") cur.passed += 1;
    if (r.verdict === "fail") cur.failed += 1;
    cur.totalLatencyMs += r.latencyMs;
    cur.totalCostUsd += r.estimatedCostUsd;
    cur.inputTokens += r.inputTokens;
    cur.cachedInputTokens += r.cachedInputTokens;
    cur.outputTokens += r.outputTokens;
    byModel.set(key, cur);
  }

  return Array.from(byModel.entries())
    .map(([key, v]) => {
      const graded = v.passed + v.failed;
      const totalIn = v.inputTokens + v.cachedInputTokens;
      return {
        key,
        agent: v.agent,
        model: v.model,
        runs: v.runs,
        passed: v.passed,
        failed: v.failed,
        avgLatencyMs: v.runs > 0 ? Math.round(v.totalLatencyMs / v.runs) : 0,
        totalCostUsd: Number(v.totalCostUsd.toFixed(6)),
        totalTokens: totalIn + v.outputTokens,
        cacheHitRatio: totalIn > 0 ? v.cachedInputTokens / totalIn : 0,
        passRate: graded > 0 ? v.passed / graded : null,
      };
    })
    .sort((a, b) => {
      const rateA = a.passRate ?? -1;
      const rateB = b.passRate ?? -1;
      if (rateB !== rateA) return rateB - rateA;
      return a.avgLatencyMs - b.avgLatencyMs;
    });
}

/** Execute one real live trial of a user's own prompt on `(choice.agent, choice.model)`. */
export async function runUserTaskBenchmark(params: {
  taskTitle: string;
  prompt: string;
  expectedContains: string;
  choice: BenchmarkModelChoice;
}): Promise<BenchmarkRunOutcome> {
  const { taskTitle, prompt, expectedContains, choice } = params;
  const started = performance.now();
  let answer = "";
  let error: string | null = null;
  let latencyMs = 0;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;

  try {
    const res = (await engineJson("/v1/memory/chat", {
      json: {
        query: prompt,
        agent: choice.agent,
        model: choice.model,
        raw: true,
      },
    })) as Record<string, unknown>;
    latencyMs =
      typeof res.latency_ms === "number" && Number.isFinite(res.latency_ms)
        ? Math.round(res.latency_ms)
        : Math.round(performance.now() - started);
    answer = typeof res.answer === "string" ? res.answer : "";
    error = typeof res.error === "string" && res.error.trim() ? res.error.trim() : null;
    const usage =
      res.usage && typeof res.usage === "object"
        ? (res.usage as Record<string, unknown>)
        : null;
    if (usage) {
      inputTokens = typeof usage.input === "number" ? usage.input : 0;
      cachedInputTokens = typeof usage.cached_input === "number" ? usage.cached_input : 0;
      outputTokens = typeof usage.output === "number" ? usage.output : 0;
    }
  } catch (err) {
    latencyMs = Math.round(performance.now() - started);
    error = err instanceof Error ? err.message : String(err);
  }

  const estimatedCostUsd = computeBenchmarkCostUsd(
    inputTokens,
    cachedInputTokens,
    outputTokens,
    choice.priceIn,
    choice.priceOut,
  );
  const verdict = evaluateBenchmarkAnswer(answer, error, expectedContains);

  // Feed the real controlled benchmark measurement directly into Watchman's embedded Inmetric engine.
  void recordInmetricEvent({
    kind: "model_usage",
    provider: choice.agent,
    model: choice.model,
    input_tokens: inputTokens,
    cached_input_tokens: cachedInputTokens,
    output_tokens: outputTokens,
    latency_ms: latencyMs,
    tier: "controlled_benchmark",
  }).catch(() => undefined);
  if (verdict !== "ungraded") {
    void recordInmetricEvent({
      kind: "task_outcome",
      status: verdict === "pass" ? "verified_pass" : "verified_fail",
    }).catch(() => undefined);
  }

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAtMs: Date.now(),
    taskTitle: taskTitle.trim() || "Custom user task",
    prompt,
    expectedContains,
    agent: choice.agent,
    model: choice.model,
    latencyMs,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    estimatedCostUsd,
    answer,
    error,
    verdict,
  };
}

/** Run real live self-benchmark probes against local Inmem, Inveda, Rules budget, and Inmetric. */
export async function runEngineSelfBenchmark(): Promise<{
  probes: EngineSelfProbe[];
  inmetric: InsightsSnapshot | null;
}> {
  const probes: EngineSelfProbe[] = [];

  // 1. Inmem Health
  {
    const t0 = performance.now();
    try {
      const h = (await engineJson("/v1/memory/health")) as Record<string, unknown>;
      const ms = Math.round(performance.now() - t0);
      probes.push({
        id: "inmem-health",
        label: "Inmem Engine Health",
        status: ms <= 250 ? "pass" : "warn",
        latencyMs: ms,
        detail: `v${String(h.version ?? "?")} · ${ms} ms`,
      });
    } catch (e) {
      probes.push({
        id: "inmem-health",
        label: "Inmem Engine Health",
        status: "fail",
        latencyMs: Math.round(performance.now() - t0),
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // 2. W10 Rules Token Budget Probe
  {
    const t0 = performance.now();
    try {
      const r = await engineJson("/v1/memory/rules/for?q=verify+unit+tests");
      const ms = Math.round(performance.now() - t0);
      const approxTokens = Math.ceil(JSON.stringify(r).length / 4);
      probes.push({
        id: "rules-budget",
        label: "Rules Injection Budget (W10)",
        status: approxTokens <= 1500 ? "pass" : "warn",
        latencyMs: ms,
        detail: `~${approxTokens.toLocaleString()} tokens (target ≤ 1,200) · ${ms} ms`,
      });
    } catch (e) {
      probes.push({
        id: "rules-budget",
        label: "Rules Injection Budget (W10)",
        status: "fail",
        latencyMs: Math.round(performance.now() - t0),
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // 3. W13 Compact Tool Discovery Probe
  {
    const t0 = performance.now();
    try {
      const r = (await engineJson("/v1/memory/tools?compact=1")) as Record<string, unknown>;
      const ms = Math.round(performance.now() - t0);
      const approxTokens = Math.ceil(JSON.stringify(r).length / 4);
      const count = Array.isArray(r.tools) ? r.tools.length : 0;
      probes.push({
        id: "compact-tools",
        label: "Zero-MCP Compact Tools (W13)",
        status: approxTokens <= 2500 ? "pass" : "warn",
        latencyMs: ms,
        detail: `${count} tools · ~${approxTokens.toLocaleString()} tokens · ${ms} ms`,
      });
    } catch (e) {
      probes.push({
        id: "compact-tools",
        label: "Zero-MCP Compact Tools (W13)",
        status: "fail",
        latencyMs: Math.round(performance.now() - t0),
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // 4. Inveda Live Research Engine Probe
  {
    const t0 = performance.now();
    try {
      const r = (await engineJson(ENGINE_API.researchCategories)) as Record<string, unknown>;
      const ms = Math.round(performance.now() - t0);
      const cats = Array.isArray(r.context_categories) ? r.context_categories.length : 0;
      probes.push({
        id: "inveda-research",
        label: "Inveda Live Research Engine",
        status: cats > 0 ? "pass" : "warn",
        latencyMs: ms,
        detail: `${cats} research categories ready · $0/1k local · ${ms} ms`,
      });
    } catch (e) {
      probes.push({
        id: "inveda-research",
        label: "Inveda Live Research Engine",
        status: "fail",
        latencyMs: Math.round(performance.now() - t0),
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // 5. Embedded Inmetric Telemetry Overhead Probe
  let inmetric: InsightsSnapshot | null = null;
  {
    const t0 = performance.now();
    try {
      inmetric = await fetchInsightsSnapshot();
      const ms = Math.round(performance.now() - t0);
      probes.push({
        id: "inmetric-overhead",
        label: "Inmetric Native Telemetry",
        status: inmetric.self_overhead.process_cpu_percent < 15 ? "pass" : "warn",
        latencyMs: ms,
        detail: `${inmetric.self_overhead.process_rss_mb.toFixed(1)} MB RSS · ${inmetric.self_overhead.process_cpu_percent.toFixed(2)}% CPU · ${inmetric.actual_tokens.total_calls} calls tracked`,
      });
    } catch (e) {
      probes.push({
        id: "inmetric-overhead",
        label: "Inmetric Native Telemetry",
        status: "warn",
        latencyMs: Math.round(performance.now() - t0),
        detail: e instanceof Error ? e.message : "Desktop Tauri runtime required",
      });
    }
  }

  return { probes, inmetric };
}

// ─── Passive Always-On Auto-Captured Background Benchmark ────────────────────

export type TaskBenchmarkCategory =
  | "coding"
  | "debugging"
  | "terminal_ops"
  | "research"
  | "review"
  | "chat";

export const TASK_BENCHMARK_CATEGORIES: readonly { id: TaskBenchmarkCategory; label: string }[] = [
  { id: "coding", label: "Coding" },
  { id: "debugging", label: "Debugging" },
  { id: "terminal_ops", label: "Terminal & Ops" },
  { id: "research", label: "Research" },
  { id: "review", label: "Review" },
  { id: "chat", label: "Chat" },
];

export type AutoBenchmarkOutcome = "pass" | "corrected" | "fail" | "rolled_back";

export type BenchmarkSuiteId =
  | "terminal-bench"
  | "swe-bench"
  | "livecodebench"
  | "longmemeval"
  | "browsecomp"
  | "osworld"
  | "security-guard";

export const BENCHMARK_SUITES: readonly { id: BenchmarkSuiteId; label: string; scope: string }[] = [
  { id: "terminal-bench", label: "Terminal-Bench", scope: "CLI, Docker, builds, deploys & shell ops" },
  { id: "swe-bench", label: "SWE-bench", scope: "Multi-file bug fixes, patches & verified tests" },
  { id: "livecodebench", label: "LiveCodeBench", scope: "Code synthesis, algorithms & refactoring" },
  { id: "browsecomp", label: "BrowseComp / Inveda", scope: "Live web, market, crypto, EDGAR & docs research" },
  { id: "longmemeval", label: "LongMemEval", scope: "Memory recall, temporal facts & User DNA" },
  { id: "osworld", label: "OSWorld / Apps", scope: "Whiteboard, browser, calendar, email & connectors" },
  { id: "security-guard", label: "Security & Audit", scope: "Code review, Insi checks & safety guards" },
];

export interface AutoTaskBenchmarkRecord {
  id: string;
  tsMs: number;
  source: "orchestrator" | "chat" | "research";
  category: TaskBenchmarkCategory;
  /** Standard benchmark suites automatically matched from the user's real task on this machine. */
  suites?: BenchmarkSuiteId[];
  agent: string;
  model: string;
  taskLabel: string;
  outcome: AutoBenchmarkOutcome;
  remediations: number;
  latencyMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  evidence: string;
}

export interface BenchmarkSuiteSummary {
  id: BenchmarkSuiteId;
  label: string;
  scope: string;
  tasks: number;
  passed: number;
  corrected: number;
  failed: number;
  successRate: number | null;
  topModel: string | null;
}

export interface AutoModelLeaderboardEntry {
  key: string;
  agent: string;
  model: string;
  tasks: number;
  passed: number;
  corrected: number;
  failed: number;
  rolledBack: number;
  successRate: number | null;
  firstPassRate: number | null;
  failureRate: number | null;
  correctionRate: number | null;
  avgLatencyMs: number;
  totalCostUsd: number;
  tasksPerUsd: number | null;
  totalTokens: number;
  cacheHitRatio: number;
  topCategories: TaskBenchmarkCategory[];
  inmetricCalls: number;
}

export interface AutoBenchmarkSummary {
  observedTasks: number;
  successRate: number | null;
  failureRate: number | null;
  correctionRate: number | null;
  totalCostUsd: number;
  tasksPerUsd: number | null;
  cacheHitRatio: number;
  modelsObserved: number;
}

export const AUTO_BENCHMARK_STORAGE_KEY = "watchman.autoTaskBenchmarks.v1";
export const AUTO_BENCHMARK_UPDATE_EVENT = "watchman:auto-benchmark-updated";
const MAX_AUTO_RECORDS = 300;

/** Automatically map a real user/orchestrator task to all matching benchmark suites on this device. */
export function classifyBenchmarkSuites(
  text: string,
  source: "orchestrator" | "chat" | "research",
  category: TaskBenchmarkCategory,
): BenchmarkSuiteId[] {
  const low = text.toLowerCase();
  const suites = new Set<BenchmarkSuiteId>();

  if (
    category === "terminal_ops" ||
    /\b(?:docker|ssh|deploy|terminal|shell|bash|powershell|systemd|nginx|build|cargo|npm|git|ci|server|port|benchmark|script)\b/.test(low)
  ) {
    suites.add("terminal-bench");
  }
  if (
    category === "debugging" ||
    source === "orchestrator" ||
    /\b(?:fix|bug|error|crash|fail|failing|patch|issue|regression|test|vitest|pytest|pr\b)\b/.test(low)
  ) {
    suites.add("swe-bench");
  }
  if (
    category === "coding" ||
    /\b(?:implement|refactor|write|function|component|algorithm|class|api|endpoint|schema|sql|typescript|rust|python|json)\b/.test(low)
  ) {
    suites.add("livecodebench");
  }
  if (
    source === "research" ||
    category === "research" ||
    /\b(?:research|news|price|bitcoin|btc|crypto|stock|market|edgar|10-k|docs|search|browse|inveda|inbrowse|compare)\b/.test(low)
  ) {
    suites.add("browsecomp");
  }
  if (
    /\b(?:remember|memory|recall|yesterday|last week|earlier|history|dna|profile|preference|relationship|family|past chat)\b/.test(low)
  ) {
    suites.add("longmemeval");
  }
  if (
    /\b(?:whiteboard|chart|graph|plot|diagram|calendar|email|gmail|whatsapp|browser|screenshot|slack|discord|linkedin|twitter|x account)\b/.test(low)
  ) {
    suites.add("osworld");
  }
  if (
    category === "review" ||
    /\b(?:audit|review|security|vulnerability|secret|leak|xss|injection|guard|policy|permission)\b/.test(low)
  ) {
    suites.add("security-guard");
  }

  if (suites.size === 0) {
    suites.add(source === "research" ? "browsecomp" : "longmemeval");
  }
  return Array.from(suites);
}

/** Build live auto-captured benchmark scores per standard suite across the user's real tasks. */
export function buildBenchmarkSuiteMatrix(
  records: readonly AutoTaskBenchmarkRecord[],
): BenchmarkSuiteSummary[] {
  return BENCHMARK_SUITES.map((suite) => {
    const matching = records.filter((r) => {
      const suites = r.suites?.length ? r.suites : classifyBenchmarkSuites(r.taskLabel, r.source, r.category);
      return suites.includes(suite.id);
    });
    const passed = matching.filter((r) => r.outcome === "pass").length;
    const corrected = matching.filter((r) => r.outcome === "corrected").length;
    const failed = matching.filter((r) => r.outcome === "fail" || r.outcome === "rolled_back").length;
    const tasks = matching.length;
    const byModel = new Map<string, { ok: number; total: number }>();
    for (const r of matching) {
      const k = `${r.agent}/${r.model.includes(":") ? r.model.slice(r.model.indexOf(":") + 1) : r.model}`;
      const cur = byModel.get(k) ?? { ok: 0, total: 0 };
      cur.total += 1;
      if (r.outcome === "pass" || r.outcome === "corrected") cur.ok += 1;
      byModel.set(k, cur);
    }
    const topModel =
      Array.from(byModel.entries()).sort((a, b) => {
        const ra = a[1].ok / a[1].total;
        const rb = b[1].ok / b[1].total;
        if (rb !== ra) return rb - ra;
        return b[1].total - a[1].total;
      })[0]?.[0] ?? null;
    return {
      id: suite.id,
      label: suite.label,
      scope: suite.scope,
      tasks,
      passed,
      corrected,
      failed,
      successRate: tasks > 0 ? (passed + corrected) / tasks : null,
      topModel,
    };
  });
}

/** Deterministically classify a real user/orchestrator task into a benchmark category. */
export function classifyTaskCategory(
  text: string,
  source: "orchestrator" | "chat" | "research",
): TaskBenchmarkCategory {
  if (source === "research") return "research";
  const low = text.toLowerCase();
  if (/\b(?:audit|review|diff|pr\b|pull request|security check|inspect)\b/.test(low)) return "review";
  if (/\b(?:bug|fix|error|crash|fail|failing|broken|stack trace|debug|panic|regression)\b/.test(low)) return "debugging";
  if (/\b(?:docker|ssh|deploy|terminal|shell|bash|powershell|systemd|nginx|build|cargo|npm|git|ci|server|port|benchmark)\b/.test(low)) {
    return "terminal_ops";
  }
  if (/\b(?:research|news|price|bitcoin|stock|market|edgar|docs|search|compare)\b/.test(low)) return "research";
  if (
    source === "orchestrator" ||
    /\b(?:implement|refactor|write|create|add|component|function|class|api|endpoint|test|schema|database|sql|typescript|rust|python)\b/.test(low)
  ) {
    return "coding";
  }
  return "chat";
}

export function loadAutoTaskBenchmarks(): AutoTaskBenchmarkRecord[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(AUTO_BENCHMARK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AutoTaskBenchmarkRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveAutoTaskBenchmarks(records: readonly AutoTaskBenchmarkRecord[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(AUTO_BENCHMARK_STORAGE_KEY, JSON.stringify(records.slice(0, MAX_AUTO_RECORDS)));
  } catch {
    // Ignore storage quota errors in restricted runtimes.
  }
}

/**
 * Passively records a real completed/corrected/failed task from Watchman Orchestrator,
 * Coding Sessions, Chat, or Research — zero manual user test execution required.
 */
export function recordAutoTaskBenchmark(input: {
  source: "orchestrator" | "chat" | "research";
  agent: string;
  model: string;
  taskLabel: string;
  category?: TaskBenchmarkCategory;
  outcome: AutoBenchmarkOutcome;
  remediations?: number;
  latencyMs?: number;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  evidence: string;
}): AutoTaskBenchmarkRecord {
  const agent = input.agent.trim() || "unknown";
  const model = input.model.trim() || "default";
  const category = input.category ?? classifyTaskCategory(input.taskLabel, input.source);
  const suites = classifyBenchmarkSuites(input.taskLabel, input.source, category);
  const rec: AutoTaskBenchmarkRecord = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    tsMs: Date.now(),
    source: input.source,
    category,
    suites,
    agent,
    model,
    taskLabel: input.taskLabel.replace(/\s+/g, " ").trim().slice(0, 120) || "Background task",
    outcome: input.outcome,
    remediations: Math.max(0, input.remediations ?? (input.outcome === "corrected" ? 1 : 0)),
    latencyMs: Math.max(0, Math.round(input.latencyMs ?? 0)),
    inputTokens: Math.max(0, Math.round(input.inputTokens ?? 0)),
    cachedInputTokens: Math.max(0, Math.round(input.cachedInputTokens ?? 0)),
    outputTokens: Math.max(0, Math.round(input.outputTokens ?? 0)),
    costUsd: Number(Math.max(0, input.costUsd ?? 0).toFixed(6)),
    evidence: input.evidence.replace(/\s+/g, " ").trim().slice(0, 140),
  };

  const existing = loadAutoTaskBenchmarks();
  saveAutoTaskBenchmarks([rec, ...existing]);

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTO_BENCHMARK_UPDATE_EVENT, { detail: rec }));
  }

  // Forward actual measured outcome into embedded Rust Inmetric as well.
  void recordInmetricEvent({
    kind: "task_outcome",
    status:
      rec.outcome === "pass" || rec.outcome === "corrected"
        ? "verified_pass"
        : rec.outcome === "rolled_back"
          ? "rolled_back"
          : "verified_fail",
  }).catch(() => undefined);

  if (rec.inputTokens > 0 || rec.outputTokens > 0 || rec.latencyMs > 0) {
    void recordInmetricEvent({
      kind: "model_usage",
      provider: rec.agent,
      model: rec.model,
      input_tokens: rec.inputTokens,
      cached_input_tokens: rec.cachedInputTokens,
      output_tokens: rec.outputTokens,
      latency_ms: rec.latencyMs,
      tier: "actual_measured",
    }).catch(() => undefined);
  }

  return rec;
}

/**
 * Aggregates the auto-captured per-model leaderboard from background device work
 * combined with Inmetric's live SQLite per-model token & cost telemetry.
 */
export function buildAutoModelLeaderboard(
  records: readonly AutoTaskBenchmarkRecord[],
  inmetric: InsightsSnapshot | null = null,
  categoryFilter: TaskBenchmarkCategory | "all" = "all",
): AutoModelLeaderboardEntry[] {
  const filtered =
    categoryFilter === "all" ? records : records.filter((r) => r.category === categoryFilter);

  const byKey = new Map<
    string,
    {
      agent: string;
      model: string;
      tasks: number;
      passed: number;
      corrected: number;
      failed: number;
      rolledBack: number;
      totalLatencyMs: number;
      latencySamples: number;
      totalCostUsd: number;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
      catWins: Map<TaskBenchmarkCategory, number>;
      inmetricCalls: number;
    }
  >();

  const ensure = (agent: string, model: string) => {
    const cleanModel = model.includes(":") ? model.slice(model.indexOf(":") + 1) : model;
    const key = `${agent}/${cleanModel}`;
    let cur = byKey.get(key);
    if (!cur) {
      cur = {
        agent,
        model: cleanModel,
        tasks: 0,
        passed: 0,
        corrected: 0,
        failed: 0,
        rolledBack: 0,
        totalLatencyMs: 0,
        latencySamples: 0,
        totalCostUsd: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        catWins: new Map(),
        inmetricCalls: 0,
      };
      byKey.set(key, cur);
    }
    return cur;
  };

  for (const r of filtered) {
    const cur = ensure(r.agent, r.model);
    cur.tasks += 1;
    if (r.outcome === "pass") {
      cur.passed += 1;
      cur.catWins.set(r.category, (cur.catWins.get(r.category) ?? 0) + 1);
    } else if (r.outcome === "corrected") {
      cur.corrected += 1;
      cur.catWins.set(r.category, (cur.catWins.get(r.category) ?? 0) + 0.5);
    } else if (r.outcome === "rolled_back") {
      cur.rolledBack += 1;
    } else {
      cur.failed += 1;
    }
    if (r.latencyMs > 0) {
      cur.totalLatencyMs += r.latencyMs;
      cur.latencySamples += 1;
    }
    cur.totalCostUsd += r.costUsd;
    cur.inputTokens += r.inputTokens;
    cur.cachedInputTokens += r.cachedInputTokens;
    cur.outputTokens += r.outputTokens;
  }

  // Merge Inmetric SQLite per-model telemetry when viewing all tasks so models used before
  // or outside the browser session also appear with real measured token/cost totals.
  if (categoryFilter === "all" && inmetric?.actual_tokens?.by_model) {
    for (const [rawKey, stats] of Object.entries(inmetric.actual_tokens.by_model)) {
      const slash = rawKey.indexOf("/");
      const agent = slash > 0 ? rawKey.slice(0, slash) : "engine";
      const model = slash > 0 ? rawKey.slice(slash + 1) : rawKey;
      const cur = ensure(agent, model);
      cur.inmetricCalls = Math.max(cur.inmetricCalls, stats.calls);
      cur.inputTokens = Math.max(cur.inputTokens, stats.uncached_input_tokens);
      cur.cachedInputTokens = Math.max(cur.cachedInputTokens, stats.cached_input_tokens);
      cur.outputTokens = Math.max(cur.outputTokens, stats.output_tokens);
      const inmetricUsd = inmetric.actual_costs?.by_model_usd?.[rawKey] ?? 0;
      if (inmetricUsd > cur.totalCostUsd) cur.totalCostUsd = inmetricUsd;
    }
  }

  return Array.from(byKey.entries())
    .map(([key, v]) => {
      const totalIn = v.inputTokens + v.cachedInputTokens;
      const succeeded = v.passed + v.corrected;
      const failedAll = v.failed + v.rolledBack;
      const topCategories = Array.from(v.catWins.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([cat]) => cat);
      return {
        key,
        agent: v.agent,
        model: v.model,
        tasks: v.tasks,
        passed: v.passed,
        corrected: v.corrected,
        failed: v.failed,
        rolledBack: v.rolledBack,
        successRate: v.tasks > 0 ? succeeded / v.tasks : null,
        firstPassRate: v.tasks > 0 ? v.passed / v.tasks : null,
        failureRate: v.tasks > 0 ? failedAll / v.tasks : null,
        correctionRate: v.tasks > 0 ? v.corrected / v.tasks : null,
        avgLatencyMs: v.latencySamples > 0 ? Math.round(v.totalLatencyMs / v.latencySamples) : 0,
        totalCostUsd: Number(v.totalCostUsd.toFixed(6)),
        tasksPerUsd: v.totalCostUsd > 0 && succeeded > 0 ? Number((succeeded / v.totalCostUsd).toFixed(1)) : null,
        totalTokens: totalIn + v.outputTokens,
        cacheHitRatio: totalIn > 0 ? v.cachedInputTokens / totalIn : 0,
        topCategories,
        inmetricCalls: v.inmetricCalls,
      };
    })
    .sort((a, b) => {
      const rateA = a.successRate ?? -1;
      const rateB = b.successRate ?? -1;
      if (rateB !== rateA) return rateB - rateA;
      if (b.tasks !== a.tasks) return b.tasks - a.tasks;
      return b.inmetricCalls - a.inmetricCalls;
    });
}

/** High-level real-work KPI summary for the top of the Auto-Captured Benchmark view. */
export function summarizeAutoBenchmarks(
  records: readonly AutoTaskBenchmarkRecord[],
  inmetric: InsightsSnapshot | null = null,
): AutoBenchmarkSummary {
  const localTasks = records.length;
  const localPassed = records.filter((r) => r.outcome === "pass").length;
  const localCorrected = records.filter((r) => r.outcome === "corrected").length;
  const localFailed = records.filter((r) => r.outcome === "fail" || r.outcome === "rolled_back").length;
  const localCost = records.reduce((s, r) => s + r.costUsd, 0);
  const localIn = records.reduce((s, r) => s + r.inputTokens + r.cachedInputTokens, 0);
  const localCached = records.reduce((s, r) => s + r.cachedInputTokens, 0);

  const inmetricTasks = inmetric?.actual_outcomes.total_tasks ?? 0;
  const observedTasks = Math.max(localTasks, inmetricTasks);
  const totalCostUsd = Number(Math.max(localCost, inmetric?.actual_costs.total_cost_usd ?? 0).toFixed(6));

  const successRate =
    localTasks > 0
      ? (localPassed + localCorrected) / localTasks
      : inmetricTasks > 0
        ? inmetric!.actual_outcomes.verified_pass_rate
        : null;
  const failureRate =
    localTasks > 0
      ? localFailed / localTasks
      : inmetricTasks > 0
        ? (inmetric!.actual_outcomes.verified_fail + inmetric!.actual_outcomes.rolled_back) / inmetricTasks
        : null;
  const correctionRate = localTasks > 0 ? localCorrected / localTasks : null;
  const succeeded = localTasks > 0 ? localPassed + localCorrected : inmetric?.actual_outcomes.verified_pass ?? 0;
  const tasksPerUsd =
    totalCostUsd > 0 && succeeded > 0
      ? Number((succeeded / totalCostUsd).toFixed(1))
      : inmetric?.actual_costs.tasks_per_usd
        ? Number(inmetric.actual_costs.tasks_per_usd.toFixed(1))
        : null;
  const cacheHitRatio =
    localIn > 0 ? localCached / localIn : (inmetric?.actual_tokens.cache_hit_ratio ?? 0);

  const models = new Set<string>(records.map((r) => `${r.agent}/${r.model}`));
  if (inmetric?.actual_tokens?.by_model) {
    for (const k of Object.keys(inmetric.actual_tokens.by_model)) models.add(k);
  }

  return {
    observedTasks,
    successRate,
    failureRate,
    correctionRate,
    totalCostUsd,
    tasksPerUsd,
    cacheHitRatio,
    modelsObserved: models.size,
  };
}
