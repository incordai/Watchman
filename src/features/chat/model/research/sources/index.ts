// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { EngineResearch } from "../agentResearch";
import { SOURCE_IDS, type SourceAdapter, type SourceId } from "../types";
import { engineAdapter } from "./engine";

/*
 * The adapters pipeline.ts runs, one per source (types.ts `SourceAdapter`). Every source is read by the memory
 * engine (engine.ts, `POST /v1/memory/research`); this is the only place that lists them.
 */
export function defaultAdapters(engine?: EngineResearch): Record<SourceId, SourceAdapter> {
  return Object.fromEntries(SOURCE_IDS.map((id) => [id, engineAdapter(id, engine)])) as Record<SourceId, SourceAdapter>;
}
