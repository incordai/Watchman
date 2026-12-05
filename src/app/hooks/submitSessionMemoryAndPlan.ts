// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  HARNESS_TITLE,
  type Attachment,
} from "../../features/sessions/model/session";
import { freshThreadHandoff } from "../../features/sessions/model/memoryHandoff";
import { packetSessionId } from "../../features/sessions/model/sessionPacket";
import { userMessagesAfterHandoff } from "../../features/sessions/model/handoff";
import {
  buildPlanPrompt,
  planTurnPrompt,
} from "../../features/sessions/model/plan";
import { savePlanDecision } from "../../features/sessions/model/planMemory";
import {
  linkedTopicsMemory,
  planMemoryLink,
  sessionMemory,
} from "../../features/sessions/model/sessionMemory";
import { prepareAttachments } from "../../features/sessions/model/attachments";
import { keepTurnAttachments } from "../../features/sessions/model/sessionFiles";
import { preparePrompt } from "../../features/sessions/model/promptPreparation";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import {
  ORCH_CARD_WAIT_STATUS_KEY,
  researchMoreNote,
} from "../../features/orchestration/model/orchestrationPlan";
import { projectMemoryForPlan } from "../../features/orchestration/model/orchestrationMemory";
import {
  openEngineProposal,
  requireEnginePlanning,
} from "../../features/orchestration/engine/engineProposal";
import {
  announceStart,
  folderKind,
} from "../../features/projects/model/startNotice";
import { registerEngineProject } from "../../features/projects/model/engineProjects";
import { ensureOnce, repositoryBlocker } from "../../features/projects/model/projectRepository";
import { roadmapStatus } from "../../features/projects/model/roadmapFlow";
import type {
  LiveTurnExecutionContext,
  TurnRunState,
} from "./submitSessionTypes";

function dropDraftProposalCard(ctx: LiveTurnExecutionContext, state: TurnRunState) {
  const pid = state.proposalId;
  state.proposalDraft = undefined;
  state.proposalId = undefined;
  if (!pid) return;
  ctx.input.setSessions((prev) =>
    prev.map((s) =>
      s.id === ctx.v.sessionId
        ? { ...s, blocks: s.blocks.filter((b) => b.id !== pid) }
        : s,
    ),
  );
}

async function tryAdoptOrResumePausedRun(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): Promise<boolean> {
  const { v, input } = ctx;
  const paused =
    orchestrator.run(v.sessionId)?.status === "paused"
      ? orchestrator.run(v.sessionId)
      : state.proposalDraft
        ? orchestrator.pausedInCheckout(state.workCwd)
        : undefined;
  if (!paused) return false;
  dropDraftProposalCard(ctx, state);
  try {
    await orchestrator.resume(v.sessionId, paused.maxWorkers, { allowCurrentTurn: true });
    return true;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      text: `Could not auto-resume the paused orchestration run (${detail}); continuing turn on the lead.`,
    });
    input.flushHarnessEvents();
    return true;
  }
}

function buildGuidedRepoFixPrompt(originalPrompt: string, repoIssue: string): string {
  return [
    "## Repository Setup Guidance (resolve first, then continue the owner's task)",
    "Watchman tried to create a baseline git commit before launching orchestration workers, and hit this issue:",
    repoIssue,
    "",
    "Do NOT stop or ask the owner to run git commands manually. Fix this directly first:",
    "1. Run `git status` and inspect the exact files or gate issue named above.",
    "2. Remove or exclude junk/unwanted files (such as `.DS_Store` or temp files), move misplaced files into an allowed layout folder (or update `.incord/layout.toml` via `inmem layout ask` if they belong at root), or fix any flagged secret/finding.",
    "3. Commit the clean baseline so `git status` is clean.",
    "4. Immediately continue with the owner's request below.",
    "",
    "## Owner Request",
    originalPrompt,
  ].join("\n");
}

async function openEnginePlanForTurn(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  prompt: string,
): Promise<
  | { kind: "planned"; prompt: string }
  | { kind: "interactive_setup" }
  | { kind: "guided_repo_fix"; prompt: string }
  | null
