// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  canRewindHarnessLastTurn,
  forgetHarnessSession,
  generateHarnessBranchName,
  isLiveHarness,
  pickBackgroundText,
  rewindHarnessLastTurn,
} from "../../integrations/harness";
import {
  HARNESS_TITLE,
  sessionWorkCwd,
} from "../../features/sessions/model/session";
import { writeMemoryHandoff } from "../../features/sessions/model/memoryHandoff";
import { shouldAskOutgoingAgent } from "../../features/sessions/model/handoff";
import { requestOutgoingHandoff } from "../../features/sessions/model/handoffTurn";
import { noteSessionEvent } from "../../features/sessions/data/sessionEvents";
import { notifyReviewChanged } from "../../features/sessions/model/checkpoint";
import { withOrchestrationProposal } from "../../features/orchestration/model/orchestrationPlan";
import { discoverOrchestrationSettings } from "../../features/orchestration/model/orchestrationCatalog";
import {
  createWorktree,
  detachSessionWorktree,
  namedWorktreeBranch,
  renameWorktreeBranch,
  temporaryWorktreeBranchName,
  worktreeGoneMessage,
  worktreePresent,
} from "../../features/source-control/model/worktrees";
import { pathKey } from "../../shared/lib/paths";
import { currentWorkspace } from "../workspaceSessionModel";
import type {
  LiveTurnExecutionContext,
  SubmitSessionInput,
  TurnEventRouter,
  TurnRunState,
  ValidatedSubmitTurn,
} from "./submitSessionTypes";

function scheduleDraftWorktreeBranchRename(
  v: ValidatedSubmitTurn,
  tree: { path: string; branch?: string | null },
  temporaryBranch: string,
  workCwd: string,
  input: SubmitSessionInput,
) {
  const branchMessage = v.harnessText || v.attachments.map((file) => file.name).join(", ");
  const branchText = pickBackgroundText(v.current.harness);
  const naming = branchText
    ? generateHarnessBranchName(
        branchText.harness,
        workCwd,
        branchMessage,
        branchText.model,
        branchText.modelSettings,
      )
    : Promise.resolve(null);
  void naming
    .then(async (fragment) => {
      const branch = fragment ? namedWorktreeBranch(fragment) : null;
      if (!branch) return;
      const renamed = await renameWorktreeBranch(
        v.current.cwd,
        tree.path,
        tree.branch ?? temporaryBranch,
        branch,
      );
      input.setSessions((prev) =>
        prev.map((session) =>
          session.id === v.sessionId && pathKey(sessionWorkCwd(session)) === pathKey(tree.path)
            ? { ...session, branch: renamed.branch ?? undefined }
            : session,
        ),
      );
    })
    .catch(() => undefined);
}

export async function verifyAndPrepareWorktree(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): Promise<void> {
  const { v, input } = ctx;
  const boundTree = v.current.worktreeCwd;
  if (boundTree && !(await worktreePresent(boundTree))) {
    input.setSessions((prev) =>
      prev.map((session) =>
        session.id === v.sessionId
          ? detachSessionWorktree(session, session.cwd, boundTree)
          : session,
      ),
    );
    throw new Error(worktreeGoneMessage(boundTree));
  }
  if (!v.createDraftWorktree) return;

  const temporaryBranch = temporaryWorktreeBranchName();
  const tree = await createWorktree(
    v.current.cwd,
    temporaryBranch,
    v.current.worktreeBase || "HEAD",
    false,
  );
  state.workCwd = tree.path;
  input.workspacePins.current.set(v.sessionId, currentWorkspace(v.current.cwd));
  if (state.proposalDraft) {
    state.proposalDraft = { ...state.proposalDraft, checkoutCwd: tree.path };
  }
  input.setSessions((prev) =>
    prev.map((session) =>
      session.id === v.sessionId
        ? {
            ...session,
            worktreeCwd: tree.path,
            branch: tree.branch ?? undefined,
            workspaceMode: undefined,
            worktreeBase: undefined,
            worktreePreparing: undefined,
          }
        : session,
    ),
  );
  notifyReviewChanged(v.sessionId);
  scheduleDraftWorktreeBranchRename(v, tree, temporaryBranch, state.workCwd, input);
}

export async function discoverTurnProposalSettings(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): Promise<boolean> {
  if (!state.proposalDraft || !state.proposalId) return true;
  const settings = await discoverOrchestrationSettings(
    ctx.v.current.harness,
    ctx.v.current.runtimeMode,
    ctx.v.current.model,
  );
  if (ctx.input.turnGen.current.get(ctx.v.sessionId) !== ctx.gen) return false;
  state.proposalDraft = { ...state.proposalDraft, settings };
  const discovering = state.proposalDraft;
  const proposalId = state.proposalId;
  ctx.input.setSessions((prev) =>
    prev.map((session) =>
      session.id === ctx.v.sessionId
        ? withOrchestrationProposal(session, proposalId, discovering)
        : session,
    ),
  );
  return true;
}

