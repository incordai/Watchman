import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN, list, record } from "../../memory/model/memoryEngine";
import { CHAT_SPACE } from "./chatMemory";
import type { Finding } from "./research";

/*
 * Research keeps memory in the loop. Before the web is searched, what memory
 * already holds is read — so a known answer isn't paid for twice — and every
 * finding is saved the moment it comes back, because a session can end at any
 * point and its findings would go with it.
 *
 * Chat reads the user's chat memory and saves as the user; a coding session
 * reads and saves under its project (`cwd`). Topics — the engine's one-call
 * view of a subject across memory, beliefs, sessions and code — are read when
 * the engine serves them; an engine without the topic routes answers 404, and
 * research goes on without them.
 */

/** Where research reads from and saves to. */
export type ResearchMemory = { kind: "chat" } | { kind: "project"; cwd: string };

const RECALL_HITS = 6;
const HIT_CHARS = 500;
const TOPICS_PER_QUESTION = 2;
const TOPIC_ITEMS = 6;
const TOPIC_CHARS = 3_000;
/** A finding as saved: enough to reuse, bounded so one page can't flood memory. */
const SAVED_FINDING_CHARS = 4_000;

async function engine(path: string, init?: { json?: unknown; signal?: AbortSignal }): Promise<Response> {
  return fetch(`${MEMORY_ENGINE_ORIGIN}${path}`, {
    signal: init?.signal,
    ...(init?.json === undefined
      ? {}
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(init.json) }),
  });
}

/** What memory already says about the question: short lines, best first. */
export async function recallKnown(question: string, target: ResearchMemory, signal?: AbortSignal): Promise<string[]> {
  const scope = target.kind === "chat" ? CHAT_SPACE : { cwd: target.cwd };
  const response = await engine(ENGINE_API.memory.search, {
    json: {
      query: question,
      top_k: RECALL_HITS,
      ...scope,
      include_recent: false,
      include_timeline: false,
      include_neighbors: false,
    },
    signal,
  });
  if (!response.ok) throw new Error(`memory engine answered ${response.status}`);
  return list(record(await response.json()).matches)
    .map((raw) => {
      const hit = record(raw);
      const text = typeof hit.content === "string" ? hit.content.replace(/\s+/g, " ").trim() : "";
      return text ? `- ${text.slice(0, HIT_CHARS)}` : "";
    })
    .filter(Boolean);
}

/**
 * The project's topics for the question, each as its linked items from every
 * store. `[]` when the engine has no topic routes yet (404) or no topic fits.
 */
export async function topicContext(question: string, cwd: string, signal?: AbortSignal): Promise<string[]> {
  const found = await engine(ENGINE_API.memory.topicsFor(cwd, question), { signal });
  if (found.status === 404) return [];
  if (!found.ok) throw new Error(`memory engine answered ${found.status}`);
  const ids = list(record(await found.json()).topics)
    .map((raw) => {
      const t = record(raw);
      const id = t.topic_id ?? t.id;
      return typeof id === "string" ? id : "";
    })
    .filter(Boolean)
    .slice(0, TOPICS_PER_QUESTION);
  const views = await Promise.all(
    ids.map(async (id) => {
      const response = await engine(ENGINE_API.memory.topic(id, cwd, TOPIC_ITEMS), { signal });
      if (!response.ok) return "";
      const view = record(await response.json()).topic;
      return `Topic ${id}: ${JSON.stringify(view).slice(0, TOPIC_CHARS)}`;
    }),
  );
  return views.filter(Boolean);
}

/** The saved form of one finding. */
export function findingMemory(finding: Finding, question: string, target: ResearchMemory) {
  return {
    kind: "fact",
    subject: `Research: ${finding.task}`.slice(0, 200),
    text: `Web research for "${question.trim().slice(0, 300)}" — ${finding.task}\n${finding.text.trim().slice(0, SAVED_FINDING_CHARS)}`,
    ...(target.kind === "project" ? { cwd: target.cwd } : {}),
  };
}

/** Save one finding now; a failed task is not a finding and is never saved. */
export async function saveFinding(finding: Finding, question: string, target: ResearchMemory): Promise<void> {
  if (finding.failed || !finding.text.trim()) return;
  const response = await engine(ENGINE_API.memory.remember, { json: findingMemory(finding, question, target) });
  if (!response.ok) {
    const said = record(await response.json().catch(() => null)).error;
    throw new Error(typeof said === "string" && said ? said : `memory engine answered ${response.status}`);
  }
}