> {
  const { v, input, gen } = ctx;
  if (!v.stage) {
    const kind = await folderKind(state.workCwd);
    if (input.turnGen.current.get(v.sessionId) !== gen) return null;
    if (kind?.kind === "new") {
      await registerEngineProject(v.current.cwd).catch(() => undefined);
      const view = await roadmapStatus(state.workCwd);
      if (input.turnGen.current.get(v.sessionId) !== gen) return null;
      if (!view?.setupDone || view.milestones.length === 0) {
        dropDraftProposalCard(ctx, state);
        return { kind: "interactive_setup" };
      }
    }
  }
  await requireEnginePlanning(v.current.cwd);
  if (input.turnGen.current.get(v.sessionId) !== gen || !state.proposalDraft) return null;
  // CHECK PROJECT COMMIT BEFORE ADDING ANY ORCHESTRATOR AGENT (the owner, 2026-12-01):
  // Ensure the repository has its initial/baseline commit BEFORE launching the read-only lead or proposing workers.
  // If the baseline commit cannot complete automatically, NEVER hard-block the turn: switch to a writable turn
  // and guide the agent with the exact steps to clean/fix/commit first, then proceed with the owner's request.
  let showedCardWait = false;
  const repoOutcome = await ensureOnce(state.workCwd, undefined, true, (waitingMessage) => {
    showedCardWait = true;
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      key: ORCH_CARD_WAIT_STATUS_KEY,
      text: waitingMessage,
    });
    input.flushHarnessEvents();
  });
  if (input.turnGen.current.get(v.sessionId) !== gen || !state.proposalDraft) return null;
  const repoBlocker = repositoryBlocker(repoOutcome);
  if (repoBlocker) {
    dropDraftProposalCard(ctx, state);
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      key: ORCH_CARD_WAIT_STATUS_KEY,
      text: "Baseline commit needs cleanup before starting workers — guiding the agent to fix and commit it first.",
    });
    input.flushHarnessEvents();
    return {
      kind: "guided_repo_fix",
      prompt: buildGuidedRepoFixPrompt(prompt, repoBlocker),
    };
  }
  if (showedCardWait) {
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      key: ORCH_CARD_WAIT_STATUS_KEY,
      text: "Incord is creating your Go card…",
    });
    input.flushHarnessEvents();
  }
  const opened = await openEngineProposal(state.proposalDraft, prompt);
  if (input.turnGen.current.get(v.sessionId) !== gen) return null;
  state.proposalDraft = opened.proposal;
  if (opened.problems.length) {
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      text: `Planning without part of the project's memory — couldn't read ${opened.problems.join("; ")}`,
    });
    input.flushHarnessEvents();
  }
  return { kind: "planned", prompt: opened.prompt };
}

async function loadProjectMemoryForPlanTurn(
  ctx: LiveTurnExecutionContext,
  prompt: string,
): Promise<string | null> {
  const { v, input, gen } = ctx;
  const found = await projectMemoryForPlan(prompt, v.current.cwd);
  if (input.turnGen.current.get(v.sessionId) !== gen) return null;
  const planFound = found.found;
  if (planFound) {
    input.setSessions((prev) =>
      prev.map((session) =>
        session.id === v.sessionId
          ? { ...session, memoryLink: planMemoryLink(session.memoryLink, planFound) }
          : session,
      ),
    );
  }
  if (found.notInProject) {
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      text: `Planning without memory — ${v.current.cwd} isn't an Incord project, so memory holds nothing for it. Register it with \`incord project add ${v.current.cwd}\`.`,
    });
    input.flushHarnessEvents();
  } else if (found.problems.length) {
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      text: `Planning without part of the project's memory — couldn't read ${found.problems.join("; ")}`,
    });
    input.flushHarnessEvents();
  }
  return found.text;
}

export async function preparePromptAndPlanMemory(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): Promise<{
  prepared: Attachment[];
  prompt: string;
  turnPrompt: string;
  planTurn: boolean;
} | null> {
  const { v, input } = ctx;
  const prepared = await prepareAttachments(
    await keepTurnAttachments(v.sessionId, v.attachments, input.setSessions),
  );
  const prompt =
    v.intent === "build" && v.approvedPlan
      ? buildPlanPrompt(v.approvedPlan.text)
      : await preparePrompt(v.harnessText, {
          harness: v.current.harness,
          sessionId: v.sessionId,
          cwd: state.workCwd,
        });
  if (v.intent === "build" && v.approvedPlan) {
    void savePlanDecision(
      v.approvedPlan.text,
      v.current.cwd,
      v.sessionId,
      v.approvedPlan.id,
    ).catch((error: unknown) =>
      console.error("Could not save the approved plan to memory", error),
    );
  }
  await tryAdoptOrResumePausedRun(ctx, state);
  const planTurn = !state.proposalDraft && v.intent === "plan" && !v.rawCommand;
  if (state.proposalDraft) {
    const enginePlan = await openEnginePlanForTurn(ctx, state, prompt);
    if (enginePlan === null) return null;
    if (enginePlan.kind === "interactive_setup") {
      return { prepared, prompt, turnPrompt: prompt, planTurn: false };
    }
    if (enginePlan.kind === "guided_repo_fix") {
      return { prepared, prompt, turnPrompt: enginePlan.prompt, planTurn: false };
    }
    const researchNote = v.options?.orchestrationResearch
      ? researchMoreNote(v.options.orchestrationResearch)
      : "";
    const turnPrompt = [enginePlan.prompt, researchNote].filter(Boolean).join("\n\n");
    return { prepared, prompt, turnPrompt, planTurn };
  }
  if (planTurn) {
    const planMemory = await loadProjectMemoryForPlanTurn(ctx, prompt);
    if (planMemory === null) return null;
    return { prepared, prompt, turnPrompt: planTurnPrompt(prompt, planMemory), planTurn };
  }
  return { prepared, prompt, turnPrompt: prompt, planTurn };
}

