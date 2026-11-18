// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";

/*
 * THE SUB-AGENT LIMIT (Settings › Agents): how many sub-agents one task may run at once. The engine
 * keeps it (`subagents.max_running`, engine `agents/subagent_limit.rs`) and enforces it on every
 * spawn, so it stays the source of truth: the page reads it from the engine and saves it there.
 */

/** The owner's reason for the limit (2026-11-15), shown beside it. */
export const SUBAGENT_LIMIT_WHY =
  "Each agent builds the same code in its own worktree, so more only makes everything slower.";

export type SubagentLimit = { value: number; min: number; max: number; fallback: number };

/** What the engine answers when it says nothing else: 2, from 1 to 3. */
export const SUBAGENT_LIMIT_DEFAULT: SubagentLimit = { value: 2, min: 1, max: 3, fallback: 2 };

const whole = (value: unknown, otherwise: number): number =>
  typeof value === "number" && Number.isInteger(value) ? value : otherwise;

export function parseSubagentLimit(body: unknown): SubagentLimit {
  const view = record(body);
  const min = whole(view.min, SUBAGENT_LIMIT_DEFAULT.min);
  const max = Math.max(min, whole(view.max, SUBAGENT_LIMIT_DEFAULT.max));
  const fallback = whole(view.default, SUBAGENT_LIMIT_DEFAULT.fallback);
  const value = whole(record(view.settings).max_running, fallback);
  return { value: Math.min(max, Math.max(min, value)), min, max, fallback };
}

export async function fetchSubagentLimit(): Promise<SubagentLimit> {
  return parseSubagentLimit(await engineJson(ENGINE_API.settings.subagents));
}

/** Saves the limit on the engine; what it holds afterwards. The engine refuses a value outside its range. */
export async function saveSubagentLimit(maxRunning: number): Promise<SubagentLimit> {
  return parseSubagentLimit(await engineJson(ENGINE_API.settings.subagents, { json: { max_running: maxRunning } }));
}
