// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";

/*
 * The owner proxy's setup: which projects it watches, what it knows about each,
 * and how far it may decide on the owner's behalf. Config and each project's
 * brief round-trip whole — the engine keeps its own bookkeeping on a brief (doc
 * reads, block state, product doc) that a save must hand back untouched.
 */

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

export interface ProxyBrief {
  /** The project's name or folder path. */
  project: string;
  about: string;
  goals: string;
  /** Write a handoff when a session in this project ends without compacting. */
  handoff: boolean;
  /** Let the proxy watch the agent working in this project. */
  watchAgent: boolean;
  /** The product document, markdown; retrieved when a decision needs it. */
  prd: string;
  /** The PRD in a few lines: every decision the proxy makes reads this. */
  synopsis: string;
  roadmap: RoadmapItem[];
  /** When the PRD last changed, in unix seconds; 0 when never. */
  prdAt: number;
  /**
   * The project's documents the proxy's belief was drawn from (engine `doc_reads`, one per file). When there are
   * any, the belief keeps no copy of them and `prd` is empty (the owner, 2026-11-18: the proxy saves beliefs only;
   * engine `proxy_prd.rs` keep_beliefs_only). Read only; never sent back as its own field.
   */
  docsRead: string[];
  /**
   * The proxy is switched off for this project, its decision setup kept for
   * when it is switched back on. Null from an engine without the per-project
   * switch (`proxyPerProject`).
   */
  paused: boolean | null;
  /**
   * How the proxy decides in this project, kept per project. Null while it was
   * never set: the engine then applies `SAFE_DECISION`, nothing from another
   * project (`briefDecision`).
   */
  decision: ProxyDecision | null;
  /** Every other field on the brief, returned untouched on save. */
  extra: Record<string, unknown>;
}

/** How far the proxy may go in ONE project, and on which model. */
export interface ProxyDecision {
  /** "off", "recommend" or "decide". */
  mode: string;
  /** The highest severity (1–5) the proxy may settle on its own. */
  autoMaxSeverity: number;
  /** "cli" or "service". */
  source: string;
  agent: string;
  model: string;
  effort: string;
  /** Standing rules added to every decision in this project. */
  rules: string[];
  /** Every other field on the decision, returned untouched on save. */
  extra: Record<string, unknown>;
}

export interface RoadmapItem {
  id: string;
  title: string;
  /** "todo", "doing" or "done". */
  status: string;
  note: string;
  at: number;
}

export const ROADMAP_STATUSES = [
  { value: "todo", label: "To do" },
  { value: "doing", label: "Doing" },
  { value: "done", label: "Done" },
];

/**
 * The id for a new roadmap item. A finished decision refers to an item by id, so
 * ids count on from the highest ever used and a retired one is never reissued.
 */
