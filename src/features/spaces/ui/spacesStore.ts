// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import {
  loadSpaces,
  saveSpaces,
  selectionStoreKey,
  subscribeSpaces,
  type SpaceSelection,
  type SpacesState,
} from "../model/spaces";
import { ensureSelectionIds, withMintedIds } from "../model/spaceRegistry";

/** The agents and companies, kept current across the sidebar, the chat view and Settings. */
export const useSpaces = () => useSyncExternalStore(subscribeSpaces, loadSpaces, loadSpaces);

/** Stores a change to the lists; a refused write is said in an error card. */
export function commitSpaces(change: (state: SpacesState) => SpacesState): void {
  const failure = saveSpaces(change(loadSpaces()));
  if (failure)
    reportError("spaces:save", "Couldn't save your agents and companies", {
      say: "Your agents and companies were not saved. Try again in a moment.",
      details: failure,
    });
  else clearError("spaces:save");
}

/** One registration per selection at a time: a remount asks the one already going. */
const registering = new Map<string, Promise<void>>();

/**
 * Gives what `selection` saves to and reads an engine id, if it has none yet.
 * Until it has, its chats work but aren't saved to memory, and an error card
 * says why.
 */
export function ensureSelectionMemory(selection: SpaceSelection): Promise<void> {
  const key = selectionStoreKey(selection);
  const going = registering.get(key);
  if (going) return going;
  const errorKey = `spaces:memory:${key}`;
  const run = ensureSelectionIds(loadSpaces(), selection)
    .then((minted) => {
      commitSpaces((state) => withMintedIds(state, minted));
      clearError(errorKey);
    })
    .catch((reason: unknown) => {
      reportError(
        errorKey,
        "Memory isn't saving here yet",
        {
          say: "Chats here still work, but they are not being saved to memory yet. Check that Incord is running, then try again.",
          details: `${reasonText(reason)}. Chats here work, but aren't saved to memory until the engine has registered this agent or company.`,
        },
      );
    })
    .finally(() => registering.delete(key));
  registering.set(key, run);
  return run;
}