async function awaitIncomingHandoffWrite(ctx: LiveTurnExecutionContext): Promise<boolean> {
  const { v, input, gen } = ctx;
  if (!v.handoffCard) return true;
  const writing = input.handoffWrites.current.get(v.sessionId);
  if (!writing) return true;
  input.handoffWrites.current.delete(v.sessionId);
  const written = await writing;
  if (input.turnGen.current.get(v.sessionId) !== gen) return false;
  if (!written.saved) {
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      text: `The handoff from ${HARNESS_TITLE[v.handoffCard.from]} did not reach memory (${written.reason}); this agent starts from the project's memory without it.`,
    });
    input.flushHarnessEvents();
  }
  return true;
}

export async function prepareTurnHandoffState(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): Promise<boolean> {
  if (!(await awaitIncomingHandoffWrite(ctx))) return false;
  const { v, input, gen } = ctx;
  const pendingSwitch = v.pendingSwitch;
  if (!pendingSwitch) return true;

  if (shouldAskOutgoingAgent(v.current) && isLiveHarness(pendingSwitch.from)) {
    const written = await writeMemoryHandoff({
      cwd: v.current.cwd,
      occasion: "switch",
      providerSessionId: pendingSwitch.fromProviderSessionId,
      ask: (prompt) =>
        requestOutgoingHandoff({
          harness: pendingSwitch.from,
          sessionId: v.sessionId,
          cwd: state.workCwd,
          model: pendingSwitch.fromModel,
          modelSettings: pendingSwitch.fromSettings,
          providerAccountId: pendingSwitch.fromProviderAccountId,
          prompt,
        }),
      current: () => input.turnGen.current.get(v.sessionId) === gen,
    });
    if (input.turnGen.current.get(v.sessionId) !== gen) return false;
    if (!written.saved) {
      input.enqueueHarnessEvent(v.sessionId, {
        type: "status",
        text: `${HARNESS_TITLE[pendingSwitch.from]}'s handoff did not reach memory (${written.reason}); ${HARNESS_TITLE[v.current.harness]} starts from the project's memory without it.`,
      });
      input.flushHarnessEvents();
    }
  }

  void noteSessionEvent({
    sessionId: v.sessionId,
    agent: pendingSwitch.from,
    providerSessionId: pendingSwitch.fromProviderSessionId,
    kind: "handoff",
    payload: {
      from: pendingSwitch.from,
      to: v.current.harness,
      fromModel: pendingSwitch.fromModel,
      toModel: v.current.model,
    },
  });
  await forgetHarnessSession(pendingSwitch.from, v.sessionId);
  if (input.turnGen.current.get(v.sessionId) !== gen) return false;
  input.memoryPrimed.current.forget(v.sessionId);
  input.toolsPrimed.current.forget(v.sessionId);
  state.wrap = { from: pendingSwitch.from };
  return true;
}

async function cleanupAbortedRewind(ctx: LiveTurnExecutionContext, router: TurnEventRouter) {
  const { v, input } = ctx;
  const latest = input.sessionsRef.current.find((session) => session.id === v.sessionId);
  const canForget =
    !latest || (!latest.busy && latest.providerSessionId === v.current.providerSessionId);
  if (canForget) {
    await forgetHarnessSession(v.current.harness, v.sessionId);
    if (latest) {
      input.setSessions((prev) =>
        prev.map((session) =>
          session.id === v.sessionId && session.providerSessionId === v.current.providerSessionId
            ? { ...session, providerSessionId: undefined }
            : session,
        ),
      );
    }
  }
  router.recoverEditedResend();
}

export async function rewindTurnForEditedResend(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  router: TurnEventRouter,
): Promise<boolean> {
  const { v, input, gen } = ctx;
  if (!v.editedResend || !canRewindHarnessLastTurn(v.current.harness)) return true;
  try {
    await rewindHarnessLastTurn({
      harness: v.current.harness,
      sessionId: v.sessionId,
      cwd: state.workCwd,
      model: v.current.model,
      modelSettings: v.current.modelSettings,
      runtimeMode: v.current.runtimeMode,
      ...(v.editedProviderTurnId ? { providerTurnId: v.editedProviderTurnId } : {}),
      onEvent: (event) => {
        if (input.turnGen.current.get(v.sessionId) !== gen) return;
        input.enqueueHarnessEvent(v.sessionId, event);
      },
    });
  } catch (error) {
    input.flushHarnessEvents();
    v.editedResend.reject();
    throw error;
  }
  v.editedResend.markProviderRewound();
  input.flushHarnessEvents();
  if (input.turnGen.current.get(v.sessionId) !== gen) {
    await cleanupAbortedRewind(ctx, router);
    return false;
  }
  return true;
}
