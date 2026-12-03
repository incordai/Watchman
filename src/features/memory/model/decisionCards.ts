// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { CardQuestion, OwnerCard } from "./ownerConsole";

/*
 * How a decision card reads: what kind it is, whose move it is, the command it
 * asks about, when it expires, and what a click on the agent's options sends.
 * Ported from the Incord desktop's `DecisionCard.tsx` and `cardAnswer.ts`, and
 * from the engine's `cmdfmt.rs` (the command field) and `proxy.rs` is_actionable
 * (which cards the proxy reviews first). Shown by `notifications/ui/DecisionCard.tsx`.
 */

/** What each card source is, in the owner's words (`escalate.rs`, `stop_channel.rs`, …). */
const KINDS: Record<string, string> = {
  guard: "Guard blocked",
  standing: "Allow-always",
  "guard-advice": "Hard block",
  forward: "Tool call",
  continuation: "Agent stopped",
  "ship-gate": "Untested ship",
  audit: "Auditor",
  agent: "Agent asks you",
  handoff: "Handoff",
  "proxy-ask": "Proxy asks you",
  "commit-integration": "Commits to review",
  "commit-adopt": "Files to adopt",
  "commit-hooks": "Commit hooks",
  privacy_vault: "Vault unlock",
  crypto_payment: "Crypto payment",
};

/**
 * Sources the engine's proxy (`guard/proxy.rs` `is_own`) intentionally NEVER reviews
 * because only the owner may decide them. Showing "Proxy is on it" on these cards made
 * them look stuck waiting on the proxy forever.
 */
export const OWNER_ONLY_SOURCES: ReadonlySet<string> = new Set([
  "proxy",
  "proxy-ask",
  "commit-adopt",
  "commit-integration",
  "commit-hooks",
  "privacy_vault",
  "crypto_payment",
]);

/** Sources that Proxy handles autonomously when its project authority is Level 3. */
export const LEVEL3_PROXY_SOURCES: ReadonlySet<string> = new Set([
  "commit-integration",
]);

/**
 * The proxy's question to the owner (`guard/proxy_question.rs`, source `proxy-ask`): raised by the proxy itself, so it
 * never reviews it, and answered with one of its choices or in the owner's own words, the answer going back to the
 * proxy chat.
 */
export const PROXY_ASK = "proxy-ask";

/** The card's kind; a continuation carrying options is the agent's question. */
export function cardKind(card: Pick<OwnerCard, "source" | "questions">): string {
  if (card.source === PROXY_ASK) return KINDS[PROXY_ASK];
  if (card.questions.length > 0) return "Agent asks";
  return KINDS[card.source] ?? (card.source ? card.source.replace(/[-_]/g, " ") : "Decision");
}

/** The proxy and the agent may go back and forth this many times (`proxy.rs` MAX_REVISE_ROUNDS). */
export const MAX_ROUNDS = 4;

export type CardMove = "proxy" | "exchange" | "owner";

type MoveFields = Pick<OwnerCard, "source" | "proxyReviewed" | "round">;

/**
 * Whose move it is. The proxy reviews every card of a project it watches
 * (`proxy.ts` proxyWatches, the engine's `is_actionable`), of any kind but its
 * own posts, so a card there it has not reviewed is still the proxy's; after
 * review, a revision exchange with the agent is theirs; otherwise it is the
 * owner's call. A project the proxy does not watch is the owner's at once.
 * Callers: `notifications/ui/DecisionCard.tsx`, `IncordCardToasts.tsx` and the
 * proxy chat (`automations/ui/builtin/ConsoleChat.tsx`).
 */
export function cardMove(card: MoveFields, proxyWatching: boolean, proxyLevel = 0): CardMove {
  const ownerOnly =
    OWNER_ONLY_SOURCES.has(card.source) &&
    !(proxyLevel >= 3 && LEVEL3_PROXY_SOURCES.has(card.source));
  if (!card.proxyReviewed && !ownerOnly && proxyWatching) return "proxy";
  if (card.proxyReviewed && card.round > 0) return "exchange";
  return "owner";
}

export const moveLabel = (card: MoveFields, proxyWatching: boolean): string => {
  const move = cardMove(card, proxyWatching);
  if (move === "proxy") return "Proxy is on it";
  if (move === "exchange") return `Proxy ↔ agent · ${card.round}/${MAX_ROUNDS}`;
  return "Your call";
};

/**
 * The command a card asks about, and the rest of its text. The engine writes it
 * as `command: <cmd>` on one line, or fenced as `command: <<<TERM` … `TERM`
 * when it spans lines (`cmdfmt.rs` encode_command_field). An unclosed fence is
 * no command at all, as the engine reads it.
 */
