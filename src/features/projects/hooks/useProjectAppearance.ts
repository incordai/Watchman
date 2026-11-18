// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { subscribeProjectPathsChanged } from "../model/recents";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLogos,
  loadTabGroupMascots,
  TAB_GROUP_LOGOS_CHANGED,
} from "../../workspace/model/tabGroups";

/** How each project looks, as its project settings set it: logo, mascot and colour. */
export type ProjectAppearance = {
  logos: Record<string, string>;
  mascots: Record<string, string>;
  colors: Record<string, number>;
  customColors: Record<string, string>;
};

function load(): ProjectAppearance {
  return {
    logos: loadTabGroupLogos(),
    mascots: loadTabGroupMascots(),
    colors: loadTabGroupColors(),
    customColors: loadTabGroupCustomColors(),
  };
}

/*
 * ONE READ FOR EVERY CARD. The session list draws a card per conversation and the
 * worktree tab a card per working copy, each with its project's icon; they share
 * this one snapshot, read again only when project settings change (a logo, or a
 * mascot or colour through `notifyProjectPathsChanged`), never once per card.
 */
let snapshot: ProjectAppearance | null = null;
const listeners = new Set<() => void>();
let detach: (() => void) | null = null;

function reload() {
  snapshot = load();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!detach && typeof window !== "undefined") {
    window.addEventListener(TAB_GROUP_LOGOS_CHANGED, reload);
    const off = subscribeProjectPathsChanged(reload);
    detach = () => {
      window.removeEventListener(TAB_GROUP_LOGOS_CHANGED, reload);
      off();
    };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && detach) {
      detach();
      detach = null;
      // Read afresh when the next card mounts: settings may change meanwhile.
      snapshot = null;
    }
  };
}

function current(): ProjectAppearance {
  snapshot ??= load();
  return snapshot;
}

export function useProjectAppearance(): ProjectAppearance {
  return useSyncExternalStore(subscribe, current, current);
}
