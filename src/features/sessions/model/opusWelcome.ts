// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The layout of the welcome scene shown when a model with one is picked. Which model brings
 * it is the provider's to say (`integrations/harness/providers/claude/claudeWelcome.ts`,
 * through `core/registry.ts` `modelWelcomeKind`); nothing here names a model.
 */

const MIN_STAGE_BELOW = 140;
const MAX_STAGE_ABOVE = 240;

/**
 * Pane-relative band for the welcome scene: the free space under a centered
 * composer, or a band just above a docked one that leaves no room below.
 */
export function opusStage(
  paneHeight: number,
  composer?: { top: number; bottom: number },
): { top: number; height: number } {
  if (!composer) {
    const top = Math.round(paneHeight * 0.55);
    return { top, height: paneHeight - top };
  }
  const below = paneHeight - composer.bottom;
  if (below >= MIN_STAGE_BELOW) return { top: composer.bottom, height: below };
  const height = Math.max(0, Math.min(MAX_STAGE_ABOVE, composer.top));
  return { top: composer.top - height, height };
}
