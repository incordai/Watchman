// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";
import { compareVersions } from "../../core/versionOrder";

/*
 * COPILOT'S OWN NAMED MODELS FIRST, ITS AUTO ONLY WHEN THE ACCOUNT LISTS NONE (the owner, 2026-11-23): a paid Copilot account
 * lists Copilot's own models by name, a stronger one and a lighter one, each a family of several words (`a-code-2` and
 * `a-code-2-flash`); the settings file writes them `newest:<family>` (`memory-engine.json` `orchestrator_roles.copilot`,
 * `agent_fallback.models.copilot`), resolved here against the account's live list (`copilot_models.rs`). No model is named
 * in this file. Its sibling in the engine is `providers/copilot/models.rs` `resolve_model`.
 */

/** The words of a model id (after any `<agent>:` prefix), its version numbers left out: `a-code-2-flash` → a, code, flash. */
function words(id: string): string[] {
  const bare = id.split(":").pop() ?? id;
  return bare
    .toLowerCase()
    .split("-")
    .filter((part) => part !== "" && !/^[\d.]+$/.test(part));
}

/**
 * Whether `id` is of the family of several words `family`: its words exactly, once the version is left out, so the lighter
 * `a-code-2-flash` is never read as of `a-code`. Read by `newestCopilotModel` and `cliFallback.ts` `tierOf`.
 */
export function sameWords(id: string, family: string): boolean {
  const want = words(family);
  const have = words(id);
  return want.length > 0 && have.length === want.length && have.every((word, i) => word === want[i]);
}

/** The version in a model id: its first part that is dotted digits (`a-code-2.1-flash` is 2.1); empty when none. */
function versionOf(id: string): number[] {
  const part = (id.split(":").pop() ?? id).split("-").find((p) => /^\d+(?:\.\d+)*$/.test(p));
  return part ? part.split(".").map(Number) : [];
}

/**
 * The newest model of `family` in Copilot's `models`: of those whose words are the family's, the highest version. Null when
 * the account lists none (a free account: then Copilot runs its own Auto). Called through `core/modelNewest.ts`
 * `newestModelOf`.
 */
export function newestCopilotModel(family: string, models: readonly AgentModel[]): AgentModel | null {
  let best: { model: AgentModel; version: number[] } | null = null;
  for (const model of models) {
    const id = model.nativeId ?? model.id;
    if (!sameWords(id, family)) continue;
    const version = versionOf(id);
    if (!best || compareVersions(version, best.version) > 0) best = { model, version };
  }
  return best?.model ?? null;
}