export function nextRoadmapId(roadmap: readonly RoadmapItem[]): string {
  const highest = roadmap.reduce((max, item) => {
    const n = Number(/^r(\d+)$/.exec(item.id.trim())?.[1] ?? 0);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return `r${highest + 1}`;
}

/** The product document's size limit, as on the Incord dashboard. */
export const PRD_MAX_CHARS = 24000;

/** What the proxy runs on in one project, as the engine says it (`proxy.rs` resolved_for). */
export interface ProxyRunsOn {
  /** The reviews' agent and model. */
  agent: string;
  model: string;
  /**
   * What its web research and fact-checks start on (`proxy.rs` research_runs_on): another agent than the reviews' when the
   * picked one cannot be kept from reading files (with Codex picked, Claude; the owner, 2026-11-23). `null` when no installed
   * agent can run them; absent from an older engine, which does not say.
   */
  research?: { agent: string; model: string } | null;
}

export interface ProxyConfig {
  briefs: ProxyBrief[];
  /**
   * What the proxy RUNS ON in each briefed project, by its brief's project, as the engine decides it (`proxy.rs` resolved_for:
   * the CLI picked last first, that CLI's proxy model from Settings › Agents). Read-only: never sent back on save. Shown by the
   * Automations list (`AutomationsView.tsx`), so the proxy's row names what runs, like the auditor's (the owner's Mac,
   * 2026-11-22: it showed Sonnet, a record of that machine). Empty from an older engine.
   */
  resolved: Record<string, ProxyRunsOn>;
  /**
   * Every other field: the engine's old install-wide decision setup (`mode`,
   * `rules`, `agent`, …) among them. It decides nothing now — each brief
   * carries its own `decision` — and is returned untouched on save.
   */
  extra: Record<string, unknown>;
}

/** The engine's ceiling when none is stored (`config.rs` DEFAULT_AUTO_MAX_SEVERITY). */
export const DEFAULT_AUTO_MAX_SEVERITY = 4;

/** The severity ceiling the engine acts on: 0 means its default, anything above 5 is 5. */
export const effectiveSeverity = (stored: number) =>
  stored >= 1 ? Math.min(5, Math.round(stored)) : DEFAULT_AUTO_MAX_SEVERITY;

export const PROXY_MODES = [
  { value: "off", label: "Off", hint: "Never calls a model." },
  { value: "recommend", label: "Recommend", hint: "Reviews and advises; you decide." },
  { value: "decide", label: "Decide", hint: "Answers as you and escalates the risky rest." },
];

/**
 * Where a project whose decision was never set starts, as the engine applies
 * it (`owner_web.rs` ProxyDecision::safe_start): off, no rules, and NO agent, so
 * the proxy follows the active CLI (`activeCli.ts`; the engine's
 * `proxy::reviewer_agent`). It said `claude` until 2026-11-22, and every
 * decision Watchman saved from it pinned Claude, so a switch to Codex in a
 * composer left the proxy on Claude's models (the owner, on the Mac).
 */
export const SAFE_DECISION: ProxyDecision = {
  mode: "off",
  autoMaxSeverity: DEFAULT_AUTO_MAX_SEVERITY,
  source: "cli",
  agent: "",
  model: "",
  effort: "",
  rules: [],
  extra: {},
};

const BRIEF_FIELDS = [
  "project",
  "about",
  "goals",
  "handoff",
  "watch_agent",
  "prd",
  "synopsis",
  "roadmap",
  "prd_at",
  "paused",
  "decision",
];
const DECISION_FIELDS = ["mode", "auto_max_severity", "source", "agent", "model", "effort", "rules"];
const CONFIG_FIELDS = ["briefs", "resolved"];

/** The files of the engine's `doc_reads` (one stamp per part, `docs/PRD.md#2`), each named once, in order. */
export function docsReadOf(value: unknown): string[] {
  const files = list(value)
    .map((raw) => str(record(raw).id).replace(/#[^#]*$/, "").trim())
    .filter(Boolean);
  return [...new Set(files)];
}

function rest(source: Record<string, unknown>, known: string[]) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) if (!known.includes(key)) out[key] = value;
  return out;
}

const strings = (value: unknown) => list(value).filter((s): s is string => typeof s === "string");

/**
 * A brief's decision as the engine reads it (`owner_web.rs` ProxyDecision
 * effective_mode): the mode in any case, an unknown one off, no agent claude.
 */
function parseDecision(value: unknown): ProxyDecision | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const d = record(value);
  const mode = str(d.mode).trim().toLowerCase();
  return {
    mode: PROXY_MODES.some((m) => m.value === mode) ? mode : "off",
    autoMaxSeverity: effectiveSeverity(num(d.auto_max_severity)),
    source: d.source === "service" ? "service" : "cli",
    agent: str(d.agent) || "claude",
    model: str(d.model),
    effort: str(d.effort),
    rules: strings(d.rules),
    extra: rest(d, DECISION_FIELDS),
  };
}

const decisionBody = (d: ProxyDecision): Record<string, unknown> => ({
  ...d.extra,
  mode: d.mode,
  auto_max_severity: d.autoMaxSeverity,
  source: d.source,
  agent: d.agent,
  model: d.model,
  effort: d.effort,
  rules: d.rules,
});

export function parseProxyConfig(body: unknown): ProxyConfig {
  const c = record(body);
  return {
    briefs: list(c.briefs).map((raw) => {
      const b = record(raw);
      return {
        project: str(b.project),
        about: str(b.about),
        goals: str(b.goals),
        handoff: b.handoff === true,
        watchAgent: b.watch_agent === true,
        prd: str(b.prd),
        synopsis: str(b.synopsis),
        roadmap: list(b.roadmap).map((raw) => {
          const r = record(raw);
          return {
            id: str(r.id),
            title: str(r.title),
            status: str(r.status, "todo"),
            note: str(r.note),
            at: num(r.at),
          };
        }),
        prdAt: num(b.prd_at),
        docsRead: docsReadOf(b.doc_reads),
        paused: typeof b.paused === "boolean" ? b.paused : null,
        decision: parseDecision(b.decision),
        // `doc_reads` stays here too: the engine's own record, sent back untouched.
        extra: rest(b, BRIEF_FIELDS),
      };
    }),
    resolved: Object.fromEntries(
      Object.entries(record(c.resolved)).map(([project, raw]) => {
        const r = record(raw);
        const runs: ProxyRunsOn = { agent: str(r.agent), model: str(r.model) };
        // Only where the engine says: `null` is "no installed agent can run them", not "not said".
        if ("research" in r) {
          const research = r.research === null ? null : record(r.research);
          runs.research = research === null ? null : { agent: str(research.agent), model: str(research.model) };
        }
        return [project, runs];
      }),
    ),
    extra: rest(c, CONFIG_FIELDS),
  };
}

export function proxyConfigBody(config: ProxyConfig): Record<string, unknown> {
  return {
    ...config.extra,
    briefs: config.briefs.map((b) => ({
      ...b.extra,
      project: b.project,
      about: b.about,
      goals: b.goals,
      handoff: b.handoff,
      watch_agent: b.watchAgent,
      prd: b.prd,
      synopsis: b.synopsis,
      roadmap: b.roadmap,
      prd_at: b.prdAt,
      // An engine without the switch is sent nothing it would not keep.
      ...(b.paused === null ? {} : { paused: b.paused }),
      decision: b.decision ? decisionBody(b.decision) : null,
    })),
  };
}

/**
 * Whether this engine can switch the proxy per project: it reports the switch
 * on every brief. An engine before that sends none, and keeps only the mode.
 */
export const proxyPerProject = (config: Pick<ProxyConfig, "briefs">) =>
  config.briefs.length > 0 && config.briefs.every((b) => b.paused !== null);

/** The decision the engine applies in a brief's project: its own, or the safe start. */
export const briefDecision = (brief: Pick<ProxyBrief, "decision">): ProxyDecision =>
  brief.decision ?? SAFE_DECISION;

/** The parts of a decision an editor changes; "model" is its source, agent, model and effort together. */
export type DecisionPart = "mode" | "autoMaxSeverity" | "rules" | "model";

/**
 * The decision a save writes for one project: each part changed on screen,
 * over the engine's current copy, so a part saved elsewhere since stands. A
 * project whose decision was never set takes everything shown, since nothing
 * else stands for it.
 */
export function mergeDecision(
  saved: ProxyDecision | null,
  shown: Omit<ProxyDecision, "extra">,
  changed: (part: DecisionPart) => boolean,
): ProxyDecision {
  const base = saved ?? SAFE_DECISION;
  const take = (part: DecisionPart) => saved === null || changed(part);
  return {
    ...base,
    mode: take("mode") ? shown.mode : base.mode,
    autoMaxSeverity: take("autoMaxSeverity") ? shown.autoMaxSeverity : base.autoMaxSeverity,
    rules: take("rules") ? shown.rules : base.rules,
    ...(take("model")
      ? { source: shown.source, agent: shown.agent, model: shown.model, effort: shown.effort }
      : {}),
  };
}

/** The decision the engine applies in this project; the safe start when it has no brief. */
export function decisionFor(config: Pick<ProxyConfig, "briefs">, project: string): ProxyDecision {
  const brief = config.briefs.find((b) => b.project.trim() === project.trim());
  return brief ? briefDecision(brief) : SAFE_DECISION;
}

/** Whether the proxy acts in a brief's project: its own mode is on and it is not paused. */
const briefOn = (brief: Pick<ProxyBrief, "decision" | "paused"> | undefined) =>
  brief !== undefined && briefDecision(brief).mode !== "off" && brief.paused !== true;

/** Whether the proxy works in this project: its brief's mode is on and it is not paused. */
export function proxyOnFor(config: Pick<ProxyConfig, "briefs">, project: string): boolean {
  return briefOn(config.briefs.find((b) => b.project.trim() === project.trim()));
}

/**
 * Whether the proxy reviews this project's cards before the owner answers
 * them: a brief covers the project, its own mode is on and it is not paused
 * (`proxy.rs` is_actionable via acting_brief_for). A card here that it has not
 * reviewed yet is the proxy's move; anywhere else it is the owner's at once
 * (`decisionCards.ts` cardMove).
 */
export function proxyWatches(config: Pick<ProxyConfig, "briefs">, project: string): boolean {
  if (!project.trim()) return false;
  return briefOn(config.briefs.find((b) => sameProject(b.project, project)));
}

/** The project's effective Proxy authority level (0..=3), or 0 when not covered / paused. */
export function proxyAuthorityFor(config: Pick<ProxyConfig, "briefs">, project: string): AuthorityLevel {
  if (!project.trim()) return 0;
  const brief = config.briefs.find((b) => sameProject(b.project, project));
  if (!brief) return 0;
  const decision = briefDecision(brief);
  return authorityFromDecision(decision.mode, decision.autoMaxSeverity, brief.paused);
}

/**
 * Whether a project's brief has its idle watch on (`watchAgent`), named by its
 * engine project id or its folder (`agentWatch.ts`, wired in `App.tsx`).
 */
export function watchesAgent(config: Pick<ProxyConfig, "briefs">, names: readonly (string | undefined)[]): boolean {
  return config.briefs.some((b) => b.watchAgent && names.some((name) => !!name && sameProject(b.project, name)));
}

/**
 * The config with the proxy switched on or off for ONE project, every other
 * project untouched. Off keeps the project's decision for when it comes back;
 * on from an off mode starts it in `onMode`. Null when this engine cannot
 * switch per project.
 */
export function withProjectProxy(config: ProxyConfig, project: string, on: boolean, onMode = "recommend"): ProxyConfig | null {
  const target = project.trim();
  if (!proxyPerProject(config) || !config.briefs.some((b) => b.project.trim() === target)) return null;
  return {
    ...config,
    briefs: config.briefs.map((b) => {
      if (b.project.trim() !== target) return b;
      if (!on) return { ...b, paused: true };
      const decision = briefDecision(b);
      return { ...b, paused: false, decision: decision.mode === "off" ? { ...decision, mode: onMode } : decision };
    }),
  };
}

/**
 * What a save must name as deliberately removed. The engine refuses to drop a
 * brief unless the request says so, which stops a stale screen from silently
 * erasing work saved elsewhere.
 */
export function removals(saved: ProxyConfig, next: ProxyConfig): string[] {
  const keep = new Set(next.briefs.map((b) => b.project));
  return saved.briefs.map((b) => b.project).filter((p) => !keep.has(p));
}

export const fetchProxyConfig = async () => parseProxyConfig(await engineJson(ENGINE_API.owner.proxy));

export async function saveProxyConfig(saved: ProxyConfig, next: ProxyConfig): Promise<void> {
  await engineJson(ENGINE_API.owner.proxySave(removals(saved, next)), {
    json: proxyConfigBody(next),
  });
}

/**
 * A brief may name its project or its folder: "incord-code" and
 * "C:\Projects\incord-code" are the same project. Case, separators and a
 * trailing slash are not differences.
 */
export function sameProject(a: string, b: string): boolean {
  const key = (s: string) => s.trim().toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "");
  const base = (s: string) => s.split("/").filter(Boolean).pop() ?? "";
  const x = key(a);
  const y = key(b);
  if (!x || !y) return false;
  return x === y || base(x) === y || x === base(y) || base(x) === base(y);
}

