// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { fetchBackgrounds, type PageBackground } from "../model/designBackgrounds";

/**
 * The engine's page backgrounds (`model/designBackgrounds.ts`) for `BackgroundGallery.tsx`: null while they are
 * asked for, then the list (empty when the engine could not say).
 */
export function useDesignBackgrounds(): PageBackground[] | null {
  const [list, setList] = useState<PageBackground[] | null>(null);
  useEffect(() => {
    let live = true;
    void fetchBackgrounds().then((backgrounds) => {
      if (live) setList(backgrounds);
    });
    return () => {
      live = false;
    };
  }, []);
  return list;
}
