// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  AgentRunMeta,
  AgentStep,
  Attachment,
  Block,
  Session,
  TaskListItem,
  ToolPreview,
  TurnMetrics,
} from "../../../features/sessions/model/session";
import { linkMemorySession } from "../../../features/sessions/model/session";
import {
  dropContextWindow,
  markCompacted,
  mergeContextUsage,
} from "../../../features/sessions/model/contextUsage";
import { displayPath } from "../../../shared/lib/paths";
import {
  composeToolTitle,
  isAgentTool,
  isFileTool,
  isWeakToolTitle,
  mergeToolPreview,
  stubFilePreview,
} from "./preview";
import { joinStreamText } from "./streamText";
import { hasReadableText } from "../../../features/sessions/model/transcriptActivity";
import { taskListText } from "../../../features/sessions/model/taskList";
import { isReviewablePlan } from "../../../features/sessions/model/plan";
import { resolveModel } from "../../../features/sessions/model/models";
import {
  questionCardText,
  sameRequestId,
} from "../../../features/sessions/model/userQuestion";
import type { HarnessEvent } from "./types";
import type { ExplainMeta } from "../../../features/explain/model/explainTool";
import { MODEL_PRICES, turnPriceUsd } from "../../../features/sessions/model/turnPrice";

/** Apply one delivery batch without copying the transcript for every token. */
export function applyHarnessEvents(
  session: Session,
  events: readonly HarnessEvent[],
): Session {
  let next = session;
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    if (event.type !== "message.delta" && event.type !== "reasoning.delta") {
      next = applyHarnessEvent(next, event);
      continue;
    }
    const texts = [event.text];
    while (index + 1 < events.length) {
      const following = events[index + 1];
      if (following.type !== event.type) break;
      texts.push(following.text);
      index++;
    }
    next = patchStreaming(
      next,
      event.type === "message.delta" ? "assistant" : "reasoning",
      texts,
      true,
    );
  }
  return next;
}

export function applyHarnessEvent(
  session: Session,
  event: HarnessEvent,
): Session {
  return (
    applyStreamAndToolEvent(session, event) ??
    applyPromptAndTaskEvent(session, event) ??
    applySessionStateEvent(session, event)
  );
}

function applyStreamAndToolEvent(
  session: Session,
  event: HarnessEvent,
): Session | null {
  switch (event.type) {
    case "message.delta":
      return patchStreaming(session, "assistant", event.text, true);
    case "message.completed":
      // A finished response means a request was just sent, which renews the
      // prompt cache (`cacheGuard.ts`, as cache-tax stamps each request). Every
      // agent sends this; only some send `context`.
      return finishRole({ ...session, cacheUsedAt: Date.now() }, "assistant");
    case "image.generated":
      return "path" in event ? appendImage(session, event) : session;
    case "reasoning.delta":
      return patchStreaming(session, "reasoning", event.text, true);
    case "reasoning.completed":
      return finishRole(session, "reasoning");
    case "tool.started":
      return applyToolStarted(session, event);
    case "tool.updated":
      return applyToolUpdated(session, event);
    case "agent.step":
      return recordAgentStep(session, event);
    default:
      return null;
  }
}

function applyToolStarted(
  session: Session,
  event: Extract<HarnessEvent, { type: "tool.started" }>,
): Session {
  return upsertTool(session, {
    callId: event.callId,
    title: event.title,
    kind: event.kind,
    status: event.status,
    preview: event.preview,
    streaming: true,
    agentModel: event.agentModel,
    ...(event.background ? { background: true } : {}),
    ...(event.explain ? { explain: event.explain } : {}),
  });
}

function applyToolUpdated(
  session: Session,
  event: Extract<HarnessEvent, { type: "tool.updated" }>,
): Session {
  return upsertTool(session, {
    callId: event.callId,
    title: event.title,
    kind: event.kind,
    status: event.status,
    detail: event.detail,
    preview: event.preview,
    streaming: event.status !== "completed" && event.status !== "failed",
    agentModel: event.agentModel,
    ...(event.explain ? { explain: event.explain } : {}),
  });
}

function applyPromptAndTaskEvent(
  session: Session,
  event: HarnessEvent,
): Session | null {
  switch (event.type) {
    case "approval.requested":
      return attachApproval(session, event);
    case "approval.resolved":
      return applyApprovalResolved(session, event);
    case "question.asked":
      return applyQuestionAsked(session, event);
    case "question.updated":
      return applyQuestionUpdated(session, event);
    case "question.resolved":
      return applyQuestionResolved(session, event);
    case "tasks.updated":
      return upsertTaskList(session, event);
    case "background.updated":
      return applyBackgroundUpdated(session, event);
    case "plan":
      return upsertPlan(session, event);
    default:
      return null;
  }
}

function applyApprovalResolved(
  session: Session,
  event: Extract<HarnessEvent, { type: "approval.resolved" }>,
): Session {
  const blocks = session.blocks.map((block) =>
    block.approval && sameRequestId(block.approval.requestId, event.requestId)
      ? { ...block, approval: { ...block.approval, decided: event.decision } }
      : block,
  );
  return { ...session, blocks };
}

function applyQuestionAsked(
  session: Session,
  event: Extract<HarnessEvent, { type: "question.asked" }>,
): Session {
  const prompt = {
    requestId: event.requestId,
    questions: event.questions,
    ...(event.title ? { title: event.title } : {}),
    ...(event.autoResolveAt != null ? { autoResolveAt: event.autoResolveAt } : {}),
    ...(event.answerAsMessage ? { answerAsMessage: true } : {}),
  };
  const asked = { ...session, pendingQuestion: prompt };
  if (!event.answerAsMessage) return asked;
  // Kept in the transcript: the card outlives the turn and the app (`sessionStore.ts`).
  return appendBlock(asked, {
    id: crypto.randomUUID(),
    role: "system",
    text: questionCardText(event.questions),
    askedQuestion: { prompt },
  });
}

