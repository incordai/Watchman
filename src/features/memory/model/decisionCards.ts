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
};

/** The card's kind; a continuation carrying options is the agent's question. */
export function cardKind(card: Pick<OwnerCard, "source" | "questions">): string {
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
export function cardMove(card: MoveFields, proxyWatching: boolean): CardMove {
  if (!card.proxyReviewed && card.source !== "proxy" && proxyWatching) return "proxy";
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

/** How long until the engine stops taking an answer, or null when it did not say. */
export function expiresIn(card: Pick<OwnerCard, "expiresAt">, nowSecs: number): string | null {
  if (!card.expiresAt) return null;
  const left = card.expiresAt - nowSecs;
  if (left <= 0) return "expired";
  if (left < 3600) return `expires in ${Math.max(1, Math.round(left / 60))} min`;
  return `expires in ${Math.round(left / 3600)} h`;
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

/** Toggle `label` in one question's picks: a choose-one question holds at most one. */
export function togglePick(current: readonly string[], label: string, multi: boolean): string[] {
  if (current.includes(label)) return current.filter((l) => l !== label);
  return multi ? [...current, label] : [label];
}

/** One click answers a card that asks one choose-one question. */
export const answersOnOneClick = (questions: readonly CardQuestion[]) =>
  questions.length === 1 && !questions[0]!.multiSelect;
