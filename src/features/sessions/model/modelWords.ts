// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";

/*
 * Kept apart from `models.ts` so a page that only wants these words does not pull in the
 * model catalogue.
 */

/**
 * A pattern matching a model by one of the words memory-engine.json lists under
 * `watchman.<key>`: the words the providers put in the names of their small, fast
 * models. Case-insensitive; matches nothing where the file lists none. Called by
 * `chat/model/research.ts` (`research_small_model_words`) and
 * `settings/ui/BackgroundModelSetting.tsx` (`background_quick_model_words`).
 */
export function settingsModelPattern(key: "research_small_model_words" | "background_quick_model_words"): RegExp {
  const words = watchman[key].filter((word) => word.trim() !== "");
  const escaped = words.map((word) => word.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(escaped.length > 0 ? `(${escaped.join("|")})` : "(?!)", "i");
}
