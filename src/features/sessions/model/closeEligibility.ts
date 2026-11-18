// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * WHEN THE X IS ASKED ABOUT (`SidebarSessionCard.tsx` useCloseVisible). Whether a
 * chat is cold and saved takes reading the chat and asking the engine, so it
 * is asked at most once per change of the chat (its `key`), only for a card
 * that is drawn, one chat at a time, and never on a timer. The answer waits
 * for the engine; the list never does. A failure or a check that takes too
 * long is "no", so no X, and the next chat's check goes ahead.
 */

/** The longest one check may hold the others up. */
export const ELIGIBILITY_CHECK_TIMEOUT_MS = 60_000;

const known = new Map<string, { key: string; answer: Promise<boolean> }>();
let queue: Promise<unknown> = Promise.resolve();

/** Whether the chat may show its X, remembered until `key` changes. `check` runs after the checks already waiting. */
export function closeEligibility(sessionId: string, key: string, check: () => Promise<boolean>): Promise<boolean> {
  const hit = known.get(sessionId);
  if (hit && hit.key === key) return hit.answer;
  const run = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ELIGIBILITY_CHECK_TIMEOUT_MS);
    });
    try {
      return (await Promise.race([check(), tooLong])) === true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  const answer = queue.then(run);
  queue = answer;
  known.set(sessionId, { key, answer });
  return answer;
}