function applyQuestionUpdated(
  session: Session,
  event: Extract<HarnessEvent, { type: "question.updated" }>,
): Session {
  if (
    !session.pendingQuestion ||
    !sameRequestId(session.pendingQuestion.requestId, event.requestId)
  ) {
    return session;
  }
  return {
    ...session,
    pendingQuestion: {
      ...session.pendingQuestion,
      autoResolveAt: event.autoResolveAt,
    },
  };
}

function applyQuestionResolved(
  session: Session,
  event: Extract<HarnessEvent, { type: "question.resolved" }>,
): Session {
  if (
    !session.pendingQuestion ||
    !sameRequestId(session.pendingQuestion.requestId, event.requestId)
  ) {
    return session;
  }
  return closePendingQuestion(session, event.decision);
}

function applyBackgroundUpdated(
  session: Session,
  event: Extract<HarnessEvent, { type: "background.updated" }>,
): Session {
  if (event.tasks.length === 0) {
    if (!session.backgroundTasks) return session;
    const { backgroundTasks: _cleared, ...rest } = session;
    return rest;
  }
  return { ...session, backgroundTasks: event.tasks };
}

function applySessionStateEvent(
  session: Session,
  event: HarnessEvent,
): Session {
  switch (event.type) {
    case "context":
      return applyContextEvent(session, event);
    case "turn.metrics":
      return mergeTurnMetrics(session, event);
    case "session.error":
      return appendBlock(failStreaming(session), {
        id: crypto.randomUUID(),
        role: "system",
        text: event.message,
        notice: "error",
      });
    case "session.providerBound":
      return applyProviderBound(session, event);
    case "turn.started":
      return applyTurnStarted(session, event);
    case "session.configChanged":
      return applySessionConfigChanged(session, event);
    case "status":
      return event.key
        ? upsertKeyedStatus(session, event.key, event.text)
        : appendStatus(session, event.text);
    case "usage.limited":
      return {
        ...session,
        usageLimit: event.resetsAt != null ? { resetsAt: event.resetsAt } : {},
      };
    case "interjection":
      return applyInterjection(session, event);
    default:
      return session;
  }
}

function applyContextEvent(
  session: Session,
  event: Extract<HarnessEvent, { type: "context" }>,
): Session {
  // A usage reading comes from a request the agent just sent, which
  // renewed its prompt cache (`cacheGuard.ts`), busy or not.
  // A boundary carries no level, so take any window it reports and mark
  // the held level stale rather than publish a number nobody sent. A reset
  // drops the window instead: the model changed.
  const context = event.reset
    ? dropContextWindow(session.context)
    : event.compacted
      ? markCompacted(mergeContextUsage(session.context, { window: event.window }))
      : mergeContextUsage(session.context, {
          used: event.used,
          window: event.window,
        });
  return {
    ...session,
    ...(event.used !== undefined && !event.reset ? { cacheUsedAt: Date.now() } : {}),
    context,
  };
}

function applyProviderBound(
  session: Session,
  event: Extract<HarnessEvent, { type: "session.providerBound" }>,
): Session {
  // The agent's own session id joins the session's memory link, so its
  // record and captured turns stay reachable after a switch of agent.
  return {
    ...session,
    providerSessionId: event.providerSessionId,
    ...(session.memoryLink
      ? { memoryLink: linkMemorySession(session.memoryLink, event.providerSessionId) }
      : {}),
  };
}

function applyTurnStarted(
  session: Session,
  event: Extract<HarnessEvent, { type: "turn.started" }>,
): Session {
  const index = lastMatchingBlock(
    session.blocks,
    (block) => block.role === "user",
  );
  if (index < 0) return session;
  const block = session.blocks[index];
  if (block.providerTurnId === event.providerTurnId) return session;
  const blocks = session.blocks.slice();
  blocks[index] = { ...block, providerTurnId: event.providerTurnId };
  return { ...session, blocks };
}

function applySessionConfigChanged(
  session: Session,
  event: Extract<HarnessEvent, { type: "session.configChanged" }>,
): Session {
  return {
    ...session,
    ...(event.model ? { model: event.model } : {}),
    ...(event.model && event.answered
      ? { blocks: labelLatestTurn(session, event.model) }
      : {}),
    ...(event.modelSettings
      ? {
          modelSettings: {
            ...session.modelSettings,
            ...event.modelSettings,
          },
        }
      : {}),
  };
}

function applyInterjection(
  session: Session,
  event: Extract<HarnessEvent, { type: "interjection" }>,
): Session {
  // A visible boundary the user must not miss, so unlike status it never
  // deduplicates and never reads as turn lifecycle.
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "system",
    text: event.text,
    interjection: {
      customType: event.customType,
      ...(event.severity ? { severity: event.severity } : {}),
    },
  });
}

function mergeTurnMetrics(
  session: Session,
  event: Extract<HarnessEvent, { type: "turn.metrics" }>,
): Session {
  let userIndex = -1;
  for (let index = session.blocks.length - 1; index >= 0; index -= 1) {
    if (session.blocks[index].role === "user") {
      userIndex = index;
      break;
    }
  }
  if (userIndex < 0) return session;

  const current = session.blocks[userIndex];
  const metrics = {
    ...(current.turnMetrics ?? {}),
    ...(event.inputTokens != null ? { inputTokens: event.inputTokens } : {}),
    ...(event.outputTokens != null ? { outputTokens: event.outputTokens } : {}),
    ...(event.cacheReadTokens != null
      ? { cacheReadTokens: event.cacheReadTokens }
      : {}),
    ...(event.cacheWriteTokens != null
      ? { cacheWriteTokens: event.cacheWriteTokens }
      : {}),
    ...(event.cacheHitPercent != null
      ? { cacheHitPercent: event.cacheHitPercent }
      : {}),
    ...(event.cacheTtlMs != null ? { cacheTtlMs: event.cacheTtlMs } : {}),
    ...(event.thinkingTokens != null ? { thinkingTokens: event.thinkingTokens } : {}),
    ...turnCost(session, userIndex, event),
  };
  // An agent that reports tokens only (Codex, agy) is priced from the table in memory-engine.json, by the
  // turn's day; a model the table does not price shows no cost (parity row 25).
  const reported = metrics.costTotalUsd != null || (metrics.costUsd != null && !metrics.costPriced);
  const priced = reported
    ? undefined
    : turnPriceUsd(MODEL_PRICES, session.harness, session.model, metrics, new Date(current.startedAt ?? Date.now()));
  const blocks = session.blocks.slice();
  blocks[userIndex] = {
    ...current,
    turnMetrics: priced != null ? { ...metrics, costUsd: priced, costPriced: true } : metrics,
  };
  return { ...session, blocks };
}