async function primeWorkerTopicMemory(ctx: LiveTurnExecutionContext): Promise<string | null> {
  const { v, input, gen } = ctx;
  input.memoryPrimed.current.mark(v.sessionId, v.current.harness);
  const found = await linkedTopicsMemory(v.current.memoryLink, v.current.cwd, v.current);
  if (input.turnGen.current.get(v.sessionId) !== gen) {
    input.memoryPrimed.current.forget(v.sessionId);
    return null;
  }
  if (found.problems.length) {
    console.info("Worker started with part of its topics' memory", found.problems);
  }
  return found.text;
}

async function primeRegularSessionMemory(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  prompt: string,
): Promise<string | null> {
  const { v, input, gen } = ctx;
  input.memoryPrimed.current.mark(v.sessionId, v.current.harness);
  const found = await sessionMemory(
    prompt,
    v.current,
    Date.now(),
    state.wrap && !v.rawCommand ? packetSessionId(v.current) : undefined,
  );
  if (input.turnGen.current.get(v.sessionId) !== gen) {
    input.memoryPrimed.current.forget(v.sessionId);
    return null;
  }
  if (!found.link && !found.notInProject && found.problems.length) {
    input.memoryPrimed.current.forget(v.sessionId);
  }
  if (found.notice) {
    input.enqueueHarnessEvent(v.sessionId, { type: "status", text: found.notice });
    input.flushHarnessEvents();
  }
  const link = found.link;
  if (link) {
    input.setSessions((prev) =>
      prev.map((session) => (session.id === v.sessionId ? { ...session, memoryLink: link } : session)),
    );
    if (found.problems.length) {
      input.enqueueHarnessEvent(v.sessionId, {
        type: "status",
        text: `Started with part of the project's memory — couldn't read ${found.problems.join("; ")}`,
      });
      input.flushHarnessEvents();
    }
  } else if (found.problems.length) {
    console.info("Session started without memory", found.problems);
  }
  return found.text;
}

function shouldPrimeRegularMemory(ctx: LiveTurnExecutionContext): boolean {
  const { v, input } = ctx;
  if (v.rawCommand || v.current.inboxAsk || v.operatorMatched) return false;
  if (v.current.orchestrationLeadId || orchestrator.activeRun(v.sessionId)) return false;
  return input.memoryPrimed.current.needs(v.sessionId, v.current.harness);
}

async function mergeFreshThreadHandoff(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  agentMemory: string,
): Promise<string | null> {
  const { v, input, gen } = ctx;
  if (!state.wrap || v.rawCommand) return agentMemory;
  const earlier = ctx.queuedHandoff ? userMessagesAfterHandoff(v.current) : [];
  const handed = await freshThreadHandoff({
    cwd: v.current.cwd,
    sessionId: packetSessionId(v.current),
    ...(state.wrap.from !== v.current.harness ? { from: HARNESS_TITLE[state.wrap.from] } : {}),
    ...(state.wrap.note ? { note: state.wrap.note } : {}),
    earlier,
  });
  if (input.turnGen.current.get(v.sessionId) !== gen) return null;
  if (handed.problem) {
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      text: `Couldn't read this session's memory (${handed.problem}); this agent continues without it.`,
    });
    input.flushHarnessEvents();
  }
  return [handed.text, agentMemory].filter(Boolean).join("\n\n");
}

export async function primeTurnMemoryAndHandoff(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  prompt: string,
  planTurn: boolean,
): Promise<string | null> {
  const { v, input, gen } = ctx;
  const announceAllowed =
    !v.rawCommand &&
    !v.current.inboxAsk &&
    !v.current.orchestrationLeadId &&
    !orchestrator.run(v.sessionId);
  if (announceAllowed) {
    await announceStart(
      v.sessionId,
      v.current.cwd,
      v.current.blocks.some((block) => block.role === "assistant"),
      folderKind,
      () => input.turnGen.current.get(v.sessionId) === gen,
    );
    if (input.turnGen.current.get(v.sessionId) !== gen) return null;
  }

  let agentMemory = "";
  const workerNeedsMemory =
    !v.rawCommand &&
    Boolean(v.current.orchestrationLeadId) &&
    input.memoryPrimed.current.needs(v.sessionId, v.current.harness);
  if (state.proposalDraft || planTurn) {
    input.memoryPrimed.current.mark(v.sessionId, v.current.harness);
  } else if (workerNeedsMemory) {
    const primed = await primeWorkerTopicMemory(ctx);
    if (primed === null) return null;
    agentMemory = primed;
  } else if (shouldPrimeRegularMemory(ctx)) {
    const primed = await primeRegularSessionMemory(ctx, state, prompt);
    if (primed === null) return null;
    agentMemory = primed;
  }

  return mergeFreshThreadHandoff(ctx, state, agentMemory);
}
