import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";

/*
 * A project's topics, as the engine keeps them (`topics_api.rs`, routes in
 * config/engineApi.ts `memory.topics…`): what its memory is ABOUT. Every
 * lesson, fact, handoff, run record, piece of code, session-record line and
 * finding joins the topics it is about. Merges are the owner's: the engine
 * only proposes them. A rename is the owner's too, and the engine never
 * renames that topic again. Shown by ui/TopicsPage.tsx.
 */

/** `subject`: what the work is about. `session`: one conversation's own topic. */
export type TopicKind = "subject" | "session" | "all";

export interface RegistryProject {
  id: string;
  name: string;
  lastActivityMs: number;
}

export interface TopicRow {
  id: string;
  label: string;
  /** What it covers, in a line; empty until the engine has summed it up. */
  summary: string;
  items: number;
  /** A session's own topic: which conversation, not what about. */
  session: boolean;
  /** A subject nothing joined for 30 days; kept, never deleted. */
  dormant: boolean;
  /** Set when the list was ranked by a text. */
  score: number | null;
}

export interface TopicItem {
  id: string;
  /** The item in a line, when the engine has one. */
  line: string;
  /** Its source is gone: listed, but greyed. */
  stale: boolean;
}

export interface TopicView {
  /** Store name → how many items it has, and the first few. */
  stores: { store: string; total: number; items: TopicItem[] }[];
}

export interface TopicProposal {
  from: string;
  into: string;
  fromLabel: string;
  intoLabel: string;
  similarity: number;
  /** `duplicate`: one meaning, two topics. `stray`: an item or two that belongs in a bigger topic. */
  reason: string;
}

/** The engine's own names for its stores, in words. */
export const STORE_NAMES: Readonly<Record<string, string>> = {
  memory: "Lessons and chat",
  beliefs: "Facts and rules",
  sessions: "Handoffs",
  watchman: "Run records",
  code: "Code",
  entries: "Session record",
  findings: "Findings",
};

/** How many topics a ranked search lists. */
export const RANKED_LIMIT = 50;
/** How many items of each store one topic shows. */
export const ITEMS_PER_STORE = 5;

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** The live projects, most recently active first (`GET /v1/memory/registry/projects`). */
export function parseRegistryProjects(body: unknown): RegistryProject[] {
  return list(record(body).projects)
    .map(record)
    .filter((p) => str(p.id) && p.retired !== true)
    .map((p) => ({ id: str(p.id), name: str(p.name) || str(p.id), lastActivityMs: num(p.last_activity_ms) }))
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs);
}

/** The topics, in the engine's order; a row without an id is left out. */
export function parseTopics(body: unknown): TopicRow[] {
  return list(record(body).topics)
    .map(record)
    .filter((t) => str(t.id))
    .map((t) => ({
      id: str(t.id),
      label: str(t.label) || str(t.id),
      summary: str(t.summary),
      items: num(t.items),
      session: t.session === true,
      dormant: t.dormant === true,
      score: typeof t.score === "number" && Number.isFinite(t.score) ? t.score : null,
    }));
}

/** One topic's linked items by store (`GET /v1/memory/topics/{id}`); an empty store is left out. */
export function parseTopicView(body: unknown): TopicView {
  const stores = record(record(record(body).topic).stores);
  return {
    stores: Object.entries(stores)
      .map(([store, raw]) => {
        const s = record(raw);
        const items = list(s.items)
          .map(record)
          .filter((i) => str(i.item_id))
          .map((i) => ({ id: str(i.item_id), line: str(i.line), stale: i.status === "stale" }));
        return { store, total: num(s.total), items };
      })
      .filter((s) => s.total > 0 || s.items.length > 0),
  };
}

/** The merges still waiting on the owner. */
export function parseProposals(body: unknown): TopicProposal[] {
  return list(record(body).proposals)
    .map(record)
    .filter((p) => str(p.from) && str(p.into) && (p.state === undefined || p.state === "open"))
    .map((p) => ({
      from: str(p.from),
      into: str(p.into),
      fromLabel: str(p.from_label) || str(p.from),
      intoLabel: str(p.into_label) || str(p.into),
      similarity: num(p.similarity),
      reason: str(p.reason),
    }));
}

/**
 * The list's query. Ranked by a text (`find`), the engine scores every topic
 * by it and the kind does not apply; otherwise one kind. Dormant topics are
 * left out only when asked (`dormant=0`).
 */
export function topicsQuery(project: string, opts: { kind: TopicKind; find: string; dormant: boolean }): string {
  const query = new URLSearchParams({ project });
  const find = opts.find.trim();
  if (find) {
    query.set("for", find);
    query.set("limit", String(RANKED_LIMIT));
  } else {
    query.set("kind", opts.kind);
  }
  if (!opts.dormant) query.set("dormant", "0");
  return query.toString();
}

export async function fetchRegistryProjects(): Promise<RegistryProject[]> {
  return parseRegistryProjects(await engineJson(ENGINE_API.registry.projects));
}

export async function fetchTopics(
  project: string,
  opts: { kind: TopicKind; find: string; dormant: boolean },
): Promise<TopicRow[]> {
  return parseTopics(await engineJson(ENGINE_API.memory.topics(topicsQuery(project, opts))));
}

export async function fetchTopicView(project: string, id: string): Promise<TopicView> {
  return parseTopicView(await engineJson(ENGINE_API.memory.topicInProject(id, project, ITEMS_PER_STORE)));
}

export async function fetchTopicProposals(project: string): Promise<TopicProposal[]> {
  return parseProposals(await engineJson(ENGINE_API.memory.topicProposals(project)));
}

/** The owner's own name for a topic. */
export async function renameTopic(project: string, id: string, label: string): Promise<void> {
  await engineJson(ENGINE_API.memory.topicRename(id), { method: "PATCH", json: { project, label } });
}

/**
 * Merge `from` into `into`, or keep them apart. A pair decided already (409)
 * or no longer proposed (404) is the engine's answer, said as it gave it.
 */
export async function decideTopicProposal(project: string, from: string, into: string, accept: boolean): Promise<void> {
  await engineJson(ENGINE_API.memory.topicDecide, { json: { project, from, into, accept } });
}
