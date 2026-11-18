// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";

/**
 * The Claude models Watchman lists before the Claude Code CLI has answered with its own
 * list (`claudeCatalog.ts` refreshClaudeCatalog). Assembled with the other providers' seed
 * lists by `core/seedModels.ts`; the model each session starts on is named in
 * memory-engine.json (`watchman.default_models`), not here.
 */
export const CLAUDE_SEED_MODELS: AgentModel[] = [
  {
    id: "claude:sonnet-5-5",
    harness: "claude",
    name: "Claude Sonnet 5.5",
    nativeId: "claude-sonnet-5-5",
  },
  {
    id: "claude:sonnet-5",
    harness: "claude",
    name: "Claude Sonnet 5",
    nativeId: "claude-sonnet-5",
  },
  {
    id: "claude:opus-5",
    harness: "claude",
    name: "Claude Opus 5",
    nativeId: "claude-opus-5",
  },
  {
    id: "claude:opus-5-5",
    harness: "claude",
    name: "Claude Opus 5.5",
    nativeId: "claude-opus-5-5",
  },
  {
    id: "claude:fable-5",
    harness: "claude",
    name: "Claude Fable 5",
    nativeId: "claude-fable-5",
  },
  {
    id: "claude:opus-4.6",
    harness: "claude",
    name: "Opus 4.6",
    nativeId: "claude-opus-4-6",
  },
  {
    id: "claude:sonnet-4.6",
    harness: "claude",
    name: "Sonnet 4.6",
    nativeId: "claude-sonnet-4-6",
  },
  {
    id: "claude:haiku-5-5",
    harness: "claude",
    name: "Claude Haiku 5.5",
    nativeId: "claude-haiku-5-5",
  },
  {
    id: "claude:haiku-4.5",
    harness: "claude",
    name: "Haiku 4.5",
    nativeId: "claude-haiku-4-5",
  },
  {
    id: "claude:opus-4.5",
    harness: "claude",
    name: "Opus 4.5",
    nativeId: "claude-opus-4-5",
  },
];
