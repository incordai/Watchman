import type { HarnessId } from "../../../features/sessions/model/session";
import { nativeModelId } from "../../../features/sessions/model/models";
import { loadBackgroundModel } from "../../../features/settings/model/backgroundModel";
import { isHarnessAvailable } from "./availability";
import type { PrContent } from "../../../features/source-control/model/gitText";
import {
  generateHarnessCommitMessage,
  generateHarnessPrContent,
  warmupHarnessText,
} from "./registry";

/** The agents that can write Watchman's background text (titles, branch names, commit and PR text). */
export const TEXT_HARNESSES: HarnessId[] = [
  "claude",
  "cursor",
  "codex",
  "grok",
  "opencode",
];

/** Pick the harness used for titles, commit messages, and PR text. */
export function pickTextHarness(preferred?: HarnessId): HarnessId {
  const ordered =
    preferred && TEXT_HARNESSES.includes(preferred)
      ? [preferred, ...TEXT_HARNESSES.filter((id) => id !== preferred)]
      : TEXT_HARNESSES;
  for (const id of ordered) {
    if (isHarnessAvailable(id)) return id;
  }
  return preferred && TEXT_HARNESSES.includes(preferred) ? preferred : "cursor";
}

/** Where a background job runs: an agent, and the provider's own model id (absent: that agent's quick model). */
export type BackgroundText = { harness: HarnessId; model?: string };

/**
 * The agent and model a background job runs on. The model chosen in
 * Settings › Providers › Background model (`backgroundModel.ts`) wins while
 * its agent is installed and can write text; otherwise Watchman's automatic
 * pick, `pickTextHarness(preferred)` on that agent's quick model. Called by
 * `warmupText`, `generateCommitMessage`, `generatePrContent` and
 * `backgroundTitleTarget` below, and by `useSubmitSession` for a new
 * worktree's branch name; calls `loadBackgroundModel`, `isHarnessAvailable`
 * and `nativeModelId`.
 */
export function pickBackgroundText(preferred?: HarnessId): BackgroundText {
  const chosen = loadBackgroundModel();
  if (
    chosen &&
    TEXT_HARNESSES.includes(chosen.harness) &&
    isHarnessAvailable(chosen.harness)
  ) {
    return {
      harness: chosen.harness,
      model: nativeModelId(chosen.model) || undefined,
    };
  }
  return { harness: pickTextHarness(preferred) };
}

/** Starts the background model's agent ahead of a job; calls `warmupHarnessText`. */
export function warmupText(cwd: string, preferred?: HarnessId): Promise<void> {
  return warmupHarnessText(pickBackgroundText(preferred).harness, cwd);
}

/**
 * A commit message for the staged changes at `cwd`. Called by
 * `GitChangesPanel.tsx` and `SwitchBranchDialog.tsx`; runs
 * `generateHarnessCommitMessage` on `pickBackgroundText(preferred)`.
 */
export function generateCommitMessage(
  cwd: string,
  preferred?: HarnessId,
  signal?: AbortSignal,
): Promise<string> {
  const text = pickBackgroundText(preferred);
  return generateHarnessCommitMessage(text.harness, cwd, signal, text.model);
}

/**
 * A pull request's title and body for the branch at `cwd`. Called by
 * `GitChangesPanel.tsx`; runs `generateHarnessPrContent` on
 * `pickBackgroundText(preferred)`.
 */
export function generatePrContent(
  cwd: string,
  preferred?: HarnessId,
): Promise<(PrContent & { base: string; head: string }) | null> {
  const text = pickBackgroundText(preferred);
  return generateHarnessPrContent(text.harness, cwd, text.model);
}

/** Where a session's title is written: the agent, its model, and the provider account to use. */
export type TitleTarget = BackgroundText & { providerAccountId?: string };

/**
 * Where a session's title is written. With no background model chosen (or
 * its agent not installed) that is the session's own agent (`harness`) on its
 * provider account, as before; with one chosen, that model, keeping the
 * account only when it is the same agent. Called by `useSubmitSession`, which
 * hands the result to `generateHarnessTitle` (registry.ts); calls
 * `pickBackgroundText`.
 */
export function backgroundTitleTarget(
  harness: HarnessId,
  providerAccountId?: string,
): TitleTarget {
  const chosen = pickBackgroundText(harness);
  if (!chosen.model) return { harness, providerAccountId };
  return {
    ...chosen,
    providerAccountId: chosen.harness === harness ? providerAccountId : undefined,
  };
}
