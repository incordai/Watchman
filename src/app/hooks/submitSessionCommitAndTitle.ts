// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  appendUser,
  backgroundTitleTarget,
  generateHarnessTitle,
  isLiveHarness,
  runTitleJob,
  stopStreaming,
  titleFallbackTarget,
} from "../../integrations/harness";
import {
  canReplaceSessionTitle,
  formatSessionTitle,
  HARNESS_LABEL,
  titleFromPrompt,
  type Attachment,
  type Session,
} from "../../features/sessions/model/session";
import {
  appendPreparingHandoff,
  handoffTurnCard,
  pendingHandoff,
} from "../../features/sessions/model/handoff";
import { resolveModel } from "../../features/sessions/model/models";
import { shouldGenerateSessionTitle } from "../../features/sessions/model/sessionTitle";
import { resolveLinkedWorkItem } from "../../features/sessions/model/sessionWorkItem";
import { dequeueQueuedMessage } from "../../features/sessions/model/messageQueue";
import { displayAttachments } from "../../features/sessions/model/attachments";
import { SECOND_OPINION_TITLE } from "../../features/sessions/model/secondOpinion";
import { looksLikeProject } from "../../features/projects/model/recents";
import type { OrchestrationProposal } from "../../features/orchestration/model/orchestrationPlan";
import {
  userTurnCards,
  withPlanBuildTarget,
} from "../workspaceSessionModel";
import type {
  SubmitSessionInput,
  ValidatedSubmitTurn,
} from "./submitSessionTypes";

function resolveVisibleTurnText(
  v: ValidatedSubmitTurn,
  card: ReturnType<typeof handoffTurnCard> | NonNullable<ValidatedSubmitTurn["options"]>["secondOpinion"],
): string {
  if (v.operatorMatched) return v.promptText;
  if (card?.kind === "handoff") return v.submittedText;
  if (card) return SECOND_OPINION_TITLE;
  return v.submittedText;
}

function buildTurnBlockMetadata(
  v: ValidatedSubmitTurn,
  card: ReturnType<typeof handoffTurnCard> | NonNullable<ValidatedSubmitTurn["options"]>["secondOpinion"],
) {
  const baseCards = v.rawCommand ? undefined : userTurnCards(v.noteCard, card);
  return {
    ...baseCards,
    ...(v.ciContext ? { ciContext: v.ciContext } : {}),
    ...(v.operatorMatched ? { watchman: true } : {}),
    ...(v.intent === "plan" || v.intent === "orchestrate" ? { intent: v.intent } : {}),
    ...(v.options?.appRequestId ? { appRequestId: v.options.appRequestId } : {}),
    ...(v.options?.managed ? { internal: true } : {}),
  };
}

export function prepareTurnDisplayAndProposal(v: ValidatedSubmitTurn) {
  const trimmedCwd = v.current.cwd.trim();
  const noProjectFolder = !trimmedCwd || !looksLikeProject(trimmedCwd);
  const proposalId =
    v.intent === "orchestrate" && !noProjectFolder ? crypto.randomUUID() : undefined;
  const proposalDraft: OrchestrationProposal | undefined = proposalId
    ? {
        version: 1,
        leadId: v.sessionId,
        cwd: v.current.cwd,
        checkoutCwd: v.initialWorkCwd,
        request: v.harnessText,
        author: {
          harness: v.current.harness,
          model: v.current.model,
          name: resolveModel(v.current.harness, v.current.model).name,
        },
        settings: { choices: [], maxWorkers: 2 },
        status: "planning",
        title: "Orchestration plan",
        summary: "",
        tasks: [],
        ...(v.stage === "drafting" ? { docsOnly: true } : {}),
      }
    : undefined;

  const isFirstTurn = v.current.blocks.length === 0;
  const placeholderTitle =
    canReplaceSessionTitle(
      v.current.title,
      v.current.harness,
      HARNESS_LABEL[v.current.harness],
    ) || Boolean(v.draftBlock);
  const titleSeed =
    isFirstTurn && !v.current.inboxCard && !v.current.noteCard && placeholderTitle
      ? titleFromPrompt(
          v.operatorMatched ? v.promptText : v.submittedText,
          v.current.harness,
          v.attachments,
        )
      : v.current.title;
  const visible = displayAttachments(v.attachments);
  const card =
    v.options?.secondOpinion ??
    (v.handoffCard ? handoffTurnCard(v.handoffCard) : undefined);
  const visibleText = resolveVisibleTurnText(v, card);
  const cards = buildTurnBlockMetadata(v, card);
  const live = isLiveHarness(v.current.harness);
  const queuedHandoff = live && !v.pendingSwitch ? pendingHandoff(v.current) : null;

  return {
    noProjectFolder,
    proposalId,
    proposalDraft,
    isFirstTurn,
    placeholderTitle,
    titleSeed,
    visible,
    visibleText,
    cards,
    live,
    queuedHandoff,
  };
}

