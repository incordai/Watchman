// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { KeyboardEvent, MutableRefObject, RefObject } from "react";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { consumeDraftCommand } from "../model/draftCommand";
import {
  consumeSessionFolderCommand,
  isSessionFolderCommand,
  runsSessionFolderCommandOnSpace,
} from "../model/sessionFolderCommand";
import { consumeBtwCommand } from "../model/btw";
import { isCompactCommand } from "../model/compact";
import { consumePlanCommand } from "../model/plan";
import { consumeOrchestratorCommand } from "../model/orchestratorCommand";
import { isNativeCommandPrompt, type Skill, type SlashToken } from "../../skills/model/skills";
import { composeInboxMessage, type InboxComposerCard } from "../../inbox/model/githubTasks";
import type { HandoffComposerCard } from "../model/handoff";
import type { NoteComposerCard } from "../../notes";
import { consumeOperatorCommand } from "../model/operatorCommand";
import { draftingRequest, type StageJob } from "../../orchestration/model/orchestrationStage";
import { isAlternateSend } from "../model/followUpSend";
import { IS_MAC } from "../../../platform/tauri/platform";
import type { ProjectFile } from "../../../platform/tauri/fs";
import type {
  Attachment,
  ComposerTurnOptions,
  HarnessId,
} from "../model/session";

export type ComposerSubmitContext = {
  ref: RefObject<HTMLTextAreaElement | null>;
  disabled: boolean;
  worktreeRemoved: boolean;
  busy: boolean;
  steerable: boolean;
  harness: HarnessId;
  hideTopBar: boolean;
  canSaveDraft: boolean;
  draftSelected: boolean;
  planSelected: boolean;
  operatorSelected: boolean;
  orchestrationOff: boolean;
  orchestrationStage: StageJob | null;
  researchSelected: boolean;
  researchAvailable: boolean;
  resendEdited: boolean;
  sessionFolderSelected: boolean;
  inboxCard?: InboxComposerCard;
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  attachmentsRef: MutableRefObject<Attachment[]>;
  borrowedAttachmentIdsRef: MutableRefObject<Set<string>>;
  draftRevisionRef: MutableRefObject<number>;
  pasteGenerationRef: MutableRefObject<number>;
  pasteFlightRef: MutableRefObject<Promise<void> | null>;
  onSaveDraft?: (text: string, attachments: Attachment[]) => boolean | void;
  onBtwCommand?: (text: string, options?: { draft?: boolean }) => boolean | void;
  onPlaceInFolder?: unknown;
  openSessionFolderPicker: () => void;
  onCompactContext?: () => boolean;
  onDraftChange?: (text: string) => void;
  onSubmit: (
    text: string,
    attachments: Attachment[],
    options?: ComposerTurnOptions,
  ) => boolean | void;
  onEditingLastTurnChange?: (editing: boolean) => void;
  restoreDraft: (
    text: string,
    nextAttachments: Attachment[],
    borrowedIds?: ReadonlySet<string>,
  ) => void;
  clearComposerAfterSend: (keepAttachments?: boolean) => void;
  setDraftSelected: (next: boolean) => void;
  setResendEdited: (next: boolean) => void;
};

async function awaitPendingPaste(
  pasteFlightRef: MutableRefObject<Promise<void> | null>,
  pasteGenerationRef: MutableRefObject<number>,
): Promise<boolean> {
  let pending = pasteFlightRef.current;
  const generation = pasteGenerationRef.current;
  while (pending) {
    await pending;
    if (pasteGenerationRef.current !== generation) return false;
    pending = pasteFlightRef.current;
  }
  return true;
}

function trySaveDraftSubmission(value: string, ctx: ComposerSubmitContext): boolean {
  const draftCommand = ctx.canSaveDraft
    ? consumeDraftCommand(value)
    : { text: value, matched: false };
  if (!(ctx.draftSelected || draftCommand.matched) || !ctx.onSaveDraft) return false;
  const files = ctx.attachmentsRef.current;
  if (!draftCommand.text.trim() && files.length === 0) return true;
  const accepted = ctx.onSaveDraft(draftCommand.text, files);
  if (accepted === false || !ctx.ref.current) return true;
  ctx.setDraftSelected(false);
  ctx.clearComposerAfterSend(false);
  return true;
}

