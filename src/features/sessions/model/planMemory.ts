// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { omitFencedCode } from "../../chat/model/researchMemory";
import { fetchEngine, record } from "../../memory/model/memoryEngine";
import { replyTopic, topicName } from "../../memory/model/memoryTopic";

/*
 * An implementation plan the user approved (the plan card's Build), kept in
 * the project's memory as a decision, so the next plan, the Orchestrator's
 * planner and every other agent read what was decided. Called by App.tsx's
 * turn when a Build starts; the plan itself is read from memory by
 * `plan.ts` planTurnPrompt (through the engine's planner memory). Siblings
 * that save to memory the same way: `researchMemory.ts` saveFinding, and the
 * engine's own write-back of an orchestration run's approved card.
 */

/** The engine refuses a text field longer than this (engine `project_stores/memory.rs` MAX_TEXT_CHARS). */
const FIELD_CHARS = 4_000;
/** The engine's limit on `agent_id` / `session_id` / `task_id` / `write_key`. */
const ID_CHARS = 128;
const AGENT_ID = "watchman/plan";
const WHY = "The user reviewed this implementation plan in Watchman and approved it to be built.";

/**
 * The topic an approved plan is filed under: the `Topic:` line its reply opens with, else its own first line of
 * prose (a heading's marks taken off), else "plan".
 * Topic: memory topics
 */
export function planTopic(plan: string): string {
  const first = plan
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\s]+/, "").trim())
    .find(Boolean);
  return replyTopic(plan) ?? topicName(first ?? "") ?? "plan";
}

/** The plan as memory keeps it: within the field limit and without pasted code. */
export function planDecisionText(plan: string): string {
  return omitFencedCode(plan.trim()).slice(0, FIELD_CHARS);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The `lesson_write` body for one approved plan. Its write key names the plan
 * block and its text, so building the same plan again answers the item
 * already stored, while an edited plan built later is a decision of its own.
 */
export async function planDecisionLesson(plan: string, cwd: string, sessionId: string, planBlockId: string) {
  const decision = planDecisionText(plan);
  const key = `wplan:${planBlockId}:${(await sha256Hex(decision)).slice(0, 32)}`;
  return {
    kind: "decision",
    record: { decision, why: WHY },
    // Filed under the topic the plan's reply named, else its own first line: never a guessed one (`memoryTopic.ts`).
    topic: planTopic(plan),
    agent_id: AGENT_ID,
    session_id: sessionId.slice(0, ID_CHARS),
    task_id: planBlockId.slice(0, ID_CHARS),
    write_key: key.slice(0, ID_CHARS),
    cwd,
  };
}

/**
 * Save the approved plan under the project `cwd` is in. A folder in no
 * project has no memory to keep it in (its plan turn already said so), so
 * that refusal is not an error; any other refusal is thrown with the
 * engine's reason.
 */
export async function savePlanDecision(plan: string, cwd: string, sessionId: string, planBlockId: string): Promise<void> {
  if (!planDecisionText(plan).trim()) return;
  const response = await fetchEngine(ENGINE_API.memory.lessonWrite, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(await planDecisionLesson(plan, cwd, sessionId, planBlockId)),
  });
  if (response.ok) return;
  const body = record(await response.json().catch(() => null));
  const said = typeof body.error === "string" ? body.error : JSON.stringify(body.detail ?? "");
  if (said.includes("not_in_project")) return;
  throw new Error(said || `memory engine answered ${response.status}`);
}
