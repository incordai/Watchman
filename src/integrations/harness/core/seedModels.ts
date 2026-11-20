// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../features/sessions/model/models";
import { ANTIGRAVITY_SEED_MODELS } from "../providers/antigravity/antigravitySeed";
import { CLAUDE_SEED_MODELS } from "../providers/claude/claudeSeed";
import { CURSOR_SEED_MODELS } from "../providers/cursor/cursorSeed";
import { FX_SEED_MODELS } from "../providers/fx/fxSeed";
import { GROK_SEED_MODELS } from "../providers/grok/grokSeed";
import { HERMES_SEED_MODELS } from "../providers/hermes/hermesSeed";
import { COPILOT_SEED_MODELS } from "../providers/copilot/copilotSeed";
import { LOCAL_SEED_MODELS } from "../providers/local/localSeed";
import { OMP_SEED_MODELS } from "../providers/omp/ompSeed";
import { PI_SEED_MODELS } from "../providers/pi/piSeed";

/**
 * Every provider's own seed list, in the order the model picker shows the providers:
 * what Watchman lists before a provider's CLI has answered with its live list. The
 * models are written in each provider's own folder (`providers/<name>/<name>Seed.ts`),
 * and this only gathers them, as `register.ts` gathers the adapters; core holds no
 * provider's model ids. Read by `features/sessions/model/models.ts` (`MODELS`).
 *
 * Codex, Incode and OpenCode have no seed list: their models come only from the agent
 * itself (`codexCatalog.ts`, `incodeCatalog.ts`, `opencodeCatalog.ts`), because a list
 * made up in advance put a model on every new session that no install had.
 */
export const SEED_MODELS: AgentModel[] = [
  ...CLAUDE_SEED_MODELS,
  ...COPILOT_SEED_MODELS,
  ...CURSOR_SEED_MODELS,
  ...GROK_SEED_MODELS,
  ...PI_SEED_MODELS,
  ...OMP_SEED_MODELS,
  ...FX_SEED_MODELS,
  ...HERMES_SEED_MODELS,
  ...ANTIGRAVITY_SEED_MODELS,
  ...LOCAL_SEED_MODELS,
];