function canSendToAsideSheet(ctx: ComposerSubmitContext): boolean {
  return (
    ctx.onBtwCommand != null &&
    ctx.attachmentsRef.current.length === 0 &&
    !ctx.inboxCard &&
    !ctx.noteCard &&
    !ctx.handoffCard
  );
}

function tryAsideSubmission(value: string, spoken: boolean, ctx: ComposerSubmitContext): boolean {
  const btwCommand = consumeBtwCommand(value);
  const spokenAside = spoken && ctx.busy && !ctx.steerable && value.trim() !== "";
  if (!(btwCommand.matched || spokenAside) || !canSendToAsideSheet(ctx)) return false;
  const accepted = ctx.onBtwCommand!(btwCommand.matched ? btwCommand.text : value) !== false;
  if (!accepted) return btwCommand.matched;
  ctx.clearComposerAfterSend(false);
  return true;
}

function trySpecialCommandSubmission(
  value: string,
  spoken: boolean,
  ctx: ComposerSubmitContext,
): { handled: boolean; folderMatched: boolean; folderText: string } {
  if (tryAsideSubmission(value, spoken, ctx)) {
    return { handled: true, folderMatched: false, folderText: value };
  }
  const folderCommand = consumeSessionFolderCommand(value);
  if (folderCommand.matched && ctx.onPlaceInFolder && !ctx.sessionFolderSelected) {
    ctx.openSessionFolderPicker();
    return { handled: true, folderMatched: false, folderText: value };
  }
  if (isCompactCommand(value)) {
    if (ctx.onCompactContext?.() && ctx.ref.current) ctx.clearComposerAfterSend(true);
    return { handled: true, folderMatched: false, folderText: value };
  }
  return { handled: false, folderMatched: folderCommand.matched, folderText: folderCommand.text };
}

function isOrchestrationEligible(text: string, isPlanning: boolean, ctx: ComposerSubmitContext): boolean {
  return (
    !ctx.hideTopBar &&
    !isPlanning &&
    !ctx.operatorSelected &&
    !ctx.resendEdited &&
    !consumeOperatorCommand(text).matched &&
    !isNativeCommandPrompt(text, ctx.harness)
  );
}

function resolveTurnIntentAndStage(
  text: string,
  isPlanning: boolean,
  orchestratorMatched: boolean,
  ctx: ComposerSubmitContext,
) {
  const free = isOrchestrationEligible(text, isPlanning, ctx);
  const stageJob = free ? ctx.orchestrationStage : null;
  const orchestrateByDefault = free && !stageJob && !ctx.orchestrationOff && !orchestratorMatched;
  const intent: ComposerTurnOptions["intent"] = isPlanning
    ? "plan"
    : orchestratorMatched || orchestrateByDefault || stageJob
      ? "orchestrate"
      : "default";
  return { stageJob, orchestrateByDefault, intent };
}

function buildNormalTurnSubmission(
  rawText: string,
  alternate: boolean,
  ctx: ComposerSubmitContext,
) {
  const command = consumePlanCommand(rawText);
  const orchestratorCommand =
    !ctx.hideTopBar && !command.planning
      ? consumeOrchestratorCommand(command.text)
      : { text: command.text, matched: false };
  const text = isNativeCommandPrompt(orchestratorCommand.text, ctx.harness)
    ? orchestratorCommand.text
    : composeInboxMessage(ctx.inboxCard, orchestratorCommand.text);
  const submittedText =
    ctx.operatorSelected && !consumeOperatorCommand(text).matched ? `/operator ${text}` : text;
  const { stageJob, orchestrateByDefault, intent } = resolveTurnIntentAndStage(
    text,
    ctx.planSelected || command.planning,
    orchestratorCommand.matched,
    ctx,
  );
  const options: ComposerTurnOptions = { origin: "owner", intent };
  if (orchestrateByDefault) options.modeDefault = true;
  if (stageJob) options.orchestrationStage = stageJob;
  if (stageJob === "drafting") options.agentPrompt = draftingRequest(text);
  if (ctx.researchSelected && ctx.researchAvailable) options.research = true;
  if (alternate) options.alternateFollowUp = true;
  return { text, submittedText, options };
}