/**
 * A turn's cost from the provider's running total: the total minus the last
 * total an earlier turn saw for the same provider session. Measured against
 * earlier turns, not this one, so a turn with several results still counts
 * once. A new provider session (or a total that went down) starts over.
 */
export function turnCost(
  session: Session,
  userIndex: number,
  event: Pick<TurnMetrics, "costUsd" | "costTotalUsd" | "costSessionId">,
): Pick<TurnMetrics, "costUsd" | "costTotalUsd" | "costSessionId"> {
  if (event.costUsd != null && event.costTotalUsd == null) return { costUsd: event.costUsd };
  if (event.costTotalUsd == null || !event.costSessionId) return {};
  let previous: number | undefined;
  for (let index = userIndex - 1; index >= 0; index -= 1) {
    const metrics = session.blocks[index].turnMetrics;
    if (metrics?.costSessionId === event.costSessionId && metrics.costTotalUsd != null) {
      previous = metrics.costTotalUsd;
      break;
    }
  }
  const costUsd =
    previous != null && event.costTotalUsd >= previous
      ? event.costTotalUsd - previous
      : event.costTotalUsd;
  return { costUsd, costTotalUsd: event.costTotalUsd, costSessionId: event.costSessionId };
}

function upsertPlan(
  session: Session,
  event: Extract<HarnessEvent, { type: "plan" }>,
): Session {
  const key = event.key?.trim() || undefined;
  const lastUser = lastMatchingBlock(
    session.blocks,
    (block) => block.role === "user",
  );
  const existing = lastMatchingBlock(session.blocks, (block, index) => {
    if (block.role !== "plan") return false;
    if (key) {
      return block.plan?.key === key || (!block.plan?.key && index > lastUser);
    }
    return index > lastUser;
  });
  const streaming = event.streaming ?? false;

  if (existing >= 0) {
    const current = session.blocks[existing];
    const text = event.append
      ? joinStreamText(current.text, event.text)
      : event.text || current.text;
    const blocks = session.blocks.slice();
    blocks[existing] = {
      ...current,
      text,
      streaming,
      plan: {
        ...(current.plan ?? { status: streaming ? "streaming" : "ready" }),
        ...(key ? { key } : {}),
        status: streaming ? "streaming" : "ready",
        ...(!streaming && text ? { originalText: text, edited: false } : {}),
      },
    };
    return { ...session, blocks };
  }

  if (!event.text) return session;
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "plan",
    text: event.text,
    streaming,
    plan: {
      ...(key ? { key } : {}),
      status: streaming ? "streaming" : "ready",
      ...(!streaming ? { originalText: event.text } : {}),
    },
  });
}

function upsertTaskList(
  session: Session,
  event: Extract<HarnessEvent, { type: "tasks.updated" }>,
): Session {
  const key = event.key?.trim() || undefined;
  const lastUser = lastMatchingBlock(
    session.blocks,
    (block) => block.role === "user",
  );
  const existing = lastMatchingBlock(session.blocks, (block, index) => {
    if (block.role !== "tasks") return false;
    if (key) {
      if (block.taskList?.key !== key) return false;
      // A list from another provider conversation stays as history.
      return (
        !event.providerSessionId ||
        block.taskList?.providerSessionId === event.providerSessionId
      );
    }
    return index > lastUser;
  });
  const previousItems =
    existing >= 0 ? session.blocks[existing].taskList?.items : undefined;
  const items = previousItems
    ? event.merge
      ? mergeTaskListItems(previousItems, event.items)
      : event.authoritative
        ? event.items
        : preserveTaskListLabels(previousItems, event.items)
    : event.items;

  if (items.length === 0) {
    if (existing < 0) return session;
    return {
      ...session,
      blocks: session.blocks.filter((_, index) => index !== existing),
    };
  }

  const taskList = {
    ...(key ? { key } : {}),
    ...(event.providerSessionId ? { providerSessionId: event.providerSessionId } : {}),
    ...(event.explanation?.trim()
      ? { explanation: event.explanation.trim() }
      : {}),
    items,
  };
  const text = taskListText(items);
  if (existing >= 0) {
    const blocks = session.blocks.slice();
    blocks[existing] = {
      ...blocks[existing],
      text,
      taskList,
    };
    return { ...session, blocks };
  }

  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "tasks",
    text,
    taskList,
  });
}

function mergeTaskListItems(
  existing: TaskListItem[],
  updates: TaskListItem[],
): TaskListItem[] {
  if (updates.length === 0) return existing;
  const items = existing.slice();
  const indexById = new Map<string, number>();
  for (let index = 0; index < items.length; index += 1) {
    const id = items[index].id;
    if (id) indexById.set(id, index);
  }

  for (const update of updates) {
    const index = update.id
      ? (indexById.get(update.id) ??
        items.findIndex((item) => item.text === update.text))
      : items.findIndex((item) => item.text === update.text);
    if (index < 0) {
      items.push(update);
      if (update.id) indexById.set(update.id, items.length - 1);
      continue;
    }
    const current = items[index];
    items[index] = {
      ...(current.id || update.id ? { id: current.id ?? update.id } : {}),
      // A merge update changes state. Full snapshots remain responsible for
      // intentional task renames or reordered lists.
      text: current.text,
      status: update.status,
    };
  }
  return items;
}

function preserveTaskListLabels(
  existing: TaskListItem[],
  snapshot: TaskListItem[],
): TaskListItem[] {
  const existingById = new Map(
    existing.flatMap((item) => (item.id ? [[item.id, item] as const] : [])),
  );
  return snapshot.map((item) => {
    const previous = item.id ? existingById.get(item.id) : undefined;
    return previous && previous.text !== item.text
      ? { ...item, text: previous.text }
      : item;
  });
}

