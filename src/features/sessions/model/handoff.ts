// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isEditTool } from "../../../integrations/harness/core/preview";
import { sameProviderAccountId } from "../../providers/model/providerAccounts";
import {
  type Block,
  type HarnessId,
  type HandoffMeta,
  type PendingHarnessSwitch,
  type SecondOpinionMeta,
  type Session,
} from "./session";

/*
 * The transcript side of a handoff: the switch the next turn makes, and the
 * divider that marks where one agent's thread ended and a fresh one began.
 * The handoff's words are not here (the owner, 2026-10-24: "ONE system —
 * where the memory engine has an API, Watchman uses it; no duplicate"): the
 * outgoing agent writes them into Incord memory and the next thread reads them
 * from there (`memoryHandoff.ts`). A divider's `pending` says only that the
 * next turn of the fresh thread must carry that handoff, once; its `note` is a
 * plain fact Watchman knows (a working copy that moved), never a summary.
 */

export const HANDOFF_TITLE = "Handoff";

/**
 * Composer chip of a session started from another one's turn (App.tsx
 * onHandoff): who it continues from, the request and how many files that turn
 * edited. The handoff itself reaches the first turn from memory.
 */
export type HandoffComposerCard = {
  from: HarnessId;
  to: HarnessId;
  request?: string;
  files?: number;
};

export function buildHandoffComposerCard(input: {
  from: HarnessId;
  to: HarnessId;
  userRequest: string;
  files: string[];
}): HandoffComposerCard {
  const request = input.userRequest.replace(/\s+/g, " ").trim();
  return {
    from: input.from,
    to: input.to,
    ...(request ? { request: request.slice(0, 240) } : {}),
    ...(input.files.length > 0 ? { files: input.files.length } : {}),
  };
}

export function handoffTurnCard(card: HandoffComposerCard): SecondOpinionMeta {
  return {
    from: card.from,
    to: card.to,
    kind: "handoff",
    ...(card.request ? { request: card.request } : {}),
    ...(card.files != null && card.files > 0 ? { files: card.files } : {}),
  };
}

export type ComposerSwitchPlan =
  | { kind: "model" }
  | { kind: "empty"; forget: HarnessId }
  | {
      kind: "revert";
      restoreProviderSessionId?: string;
      restoreProviderAccountId?: string;
    }
  | { kind: "arm"; pending: PendingHarnessSwitch };

export function planComposerSwitch(
  session: Session,
  next: HarnessId,
): ComposerSwitchPlan {
  if (session.harness === next) return { kind: "model" };
  if (session.pendingSwitch && next === session.pendingSwitch.from) {
    return {
      kind: "revert",
      ...(session.pendingSwitch.fromProviderSessionId
        ? {
            restoreProviderSessionId:
              session.pendingSwitch.fromProviderSessionId,
          }
        : {}),
      ...(session.pendingSwitch.fromProviderAccountId
        ? {
            restoreProviderAccountId:
              session.pendingSwitch.fromProviderAccountId,
          }
        : {}),
    };
  }
  if (
    !session.blocks.some((block) => block.role === "user") &&
    !session.pendingSwitch
  ) {
    return { kind: "empty", forget: session.harness };
  }
  return {
    kind: "arm",
    pending: session.pendingSwitch ?? {
      from: session.harness,
      fromModel: session.model,
      fromSettings: session.modelSettings,
      ...(session.providerSessionId
        ? { fromProviderSessionId: session.providerSessionId }
        : {}),
      ...(session.providerAccountId
        ? { fromProviderAccountId: session.providerAccountId }
        : {}),
    },
  };
}

/**
 * Context above which a new model in the same agent does not re-read the chat. 60k, was 20k
 * (the owner, 2026-11-11: "20 is very low in coding"; on the Mac a Sonnet → Opus switch at 57k
 * compacted for 72 s to save Opus about 13k of its first write).
 */
export const MODEL_SWITCH_CARRY_TOKENS = 60_000;

/**
 * What a model change inside the same agent does with the chat so far (the
 * owner, 2026-10-25: "compact is the better option", and "those who do not
 * support compaction, in that case handoff"). The prompt cache belongs to one
 * model, so a new model resumed on the whole conversation re-reads all of it
 * at full price. Above MODEL_SWITCH_CARRY_TOKENS the OLD model, which holds the
 * chat in its warm cache, compacts it first, or hands it off to memory where
 * the agent cannot compact; below that the re-read is cheap and nothing is
 * lost by just switching. An agent switch is planComposerSwitch's, not this.
 */