function markApprovedPlanBuilding(session: Session, planId: string): Session {
  return {
    ...session,
    blocks: session.blocks.map((block) =>
      block.id === planId && block.role === "plan"
        ? {
            ...block,
            plan: {
              ...(block.plan ?? { status: "ready" as const }),
              status: "building" as const,
              approvedText: block.text,
            },
          }
        : block,
    ),
  };
}

function appendOfflineHarnessNotice(
  session: Session,
  titled: string,
  visibleText: string,
  visible: Attachment[],
  cards: Record<string, unknown>,
): Session {
  return {
    ...session,
    title: titled,
    pendingSwitch: undefined,
    busy: false,
    blocks: [
      ...session.blocks,
      {
        id: crypto.randomUUID(),
        role: "user",
        text: visibleText,
        ...(visible.length > 0 ? { attachments: visible } : {}),
        ...cards,
      },
      {
        id: crypto.randomUUID(),
        role: "system",
        text: `${session.harness} is not connected yet — install and sign in to that provider, then retry.`,
        notice: "error",
      },
    ],
  };
}

export function commitSubmittedTurnToSession(
  s: Session,
  v: ValidatedSubmitTurn,
  display: ReturnType<typeof prepareTurnDisplayAndProposal>,
): Session {
  if (s.id !== v.sessionId) return s;
  const draftRemoved = v.draftBlock
    ? { ...s, blocks: s.blocks.filter((block) => block.id !== v.draftBlock!.id) }
    : s;
  const selected = v.options?.buildTarget
    ? withPlanBuildTarget(draftRemoved, v.options.buildTarget)
    : draftRemoved;
  const titled = display.isFirstTurn ? display.titleSeed : selected.title;
  const keepCards = Boolean(v.rawCommand || v.options?.ciRepair);
  let next: Session = {
    ...selected,
    providerAccountId: v.providerAccountId,
    usageLimit: undefined,
    worktreePreparing: v.createDraftWorktree ? true : selected.worktreePreparing,
    inboxCard: keepCards ? s.inboxCard : undefined,
    noteCard: keepCards ? s.noteCard : undefined,
    handoffCard: keepCards ? s.handoffCard : undefined,
  };
  if (v.editedResend) next = v.editedResend.replace(next);
  if (v.approvedPlan && v.intent === "build") {
    next = markApprovedPlanBuilding(next, v.approvedPlan.id);
  }
  if (v.options?.queuedMessageId) {
    next = dequeueQueuedMessage(next, v.options.queuedMessageId);
  }
  if (!display.live) {
    return appendOfflineHarnessNotice(
      next,
      titled,
      display.visibleText,
      display.visible,
      display.cards,
    );
  }
  if (v.pendingSwitch) {
    const sealed = stopStreaming({ ...next, title: titled, pendingSwitch: undefined });
    return appendUser(
      appendPreparingHandoff(sealed, v.pendingSwitch.from, next.harness),
      display.visibleText,
      display.visible,
      display.cards,
    );
  }
  return appendUser({ ...next, title: titled }, display.visibleText, display.visible, display.cards);
}

export function launchBackgroundTitleGeneration(opts: {
  v: ValidatedSubmitTurn;
  live: boolean;
  isFirstTurn: boolean;
  placeholderTitle: boolean;
  titleSeed: string;
  gen: number;
  workCwd: string;
  input: SubmitSessionInput;
}) {
  const { v, live, isFirstTurn, placeholderTitle, titleSeed, gen, workCwd, input } = opts;
  if (!live) return;
  const generateTitle = shouldGenerateSessionTitle(
    isFirstTurn,
    placeholderTitle,
    v.options?.refreshTitle,
  );
  if (!generateTitle && !isFirstTurn) return;
  const titleMessage = v.harnessText || v.attachments.map((file) => file.name).join(", ");
  const titleTarget = backgroundTitleTarget(v.current.harness, v.providerAccountId);
  const generating = generateTitle
    ? runTitleJob(
        titleTarget,
        titleFallbackTarget(v.current.harness, v.providerAccountId),
        (target) =>
          generateHarnessTitle(target.harness, {
            sessionId: v.sessionId,
            cwd: workCwd,
            message: titleMessage,
            providerAccountId: target.providerAccountId,
            model: target.model,
            modelSettings: target.modelSettings,
          }),
      )
    : Promise.resolve(null);

  void generating
    .then(async (generated) => {
      if (v.options?.refreshTitle && !isFirstTurn && input.turnGen.current.get(v.sessionId) !== gen) {
        return;
      }
      const linkedWorkItem = await resolveLinkedWorkItem(
        titleMessage,
        workCwd,
        generated?.workItem ?? null,
      );
      if (!generated && !linkedWorkItem) return;
      input.setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== v.sessionId) return s;
          let next = s;
          if (
            generated &&
            (v.options?.refreshTitle || canReplaceSessionTitle(s.title, s.harness, titleSeed))
          ) {
            next = { ...next, title: formatSessionTitle(s.harness, generated.title) };
          }
          if (linkedWorkItem && !next.linkedWorkItem) {
            next = { ...next, linkedWorkItem };
          }
          return next;
        }),
      );
    })
    .catch(() => undefined);
}
