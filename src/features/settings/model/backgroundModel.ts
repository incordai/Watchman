import { HARNESSES, type HarnessId } from "../../sessions/model/session";

/**
 * The one model Watchman's background jobs run on: session titles, worktree
 * branch names, commit messages and pull request text. `model` is a catalog
 * id (`sessions/model/models.ts` modelsFor), turned into the provider's own id
 * when a job runs (`integrations/harness/core/textHarness.ts`
 * pickBackgroundText). None chosen (`null`) keeps Watchman's automatic pick:
 * the session's agent, or the first installed one, on its own quick model.
 */
export type BackgroundModel = { harness: HarnessId; model: string };

const BACKGROUND_MODEL_KEY = "watchman.backgroundModel";

/** Fired on `window` when the background model is chosen or cleared. */
export const BACKGROUND_MODEL_CHANGE_EVENT = "watchman:background-model-change";

/**
 * The saved choice, or `null` for automatic. Called by `pickBackgroundText`
 * (textHarness.ts) for each job and by `BackgroundModelSetting.tsx`; reads
 * `localStorage` only. A stored value that is not a known agent and a model
 * reads as automatic.
 */
export function loadBackgroundModel(): BackgroundModel | null {
  try {
    const raw = localStorage.getItem(BACKGROUND_MODEL_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const { harness, model } = value as Record<string, unknown>;
    if (typeof model !== "string" || !model.trim()) return null;
    const known = HARNESSES.find((id) => id === harness);
    return known ? { harness: known, model } : null;
  } catch {
    return null;
  }
}

/**
 * Save the choice (`null` goes back to automatic) and tell subscribers.
 * Called by `BackgroundModelSetting.tsx`; writes `localStorage` and fires
 * `BACKGROUND_MODEL_CHANGE_EVENT`.
 */
export function saveBackgroundModel(value: BackgroundModel | null) {
  try {
    if (value) localStorage.setItem(BACKGROUND_MODEL_KEY, JSON.stringify(value));
    else localStorage.removeItem(BACKGROUND_MODEL_KEY);
  } catch {
    // private mode / quota: the choice lasts until the window closes
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(BACKGROUND_MODEL_CHANGE_EVENT));
}

/** For `useSyncExternalStore` in `BackgroundModelSetting.tsx`; listens for `BACKGROUND_MODEL_CHANGE_EVENT`. */
export function subscribeBackgroundModel(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(BACKGROUND_MODEL_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(BACKGROUND_MODEL_CHANGE_EVENT, onStoreChange);
}

/** The saved choice as one string, so `useSyncExternalStore` sees a stable snapshot. */
export function backgroundModelSnapshot(): string {
  const value = loadBackgroundModel();
  return value ? `${value.harness}\n${value.model}` : "";
}
