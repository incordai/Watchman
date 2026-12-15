// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";

/*
 * A project's topics, as the engine keeps them (`topics_api.rs`, routes in
 * config/engineApi.ts `memory.topics…`): what its memory is ABOUT. Every
 * lesson, fact, handoff, run record, piece of code, session-record line and
 * finding joins the topics it is about. The engine merges topics that are one
 * subject by itself (engine `topic_tidy.rs` auto_merge, D18 of 2026-10-25),
 * and the owner can undo any merge: undone, that pair is never merged
 * automatically again. A rename is the owner's, and the engine never renames
 * that topic again. Shown by ui/TopicsPage.tsx.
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

export interface TopicMerge {
  /** The topic merged away. */
  from: string;
  into: string;
  fromLabel: string;
  intoLabel: string;
  /** How alike the two were, 0 to 1. */
  score: number;
  /** `duplicate`: one subject, two topics. `stray`: an item or two that belongs in a bigger topic. */
  reason: string;
  atMs: number;
  /** Undone by the owner: never made again. */
  undone: boolean;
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

const isInternalChatWorkspace = (id: string, name: string) =>
  name.toLowerCase() === "chat-workspace" || id.toLowerCase().startsWith("chat-workspace-");

/** The live projects, most recently active first (`GET /v1/memory/registry/projects`). */
export function parseRegistryProjects(body: unknown): RegistryProject[] {
  return list(record(body).projects)
    .map(record)
    .filter((p) => str(p.id) && p.retired !== true && !isInternalChatWorkspace(str(p.id), str(p.name)))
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

/** The merges the engine made by itself, in its order (newest first); a row without both topics is left out. */
export function parseMerges(body: unknown): TopicMerge[] {
  return list(record(body).merges)
    .map(record)
    .filter((m) => str(m.from) && str(m.into))
    .map((m) => ({
      from: str(m.from),
      into: str(m.into),
      fromLabel: str(m.from_label) || str(m.from),
      intoLabel: str(m.into_label) || str(m.into),
      score: num(m.score),
      reason: str(m.reason),
      atMs: num(m.at_ms),
      undone: typeof m.undone_at_ms === "number",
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

/** The personal chat, chat groups, agents and companies (`GET /v1/memory/registry/spaces`): no projects, but each has topics. */
export function parseRegistrySpaces(body: unknown): RegistryProject[] {
  return list(record(body).spaces)
    .map(record)
    .filter((s) => str(s.id))
    .map((s) => ({ id: str(s.id), name: str(s.name) || str(s.id), lastActivityMs: 0 }));
}

/** Everything that has topics: the code projects, then the rest, which the project list does not hold. */
export async function fetchRegistryProjects(): Promise<RegistryProject[]> {
  const [projects, spaces] = await Promise.all([
    engineJson(ENGINE_API.registry.projects),
    engineJson(`${ENGINE_API.registry.spaces}?personal=1`),
  ]);
  return [...parseRegistryProjects(projects), ...parseRegistrySpaces(spaces)];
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

export async function fetchTopicMerges(project: string): Promise<TopicMerge[]> {
  return parseMerges(await engineJson(ENGINE_API.memory.topicMerges(project)));
}

/** The owner's own name for a topic. */
export async function renameTopic(project: string, id: string, label: string): Promise<void> {
  await engineJson(ENGINE_API.memory.topicRename(id), { method: "PATCH", json: { project, label } });
}

/**
 * Undo the engine's merge of `from`: it is its own topic again, with the links
 * it had. Nothing left to undo (404) or a topic it went into that was merged
 * away since (409) is the engine's answer, said as it gave it.
 */
export async function undoTopicMerge(project: string, from: string): Promise<void> {
  await engineJson(ENGINE_API.memory.topicUndoMerge, { json: { project, from } });
}
