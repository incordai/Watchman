import { useSyncExternalStore } from "react";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { loadSpaces, saveSpaces, subscribeSpaces, type SpacesState } from "../model/spaces";

/** The agents and companies, kept current across the sidebar, the chat view and Settings. */
export const useSpaces = () => useSyncExternalStore(subscribeSpaces, loadSpaces, loadSpaces);

/** Stores a change to the lists; a refused write is said in an error card. */
export function commitSpaces(change: (state: SpacesState) => SpacesState): void {
  const failure = saveSpaces(change(loadSpaces()));
  if (failure) reportError("spaces:save", "Couldn't save your agents and companies", failure);
  else clearError("spaces:save");
}
