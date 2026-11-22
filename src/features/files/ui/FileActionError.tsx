// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { reportError } from "../../notifications/model/errorNotices";

/**
 * A file link's or tab's action (open in the default app, reveal, copy a path) that did not work. It was a
 * red box of its own, fixed at the window's bottom right; every popup now goes through the one notice stack
 * (`app/shell/NoticeStack.tsx`), with plain words and the reason behind "Show details" (the owner, 2026-11-22).
 * One card for the whole app: a second failure updates it.
 */
export function reportFileActionError(action: string, error: unknown): void {
  const opening = action === "open-default";
  reportError("files:action", opening ? "The file did not open" : "That file action did not work", {
    say: opening
      ? "Watchman could not open the file in its default app. Try opening it from your file manager."
      : "Watchman could not finish that. Try again in a moment.",
    details: error instanceof Error ? error.message : String(error),
  });
}