/* ── "Approve everything": route every tool call in a project to the proxy ── */

export interface ForwardAllProject {
  name: string;
  folders: string[];
  on: boolean;
}

export async function fetchForwardAll(): Promise<ForwardAllProject[]> {
  const body = record(await engineJson(ENGINE_API.guard.enforcement));
  return list(body.forward_all_projects).flatMap((raw) => {
    const p = record(raw);
    return typeof p.name === "string"
      ? [
          {
            name: p.name,
            folders: list(p.folders).filter((f): f is string => typeof f === "string"),
            on: p.on === true,
          },
        ]
      : [];
  });
}

/** Whether approve-everything is on for the project a brief names. */
export const forwardAllOn = (projects: ForwardAllProject[], project: string) =>
  projects.some(
    (p) => p.on && (sameProject(p.name, project) || p.folders.some((f) => sameProject(f, project))),
  );

export const setForwardAll = (on: boolean, project: string) =>
  engineJson(ENGINE_API.guard.enforcement, { json: { forward_all: on, forward_all_project: project } });

/* ── Unified 0..=3 project authority (single source of truth in Inmem) ── */

/**
 * 0 = Ask me (Proxy Off)
 * 1 = Proxy 1 · Supervised (reads auto-handled; edits & commands ask you)
 * 2 = Proxy 2 · Auto-accept edits (reads + edits/routine work; risky commands ask you)
 * 3 = Proxy 3 · Full access (Proxy decides all confirmable actions against your rules)
 */
