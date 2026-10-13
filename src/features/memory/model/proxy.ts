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
   * The proxy is off for this project while the mode is on for the others.
   * Null from an engine without the per-project switch: it can only turn the
   * proxy on or off for every project at once (`proxyPerProject`).
   */
  paused: boolean | null;
  /** Every other field on the brief, returned untouched on save. */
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

export interface ProxyConfig {
  /**
   * "off", "recommend" or "decide"; shared by every project. "off" is off
   * everywhere; otherwise each project is on unless its brief is paused.
   */
  mode: string;
  /** The highest severity (1–5) the proxy may settle on its own. */
  autoMaxSeverity: number;
  /** "cli" or "service". */
  source: string;
  agent: string;
  model: string;
  effort: string;
  briefs: ProxyBrief[];
  rules: string[];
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
];
const CONFIG_FIELDS = [
  "mode",
  "auto_max_severity",
  "source",
  "agent",
  "model",
  "effort",
  "briefs",
  "rules",
];

function rest(source: Record<string, unknown>, known: string[]) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) if (!known.includes(key)) out[key] = value;
  return out;
}

export function parseProxyConfig(body: unknown): ProxyConfig {
  const c = record(body);
  return {
    mode: str(c.mode, "off"),
    autoMaxSeverity: effectiveSeverity(num(c.auto_max_severity)),
    source: str(c.source, "cli"),
    agent: str(c.agent),
    model: str(c.model),
    effort: str(c.effort),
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
        paused: typeof b.paused === "boolean" ? b.paused : null,
        extra: rest(b, BRIEF_FIELDS),
      };
    }),
    rules: list(c.rules).filter((r): r is string => typeof r === "string"),
    extra: rest(c, CONFIG_FIELDS),
  };
}

export function proxyConfigBody(config: ProxyConfig): Record<string, unknown> {
  return {
    ...config.extra,
    mode: config.mode,
    auto_max_severity: config.autoMaxSeverity,
    source: config.source,
    agent: config.agent,
    model: config.model,
    effort: config.effort,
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
    })),
    rules: config.rules,
  };
}

/**
 * Whether this engine can switch the proxy per project: it reports the switch
 * on every brief. An engine before that sends none, and keeps only the mode.
 */
export const proxyPerProject = (config: Pick<ProxyConfig, "briefs">) =>
  config.briefs.length > 0 && config.briefs.every((b) => b.paused !== null);

/** Whether the proxy works in this project: the mode is on and its brief is not paused. */
export function proxyOnFor(config: Pick<ProxyConfig, "mode" | "briefs">, project: string): boolean {
  if (config.mode === "off") return false;
  return config.briefs.find((b) => b.project.trim() === project.trim())?.paused !== true;
}

/**
 * Whether the proxy reviews this project's cards before the owner answers
 * them: it is on, a brief covers the project, and that project is not paused
 * (`proxy.rs` is_actionable via acting_brief_for; the pass stops when the mode
 * is off). A card here that it has not reviewed yet is the proxy's move;
 * anywhere else it is the owner's at once (`decisionCards.ts` cardMove).
 */
export function proxyWatches(config: Pick<ProxyConfig, "mode" | "briefs">, project: string): boolean {
  if (config.mode === "off" || !project.trim()) return false;
  const brief = config.briefs.find((b) => sameProject(b.project, project));
  return brief !== undefined && brief.paused !== true;
}

/** The projects whose proxy is switched off on its own, as the list names them (`proxyProjects`). */
export const pausedProxyProjects = (config: Pick<ProxyConfig, "briefs">) =>
  config.briefs.filter((b) => b.paused === true).map((b) => b.project.trim());

/**
 * The config with the proxy switched on or off for ONE project, every other
 * project as it was. Switching one on while the mode is off turns the mode on
 * (`onMode`) and pauses every other project, so none starts behind the owner's
 * back. Null when this engine cannot switch per project.
 */
export function withProjectProxy(config: ProxyConfig, project: string, on: boolean, onMode = "recommend"): ProxyConfig | null {
  const target = project.trim();
  if (!proxyPerProject(config) || !config.briefs.some((b) => b.project.trim() === target)) return null;
  const wakeMode = on && config.mode === "off";
  return {
    ...config,
    mode: wakeMode ? onMode : config.mode,
    briefs: config.briefs.map((b) =>
      b.project.trim() === target ? { ...b, paused: !on } : wakeMode ? { ...b, paused: true } : b,
    ),
  };
}

/**
 * What a save must name as deliberately removed. The engine refuses to drop a
 * brief — or empty the rules — unless the request says so, which stops a stale
 * screen from silently erasing work saved elsewhere.
 */
export function removals(saved: ProxyConfig, next: ProxyConfig): string[] {
  const keep = new Set(next.briefs.map((b) => b.project));
  const removed = saved.briefs.map((b) => b.project).filter((p) => !keep.has(p));
  if (saved.rules.length > 0 && next.rules.length === 0) removed.push("rules");
  return removed;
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