export async function runCompleteComposerSubmit(
  submittedValue: string,
  spoken: boolean,
  alternate: boolean,
  ctx: ComposerSubmitContext,
): Promise<void> {
  if (!(await awaitPendingPaste(ctx.pasteFlightRef, ctx.pasteGenerationRef))) return;
  const value = ctx.ref.current?.value ?? submittedValue;
  if (ctx.disabled || ctx.worktreeRemoved) return;
  if (trySaveDraftSubmission(value, ctx)) return;

  const special = trySpecialCommandSubmission(value, spoken, ctx);
  if (special.handled) return;

  const rawText =
    special.folderMatched && ctx.sessionFolderSelected ? special.folderText : value;
  const { text, submittedText, options } = buildNormalTurnSubmission(rawText, alternate, ctx);
  const files = ctx.attachmentsRef.current;
  if (!text && files.length === 0 && !ctx.noteCard && !ctx.handoffCard) return;

  const resendDraftRevision = ctx.draftRevisionRef.current;
  const resendBorrowedIds = new Set(ctx.borrowedAttachmentIdsRef.current);
  ctx.onDraftChange?.("");
  const accepted = ctx.onSubmit(submittedText, files, {
    ...options,
    ...(ctx.resendEdited
      ? {
          resendEdited: true,
          onResendRejected: ({ providerRewound }) => {
            if (ctx.draftRevisionRef.current !== resendDraftRevision) return;
            ctx.restoreDraft(text, files, resendBorrowedIds);
            ctx.setResendEdited(!providerRewound);
            ctx.onEditingLastTurnChange?.(!providerRewound);
          },
        }
      : {}),
  });
  if (accepted === false) {
    ctx.restoreDraft(text, files);
    return;
  }
  ctx.borrowedAttachmentIdsRef.current.clear();
  ctx.clearComposerAfterSend(false);
}

function handleMentionPickerKeys(
  e: KeyboardEvent<HTMLTextAreaElement>,
  rankedFiles: ProjectFile[],
  mentionActive: number,
  setMentionActive: (updater: (index: number) => number) => void,
  setMention: (next: null) => void,
  pickMention: (file: ProjectFile) => void,
): boolean {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (rankedFiles.length === 0) return true;
    const step = e.key === "ArrowDown" ? 1 : -1;
    setMentionActive((index) => (index + step + rankedFiles.length) % rankedFiles.length);
    return true;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    setMention(null);
    return true;
  }
  if (e.key === "Tab") {
    e.preventDefault();
    const file = rankedFiles[mentionActive];
    if (file) pickMention(file);
    return true;
  }
  if (e.key === "Enter" && !e.shiftKey) {
    const file = rankedFiles[mentionActive];
    if (file) {
      e.preventDefault();
      pickMention(file);
      return true;
    }
    setMention(null);
  }
  return false;
}

function handleSlashPickerKeys(
  e: KeyboardEvent<HTMLTextAreaElement>,
  slash: SlashToken,
  rankedSkills: Skill[],
  skillActive: number,
  setSkillActive: (updater: (index: number) => number) => void,
  setSlash: (next: null) => void,
  pickSkill: (skill: Skill) => void,
): boolean {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (rankedSkills.length === 0) return true;
    const step = e.key === "ArrowDown" ? 1 : -1;
    setSkillActive((index) => (index + step + rankedSkills.length) % rankedSkills.length);
    return true;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    setSlash(null);
    return true;
  }
  if (e.key === "Tab") {
    e.preventDefault();
    const skill = rankedSkills[skillActive];
    if (skill) pickSkill(skill);
    return true;
  }
  if (e.key === "Enter" && !e.shiftKey) {
    const skill = rankedSkills[skillActive];
    if (skill) {
      e.preventDefault();
      pickSkill(skill);
      return true;
    }
    if (!slash.query) {
      e.preventDefault();
      return true;
    }
    setSlash(null);
  }
  return false;
}