function lastMatchingBlock(
  blocks: Block[],
  predicate: (block: Block, index: number) => boolean,
): number {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (predicate(blocks[index], index)) return index;
  }
  return -1;
}

/**
 * The blocks with the latest user turn labelled with `modelId`, the model that answered it (a standby took over after
 * the picked one failed), so the reply names the model that wrote it, not the one that failed. Unchanged when there is
 * no user turn.
 */
function labelLatestTurn(session: Session, modelId: string): Block[] {
  const index = lastMatchingBlock(session.blocks, (block) => block.role === "user");
  if (index < 0) return session.blocks;
  const model = resolveModel(session.harness, modelId);
  const blocks = session.blocks.slice();
  blocks[index] = { ...blocks[index], turnModel: { harness: session.harness, id: model.id, name: model.name } };
  return blocks;
}

type UserTurnExtra = {
  secondOpinion?: Block["secondOpinion"];
  noteCard?: Block["noteCard"];
  ciContext?: string;
  internal?: boolean;
  watchman?: boolean;
  intent?: Block["intent"];
  appRequestId?: string;
};

function userTurnFields(extra?: UserTurnExtra) {
  return {
    ...(extra?.secondOpinion ? { secondOpinion: extra.secondOpinion } : {}),
    ...(extra?.noteCard ? { noteCard: extra.noteCard } : {}),
    ...(extra?.ciContext ? { ciContext: extra.ciContext } : {}),
    ...(extra?.internal ? { internal: true } : {}),
    ...(extra?.watchman ? { watchman: true } : {}),
    ...(extra?.intent ? { intent: extra.intent } : {}),
    ...(extra?.appRequestId ? { appRequestId: extra.appRequestId } : {}),
  };
}

function turnModelFields(session: Session) {
  const model = resolveModel(session.harness, session.model);
  return {
    turnModel: {
      harness: session.harness,
      id: session.model,
      name: model.name,
    },
  };
}

export function appendUser(
  session: Session,
  text: string,
  attachments: Attachment[] = [],
  extra?: UserTurnExtra,
): Session {
  session = settlePendingApprovals(session);
  return appendBlock(
    { ...withoutMessageAnsweredQuestion(session), busy: true },
    {
      id: crypto.randomUUID(),
      role: "user",
      text,
      startedAt: Date.now(),
      ...turnModelFields(session),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...userTurnFields(extra),
    },
  );
}

/** Append a follow-up user message during an active turn without sealing streams. */
export function appendSteerUser(
  session: Session,
  text: string,
  attachments: Attachment[] = [],
  extra?: UserTurnExtra,
): Session {
  const answered = withoutMessageAnsweredQuestion(session);
  return {
    ...answered,
    busy: true,
    blocks: [
      ...answered.blocks,
      {
        id: crypto.randomUUID(),
        role: "user",
        text,
        // No `startedAt`: this message joins the running turn, and the
        // transcript times it from that turn's start (joinedTurnStart).
        sentAt: Date.now(),
        ...turnModelFields(session),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...userTurnFields(extra),
      },
    ],
  };
}

export function stopStreaming(session: Session): Session {
  const { backgroundTasks: _cleared, ...settled } =
    settlePendingApprovals(session);
  return {
    ...settled,
    busy: false,
    // A card answered by message is asked as the turn ends; it waits for the owner.
    pendingQuestion: settled.pendingQuestion?.answerAsMessage
      ? settled.pendingQuestion
      : undefined,
    blocks: stampTurnDuration(
      settled.blocks
        .filter((block) => !isBareProseStream(block))
        .map(stopBlockProgress),
    ),
  };
}

/** The owner's message is the answer to a card answered by message, so the card closes. */
function withoutMessageAnsweredQuestion(session: Session): Session {
  return closeMessageCard(session, "answered");
}

/**
 * Closes an open card answered by message (`UserQuestionPrompt.answerAsMessage`) and
 * marks its transcript record with how (`Block.askedQuestion.closed`), so a restart does
 * not open it again. Called on an answer or skip (`question.resolved`,
 * `app/model/questionReply.ts`), a message (`appendUser`, `appendSteerUser`) and the
 * owner's Stop (`useTurnControls.ts` onStop). Any other card is left as it is.
 */
export function closeMessageCard(
  session: Session,
  closed: "answered" | "skipped" | "cancelled",
): Session {
  if (!session.pendingQuestion?.answerAsMessage) return session;
  const requestId = session.pendingQuestion.requestId;
  let index = -1;
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const asked = session.blocks[i]!.askedQuestion;
    if (asked && !asked.closed && sameRequestId(asked.prompt.requestId, requestId)) {
      index = i;
      break;
    }
  }
  const blocks =
    index < 0
      ? session.blocks
      : session.blocks.map((block, i) =>
          i === index && block.askedQuestion
            ? { ...block, askedQuestion: { ...block.askedQuestion, closed } }
            : block,
        );
  return { ...session, pendingQuestion: undefined, blocks };
}

/**
 * Topic: question card reply fallback
 * Closes any open `pendingQuestion` card on `session` — marking its transcript record when
 * `answerAsMessage` is set, or clearing `pendingQuestion` directly when an orphaned RPC question settles.
 */
export function closePendingQuestion(
  session: Session,
  closed: "answered" | "skipped" | "cancelled",
): Session {
  if (!session.pendingQuestion) return session;
  return session.pendingQuestion.answerAsMessage
    ? closeMessageCard(session, closed)
    : { ...session, pendingQuestion: undefined };
}

/**
 * Approval request ids are live only for the turn that produced them. Once
 * that turn has stopped (or a later turn is about to start), leaving one
 * undecided makes its old Allow/Deny controls and notification actionable
 * even though the harness can no longer receive the response.
 */