export type AuthorityLevel = 0 | 1 | 2 | 3;

export const AUTHORITY_LEVELS: readonly AuthorityLevel[] = [0, 1, 2, 3];

export const AUTHORITY_LABEL: Record<AuthorityLevel, string> = {
  0: "Ask me (Proxy Off)",
  1: "Proxy 1 · Supervised",
  2: "Proxy 2 · Auto-accept edits",
  3: "Proxy 3 · Full access",
};

export const AUTHORITY_HINT: Record<AuthorityLevel, string> = {
  0: "Proxy off. Ask you before commands and file changes.",
  1: "Proxy clears reads & recommends; you approve edits and commands.",
  2: "Proxy decides edits & routine work; risky commands escalate to you.",
  3: "Proxy decides all confirmable actions against your rules (always audited).",
};

export const AUTHORITY_OPTIONS = AUTHORITY_LEVELS.map((level) => ({
  value: String(level),
  label: AUTHORITY_LABEL[level],
  hint: AUTHORITY_HINT[level],
}));

export function clampAuthorityLevel(raw: unknown): AuthorityLevel {
  const n = typeof raw === "number" ? Math.round(raw) : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n === 1) return 1;
  if (n === 2) return 2;
  return 3;
}

export function authorityFromDecision(
  mode: string,
  autoMaxSeverity: number,
  paused?: boolean | null,
): AuthorityLevel {
  if (paused === true) return 0;
  const normalized = mode.trim().toLowerCase();
  if (!normalized || normalized === "off") return 0;
  if (normalized === "recommend") return 1;
  const eff = effectiveSeverity(autoMaxSeverity);
  if (eff <= 1) return 1;
  if (eff <= 4) return 2;
  return 3;
}

