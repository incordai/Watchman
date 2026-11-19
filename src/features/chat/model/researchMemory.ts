// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine, list, record } from "../../memory/model/memoryEngine";
import { topicName } from "../../memory/model/memoryTopic";
import { recallChatMemory, saveTurns, type MemoryScope } from "./chatMemory";
import type { Finding } from "./research";

/*
 * Research keeps memory in the loop. Before the web is searched, what memory
 * already holds is read — so a known answer isn't paid for twice — and every
 * finding is saved the moment it comes back, because a session can end at any
 * point and its findings would go with it.
 *
 * Research reads and saves WHERE IT RAN (the owner, 2026-11-02): a coding
 * session under its project (`cwd`); a chat in the memory of the page it ran
 * on (`scope`): the open Chat window group (Personal, Office, …,
 * `chatGroups.ts` withGroupMemory), or an agent's or company's own. A chat
 * group still waiting for its memory has none (`scope: null`): nothing is
 * recalled, and a finding is not saved and the reason is reported. Topics — the engine's one-call
 * view of a subject across memory, beliefs, sessions and code — are read when
 * the engine serves them; an engine without the topic routes answers 404, and
 * research goes on without them.
 */

/**
 * Where research reads from and saves to: a chat page's memory (`scope`, the
 * page's `ChatScope.save`; null while a new group has none yet), or a coding
 * project by its folder.
 */
export type ResearchMemory = { kind: "chat"; scope: MemoryScope | null } | { kind: "project"; cwd: string };

/**
 * Which sub-agent found it, as the engine keeps with a memory item (engine
 * `lesson_write` `agent_id` / `session_id` / `task_id`, at most 128 characters
 * each): a research worker is `watchman/research/<n>` of the run `taskId`
 * names, in the chat or session `sessionId` names.
 */
export type FindingAuthor = { agentId: string; sessionId: string; taskId: string };

/** Research findings saved to chat memory go under this, apart from the chats themselves. */
export const RESEARCH_ID_PREFIX = "wresearch-";

const AUTHOR_CHARS = 128;

const RECALL_HITS = 6;
const HIT_CHARS = 500;
const TOPICS_PER_QUESTION = 2;
const TOPIC_ITEMS = 6;
const TOPIC_CHARS = 3_000;
/**
 * A finding as saved, header and all: the engine refuses a text field longer
 * than this (engine `project_stores/memory.rs` MAX_TEXT_CHARS).
 */
const SAVED_FINDING_CHARS = 4_000;
/** Code longer than this many lines is refused in a lesson unless it is the checkout's own (engine `lesson.rs`). */
const SHORT_CODE_LINES = 3;

/**
 * `text` with each fenced code block over SHORT_CODE_LINES lines replaced by
 * `[code omitted: N lines]`, as the engine leaves code out of saved turns
 * (engine `project_stores/guard.rs` omit_long_code). Code found on the web is
 * never the checkout's own, so `lesson_write` would refuse the whole finding
 * for it. Unfenced code is left to the engine's own check; its refusal says why.
 */
export function omitFencedCode(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*(```|~~~)/.exec(lines[i])?.[1];
    if (!fence) {
      out.push(lines[i]);
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !lines[end].trimStart().startsWith(fence)) end++;
    const code = lines.slice(i + 1, end).filter((line) => line.trim());
    const block = lines.slice(i, Math.min(end + 1, lines.length));
    if (code.length > SHORT_CODE_LINES) out.push(`[code omitted: ${code.length} lines]`);
    else out.push(...block);
    i = end;
  }
  return out.join("\n");
}

async function engine(path: string, init?: { json?: unknown; signal?: AbortSignal }): Promise<Response> {
  return fetchEngine(path, {
    signal: init?.signal,
    ...(init?.json === undefined
      ? {}
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(init.json) }),
  });
}

/** What memory already says about the question: short lines, best first. */
export async function recallKnown(question: string, target: ResearchMemory, signal?: AbortSignal): Promise<string[]> {
  const line = (content: string) => {
    const text = content.replace(/\s+/g, " ").trim();
    return text ? `- ${text.slice(0, HIT_CHARS)}` : "";
  };
  if (target.kind === "chat") {
    if (!target.scope) return [];
    return (await recallChatMemory(question, signal, target.scope)).map((hit) => line(hit.content)).filter(Boolean);
  }
  // `folder` scopes the search to the project the folder lies in; the engine
  // reads no `cwd` here (`search_api.rs` `memory_bundle`), and a folder in no
  // project finds nothing rather than every project.
  const response = await engine(ENGINE_API.memory.search, {
    json: { query: question, top_k: RECALL_HITS, folder: target.cwd, include_recent: false },
    signal,
  });
  if (!response.ok) throw new Error(`memory engine answered ${response.status}`);
  return list(record(await response.json()).matches)
    .map((raw) => {
      const hit = record(raw);
      return typeof hit.content === "string" ? line(hit.content) : "";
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

/**
 * A finding's text, as memory keeps it: within the engine's field limit with
 * its header counted (a body cut at the limit alone went over it once the
 * header was added, and the engine refused it), and without pasted code.
 */
export function findingText(finding: Finding, question: string): string {
  const header = `Web research for "${question.trim().slice(0, 300)}" — ${finding.task}\n`;
  return `${header}${omitFencedCode(finding.text.trim())}`.slice(0, SAVED_FINDING_CHARS);
}

/**
 * One finding as a memory item of kind `finding` (its `issue` field) in the
 * project `cwd` belongs to, with the sub-agent that found it.
 */
export function findingLesson(finding: Finding, question: string, cwd: string, author: FindingAuthor, topic?: string | null) {
  return {
    kind: "finding",
    record: { issue: findingText(finding, question) },
    // Filed under the subject the research planner named, else the question: never a guessed topic (`memoryTopic.ts`).
    topic: topicName(topic ?? "") ?? topicName(question) ?? "web research",
    agent_id: author.agentId.slice(0, AUTHOR_CHARS),
    session_id: author.sessionId.slice(0, AUTHOR_CHARS),
    task_id: author.taskId.slice(0, AUTHOR_CHARS),
    cwd,
  };
}

/**
 * Save one finding now; a failed task is not a finding and is never saved.
 * A project's or agent's finding is a memory item of its own, attributed to
 * its research worker. The Chat window's memory is the user's chat, not a
 * project, so there the finding is a turn of its own research conversation.
 */
export async function saveFinding(
  finding: Finding,
  question: string,
  target: ResearchMemory,
  author: FindingAuthor,
  topic?: string | null,
): Promise<void> {
  if (finding.failed || !finding.text.trim()) return;
  if (target.kind === "chat") {
    if (!target.scope) throw new Error("this chat group has no memory of its own yet, so the finding was not saved");
    const text = `${findingText(finding, question)}\n(found by ${author.agentId})`;
    await saveTurns(
      `${RESEARCH_ID_PREFIX}${author.taskId}`,
      [{ id: author.agentId, role: "assistant", text, at: Date.now() }],
      target.scope,
    );
    return;
  }
  const response = await engine(ENGINE_API.memory.lessonWrite, {
    json: findingLesson(finding, question, target.cwd, author, topic),
  });
  if (!response.ok) {
    const said = record(await response.json().catch(() => null)).error;
    throw new Error(typeof said === "string" && said ? said : `memory engine answered ${response.status}`);
  }
}
