// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";
import { ROADMAP_CONTINUATION_DEFAULT, saveRoadmapContinuation } from "./agentSettings";

/*
 * THE ROADMAP'S CONTINUATION (Settings › Agents; the owner, 2026-11-15): whether an agent in a project
 * with a roadmap is sent on to the next milestone. The engine keeps the switch (engine `cli/roadmap.rs`
 * `Continuation`) and obeys it at every end of a turn, for the Stop hook of an agent's own CLI and for
 * Watchman's automated prompt alike, so it is the source of truth: the page reads it from the engine and
 * saves it there. The desktop's own flag (`agentSettings.ts`) follows what the engine holds, for the
 * readers that ask it at once (`projects/model/roadmapFlow.ts`, `app/hooks/useHeartbeat.ts`). This page
 * switches it for every project; the engine also keeps one per project (`POST {on, cwd}`).
 */

/** The global switch in the engine's answer; on when it does not say. */
export function parseRoadmapContinuation(body: unknown): boolean {
  const on = record(body).on;
  return typeof on === "boolean" ? on : ROADMAP_CONTINUATION_DEFAULT;
}

/** The engine's switch for every project; the desktop's flag follows it. */
export async function fetchRoadmapContinuation(): Promise<boolean> {
  const on = parseRoadmapContinuation(await engineJson(ENGINE_API.settings.roadmap));
  saveRoadmapContinuation(on);
  return on;
}

/** Switches it on the engine for every project; what the engine holds afterwards. A refusal leaves the desktop's flag as it was. */
export async function saveRoadmapContinuationOnEngine(on: boolean): Promise<boolean> {
  const held = parseRoadmapContinuation(await engineJson(ENGINE_API.settings.roadmap, { json: { on } }));
  saveRoadmapContinuation(held);
  return held;
}
