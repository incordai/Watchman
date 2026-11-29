// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ModelIdRules } from "../../core/modelIds";

/**
 * Incode's model id conventions (`incode:<route>::<model>`):
 *   - every `<route>::<model>` entry names a concrete routed model and must never collapse to
 *     another entry by prefix matching (`anthropic::claude-opus-5-5` vs `anthropic`);
 *   - before Incode's live ACP catalog finishes loading on startup, a saved `incode:<route>::<model>`
 *     key stays as asked rather than falling back to the first CLI model in the list.
 */
export const incodeModelIds: ModelIdRules = {
  launchNative: (native) => native,
  comparable: (native) => native,
  aliasModel: () => null,
  keepsUnknownVersion: (key) => /^incode:[^:\s]+::\S/.test(key),
  unknownKeyNative: (slug) => slug,
  exactVersions: true,
};