function settlePendingApprovals(session: Session): Session {
  let changed = false;
  const blocks = session.blocks.flatMap((block) => {
    if (!block.approval || block.approval.decided) return [block];
    changed = true;
    if (block.role === "approval") return [];
    const status = block.tool?.status?.toLowerCase() ?? "";
    const toolFinished =
      status === "completed" ||
      status === "success" ||
      status === "failed" ||
      status === "error" ||
      status === "cancelled" ||
      status === "canceled";
    return [
      {
        ...block,
        streaming: false,
        ...(block.tool && !toolFinished
          ? { tool: { ...block.tool, status: "cancelled" } }
          : {}),
        approval: { ...block.approval, decided: "cancelled" as const },
      },
    ];
  });
  return changed ? { ...session, blocks } : session;
}

/**
 * A terminal provider failure also settles work whose final tool event was
 * lost with the transport. Leaving those calls `in_progress` hides the real
 * failure behind a neutral completed-turn summary.
 */
function failStreaming(session: Session): Session {
  const openTools = new Set(
    session.blocks.flatMap((block) => {
      if (block.role !== "tool" && block.role !== "approval") return [];
      const status = block.tool?.status?.toLowerCase() ?? "";
      return block.streaming ||
        status === "in_progress" ||
        status === "pending" ||
        status === "running"
        ? [block.id]
        : [];
    }),
  );
  const stopped = stopStreaming(session);
  return {
    ...stopped,
    blocks: stopped.blocks.map((block) => {
      const open = openTools.has(block.id);
      const pendingApproval = !!block.approval && !block.approval.decided;
      if (!open && !pendingApproval) return block;
      return {
        ...block,
        streaming: false,
        ...(block.tool && open
          ? { tool: { ...block.tool, status: "failed" } }
          : {}),
        ...(block.approval && !block.approval.decided
          ? { approval: { ...block.approval, decided: "cancelled" as const } }
          : {}),
      };
    }),
  };
}

/**
 * Harnesses without a structured plan event return their plan as the final
 * assistant message. Convert only that final message after the turn has
 * actually ended; progress commentary earlier in the turn must stay normal
 * assistant text.
 */
export function promoteLastAssistantToPlan(
  session: Session,
  key?: string,
): Session {
  let lastUser = -1;
  for (let index = session.blocks.length - 1; index >= 0; index -= 1) {
    if (session.blocks[index].role === "user") {
      lastUser = index;
      break;
    }
  }

  if (
    session.blocks.some(
      (block, index) => index > lastUser && block.role === "plan",
    )
  ) {
    return session;
  }

  let assistant = -1;
  for (let index = session.blocks.length - 1; index > lastUser; index -= 1) {
    const block = session.blocks[index];
    if (block.role === "assistant" && block.text.trim()) {
      assistant = index;
      break;
    }
  }
  if (assistant < 0) return session;

  const blocks = session.blocks.slice();
  const block = blocks[assistant];
  if (!isReviewablePlan(block.text)) return session;
  blocks[assistant] = {
    ...block,
    role: "plan",
    streaming: false,
    plan: {
      ...(key ? { key } : {}),
      status: "ready",
      originalText: block.text,
      edited: false,
    },
  };
  return { ...session, blocks };
}

function stopBlockProgress(block: Block): Block {
  let stopped = block.streaming ? { ...block, streaming: false } : block;
  if (stopped.orchestration?.status === "planning") {
    stopped = {
      ...stopped,
      orchestration: {
        ...stopped.orchestration,
        status: "invalid",
        error: "Planning was interrupted. Generate the assignments again.",
      },
    };
  }
  if (stopped.role === "plan" && stopped.plan?.status === "streaming") {
    stopped = {
      ...stopped,
      plan: {
        ...stopped.plan,
        status: "ready",
        originalText: stopped.text,
        edited: false,
      },
    };
  }
  const current = stopped.taskList;
  if (!current?.items.some((item) => item.status === "in_progress")) {
    return stopped;
  }
  const items = current.items.map((item) =>
    item.status === "in_progress"
      ? { ...item, status: "pending" as const }
      : item,
  );
  return {
    ...stopped,
    text: taskListText(items),
    taskList: { ...current, items },
  };
}

function stampTurnDuration(blocks: Block[]): Block[] {
  let lastUser = -1;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    // A message sent mid-turn (`appendSteerUser`) joined it; the turn is timed
    // from its start, the same rule the live clock uses (`joinedTurnStart` in
    // src/features/sessions/model/transcriptActivity.ts).
    if (block.role === "user" && block.sentAt != null) continue;
    if (block.role === "user") {
      lastUser = i;
      break;
    }
  }
  if (lastUser < 0) return blocks;
  const user = blocks[lastUser];
  if (user.durationMs != null || user.startedAt == null) return blocks;
  const next = blocks.slice();
  next[lastUser] = {
    ...user,
    durationMs: Math.max(0, Date.now() - user.startedAt),
  };
  return next;
}

/** Status pings repeat; keep one row per run instead of stacking identical lines. */
function appendStatus(session: Session, text: string): Session {
  const trimmed = text.trim();
  if (!trimmed) return session;
  const last = [...session.blocks]
    .reverse()
    .find((block) => block.role !== "reasoning");
  if (last?.role === "system" && last.text === trimmed) return session;
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "system",
    text: trimmed,
  });
}

function upsertKeyedStatus(
  session: Session,
  key: string,
  text: string,
): Session {
  const trimmed = text.trim();
  const turnStart = lastMatchingBlock(
    session.blocks,
    (block) => block.role === "user",
  );
  const index = lastMatchingBlock(
    session.blocks,
    (block, at) => at > turnStart && block.statusKey === key,
  );
  if (index < 0) {
    if (!trimmed) return session;
    return appendBlock(session, {
      id: crypto.randomUUID(),
      role: "system",
      text: trimmed,
      statusKey: key,
    });
  }
  if (session.blocks[index].text === trimmed) return session;
  const blocks = session.blocks.slice();
  if (trimmed) blocks[index] = { ...blocks[index], text: trimmed };
  else blocks.splice(index, 1);
  return { ...session, blocks };
}