export function modelSwitchCarry(
  session: Pick<Session, "harness" | "model" | "providerSessionId" | "context">,
  harness: HarnessId,
  model: string,
  canCompact: boolean,
): "none" | "compact" | "handoff" {
  if (harness !== session.harness || model === session.model) return "none";
  if (!session.providerSessionId) return "none";
  if ((session.context?.used ?? 0) <= MODEL_SWITCH_CARRY_TOKENS) return "none";
  return canCompact ? "compact" : "handoff";
}

/**
 * Carry the chat across a model change, as App.tsx onModelChange does: decide
 * ([`modelSwitchCarry`]), log it, then compact or hand off. Called BEFORE the
 * session takes the new model, so `compact` and `handoff` read the OLD model
 * off it and run with the cache that holds the chat.
 */
export function carryChatAcrossModelChange(
  session: Pick<Session, "id" | "harness" | "model" | "providerSessionId" | "context">,
  harness: HarnessId,
  model: string,
  canCompact: boolean,
  run: { compact: (sessionId: string) => unknown; handoff: (sessionId: string) => unknown; log: (event: string, detail: string) => void },
): "none" | "compact" | "handoff" {
  const carry = modelSwitchCarry(session, harness, model, canCompact);
  run.log(
    "session.model_change",
    `session=${session.id} ${session.harness}:${session.model} -> ${harness}:${model} carry=${carry} used=${session.context?.used ?? 0}`,
  );
  if (carry === "compact") run.compact(session.id);
  else if (carry === "handoff") run.handoff(session.id);
  return carry;
}

export function sessionChildHarnesses(session: Session): HarnessId[] {
  const ids = new Set<HarnessId>([session.harness]);
  if (session.pendingSwitch) ids.add(session.pendingSwitch.from);
  const last = lastHandoffBlock(session.blocks)?.handoff;
  if (last?.status === "preparing") ids.add(last.from);
  return [...ids];
}

/**
 * The switch the next turn must hand off. An account switch also retires the
 * old provider thread, even within one provider (a usage-limited session
 * moved to another account, `withUsageLimitAccount` in ./usageLimit.ts).
 * Read by the submit path in App.tsx.
 */
export function pendingComposerSwitch(
  session: Session,
): PendingHarnessSwitch | null {
  const pending = session.pendingSwitch;
  return pending &&
    (pending.from !== session.harness ||
      !sameProviderAccountId(
        pending.fromProviderAccountId,
        session.providerAccountId,
      ))
    ? pending
    : null;
}

/** Session as of the end of this turn, so a later turn is not counted (App.tsx onHandoff's edited files). */
export function sessionThroughTurn(session: Session, turn: Block[]): Session {
  const lastId = turn[turn.length - 1]?.id;
  if (!lastId) return session;
  const end = session.blocks.findIndex((block) => block.id === lastId);
  if (end < 0) return session;
  return { ...session, blocks: session.blocks.slice(0, end + 1) };
}

export function lastHandoffBlock(blocks: Block[]): Block | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].role === "handoff") return blocks[i];
  }
  return undefined;
}

export function isPreparingHandoff(session: Session): boolean {
  return session.blocks.some(
    (block) =>
      block.role === "handoff" && block.handoff?.status === "preparing",
  );
}

/**
 * The fresh thread whose next turn must carry the project's handoff from
 * memory (`memoryHandoff.ts` freshThreadHandoff): the last divider, ready and
 * not yet delivered. Read by App.tsx's submit path.
 */
export function pendingHandoff(session: Session): {
  from: HarnessId;
  to: HarnessId;
  note?: string;
} | null {
  const last = lastHandoffBlock(session.blocks);
  if (!last?.handoff?.pending || last.handoff.status !== "ready") return null;
  const note = last.handoff.note?.trim();
  return { from: last.handoff.from, to: last.handoff.to, ...(note ? { note } : {}) };
}

export function appendPreparingHandoff(
  session: Session,
  from: HarnessId,
  to: HarnessId,
): Session {
  return appendHandoffBlock(session, {
    from,
    to,
    status: "preparing",
    pending: false,
  });
}

/**
 * A fresh thread starts here and its next turn carries the memory handoff:
 * after a clear (App.tsx onClearAtExpiry) or a working copy that moved
 * (`worktrees.ts` sessionInWorktree, with that fact as `note`).
 */
export function appendReadyHandoff(
  session: Session,
  from: HarnessId,
  to: HarnessId,
  note?: string,
): Session {
  return appendHandoffBlock(session, {
    from,
    to,
    status: "ready",
    pending: true,
    ...(note?.trim() ? { note: note.trim() } : {}),
  });
}

