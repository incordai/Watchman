// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { fetchPaletteSwatches, type PaletteSwatches } from "../model/designPalette";

/**
 * The engine's swatches for an option's `palette` seed (`model/designPalette.ts`), once they are
 * known; null before then, for no seed, or when the engine cannot say (the card then shows what the
 * option listed itself, if anything).
 */
export function usePaletteSwatches(seed: string | undefined): PaletteSwatches | null {
  const [set, setSet] = useState<{ seed: string; swatches: PaletteSwatches | null } | null>(null);
  useEffect(() => {
    if (!seed) return;
    let live = true;
    void fetchPaletteSwatches(seed).then((swatches) => {
      if (live) setSet({ seed, swatches });
    });
    return () => {
      live = false;
    };
  }, [seed]);
  return seed && set?.seed === seed ? set.swatches : null;
}