function appendImage(
  session: Session,
  event: Extract<HarnessEvent, { type: "image.generated"; path: string }>,
): Session {
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "image",
    text: "",
    image: {
      path: event.path,
      name: event.name,
      mimeType: event.mimeType,
      size: event.size,
      ...(event.alt ? { alt: event.alt } : {}),
    },
  });
}

function appendBlock(session: Session, block: Block): Session {
  return {
    ...session,
    blocks: [
      ...(block.role === "system" && !block.interjection
        ? session.blocks
        : sealLastStream(session.blocks)),
      block,
    ],
  };
}

/** Only ordinary status rows leave an open prose stream intact. */
function patchStreaming(
  session: Session,
  role: "assistant" | "reasoning",
  input: string | readonly string[],
  streaming: boolean,
): Session {
  if (
    role === "reasoning" &&
    (typeof input === "string" ? !input : input.every((text) => !text))
  )
    return session;
  let index = session.blocks.length - 1;
  while (
    index >= 0 &&
    session.blocks[index].role === "system" &&
    !session.blocks[index].interjection
  )
    index--;
  const last = session.blocks[index];
  // A completion closes one provider message. The next delta is a new message
  // even when no tool or status row landed between them; joining the two can
  // turn separate Markdown blocks into text such as `commitConnect`.
  if (last?.role === role && last.streaming) {
    // Fold against the existing text in order: providers can mix tokens and
    // full snapshots, so concatenating the incoming chunks would duplicate text.
    const nextText =
      typeof input === "string"
        ? joinStreamText(last.text, input)
        : input.reduce(joinStreamText, last.text);
    if (nextText === last.text && last.streaming === streaming) return session;
    const blocks = session.blocks.slice();
    blocks[index] = {
      ...last,
      text: nextText,
      streaming,
    };
    return { ...session, blocks };
  }
  const blocks = sealLastStream(session.blocks);
  blocks.push({
    id: crypto.randomUUID(),
    role,
    text: typeof input === "string" ? input : input.reduce(joinStreamText, ""),
    streaming,
  });
  return { ...session, blocks };
}

function attachApproval(
  session: Session,
  event: Extract<HarnessEvent, { type: "approval.requested" }>,
): Session {
  const index = findToolForApproval(session, event);
  if (index >= 0) {
    const blocks = session.blocks.slice();
    const prev = blocks[index];
    const preview = mergeToolPreview(event.preview, prev.tool?.preview);
    const label =
      finalToolLabel(
        session,
        event.kind ?? prev.tool?.kind,
        preferLabel(event.title, prev.tool?.title, prev.text),
        preview,
      ) || prev.text;
    blocks[index] = {
      ...prev,
      text: label || prev.text,
      tool: prev.tool
        ? {
            ...prev.tool,
            kind: event.kind ?? prev.tool.kind,
            title: label || prev.tool.title,
            ...(preview ? { preview } : {}),
          }
        : event.callId
          ? {
              callId: event.callId,
              title: label,
              kind: event.kind,
              ...(preview ? { preview } : {}),
            }
          : prev.tool,
      approval: { requestId: event.requestId },
    };
    return { ...session, blocks };
  }
  const preview = event.preview;
  const label =
    finalToolLabel(session, event.kind, preferLabel(event.title), preview) ||
    kindTitle(event.kind);
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "tool",
    text: label,
    tool: {
      ...(event.callId ? { callId: event.callId } : {}),
      title: label,
      kind: event.kind,
      ...(preview ? { preview } : {}),
    },
    approval: { requestId: event.requestId },
  });
}

function findToolForApproval(
  session: Session,
  event: Extract<HarnessEvent, { type: "approval.requested" }>,
): number {
  if (event.callId) {
    const byId = session.blocks.findIndex(
      (block) => block.tool?.callId === event.callId,
    );
    if (byId >= 0) return byId;
  }
  const needle = normalizeLabel(event.title);
  const unmatched: number[] = [];
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (block.role !== "tool" || block.approval) continue;
    unmatched.push(i);
    const label = normalizeLabel(block.text || block.tool?.title || "");
    if (needle && label === needle) return i;
  }
  return unmatched.length === 1 ? unmatched[0] : -1;
}