/**
 * The outgoing agent is done (its handoff stored, failed or stopped): the
 * divider is ready and the next turn carries whatever memory holds.
 */
export function completeHandoff(session: Session): Session {
  const last = lastHandoffBlock(session.blocks);
  if (!last?.handoff) return session;
  return patchHandoff(session, last.id, {
    ...last.handoff,
    status: "ready",
    pending: true,
  });
}

/** User messages already on the transcript after the last handoff divider. */
export function userMessagesAfterHandoff(session: Session): string[] {
  const last = lastHandoffBlock(session.blocks);
  if (!last) return [];
  const start = session.blocks.findIndex((block) => block.id === last.id);
  if (start < 0) return [];
  return session.blocks
    .slice(start + 1)
    .filter((block) => block.role === "user")
    .map((block) => (block.ciContext || block.text).trim())
    .filter(Boolean);
}

export function consumeHandoff(session: Session): Session {
  const last = lastHandoffBlock(session.blocks);
  if (!last?.handoff?.pending) return session;
  return patchHandoff(session, last.id, { ...last.handoff, pending: false });
}

export function hasSessionEdits(session: Session): boolean {
  return session.blocks.some((block) =>
    isEditTool(
      block.tool?.kind,
      block.text || block.tool?.title,
      block.tool?.preview,
    ),
  );
}

/**
 * Whether the outgoing agent writes its handoff before the next one takes over (an agent switch, an account switch,
 * the Orchestrator closed). ALWAYS WHEN IT WORKED (the owner, 2026-11-25): a chat with at least one exchange (an owner
 * message the agent answered), edits or not, since a chat that only discussed and decided things holds what the next
 * agent must know too. Not when there is no live thread to ask, or the old account cannot answer (`skipOutgoingRecap`).
 */
export function shouldAskOutgoingAgent(session: Session): boolean {
  if (session.pendingSwitch?.skipOutgoingRecap) return false;
  const liveId =
    session.pendingSwitch?.fromProviderSessionId ?? session.providerSessionId;
  return !!liveId && hadExchange(session);
}

/**
 * The Orchestrator closed in `session` (the owner, 2026-11-25: "now it is a normal agent, not the orchestrator"). A
 * chat that ran as the Orchestrator holds the lead's whole setup (its rules, the plan, the workers), so the next
 * message must not continue it as if it were a plain chat: like an account switch on the same agent, the next turn
 * starts a fresh thread, after the lead has written its handoff (`shouldAskOutgoingAgent`, the lead can answer), and
 * that first turn carries the packet (`useSubmitSession.ts`, `pendingSwitch`). A chat that never ran as the
 * Orchestrator, or has no thread yet, is left as it is. Called by App.tsx when the composer closes the Orchestrator.
 */
export function withOrchestratorClosed(session: Session): Session {
  const ranAsOrchestrator = session.blocks.some(
    (block) => block.orchestration != null || (block.role === "user" && block.intent === "orchestrate"),
  );
  if (!ranAsOrchestrator || !session.providerSessionId || session.pendingSwitch) return session;
  return {
    ...session,
    providerSessionId: undefined,
    pendingSwitch: {
      from: session.harness,
      fromModel: session.model,
      fromSettings: session.modelSettings,
      fromProviderSessionId: session.providerSessionId,
      ...(session.providerAccountId ? { fromProviderAccountId: session.providerAccountId } : {}),
    },
  };
}

/** An owner message the agent answered: a user block with an assistant block after it. */
export function hadExchange(session: Pick<Session, "blocks">): boolean {
  const firstUser = session.blocks.findIndex((block) => block.role === "user");
  return firstUser >= 0 && session.blocks.slice(firstUser + 1).some((block) => block.role === "assistant");
}

function appendHandoffBlock(session: Session, handoff: HandoffMeta): Session {
  return {
    ...session,
    blocks: [
      ...session.blocks,
      {
        id: crypto.randomUUID(),
        role: "handoff",
        text: "",
        handoff: {
          from: handoff.from,
          to: handoff.to,
          status: handoff.status,
          ...(handoff.pending ? { pending: true } : {}),
          ...(handoff.note ? { note: handoff.note } : {}),
        },
      },
    ],
  };
}

function patchHandoff(
  session: Session,
  id: string,
  handoff: HandoffMeta,
): Session {
  return {
    ...session,
    blocks: session.blocks.map((block) =>
      block.id === id ? { ...block, handoff } : block,
    ),
  };
}
