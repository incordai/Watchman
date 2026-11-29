// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../features/sessions/model/models";
import { claudeModelIds } from "../providers/claude/claudeModelIds";
import { incodeModelIds } from "../providers/incode/incodeModelIds";

/**
 * How a provider writes its model ids, where that is not the plain `<provider>:<native id>` every
 * provider shares: written in the provider's own folder (`providers/<name>/<name>ModelIds.ts`) and
 * gathered here, as `seedModels.ts` gathers the seed lists and `modelNewest.ts` the version orderings,
 * so core `features/sessions/model/models.ts` holds no provider's id conventions. A provider with no
 * rules here uses its native ids as they are.
 */
export type ModelIdRules = {
  /** The id the provider's CLI takes for a native id (adds a prefix the CLI insists on). */
  launchNative(native: string): string;
  /** A native id with and without a provider prefix compared as one (`opus-5-5` and `claude-opus-5-5`). */
  comparable(native: string): string;
  /** A moving family alias (`opus`) as a model of its own, until the CLI lists it; null for any other slug. */
  aliasModel(slug: string): AgentModel | null;
  /** Whether a saved catalogue key names a concrete version the provider's lists may no longer hold, to be kept as asked. */
  keepsUnknownVersion(key: string): boolean;
  /** The native id of a saved key no catalogue knows, from its slug after the provider prefix. */
  unknownKeyNative(slug: string): string;
  /** A versioned id is never resolved to a moving alias or another version by a prefix match. */
  exactVersions: boolean;
};

const RULES: Partial<Record<string, ModelIdRules>> = {
  claude: claudeModelIds,
  incode: incodeModelIds,
};

/** The id `harness`'s CLI takes for `native`; `native` itself for a provider with no rule. Called by `models.ts` `nativeModelId`. */
export function launchNativeId(harness: string, native: string): string {
  return RULES[harness]?.launchNative(native) ?? native;
}

/** `native` as compared across a provider's prefixed and bare forms. Called by `models.ts` `resolveModel`. */
export function comparableNativeId(harness: string, native: string): string {
  return RULES[harness]?.comparable(native) ?? native;
}

/** The moving-alias model `slug` is for `harness`, or null. Called by `models.ts` `resolveModel`. */
export function aliasModelFor(harness: string, slug: string): AgentModel | null {
  return RULES[harness]?.aliasModel(slug) ?? null;
}

/** Whether a saved key is a concrete version of `harness` to keep as asked. Called by `models.ts` `resolveModel`. */
export function keepsUnknownVersion(harness: string, key: string): boolean {
  return RULES[harness]?.keepsUnknownVersion(key) ?? false;
}

/** The native id of a saved key (of provider `harness`) that no catalogue knows. Called by `models.ts` `nativeModelId`. */
export function unknownKeyNativeId(harness: string, slug: string): string {
  return RULES[harness]?.unknownKeyNative(slug) ?? slug;
}

/** Whether `harness` resolves a versioned id by exact match only. Called by `models.ts` `resolveModel`. */
export function hasExactVersions(harness: string): boolean {
  return RULES[harness]?.exactVersions ?? false;
}