function normalizeLabel(value: string): string {
  return value
    .replace(/[→`]/g, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s*·.*$/, "")
    .trim()
    .toLowerCase();
}

type ToolUpsertPatch = {
  callId: string;
  title?: string;
  kind?: string;
  status?: string;
  detail?: string;
  preview?: ToolPreview;
  streaming: boolean;
  agentModel?: string;
  background?: boolean;
  /** An explain call's sentences, kept on its block once given (`features/explain`). */
  explain?: ExplainMeta;
};

function upsertTool(session: Session, patch: ToolUpsertPatch): Session {
  const index = findToolIndex(session, patch);
  if (index < 0) return appendNewToolBlock(session, patch);
  return updateExistingToolBlock(session, index, patch);
}

function appendNewToolBlock(session: Session, patch: ToolUpsertPatch): Session {
  const detail = capToolDetail(patch.detail);
  const preview = fillPreview(patch.preview, detail, patch.kind, patch.title);
  const label = finalToolLabel(session, patch.kind, displayLabel(patch), preview);
  const startedAt = isAgentTool(patch.kind, patch.title || label)
    ? Date.now()
    : undefined;
  return appendBlock(session, {
    id: crypto.randomUUID(),
    role: "tool",
    text: label,
    streaming: patch.streaming,
    ...(patch.agentModel
      ? { agentRun: { name: label, model: patch.agentModel, steps: [] } }
      : {}),
    ...(patch.explain ? { explain: patch.explain } : {}),
    tool: {
      callId: patch.callId,
      title: label,
      kind: patch.kind,
      status: patch.status,
      ...(detail ? { detail } : {}),
      ...(preview ? { preview } : {}),
      ...(patch.background ? { background: true } : {}),
      // When a subagent started, so the Stop choice can say how long it has run.
      ...(startedAt !== undefined ? { startedAt } : {}),
    },
  });
}

function updateExistingToolBlock(
  session: Session,
  index: number,
  patch: ToolUpsertPatch,
): Session {
  const prev = session.blocks[index];
  const kind = patch.kind ?? prev.tool?.kind;
  const status = patch.status ?? prev.tool?.status;
  const detail = capToolDetail(patch.detail) ?? prev.tool?.detail;
  const preview = fillPreview(
    mergeToolPreview(patch.preview, prev.tool?.preview),
    detail,
    kind,
    patch.title,
  );
  const label = finalToolLabel(session, kind, displayLabel(patch, prev), preview);
  const agentName = prev.agentRun?.steps.length ? prev.agentRun.name : label;
  if (
    isSameToolState(prev, patch, { label, kind, status, detail, preview, agentName })
  ) {
    return session;
  }
  const agentRun = nextToolAgentRun(prev, agentName, patch.agentModel);
  const blocks = session.blocks.slice();
  blocks[index] = {
    ...prev,
    text: label,
    streaming: patch.streaming,
    ...(patch.explain ? { explain: patch.explain } : {}),
    ...(agentRun ? { agentRun } : {}),
    tool: {
      callId: patch.callId,
      title: label,
      kind,
      status,
      ...(detail ? { detail } : {}),
      ...(preview ? { preview } : {}),
      ...(prev.tool?.background ? { background: true } : {}),
    },
  };
  return { ...session, blocks };
}

function isSameToolState(
  prev: Block,
  patch: ToolUpsertPatch,
  next: {
    label: string;
    kind?: string;
    status?: string;
    detail?: string;
    preview?: ToolPreview;
    agentName: string;
  },
): boolean {
  const sameCore =
    prev.text === next.label &&
    prev.streaming === patch.streaming &&
    prev.tool?.title === next.label &&
    prev.tool?.kind === next.kind &&
    prev.tool?.status === next.status &&
    prev.tool?.detail === next.detail;
  if (!sameCore || !samePreview(prev.tool?.preview, next.preview)) return false;
  return isSameToolExtras(prev, patch, next.agentName);
}

function isSameToolExtras(
  prev: Block,
  patch: ToolUpsertPatch,
  agentName: string,
): boolean {
  const sameAgentModel = !patch.agentModel || prev.agentRun?.model === patch.agentModel;
  const sameAgentName = !prev.agentRun || prev.agentRun.name === agentName;
  const sameExplain = !patch.explain || patch.explain === prev.explain;
  return sameAgentModel && sameAgentName && sameExplain;
}

function nextToolAgentRun(
  prev: Block,
  agentName: string,
  agentModel?: string,
): AgentRunMeta | undefined {
  if (!agentModel && !prev.agentRun) return undefined;
  return {
    steps: prev.agentRun?.steps ?? [],
    ...prev.agentRun,
    name: agentName,
    ...(agentModel ? { model: agentModel } : {}),
  };
}

const MAX_TOOL_DETAIL_CHARS = 8_000;

function capToolDetail(value: string | undefined): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (text.length <= MAX_TOOL_DETAIL_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_DETAIL_CHARS)}\n…`;
}

function samePreview(a?: ToolPreview, b?: ToolPreview): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.path === b.path &&
    a.query === b.query &&
    a.fileName === b.fileName &&
    a.additions === b.additions &&
    a.deletions === b.deletions &&
    a.contentOnly === b.contentOnly &&
    a.startLine === b.startLine &&
    a.output === b.output &&
    a.lines === b.lines
  );
}

function fillPreview(
  preview: ToolPreview | undefined,
  _detail: string | undefined,
  kind?: string,
  title?: string,
): ToolPreview | undefined {
  if (
    preview?.contentOnly ||
    preview?.lines?.some((line) => line.kind === "add" || line.kind === "del")
  ) {
    return preview;
  }
  if (preview) return { ...preview, lines: undefined };
  if (isFileTool(kind, title, preview)) {
    return stubFilePreview(kind, title);
  }
  return undefined;
}

/**
 * How much of a subagent's trail the parent keeps. A delegated run can be
 * thousands of calls long; the transcript only ever shows a window of it, and
 * an unbounded array would grow the saved session without bound.
 */
const MAX_AGENT_STEPS = 300;

const MAX_AGENT_STEP_CHARS = 2_000;

/**
 * Mirrors one subagent action onto its parent Agent tool block. Steps merge by
 * provider id, so a call that starts pending and later completes stays one row
 * instead of appearing twice.
 */
function recordAgentStep(
  session: Session,
  event: Extract<HarnessEvent, { type: "agent.step" }>,
): Session {
  const index = session.blocks.findIndex(
    (block) => block.tool?.callId === event.callId,
  );
  if (index < 0) return session;
  const prev = session.blocks[index];
  const text = capAgentStepText(event.text);
  // A tool step earns a row on its label alone; prose with nothing in it does
  // not.
  if (!text && event.kind !== "tool") return session;

  const run = prev.agentRun;
  const step = buildAgentStep(event, text);
  const steps = mergeAgentSteps(run, step);
  const next = buildAgentRunMeta(prev, run, event, steps);
  if (run && sameAgentRun(run, next)) return session;
  const blocks = session.blocks.slice();
  blocks[index] = { ...prev, agentRun: next };
  return { ...session, blocks };
}

function buildAgentStep(
  event: Extract<HarnessEvent, { type: "agent.step" }>,
  text: string,
): AgentStep {
  const detail = capToolDetail(event.detail);
  return {
    id: event.stepId,
    kind: event.kind,
    text,
    ...(event.toolKind ? { toolKind: event.toolKind } : {}),
    ...(event.status ? { status: event.status } : {}),
    ...(detail ? { detail } : {}),
    ...(event.preview ? { preview: event.preview } : {}),
  };
}

function mergeAgentSteps(
  run: AgentRunMeta | undefined,
  step: AgentStep,
): AgentStep[] {
  const at = run?.steps.findIndex((entry) => entry.id === step.id) ?? -1;
  if (run && at >= 0) {
    const existing = run.steps[at];
    const steps = run.steps.slice();
    steps[at] = {
      ...existing,
      ...step,
      // A completion carries the result, not the request: keep the label the
      // call announced itself with rather than letting the result rename it.
      text: step.text || existing.text,
      preview: mergeToolPreview(step.preview, existing.preview),
    };
    return steps;
  }
  const steps = [...(run?.steps ?? []), step];
  return steps.length > MAX_AGENT_STEPS
    ? steps.slice(steps.length - MAX_AGENT_STEPS)
    : steps;
}

