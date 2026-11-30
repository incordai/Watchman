// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import {
  WHITEBOARD_MODE_ORIGIN,
  whiteboardMode,
  whiteboardTurnBlock,
} from "../../features/whiteboard/model/whiteboardMode";
import { sessionWorkCwd } from "../../features/sessions/model/session";
import type { PromptOrigin } from "../../integrations/harness/core/types";
import { withSessionMemory } from "../../features/sessions/model/sessionMemory";
import { beginRun } from "../../features/sessions/model/sessionRunLog";
import {
  BROWSER_SNAPSHOT_ORIGIN,
  takeBrowserNote,
} from "../../features/browser/model/autoSnapshot";
import { CONTINUE_PROMPT } from "../../features/sessions/model/inFlight";
import { inboxAskPrompt } from "../../features/inbox/model/inboxAsk";
import { proxyResearchForTurn } from "../../features/memory/model/proxyResearch";
import { watchmanToolsInstructions } from "../../features/agent-app/model/agentTools";
import { shellPath } from "../../features/orchestration/model/orchestration";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import {
  LIVE_NARRATION_ORIGIN,
  liveNarrationTurnBlock,
} from "../../features/voice/model/workNarration";
import type {
  LiveTurnExecutionContext,
  TurnRunState,
} from "./submitSessionTypes";

type PromptTail = { start: number; origin: PromptOrigin };

function buildOperatorAppBlock(cli: string): string {
  return `\n\n<watchman_app>\nThe user's Operator command enables app access in this thread, including later turns without the command. You can start sessions, list and create project worktrees, choose a new session's checkout, read and continue other project sessions, save unsent drafts, organize session folders, and read or write saved notes through its local CLI. Run \`${cli} --help\` for exact commands and JSON fields, then use it as needed for the user's request. When reading another session, start with its latest two or three user/assistant exchanges. Request older exchanges with nextBefore or a larger excerpt only if needed. The CLI uses a session credential already in your environment; never print it. New sessions inherit this session's permission mode unless runtimeMode is set explicitly. For a new session with a draft, call sessions.start with its prompt and draft:true; do not submit a seed prompt. Sessions you start appear in the user's sidebar without opening; the user opens them when they want. Only set placement right or down, or reveal:true, when the user asks to see a session open or side by side. The returned ID can be used as besideSessionId to split its pane again or moved into a folder immediately. A normal sessions.start submits its prompt but returns after acceptance, so do not wait for that agent to finish before organizing it.\n</watchman_app>`;
}

function isStandardAgentTurn(ctx: LiveTurnExecutionContext, state: TurnRunState): boolean {
  const { v } = ctx;
  return Boolean(
    !v.rawCommand &&
      !state.proposalDraft &&
      !v.current.inboxAsk &&
      !v.current.orchestrationLeadId &&
      !orchestrator.activeRun(v.sessionId),
  );
}

async function appendRegularAgentTails(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  currentText: string,
  tails: PromptTail[],
): Promise<string | null> {
  if (!isStandardAgentTurn(ctx, state)) return currentText;
  const { v, input, gen } = ctx;
  let sendText = currentText;
  if (input.toolsPrimed.current.needs(v.sessionId, v.current.harness)) {
    const exe = await invoke<string>("app_cli_path").catch(() => null);
    if (input.turnGen.current.get(v.sessionId) !== gen) return null;
    if (exe) {
      tails.push({ start: sendText.length, origin: "automated:watchman_instructions" });
      const cli = `${shellPath(exe)} app`;
      sendText += `\n\n${watchmanToolsInstructions(cli, { harness: v.current.harness })}`;
      input.toolsPrimed.current.mark(v.sessionId, v.current.harness);
    }
  }
  const browserNote = takeBrowserNote(v.sessionId);
  if (browserNote) {
    tails.push({ start: sendText.length, origin: BROWSER_SNAPSHOT_ORIGIN });
    sendText += `\n\n${browserNote}`;
  }
  return sendText;
}

function appendModeTails(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  currentText: string,
  tails: PromptTail[],
): string {
  const { v } = ctx;
  let sendText = currentText;
  const whiteboardBlock = whiteboardTurnBlock(whiteboardMode, v.sessionId, Boolean(v.rawCommand));
  if (whiteboardBlock) {
    tails.push({ start: sendText.length, origin: WHITEBOARD_MODE_ORIGIN });
    sendText += whiteboardBlock;
  }
  const narrationBlock = liveNarrationTurnBlock(v.sessionId, {
    rawCommand: Boolean(v.rawCommand),
    whiteboardActive: Boolean(
      whiteboardBlock ||
        state.proposalDraft ||
        v.current.inboxAsk ||
        v.current.orchestrationLeadId ||
        orchestrator.run(v.sessionId),
    ),
  });
  if (narrationBlock) {
    tails.push({ start: sendText.length, origin: LIVE_NARRATION_ORIGIN });
    sendText += narrationBlock;
  }
  return sendText;
}

export async function assembleFinalSendText(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  turnPrompt: string,
  agentMemory: string,
): Promise<{
  sendText: string;
  headLength: number;
  tails: PromptTail[];
} | null> {
  const { v, input, gen } = ctx;
  const effectivePrompt =
    state.wrap && !v.rawCommand ? turnPrompt.trim() || CONTINUE_PROMPT : turnPrompt;
  let sendText = orchestrator.prompt(
    v.sessionId,
    inboxAskPrompt(v.rawCommand ? undefined : v.current.inboxAsk, effectivePrompt),
  );
  const bodyLength = sendText.length;
  sendText = withSessionMemory(sendText, agentMemory);
  const headLength = sendText.length - bodyLength;
  const tails: PromptTail[] = [];

  await beginRun(v.current, sessionWorkCwd(v.current));

  const withRegularTails = await appendRegularAgentTails(ctx, state, sendText, tails);
  if (withRegularTails === null) return null;
  sendText = withRegularTails;

  if (v.operatorMatched) {
    const cli = `${shellPath(await invoke<string>("app_cli_path"))} app`;
    tails.push({ start: sendText.length, origin: "automated:watchman_instructions" });
    sendText += buildOperatorAppBlock(cli);
  }

  sendText = appendModeTails(ctx, state, sendText, tails);

  if (v.options?.research && !v.rawCommand) {
    const researchStart = sendText.length;
    sendText += await proxyResearchForTurn({
      project: v.current.cwd,
      question: v.harnessText,
      onStatus: (text) => {
        if (input.turnGen.current.get(v.sessionId) !== gen) return;
        input.enqueueHarnessEvent(v.sessionId, { type: "status", text });
        input.flushHarnessEvents();
      },
    });
    tails.push({ start: researchStart, origin: "automated:research" });
    if (input.turnGen.current.get(v.sessionId) !== gen) return null;
  }

  return { sendText, headLength, tails };
}