export function authorityToDecisionPatch(level: AuthorityLevel): {
  mode: string;
  autoMaxSeverity: number;
  paused: boolean;
} {
  if (level === 0) return { mode: "off", autoMaxSeverity: 0, paused: true };
  if (level === 1) return { mode: "decide", autoMaxSeverity: 1, paused: false };
  if (level === 2) return { mode: "decide", autoMaxSeverity: 4, paused: false };
  return { mode: "decide", autoMaxSeverity: 5, paused: false };
}

export function authorityToRuntimeMode(
  level: AuthorityLevel,
): "supervised" | "auto-accept-edits" | "full-access" {
  if (level === 2) return "auto-accept-edits";
  if (level === 3) return "full-access";
  return "supervised";
}

export function runtimeModeToAuthority(mode: string): AuthorityLevel {
  if (mode === "full-access") return 3;
  if (mode === "auto-accept-edits" || mode === "auto") return 2;
  return 0;
}

type AuthorityListener = (project: string, level: AuthorityLevel) => void;
const authorityListeners = new Set<AuthorityListener>();

export function subscribeProjectAuthority(listener: AuthorityListener): () => void {
  authorityListeners.add(listener);
  return () => {
    authorityListeners.delete(listener);
  };
}

export function notifyProjectAuthority(project: string, level: AuthorityLevel): void {
  for (const listener of authorityListeners) {
    listener(project, level);
  }
}

export async function fetchProjectAuthority(project: string): Promise<AuthorityLevel> {
  const trimmed = project.trim();
  if (!trimmed) return 0;
  const body = record(await engineJson(ENGINE_API.owner.proxyAuthorityFor(trimmed)));
  return clampAuthorityLevel(body.level);
}

export async function setProjectAuthority(
  project: string,
  level: AuthorityLevel,
): Promise<{ ok: boolean; level: AuthorityLevel; on: boolean; mode: string }> {
  const trimmed = project.trim();
  const clamped = clampAuthorityLevel(level);
  const body = record(
    await engineJson(ENGINE_API.owner.proxyAuthority, {
      json: { project: trimmed, level: clamped },
    }),
  );
  const saved = clampAuthorityLevel(body.level ?? clamped);
  notifyProjectAuthority(trimmed, saved);
  return {
    ok: body.ok !== false,
    level: saved,
    on: body.on === true || saved > 0,
    mode: str(body.mode, saved === 0 ? "off" : "decide"),
  };
}
