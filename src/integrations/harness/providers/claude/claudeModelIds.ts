// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../../src-tauri/memory-engine.json";
import type { ModelIdRules } from "../../core/modelIds";

/**
 * Claude's model id conventions, which the core model catalogue asks through
 * `core/modelIds.ts`:
 *   - the CLI rejects a digit-bearing slug without the `claude-` prefix (`opus-5-5` is invalid;
 *     `claude-opus-5-5` and the alias `opus` both work), though a live `list_models` can still
 *     advertise the short form;
 *   - a picker key can write a dotted version (`opus-4.8`) where the CLI wants hyphens
 *     (`claude-opus-4-8`);
 *   - the family aliases (`watchman.model_aliases.claude` in memory-engine.json: `opus`, `sonnet`,
 *     `haiku`) move to the newest model, so a saved one stays an alias until the CLI lists it;
 *   - a saved concrete version (`claude:opus-5-5`) absent from every list is kept as asked, so a new
 *     session never silently switches model.
 */

/** The id Claude's CLI takes: `claude-` ahead of a digit-bearing slug. Used by `claudeModelIds`. */
function launchNative(native: string): string {
  if (!native || native.startsWith("claude-")) return native;
  return /\d/.test(native) ? `claude-${native}` : native;
}

export const claudeModelIds: ModelIdRules = {
  launchNative,
  comparable: (native) => native.replace(/^claude-/, ""),
  aliasModel: (slug) =>
    watchman.model_aliases.claude.includes(slug)
      ? {
          id: `claude:${slug}`,
          harness: "claude",
          name: `Claude ${slug.charAt(0).toUpperCase()}${slug.slice(1)}`,
          nativeId: slug,
        }
      : null,
  keepsUnknownVersion: (key) => /^claude:[a-z][a-z0-9-]*-\d/.test(key),
  unknownKeyNative: (slug) => launchNative(slug.replace(/\.(?=\d)/g, "-")),
  exactVersions: true,
};