export function splitCommand(detail: string): { command: string | null; rest: string } {
  const lines = detail.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => line.trimStart().startsWith("command:"));
  if (start < 0) return { command: null, rest: detail.trim() };
  const head = lines[start]!.trimStart().slice("command:".length).trim();
  if (!head.startsWith("<<<")) {
    const rest = [...lines.slice(0, start), ...lines.slice(start + 1)].join("\n").trim();
    return { command: head || null, rest };
  }
  const term = head.slice(3).trim();
  const end = term ? lines.findIndex((line, i) => i > start && line.trim() === term) : -1;
  if (end < 0) return { command: null, rest: detail.trim() };
  const command = lines.slice(start + 1, end).join("\n").trim();
  const rest = [...lines.slice(0, start), ...lines.slice(end + 1)].join("\n").trim();
  return { command: command || null, rest };
}

type DeadlineFields = Pick<OwnerCard, "createdAt" | "expiresAt" | "waitUntil">;

/**
 * When the card's time is up, both from the engine. While an agent waits on it
 * (`wait_until`: the guard's or stop hook's wait), that wait: once it ends the
 * agent asks in its own terminal instead. A card nobody waits on (an audit
 * finding, or an engine that does not report waits) runs to `expires_at`, the
 * owner's reply timeout, after which the engine takes no answer.
 */
export function deadline(card: DeadlineFields): { at: number; agentWaits: boolean } | null {
  if (card.waitUntil !== null && card.waitUntil > 0) return { at: card.waitUntil, agentWaits: true };
  return card.expiresAt > 0 ? { at: card.expiresAt, agentWaits: false } : null;
}

/** The time left on the card's deadline, to the second in its last hour; null when the engine gave none. */
export function expiresIn(card: DeadlineFields, nowSecs: number): string | null {
  const due = deadline(card);
  if (!due) return null;
  const left = due.at - nowSecs;
  if (left <= 0) return due.agentWaits ? "agent stopped waiting" : "expired";
  const clock =
    left < 3600
      ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`
      : `${Math.floor(left / 3600)} h ${Math.floor((left % 3600) / 60)} min`;
  return due.agentWaits ? `agent waits ${clock}` : `${clock} left`;
}

/** Whether the card's deadline has passed: it leaves the on-screen pile. */
export function pastDeadline(card: DeadlineFields, nowSecs: number): boolean {
  const due = deadline(card);
  return due !== null && due.at <= nowSecs;
}

/** Whether the engine no longer takes an answer to this card at all (`expires_at`). */
export const isExpired = (card: Pick<OwnerCard, "expiresAt">, nowSecs: number) =>
  card.expiresAt > 0 && card.expiresAt <= nowSecs;

/** The share of the card's time still left, 1 when raised and 0 at its deadline; null when unknown. */
export function timeLeftShare(card: DeadlineFields, nowSecs: number): number | null {
  const due = deadline(card);
  if (!due || !card.createdAt || due.at <= card.createdAt) return null;
  return Math.min(1, Math.max(0, (due.at - nowSecs) / (due.at - card.createdAt)));
}

/** Whether every question has at least one pick, so the answer is complete. */
export function answerComplete(questions: readonly CardQuestion[], picks: readonly string[][]): boolean {
  return questions.length > 0 && questions.every((_, i) => (picks[i] ?? []).length > 0);
}

/**
 * What a choice SENDS: the `change` verb's note, which reaches the agent as
 * "The owner answered your question: <note>". The chosen labels verbatim, and
 * with several questions, which question each pick answers.
 */
export function answerNote(questions: readonly CardQuestion[], picks: readonly string[][]): string {
  if (questions.length === 1) return (picks[0] ?? []).join(", ");
  return questions
    .map((q, i) => `${q.header.trim() || q.question.trim() || `Q${i + 1}`}: ${(picks[i] ?? []).join(", ")}`)
    .join("; ");
}

/**
 * Each question's picks with its own typed answer, the card's last option
 * (`DecisionCard.tsx` "Something else"): added to a choose-any question's
 * picks, in place of a choose-one question's. Blank words change nothing.
 */
export function withOwnAnswers(
  questions: readonly CardQuestion[],
  picks: readonly string[][],
  own: readonly (string | undefined)[],
): string[][] {
  return questions.map((q, i) => {
    const chosen = picks[i] ?? [];
    const words = own[i]?.trim();
    if (!words) return [...chosen];
    return q.multiSelect ? [...chosen, words] : [words];
  });
}

/** Toggle `label` in one question's picks: a choose-one question holds at most one. */
export function togglePick(current: readonly string[], label: string, multi: boolean): string[] {
  if (current.includes(label)) return current.filter((l) => l !== label);
  return multi ? [...current, label] : [label];
}

/** One click answers a card that asks one choose-one question. */
export const answersOnOneClick = (questions: readonly CardQuestion[]) =>
  questions.length === 1 && !questions[0]!.multiSelect;
