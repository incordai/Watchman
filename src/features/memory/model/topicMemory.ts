// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine, list, record } from "./memoryEngine";

/*
 * Memory topics, the one key every store of the engine shares. Every chat
 * Watchman runs carries its topic ids to the model it asks — a coding
 * session, the Chat window, an agent's, a company's or a department's chat,
 * and any chat added later — never only the chat history (owner, 2026-10-16:
 * "in everything; in future the company chat and agent chat will have that
 * too"). Each one gets them through this module:
 *
 *   - sessions: `sessions/model/sessionMemory.ts` (its own engine sessions'
 *     topics and the subject topics its link names, read in full);
 *   - every chat page scope: `chat/model/chatTopics.ts` (the chat's own topic
 *     and the topics of what it recalls).
 *
 * A conversation's topic: the engine gives every session and every saved
 * conversation one, which each of its turns, lessons and handoffs joins
 * (engine session_topics.rs). Its id is the digest of `session <id>`, the
 * same on every node (engine topics.rs topic_id_for).
 */

/** Items read per store of a topic (the engine's newest first). */
const TOPIC_ITEMS = 6;
/** Lines shown per topic, over all its stores, and their length. */
const TOPIC_LINES = 8;
const TOPIC_LINE_CHARS = 300;
/**
 * Characters of topics read out in full. Past it a topic is named by its id
 * only: an agent with the memory tools reads it itself (`topic_get`).
 */
export const TOPICS_CHARS = 12_000;

/** Where a topic is read: the project a folder belongs to, or a project by its id. */
export type TopicPlace = { cwd: string } | { project: string };

export class EngineAnswered extends Error {
  constructor(readonly status: number) {
    super(`memory engine answered ${status}`);
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The id of the topic the engine mints for `label`: `t-` and the first 24 hex
 * digits of SHA-256 over `topic\0` and the label, its whitespace collapsed
 * and lower-cased (engine topics.rs topic_id_for, normalize_label).
 */
export async function topicIdFor(label: string): Promise<string> {
  const normal = label.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`topic\0${normal}`)));
  return `t-${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 24)}`;
}

/** The topic of one engine session or saved conversation (engine session_topics.rs session_key). */
export function sessionTopicId(sessionId: string): Promise<string> {
  return topicIdFor(`session ${sessionId}`);
}

/** A turn the engine kept only as a count of its code says nothing to read. */
const OMITTED_CODE = /^\[code omitted: \d+ lines?\]$/;

export type TopicRead = { id: string; label: string; lines: string[] };

/**
 * One topic as the engine reads it (`GET /v1/memory/topics/{id}`, engine
 * topics_api.rs get_topic, answering `{project, topic: {topic, stores,
 * missing}, code_index}`): its label and its newest linked items, each by the
 * store it lives in. Null when the project has no such topic and
 * `missingIsNone` (a conversation's topic before the engine labelled a turn of it).
 */
export async function readTopic(id: string, place: TopicPlace, missingIsNone = false): Promise<TopicRead | null> {
  const path =
    "cwd" in place
      ? ENGINE_API.memory.topic(id, place.cwd, TOPIC_ITEMS)
      : ENGINE_API.memory.topicInProject(id, place.project, TOPIC_ITEMS);
  const response = await fetchEngine(path);
  if (response.status === 404 && missingIsNone) return null;
  if (!response.ok) throw new EngineAnswered(response.status);
  const view = record(record(await response.json()).topic);
  const topic = record(view.topic);
  const label = typeof topic.label === "string" && topic.label.trim() ? topic.label.trim() : id;
  const lines: string[] = [];
  for (const [store, raw] of Object.entries(record(view.stores))) {
    for (const item of list(record(raw).items).slice(0, TOPIC_ITEMS)) {
      const line = record(item).line;
      const text = typeof line === "string" ? line.replace(/\s+/g, " ").trim() : "";
      if (text && !OMITTED_CODE.test(text)) lines.push(`  - [${store}] ${text.slice(0, TOPIC_LINE_CHARS)}`);
    }
  }
  return { id, label, lines: lines.slice(0, TOPIC_LINES) };
}

/** A topic to read: a conversation's own may not exist yet, and is then none rather than a problem. */
export type WantedTopic = { id: string; missingIsNone: boolean };

/**
 * `wanted` read in `place`, in order, those in `skip` (already given another
 * way) named but not read. A topic that can't be read is named in `problems`
 * and left out. Read out in full within `budget` characters, then by id only.
 */
export async function readTopics(
  wanted: WantedTopic[],
  place: TopicPlace,
  skip: string[],
  problems: string[],
  budget: number = TOPICS_CHARS,
): Promise<{ ids: string[]; sections: string[] }> {
  const unique = wanted.filter((topic, index) => wanted.findIndex((other) => other.id === topic.id) === index);
  const reads = await Promise.all(
    unique.map(({ id, missingIsNone }) =>
      skip.includes(id)
        ? Promise.resolve<TopicRead | null>({ id, label: id, lines: [] })
        : readTopic(id, place, missingIsNone).catch((error: unknown) => {
            problems.push(`topic ${id}: ${messageOf(error)}`);
            return null;
          }),
    ),
  );
  const ids: string[] = [];
  const sections: string[] = [];
  let used = 0;
  for (const topic of reads) {
    if (!topic) continue;
    ids.push(topic.id);
    if (skip.includes(topic.id)) continue;
    const section = `- ${topic.label} (${topic.id})${topic.lines.length ? `\n${topic.lines.join("\n")}` : ""}`;
    if (used + section.length > budget) {
      sections.push(`- ${topic.label} (${topic.id}): not read out here; read it with the memory tools`);
      continue;
    }
    used += section.length;
    sections.push(section);
  }
  return { ids, sections };
}

/** The topic ids by name, under `heading`, so the model can refer to them or read them itself. */
export function topicIdsLine(heading: string, ids: string[]): string {
  return ids.length ? `## ${heading}\n${ids.join(", ")}` : "";
}
