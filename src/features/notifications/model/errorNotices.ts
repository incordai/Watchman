// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Errors are said in notification cards, never on the page (the owner's rule,
 * 2026-09-29), and so is every other notice a page has for the owner (2026-10-18:
 * "nothing should be in the chat window"): those are `info` cards. A page
 * reports under a stable key and clears the key when the same thing next
 * succeeds, or when its notice no longer applies, so:
 *
 *   - a read that fails on every poll is ONE card, counting its repeats, not a
 *     stack of copies;
 *   - a card the owner closed stays closed while the failure goes on, and comes
 *     back only if it clears and then fails again;
 *   - a card goes away by itself once the thing it reports works.
 */

export interface ErrorNotice {
  /** Stable per failing thing, e.g. `memory:overview-graph`. */
  key: string;
  /** What could not be done, in a few words: "Couldn't read the memory graph". */
  title: string;
  /** The underlying reason, as the engine or the platform said it. */
  detail: string;
  /** How many times it has failed since it was first reported. */
  count: number;
  /** When it last failed, epoch ms. */
  at: number;
  /** `info` for a notice that is not a failure (a model starting, a step skipped); errors otherwise. */
  tone?: "info";
  /** One thing the owner can do about it from the card, e.g. "Save again". */
  action?: NoticeAction;
}

export interface NoticeAction {
  label: string;
  run: () => void;
}

let notices: readonly ErrorNotice[] = [];
/** What the cards show: newest first, without the dismissed. A stable reference between changes. */
let visible: readonly ErrorNotice[] = [];
const dismissed = new Set<string>();
const listeners = new Set<() => void>();

const emit = () => {
  visible = notices.filter((n) => !dismissed.has(n.key)).reverse();
  for (const listener of listeners) listener();
};

/** Says that something failed. Repeats of the same key update one card. */
export function reportError(key: string, title: string, detail: string, action?: NoticeAction): void {
  report(key, title, detail, undefined, action);
}

/**
 * Says something the owner should know that is not a failure, as a card of
 * its own. The page clears it with `clearError(key)` once it no longer applies.
 */
export function reportInfo(key: string, title: string, detail = "", action?: NoticeAction): void {
  report(key, title, detail, "info", action);
}

function report(key: string, title: string, detail: string, tone: "info" | undefined, action?: NoticeAction): void {
  const at = Date.now();
  const existing = notices.some((n) => n.key === key);
  const fields = { title, detail, at, ...(tone ? { tone } : {}), ...(action ? { action } : {}) };
  // A repeat replaces the card's fields whole, so a tone or action it no longer has goes too.
  notices = existing
    ? notices.map((n) => (n.key === key ? { key, count: n.count + 1, ...fields } : n))
    : [...notices, { key, count: 1, ...fields }];
  emit();
}

/** Says that the thing behind `key` works again: its card goes, and a later failure is new. */
export function clearError(key: string): void {
  const had = notices.some((n) => n.key === key);
  dismissed.delete(key);
  if (!had) return;
  notices = notices.filter((n) => n.key !== key);
  emit();
}

/** The owner closed the card: hidden until the failure clears and happens again. */
export function dismissError(key: string): void {
  dismissed.add(key);
  emit();
}

export const loadErrorNotices = (): readonly ErrorNotice[] => visible;

export function subscribeErrorNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Text for a thrown value, as the engine clients raise them. */
export const reasonText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** For tests only: forget every card and every dismissal. */
export function resetErrorNoticesForTests(): void {
  notices = [];
  dismissed.clear();
  emit();
}
