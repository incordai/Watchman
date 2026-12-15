// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";

/*
 * Tool records: the recorder behind Watchman's memory. It captures every tool
 * call agents make, per project, and proves which ones are deterministic (the
 * same input always gave the same output) so they can be served instead of
 * re-run. Routes are the engine's `/v1/memory/watchman/*`, as the Incord
 * dashboard's Watchman page reads them.
 */

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** One row per project — the engine rolls every folder a project owns into it. */
export interface RecordedProject {
  /** The `proj-…` id every recorder route accepts, or a folder for work no project claims. */
  task: string;
  name: string;
  records: number;
  lastCapturedMs: number;
  isProject: boolean;
  folders: string[];
}

export function parseProjects(body: unknown): RecordedProject[] {
  const root = record(body);
  const projects = list(root.projects);
  // An engine older than the per-project rollup sends only the raw folder keys.
  const rows = projects.length ? projects : list(root.tasks);
  return rows
    .map((raw) => {
      const p = record(raw);
      const task = str(p.task);
      return {
        task,
        name: str(p.name) || task,
        records: num(p.records),
        lastCapturedMs: num(p.last_captured_ms),
        isProject: p.is_project === true,
        folders: list(p.folders).filter((f): f is string => typeof f === "string"),
      };
    })
    .filter(
      (p) =>
        p.task !== "" &&
        p.name.toLowerCase() !== "chat-workspace" &&
        !p.task.toLowerCase().startsWith("chat-workspace-"),
    );
}

export interface RecorderReport {
  records: number;
  /** Of the calls seen more than once, the share that always gave the same answer. */
  deterministicFraction: number | null;
  witnessed: { deterministic: number; divergent: number; total: number; unwitnessed: number };
  toolCalls: { deterministic: number; divergent: number; unwitnessed: number };
  producerModels: string[];
}

export function parseReport(body: unknown): RecorderReport {
  const r = record(body);
  const w = record(r.witnessed);
  const calls = record(record(r.by_kind).tool_call);
  const fraction = r.deterministic_fraction_of_witnessed;
  return {
    records: num(r.records),
    deterministicFraction: typeof fraction === "number" && Number.isFinite(fraction) ? fraction : null,
    witnessed: {
      deterministic: num(w.deterministic),
      divergent: num(w.divergent),
      total: num(w.total),
      unwitnessed: num(w.unwitnessed),
    },
    toolCalls: {
      deterministic: num(calls.deterministic),
      divergent: num(calls.divergent),
      unwitnessed: num(calls.unwitnessed),
    },
    producerModels: list(r.producer_models).filter((m): m is string => typeof m === "string"),
  };
}

/** One captured run: the tools an agent called, in order. */
export interface RecordedRun {
  id: string;
  startedAtMs: number;
  model: string;
  tools: string[];
}

export function parseRecent(body: unknown): RecordedRun[] {
  return list(record(body).recent).map((raw, index) => {
    const r = record(raw);
    return {
      id: str(r.record_id) || String(index),
      startedAtMs: num(r.started_at_ms),
      model: str(r.producer_model),
      tools: list(r.spans).map((s) => str(record(s).name)).filter(Boolean),
    };
  });
}

/** A call proven deterministic: it can be served without running it again. */
export interface SolvedCall {
  name: string;
  input: string;
  output: string;
  observations: number;
}

const text = (value: unknown) =>
  typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);

export function parseHandoff(body: unknown): SolvedCall[] {
  return list(record(body).items).map((raw) => {
    const it = record(raw);
    return {
      name: str(it.name) || "—",
      input: text(it.input),
      output: text(it.output),
      observations: num(it.observations),
    };
  });
}

/** Proven calls per tool, most first: what the recorder can already answer. */
export function provenByTool(solved: readonly SolvedCall[], limit = 6) {
  const by = new Map<string, number>();
  for (const call of solved) by.set(call.name, (by.get(call.name) ?? 0) + call.observations);
  return [...by.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([label, value]) => ({ label, value }));
}

export const fetchRecordedProjects = async () =>
  parseProjects(await engineJson(ENGINE_API.watchman.tasks));
export const fetchRecorderReport = async (task: string, signal?: AbortSignal) =>
  parseReport(await engineJson(ENGINE_API.watchman.report(task, 8), { signal }));
export const fetchRecentRuns = async (task: string, signal?: AbortSignal) =>
  parseRecent(await engineJson(ENGINE_API.watchman.recent(task, 30), { signal }));
export const fetchSolvedCalls = async (task: string, signal?: AbortSignal) =>
  parseHandoff(await engineJson(ENGINE_API.watchman.handoff(task, 40), { signal }));

/** "5m ago", "3d ago", "never" — how fresh a project's last capture is. */
export function timeAgo(ms: number, now = Date.now()): string {
  if (!ms) return "never";
  const s = Math.max(0, now - ms) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