function buildAgentRunMeta(
  prev: Block,
  run: AgentRunMeta | undefined,
  event: Extract<HarnessEvent, { type: "agent.step" }>,
  steps: AgentStep[],
): AgentRunMeta {
  const agentType = event.agentType ?? run?.agentType;
  const name = firstNonEmptyString([
    event.agentName,
    run?.name,
    prev.tool?.title,
    prev.text,
  ]) ?? "Subagent";
  return {
    ...(run?.model ? { model: run.model } : {}),
    name,
    ...(agentType ? { agentType } : {}),
    steps,
  };
}

function firstNonEmptyString(
  values: readonly (string | undefined)[],
): string | undefined {
  for (const value of values) {
    if (value) return value;
  }
  return undefined;
}

function sameAgentRun(a: AgentRunMeta, b: AgentRunMeta): boolean {
  if (a.name !== b.name || a.agentType !== b.agentType || a.model !== b.model)
    return false;
  if (a.steps.length !== b.steps.length) return false;
  return a.steps.every((step, index) => sameAgentStep(step, b.steps[index]));
}

function sameAgentStep(a: AgentStep, b: AgentStep): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.text === b.text &&
    a.toolKind === b.toolKind &&
    a.status === b.status &&
    a.detail === b.detail &&
    samePreview(a.preview, b.preview)
  );
}

function capAgentStepText(value: string): string {
  const text = value.trim();
  if (text.length <= MAX_AGENT_STEP_CHARS) return text;
  return `${text.slice(0, MAX_AGENT_STEP_CHARS)}\u2026`;
}

function findToolIndex(
  session: Session,
  patch: { callId: string; title?: string },
): number {
  if (patch.callId) {
    const byId = session.blocks.findIndex(
      (block) => block.tool?.callId === patch.callId,
    );
    if (byId >= 0) return byId;
  }
  const needle = normalizeLabel(patch.title || "");
  if (!needle) return -1;
  return session.blocks.findIndex((block) => {
    if (block.role !== "tool" || !block.approval || block.tool?.callId) {
      return false;
    }
    return normalizeLabel(block.text || block.tool?.title || "") === needle;
  });
}

function sealLastStream(blocks: Block[]): Block[] {
  let index = blocks.length - 1;
  while (
    index >= 0 &&
    blocks[index].role === "system" &&
    !blocks[index].interjection
  )
    index--;
  const last = blocks[index];
  if (
    !last?.streaming ||
    (last.role !== "assistant" && last.role !== "reasoning")
  ) {
    return blocks.slice();
  }
  const next = blocks.slice();
  if (isBareProseStream(last)) next.splice(index, 1);
  else next[index] = { ...last, streaming: false };
  return next;
}

/**
 * An open assistant message holding nothing but punctuation, such as the bare
 * "." some models send between tool calls. It is dropped rather than sealed.
 */
function isBareProseStream(block: Block): boolean {
  return (
    block.role === "assistant" &&
    !!block.streaming &&
    !hasReadableText(block.text)
  );
}

function displayLabel(
  patch: { title?: string; kind?: string },
  prev?: Block,
): string {
  return (
    preferLabel(patch.title, prev?.tool?.title, prev?.text) ||
    kindTitle(patch.kind ?? prev?.tool?.kind)
  );
}

function finalToolLabel(
  session: Session,
  kind: string | undefined,
  title: string | undefined,
  preview?: ToolPreview,
): string {
  const path = preview?.path
    ? displayPath(preview.path, session.cwd)
    : preview?.fileName;
  return (
    composeToolTitle({
      kind,
      title,
      path,
      query: preview?.query,
      previewKind: preview?.kind,
      cwd: session.cwd,
    }) ||
    title?.trim() ||
    kindTitle(kind)
  );
}

function preferLabel(...parts: (string | undefined)[]): string {
  const filled = parts
    .filter((part): part is string => !!part?.trim())
    .map((part) => part.trim())
    .filter((part) => !isCallId(part));
  const strong = filled.filter((part) => !isWeakToolTitle(part));
  const compactStrong = strong.filter((part) => compactLabel(part) === part);
  compactStrong.sort((a, b) => b.length - a.length);
  if (compactStrong[0]) return compactStrong[0];
  // A long command is still more useful than an earlier "Shell" placeholder.
  if (strong[0]) return strong[0];
  const compact = filled.filter((part) => compactLabel(part) === part);
  compact.sort((a, b) => b.length - a.length);
  return compact[0] ?? filled[0] ?? "";
}

function compactLabel(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  if (trimmed.includes("\n") || trimmed.length > 240) return undefined;
  return trimmed;
}

function kindTitle(kind?: string): string {
  const key = kind?.trim().toLowerCase() ?? "";
  switch (key) {
    case "read":
      return "Read";
    case "edit":
      return "Edit";
    case "delete":
      return "Delete";
    case "move":
      return "Move";
    case "search":
      return "Find";
    case "execute":
    case "shell":
    case "bash":
      return "Shell";
    case "skill":
      return "Skill";
    case "agent":
    case "task":
    case "subagent":
      return "Subagent";
    case "think":
      return "Think";
    case "fetch":
      return "Fetch";
    case "other":
    case "":
      return "Working";
    default:
      return key.replace(/^_/, "").replace(/[_-]+/g, " ");
  }
}

function isCallId(value: string): boolean {
  const text = value.trim();
  return (
    /^(call[-_]?|tool[-_])[a-z0-9_-]+$/i.test(text) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)
  );
}

function finishRole(session: Session, role: Block["role"]): Session {
  return {
    ...session,
    blocks: session.blocks.flatMap((block) => {
      if (block.role !== role || !block.streaming) return [block];
      return isBareProseStream(block) ? [] : [{ ...block, streaming: false }];
    }),
  };
}