function shouldRecallOnArrowUp(
  e: KeyboardEvent<HTMLTextAreaElement>,
  editLastTurnSupported: boolean,
  navigationEmpty: boolean,
): boolean {
  return (
    e.key === "ArrowUp" &&
    editLastTurnSupported &&
    navigationEmpty &&
    e.currentTarget.selectionStart === 0 &&
    e.currentTarget.selectionEnd === 0
  );
}

function tryHandlePrePickerCommandKey(
  e: KeyboardEvent<HTMLTextAreaElement>,
  openSessionFolderPicker: () => void,
  submit: (value: string) => void,
): boolean {
  const text = e.currentTarget.value;
  if (e.key === "Enter" && !e.shiftKey && consumeBtwCommand(text).matched) {
    e.preventDefault();
    submit(text);
    return true;
  }
  if (
    e.key === " " &&
    runsSessionFolderCommandOnSpace({
      text,
      selectionStart: e.currentTarget.selectionStart,
      selectionEnd: e.currentTarget.selectionEnd,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
    })
  ) {
    e.preventDefault();
    openSessionFolderPicker();
    return true;
  }
  return false;
}

export function handleComposerTextareaKeyDown(
  e: KeyboardEvent<HTMLTextAreaElement>,
  ctx: {
    disabled: boolean;
    creatingSkill: boolean;
    mentionOpen: boolean;
    rankedFiles: ProjectFile[];
    mentionActive: number;
    setMentionActive: (updater: (index: number) => number) => void;
    setMention: (next: null) => void;
    pickMention: (file: ProjectFile) => void;
    slash: SlashToken | null;
    rankedSkills: Skill[];
    skillActive: number;
    setSkillActive: (updater: (index: number) => number) => void;
    setSlash: (next: null) => void;
    pickSkill: (skill: Skill) => void;
    openSessionFolderPicker: () => void;
    editLastTurnSupported: boolean;
    navigationEmpty: boolean;
    recallLastTurn: () => void;
    submit: (value: string, spoken?: boolean, alternate?: boolean) => void;
  },
) {
  if (ctx.disabled || isImeComposition(e.nativeEvent) || ctx.creatingSkill) return;
  if (tryHandlePrePickerCommandKey(e, ctx.openSessionFolderPicker, ctx.submit)) return;
  if (
    ctx.mentionOpen &&
    handleMentionPickerKeys(
      e, ctx.rankedFiles, ctx.mentionActive, ctx.setMentionActive, ctx.setMention, ctx.pickMention,
    )
  ) {
    return;
  }
  const text = e.currentTarget.value;
  if (
    e.key === "Enter" &&
    !e.shiftKey &&
    (isCompactCommand(text) || isSessionFolderCommand(text))
  ) {
    e.preventDefault();
    ctx.submit(text);
    return;
  }
  if (
    ctx.slash &&
    handleSlashPickerKeys(
      e, ctx.slash, ctx.rankedSkills, ctx.skillActive, ctx.setSkillActive, ctx.setSlash, ctx.pickSkill,
    )
  ) {
    return;
  }
  if (shouldRecallOnArrowUp(e, ctx.editLastTurnSupported, ctx.navigationEmpty)) {
    e.preventDefault();
    ctx.recallLastTurn();
    return;
  }
  const alternate = isAlternateSend(e, IS_MAC);
  if (alternate || (e.key === "Enter" && !e.shiftKey)) {
    e.preventDefault();
    ctx.submit(text, false, alternate);
  }
}
