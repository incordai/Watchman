/*
 * Errors are said in notification cards, never on the page (the owner's rule,
 * 2026-09-29). A page reports what failed under a stable key and clears the
 * key when the same thing next succeeds, so:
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
export function reportError(key: string, title: string, detail: string): void {
  const at = Date.now();
  const existing = notices.some((n) => n.key === key);
  notices = existing
    ? notices.map((n) => (n.key === key ? { ...n, title, detail, count: n.count + 1, at } : n))
    : [...notices, { key, title, detail, count: 1, at }];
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
