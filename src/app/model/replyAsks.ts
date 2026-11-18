// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../config/engineApi";
import { engineJson } from "../../features/memory/model/memoryEngine";
import type { OwnerCard } from "../../features/memory/model/ownerConsole";
import type { Session } from "../../features/sessions/model/session";
import { pendingReplyQuestion, type ReplyQuestion } from "../../features/sessions/model/replyQuestion";
import { decidedMark, type PromptMark } from "../../features/sessions/model/promptOrigin";

/*
 * A question an agent ends its reply with, asked as a decision card (the
 * owner, 2026-10-22: "every ask should be like the proxy's popups, yes/no or
 * options, which the proxy can answer, and if not I can from the phone").
 *
 * When a turn ends with a question (`replyQuestion.ts`), the desktop raises a
 * card with its options (source "continuation", the agents' own question
 * cards' source, so the proxy reviews it first: `proxy.rs`), which pops up on
 * the desktop and the phone when the proxy leaves it to the owner. The answer
 * (`change:<choice>`) goes back to the agent as its next message, once its turn
 * is over, tagged with the card so it is never sent twice.
 *
 * The engine hands the end of a turn to the front end (`stop_channel.rs`), and
 * claims a delivery only for approved guard cards (`owner.rs`
 * post_owner_delivered), so Watchman is this card's only deliverer. Wired in
 * `App.tsx` beside the late approvals (`lateApprovals.ts`), its sibling.
 */

export const REPLY_ASK_SOURCE = "continuation";

/** The enqueue body for `ask`, raised from `session`'s reply `blockId`. */
export function replyAskCard(session: Session, ask: ReplyQuestion, blockId: string) {
  return {
    title: ask.question.slice(0, 200),
    detail: [
      `project: ${session.cwd}`,
      `The agent ended its reply with this question. Your answer goes back to it as its next message.`,
    ].join("\n"),
    severity: 3,
    source: REPLY_ASK_SOURCE,
    project: session.cwd,
    cwd: session.cwd,
    session_id: session.providerSessionId ?? "",
    dedup_key: `reply-ask:${session.id}:${blockId}`,
    questions: [
      {
        question: ask.question,
        options: ask.choices.map((label) => ({
          label,
          description: label === ask.suggested ? "What the agent said it would do with no answer" : "",
        })),
      },
    ],
  };
}

/** The message that hands the answer to the agent, or null when the card holds none. */
export function replyAskAnswer(card: Pick<OwnerCard, "verb" | "decidedBy">): string | null {
  if (!card.verb.startsWith("change:")) return null;
  const answer = card.verb.slice("change:".length).trim();
  if (!answer) return null;
  const who = card.decidedBy === "proxy" ? "Your proxy" : "The owner";
  return `${who} answered your question: ${answer}\nContinue with that answer; do not ask it again.`;
}

/** The option chosen, as `replyAskAnswer` states it. */
export function replyAskChoice(card: Pick<OwnerCard, "verb">): string | undefined {
  if (!card.verb.startsWith("change:")) return undefined;
  return card.verb.slice("change:".length).trim() || undefined;
}

export const replyAskRequestId = (token: string) => `reply-ask:${token}`;

/** Raises the card on the engine; its token, or null when the engine declined it. */
export async function raiseReplyAsk(body: ReturnType<typeof replyAskCard>): Promise<string | null> {
  const answer = (await engineJson(ENGINE_API.owner.enqueue, { json: body })) as { ok?: boolean; token?: unknown };
  return answer?.ok === true && typeof answer.token === "string" ? answer.token : null;
}

export interface ReplyAskDeps {
  raise: (body: ReturnType<typeof replyAskCard>) => Promise<string | null>;
  fetchDecided: () => Promise<OwnerCard[]>;
  sessions: () => readonly Session[];
  /** `mark` says who gave the answer, for the session event log. */
  submit: (id: string, prompt: string, requestId: string, mark: PromptMark) => boolean | Promise<boolean>;
  /** One line in watchman.log per card raised or declined. */
  log?: (event: string, detail: string) => void;
  /**
   * Whether agent questions become popup cards (Settings › Agents); left out, they do. A question
   * found while it is off stays in its chat and raises no card, even once it is turned back on.
   */
  popups?: () => boolean;
}

/**
 * One pass: raise a card for each session whose finished turn ends with a
 * question not yet raised, and hand each answered card's choice to its agent.
 * Cards are remembered by token for the life of the window.
 */
export function createReplyAsks(deps: ReplyAskDeps) {
  const raised = new Set<string>(); // `${sessionId}:${blockId}`
  const cards = new Map<string, { sessionId: string; blockId: string }>();
  const delivered = new Set<string>();
  let running = false;
  // The first pass only notes the questions already standing: a window that
  // opens on old sessions must not pop a card for each one.
  let seeded = false;

  return async function pass(): Promise<void> {
    if (running) return;
    running = true;
    try {
      for (const session of deps.sessions()) {
        const ask = pendingReplyQuestion(session);
        const last = session.blocks[session.blocks.length - 1];
        // An orchestrated worker answers to its lead, not to the owner; a question asked with the
        // tool already has its card (`ApprovalToasts.tsx`).
        if (!ask || !last || session.inboxAsk || session.orchestrationLeadId || session.pendingQuestion) continue;
        const key = `${session.id}:${last.id}`;
        if (raised.has(key)) continue;
        raised.add(key);
        if (!seeded || deps.popups?.() === false) continue;
        const token = await deps.raise(replyAskCard(session, ask, last.id)).catch(() => null);
        if (token) cards.set(token, { sessionId: session.id, blockId: last.id });
        // So a question that raised no card can be told from one that was never found.
        deps.log?.("reply_ask.raised", `session=${session.id} choices=${ask.choices.length} card=${token ? "yes" : "declined"}`);
      }
      seeded = true;
      if (!cards.size) return;
      for (const card of await deps.fetchDecided()) {
        const mine = cards.get(card.token);
        if (!mine || delivered.has(card.token)) continue;
        const prompt = replyAskAnswer(card);
        if (!prompt) {
          cards.delete(card.token); // dismissed or answered without a choice
          continue;
        }
        const session = deps.sessions().find((s) => s.id === mine.sessionId);
        if (!session || session.busy) continue;
        const requestId = replyAskRequestId(card.token);
        if (session.blocks.some((block) => block.appRequestId === requestId)) {
          delivered.add(card.token);
          continue;
        }
        // The owner already answered in the chat: the question is stale.
        if (session.blocks[session.blocks.length - 1]?.id !== mine.blockId) {
          cards.delete(card.token);
          continue;
        }
        delivered.add(card.token);
        // The choice is the owner's (or the proxy's, which answers as the owner); the
        // sentence around it is Watchman's.
        await deps.submit(session.id, prompt, requestId, decidedMark(card.decidedBy, replyAskChoice(card)));
      }
    } finally {
      running = false;
    }
  };
}
