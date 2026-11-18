// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  awaitProxyVerdict,
  raiseCard,
  settleProxyCard,
  watchOwnerConsole,
} from "../../memory/model/proxyReview";
import { fetchPendingCards } from "../../memory/model/ownerConsole";
import { fetchProxyConfig, proxyWatches } from "../../memory/model/proxy";
import { projectName } from "../../../shared/lib/paths";
import type { MergeReview } from "./worktrees";

/*
 * WHO DECIDES A MERGE. The owner's Incord proxy judges it, as it judges an
 * Auto session's permission requests: it knows the project's brief, the
 * owner's standing rules and how the owner decided before. It approves,
 * dismisses with a reason, or escalates to the owner, whose decision card
 * carries the proxy's note. Nothing merges by default: when the engine
 * cannot be reached or declines the card, the owner is asked in the app.
 *
 * The proxy reads only the card, so the card carries the evidence: what the
 * conversations asked for, a dry-run merge, what the branch changes, which of
 * those files other agents are changing now, and the diff.
 */

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The longest card the proxy is given; the diff gets what the rest leaves. */
const DETAIL_LIMIT = 4000;

export type MergeJudgeStatus =
  | { kind: "reviewing" }
  /** The proxy passed it to the owner, with its note. */
  | { kind: "waiting"; note: string };

export type MergeJudgement =
  | { kind: "approved"; by: string }
  | { kind: "declined"; by: string; reason: string }
  /** No proxy answered (engine down, card declined or expired): the owner decides in the app. */
  | { kind: "unavailable"; why: string };

/** The evidence in a sentence or two, for the owner asked in the app. */
export function mergeSummary(review: MergeReview): string {
  const files = review.changed.length === 1 ? "1 file" : `${review.changed.length} files`;
  const parts = [`It changes ${files} and merges cleanly into ${review.target}.`];
  for (const overlap of review.overlaps) {
    parts.push(`${overlap.branch ?? overlap.path} is also changing ${overlap.files.join(", ")}.`);
  }
  return parts.join(" ");
}

export function mergeCardTitle(review: MergeReview, project: string): string {
  return `Merge ${review.branch} into ${review.target} (${projectName(project)})`;
}

/** The card's text: the question, then the evidence, the diff last and cut to fit. */
export function mergeCardDetail(input: {
  review: MergeReview;
  project: string;
  /** What the conversations in the worktree were asked to do. */
  asked: readonly string[];
}): string {
  const { review, project, asked } = input;
  const lines = [
    `Merge the agent branch ${review.branch} into ${review.target} in ${project}, then remove its worktree. The branch and its conversations are kept.`,
    asked.length ? `Asked for:\n${asked.map((a) => `- ${a}`).join("\n")}` : "Asked for: (no conversation found)",
    review.conflicts.length
      ? `Dry-run merge: CONFLICTS in ${review.conflicts.join(", ")}`
      : "Dry-run merge: clean, no conflicts.",
    `Changed files (${review.changed.length}): ${review.changed.join(", ") || "none"}`,
    review.overlaps.length
      ? `Other agents are changing the same files now:\n${review.overlaps
          .map((o) => `- ${o.branch ?? o.path}: ${o.files.join(", ")}`)
          .join("\n")}`
      : "No other worktree is changing these files.",
    "Tests: not run by Watchman.",
    review.stat ? `Diff stat:\n${review.stat}` : "",
  ].filter(Boolean);
  const head = lines.join("\n\n");
  const room = DETAIL_LIMIT - head.length - "\n\nDiff:\n\n… (diff truncated)".length;
  if (room <= 0 || !review.diff) return head.slice(0, DETAIL_LIMIT);
  const cut = review.diffTruncated || review.diff.length > room;
  return `${head}\n\nDiff:\n${review.diff.slice(0, room)}${cut ? "\n… (diff truncated)" : ""}`;
}

export interface MergeJudgeDeps {
  raise?: typeof raiseCard;
  wait?: typeof awaitProxyVerdict;
  settle?: typeof settleProxyCard;
  pending?: typeof fetchPendingCards;
  /** Whether the proxy acts in this project (`proxy.ts` proxyWatches). */
  watches?: (project: string) => Promise<boolean>;
  watch?: () => void;
}

/**
 * Asks the proxy whether to merge, and waits for the answer: the proxy's, or
 * the owner's when it escalates. Aborting withdraws the card.
 */
export async function judgeMerge(
  input: {
    review: MergeReview;
    project: string;
    asked: readonly string[];
    onStatus: (status: MergeJudgeStatus) => void;
    signal?: AbortSignal;
  },
  deps: MergeJudgeDeps = {},
): Promise<MergeJudgement> {
  const raise = deps.raise ?? raiseCard;
  const wait = deps.wait ?? awaitProxyVerdict;
  const settle = deps.settle ?? settleProxyCard;
  const pending = deps.pending ?? fetchPendingCards;
  const watches = deps.watches ?? (async (project: string) => proxyWatches(await fetchProxyConfig(), project));

  // A proxy that is off in this project never reviews the card, and an
  // unreviewed card is not shown to the owner either: ask the owner here
  // instead of waiting forever. Each project has its own mode.
  try {
    if (!(await watches(input.project)))
      return { kind: "unavailable", why: "the proxy is off for this project (Automations › Proxy)" };
  } catch (error) {
    return { kind: "unavailable", why: `the memory engine could not be reached (${errorText(error)})` };
  }
  (deps.watch ?? watchOwnerConsole)();

  let raised: Awaited<ReturnType<typeof raiseCard>>;
  try {
    raised = await raise({
      title: mergeCardTitle(input.review, input.project),
      detail: mergeCardDetail(input),
      project: input.project,
      // An escalated merge is the owner's to answer, in the console's toasts.
      own: false,
    });
  } catch (error) {
    return { kind: "unavailable", why: `the memory engine could not be reached (${errorText(error)})` };
  }
  if ("declined" in raised) return { kind: "unavailable", why: `the memory engine declined the card: ${raised.declined}` };
  const token = raised.token;
  input.onStatus({ kind: "reviewing" });

  const withdraw = () => void settle(token, "deny").catch(() => undefined);
  input.signal?.addEventListener("abort", withdraw, { once: true });
  try {
    let waitingNote: string | null = null;
    for (;;) {
      if (input.signal?.aborted) throw new DOMException("Merge cancelled", "AbortError");
      let verdict;
      try {
        verdict = await wait(token);
      } catch (error) {
        return { kind: "unavailable", why: `waiting for the proxy failed (${errorText(error)})` };
      }
      if (input.signal?.aborted) throw new DOMException("Merge cancelled", "AbortError");
      if (verdict) {
        const by = verdict.by || "proxy";
        if (verdict.verb === "approve") return { kind: "approved", by };
        if (verdict.verb === "dismiss" || verdict.verb === "change")
          return { kind: "declined", by, reason: verdict.reason || verdict.note || "No reason given." };
        // A verdict this does not know how to act on: the owner decides.
        return { kind: "unavailable", why: `the proxy answered "${verdict.verb}", which is not a yes or a no` };
      }
      // Still open: say so once the proxy has passed it to the owner.
      const card = (await pending().catch(() => [])).find((c) => c.token === token);
      if (card?.proxyReviewed && card.proxyNote !== waitingNote) {
        waitingNote = card.proxyNote;
        input.onStatus({ kind: "waiting", note: card.proxyNote });
      }
    }
  } finally {
    input.signal?.removeEventListener("abort", withdraw);
  }
}
