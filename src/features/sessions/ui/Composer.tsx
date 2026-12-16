// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { resizeComposer } from "../model/composerResize";
import { stopSpeaking } from "../../voice/model/speech";
import { recordUserVoiceContext } from "../../voice/model/haruVoiceFilter";
import type { Attachment } from "../model/session";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { ComposerRunner } from "./ComposerRunner";
import { isWorkspaceModeShortcut } from "../../workspace/ui/WorkspacePicker";
import { projectKey } from "../../../shared/lib/paths";
import { useTabGroupLogos } from "../../projects/hooks/useTabGroupLogos";
import { resolveTabGroupLogo } from "../../workspace/model/tabGroups";
import type { StageJob } from "../../orchestration/model/orchestrationStage";
import { consumeSessionFolderCommand } from "../model/sessionFolderCommand";
import type { ComposerProps } from "./composerTypes";
import { ComposerAction, ComposerHighlight } from "./ComposerMessageQueue";
import { ComposerTopBar } from "./ComposerTopBar";
import { ComposerPlusAndModePills } from "./ComposerPlusMenu";
import {
  useComposerAttachments,
  useComposerFileDrop,
} from "./useComposerFileDropAndPaste";
import { useComposerMentionsAndSkills } from "./useComposerMentionsAndSkills";
import {
  handleComposerTextareaKeyDown,
  runCompleteComposerSubmit,
} from "./composerSubmitAndKeys";
import {
  useComposerDraftLifecycle,
  useComposerModeAndRunnerState,
  useComposerRecallAndDictation,
  useComposerWorktreeSync,
} from "./useComposerDraftAndModes";
import {
  ComposerContextCardsAndChips,
  ComposerFloatingPickers,
  ComposerModelAndSendToolbar,
  ComposerPreBoxNotices,
} from "./ComposerFloatingPanels";

export { ComposerAction };

function resolveComposerPlaceholder(
  worktreeRemoved: boolean,
  hasInboxCard: boolean,
  hasNoteCard: boolean,
  hasHandoffCard: boolean,
  placeholder?: string,
): string {
  if (worktreeRemoved) return "Select a branch or worktree to continue…";
  if (hasInboxCard) return "Add a note, or send to start…";
  if (hasNoteCard) return "Add a message, or send…";
  if (hasHandoffCard) return "Add context, or send to continue…";
  return placeholder ?? "Ask, build, / for commands, @ for references... ";
}

function composerBoxBorderClass(resendEdited: boolean, fileDrag: boolean): string {
  const base = resendEdited
    ? "edit-last-turn-composer rounded-lg"
    : "rounded-lg border-content/10 has-focus:border-content/20";
  const drag = fileDrag
    ? "border-accent/60"
    : resendEdited
      ? ""
      : "border-content/10 has-focus:border-content/20";
  return `relative z-10 border bg-content/[0.04] ${base} ${drag}`;
}

function useComposerSubmitController(opts: {
  props: ComposerProps;
  ref: React.RefObject<HTMLTextAreaElement | null>;
  att: ReturnType<typeof useComposerAttachments>;
  ms: ReturnType<typeof useComposerMentionsAndSkills>;
  modes: ReturnType<typeof useComposerModeAndRunnerState>;
  recall: ReturnType<typeof useComposerRecallAndDictation>;
  draftRevisionRef: React.MutableRefObject<number>;
  pasteGenerationRef: React.MutableRefObject<number>;
  pasteFlightRef: React.MutableRefObject<Promise<void> | null>;
  setDraft: (next: string) => void;
  syncHasValue: (text: string, files: Attachment[]) => void;
}) {
  const {
    props, ref, att, ms, modes, recall,
    draftRevisionRef, pasteGenerationRef, pasteFlightRef, setDraft, syncHasValue,
  } = opts;
  const submitLockRef = useRef(false);

  const clearComposerAfterSend = (keepAttachments = false) => {
    pasteGenerationRef.current += 1;
    if (ref.current) {
      ref.current.value = "";
      ref.current.style.height = "auto";
    }
    setDraft("");
    props.onDraftChange?.("");
    if (!keepAttachments) {
      att.attachmentsRef.current = [];
      att.setAttachments([]);
    }
    recall.setResendEdited(false);
    props.onEditingLastTurnChange?.(false);
    modes.setPlanSelected(false);
    modes.setOperatorSelected(false);
    modes.setOrchestrationStage(null);
    modes.setResearchSelected(false);
    ms.setSessionFolderSelected(false);
    ms.setSessionFolderOpen(false);
    modes.setPlusOpen(false);
    ms.setSlash(null);
    ms.setMention(null);
    ms.setCreatingSkill(false);
    ms.setCreateError(null);
    att.setPasteError(null);
    syncHasValue("", keepAttachments ? att.attachmentsRef.current : []);
  };

  return (value: string, spoken = false, alternate = false) => {
    if (props.disabled || props.worktreeRemoved || submitLockRef.current) return;
    if (att.attachmentsRef.current.some((file) => file.reading)) {
      att.setPasteError("Still reading the attached files on this computer. Send again in a moment.");
      return;
    }
    stopSpeaking();
    recordUserVoiceContext(value, props.voiceScope ?? props.sessionId ?? "composer");
    submitLockRef.current = true;
    void runCompleteComposerSubmit(value, spoken, alternate, {
      ref,
      disabled: props.disabled ?? false,
      worktreeRemoved: props.worktreeRemoved ?? false,
      busy: props.busy ?? false,
      steerable: props.steerable ?? false,
      harness: props.harness,
      hideTopBar: props.hideTopBar ?? false,
      canSaveDraft: props.canSaveDraft ?? false,
      draftSelected: modes.draftSelected,
      planSelected: modes.planSelected,
      operatorSelected: modes.operatorSelected,
      orchestrationOff: modes.orchestrationOff,
      orchestrationStage: modes.orchestrationStage,
      researchSelected: modes.researchSelected,
      researchAvailable: modes.researchAvailable,
      resendEdited: recall.resendEdited,
      sessionFolderSelected: ms.sessionFolderSelected,
      inboxCard: props.inboxCard,
      noteCard: props.noteCard,
      handoffCard: props.handoffCard,
      attachmentsRef: att.attachmentsRef,
      borrowedAttachmentIdsRef: att.borrowedAttachmentIdsRef,
      draftRevisionRef,
      pasteGenerationRef,
      pasteFlightRef,
      onSaveDraft: props.onSaveDraft,
      onBtwCommand: props.onBtwCommand,
      onPlaceInFolder: props.onPlaceInFolder,
      openSessionFolderPicker: ms.openSessionFolderPicker,
      onCompactContext: props.onCompactContext,
      onDraftChange: props.onDraftChange,
      onSubmit: props.onSubmit,
      onEditingLastTurnChange: props.onEditingLastTurnChange,
      restoreDraft: recall.restoreDraft,
      clearComposerAfterSend,
      setDraftSelected: modes.setDraftSelected,
      setResendEdited: recall.setResendEdited,
    }).finally(() => {
      submitLockRef.current = false;
    });
  };
}

function useComposerInstance(p: ComposerProps) {
  const enabled = p.enabled ?? true;
  const disabled = p.disabled ?? false;
  const cwd = p.cwd ?? "~";
  const hideTopBar = p.hideTopBar ?? false;
  const busy = p.busy ?? false;
  const ref = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const draftRevisionRef = useRef(0);
  const pasteGenerationRef = useRef(0);
  const pasteFlightRef = useRef<Promise<void> | null>(null);
  const [draft, setDraft] = useState(p.initialDraft ?? "");
  const hasContextCard = !!p.inboxCard || !!p.noteCard || !!p.handoffCard;
  const [hasValue, setHasValue] = useState(() => (p.initialDraft ?? "").trim().length > 0 || hasContextCard);
  const syncHasValue = useCallback(
    (text: string, files: Attachment[]) => setHasValue(text.trim().length > 0 || files.length > 0 || hasContextCard),
    [hasContextCard],
  );
  const resolvedWorktreeBase = useComposerWorktreeSync({
    executionCwd: p.executionCwd, branch: p.branch, enabled, busy,
    draftWorkspace: p.draftWorkspace ?? false, workspaceMode: p.workspaceMode,
    worktreeBase: p.worktreeBase, autoWorktree: p.autoWorktree ?? false,
    onWorktreeBaseChange: p.onWorktreeBaseChange, onWorkspaceModeChange: p.onWorkspaceModeChange,
  });
  const att = useComposerAttachments({
    harness: p.harness, ref, syncHasValue, draftRevisionRef, pasteGenerationRef, pasteFlightRef,
  });
  useEffect(() => {
    syncHasValue(ref.current?.value ?? "", att.attachmentsRef.current);
  }, [hasContextCard, syncHasValue]);
  const fileDrag = useComposerFileDrop({
    boxRef, enabled, disabled, attachmentsSupported: att.attachmentsSupported, addAttachments: att.addAttachments,
  });
  const ms = useComposerMentionsAndSkills({
    ref, enabled, harness: p.harness, cwd, executionCwd: p.executionCwd, sessionId: p.sessionId, hideTopBar,
    canSaveDraft: p.canSaveDraft ?? false, hasSaveDraftHandler: !!p.onSaveDraft, draft, hasContextCard,
    attachmentsRef: att.attachmentsRef, draftRevisionRef, setDraft, syncHasValue,
    onDraftChange: p.onDraftChange, onBtwCommand: p.onBtwCommand, onPlaceInFolder: p.onPlaceInFolder, onOpenFile: p.onOpenFile,
  });
  const modes = useComposerModeAndRunnerState({
    enabled, busy, harness: p.harness, sessionId: p.sessionId, hideTopBar,
    hasPlusMenu: !!p.plusMenu, leadModel: p.leadModel ?? null, leadingMode: ms.leadingMode, onModelChange: p.onModelChange,
  });
  const resetOverlays = useCallback(() => {
    modes.setDraftSelected(false); modes.setPlanSelected(false); ms.setSessionFolderSelected(false);
    ms.setSessionFolderOpen(false); modes.setPlusOpen(false); ms.setSlash(null); ms.setMention(null);
    ms.setCreatingSkill(false); ms.setCreateError(null);
  }, []);
  const exitEditOverlays = useCallback(() => {
    modes.setPlusOpen(false); ms.setSlash(null); ms.setMention(null);
  }, []);
  const { syncHighlightScroll } = useComposerDraftLifecycle({
    ref, highlightRef, enabled, focused: p.focused, disabled, busy, focusToken: p.focusToken, question: p.question,
    initialDraft: p.initialDraft, draft, draftResetToken: p.draftResetToken, quoteRequest: p.quoteRequest,
    attachmentsRef: att.attachmentsRef, draftRevisionRef, pasteGenerationRef,
    setDraft, syncHasValue, addAttachments: att.addAttachments,
    onDraftChange: p.onDraftChange, onQuoteRequestConsumed: p.onQuoteRequestConsumed, onResetOverlays: resetOverlays,
  });
  const recall = useComposerRecallAndDictation({
    ref, sessionId: p.sessionId, editLastTurnSupported: p.editLastTurnSupported ?? false,
    lastTurnRecall: p.lastTurnRecall ?? null, skillNames: ms.skillNames,
    attachmentsRef: att.attachmentsRef, borrowedAttachmentIdsRef: att.borrowedAttachmentIdsRef,
    draftRevisionRef, pasteGenerationRef, setDraft, setAttachments: att.setAttachments,
    syncHasValue, syncTokensFromTextarea: ms.syncTokensFromTextarea,
    onDraftChange: p.onDraftChange, onEditingLastTurnChange: p.onEditingLastTurnChange,
    onRecallLastTurnReady: p.onRecallLastTurnReady, onExitEditOverlays: exitEditOverlays,
  });
  const submit = useComposerSubmitController({
    props: p, ref, att, ms, modes, recall, draftRevisionRef, pasteGenerationRef, pasteFlightRef, setDraft, syncHasValue,
  });
  return { ref, boxRef, plusRef, highlightRef, draftRevisionRef, draft, setDraft, hasValue, hasContextCard, syncHasValue, resolvedWorktreeBase, att, fileDrag, ms, modes, recall, syncHighlightScroll, submit };
}

type ComposerInstance = ReturnType<typeof useComposerInstance>;

function ComposerEditorSurface({ p, c }: { p: ComposerProps; c: ComposerInstance }) {
  const disabled = p.disabled ?? false;
  const navigationEmpty = c.draft.length === 0 && c.att.attachments.length === 0 && !c.hasContextCard;
  return (
    <div className="relative">
      <div
        ref={c.highlightRef}
        aria-hidden
        style={{ textIndent: c.ms.modeIndent }}
        className="composer-highlight pointer-events-none absolute inset-0 max-h-40 overflow-hidden whitespace-pre-wrap wrap-break-word px-3 py-3 font-sans text-sm leading-5.5 text-content"
      >
        <ComposerHighlight
          text={c.draft}
          mode={c.ms.leadingMode}
          names={c.ms.skillNames}
          mentions={c.ms.mentionIndex.labels}
        />
      </div>
      <textarea
        ref={c.ref}
        data-composer-empty={navigationEmpty ? "true" : undefined}
        style={{ textIndent: c.ms.modeIndent }}
        rows={1}
        spellCheck={false}
        defaultValue={p.initialDraft}
        placeholder={resolveComposerPlaceholder(
          p.worktreeRemoved ?? false, !!p.inboxCard, !!p.noteCard, !!p.handoffCard, p.placeholder,
        )}
        aria-label={p.inputAriaLabel}
        disabled={disabled}
        className="composer-field scrollbar-none relative max-h-40 w-full resize-none overflow-x-hidden whitespace-pre-wrap wrap-break-word bg-transparent px-3 py-3 font-sans text-sm leading-5.5 outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap"
        onFocus={p.onFocus}
        onKeyDown={(e) =>
          handleComposerTextareaKeyDown(e, {
            disabled,
            creatingSkill: c.ms.creatingSkill,
            mentionOpen: c.ms.mentionOpen,
            rankedFiles: c.ms.rankedFiles,
            mentionActive: c.ms.mentionActive,
            setMentionActive: c.ms.setMentionActive,
            setMention: c.ms.setMention,
            pickMention: c.ms.pickMention,
            slash: c.ms.slash,
            rankedSkills: c.ms.rankedSkills,
            skillActive: c.ms.skillActive,
            setSkillActive: c.ms.setSkillActive,
            setSlash: c.ms.setSlash,
            pickSkill: c.ms.pickSkill,
            openSessionFolderPicker: c.ms.openSessionFolderPicker,
            editLastTurnSupported: p.editLastTurnSupported ?? false,
            navigationEmpty,
            recallLastTurn: c.recall.recallLastTurn,
            submit: c.submit,
          })
        }
        onPaste={c.att.onPaste}
        onScroll={(e) => c.syncHighlightScroll(e.currentTarget)}
        onClick={(e) => c.ms.syncTokensFromTextarea(e.currentTarget)}
        onKeyUp={(e) => c.ms.syncTokensFromTextarea(e.currentTarget)}
        onSelect={(e) => c.ms.syncTokensFromTextarea(e.currentTarget)}
        onInput={(e) => {
          const el = e.currentTarget;
          if (c.ms.enterBtwFromPrefix(el)) return;
          resizeComposer(el);
          c.draftRevisionRef.current += 1;
          c.setDraft(el.value);
          c.att.setPasteError(null);
          if (c.ms.sessionFolderSelected && !consumeSessionFolderCommand(el.value).matched) {
            c.ms.setSessionFolderSelected(false);
          }
          c.syncHasValue(el.value, c.att.attachments);
          c.ms.syncTokensFromTextarea(el);
        }}
      />
    </div>
  );
}

/**
 * Topic: composer toolbar and activeCli sync
 * Bottom composer action bar wiring attachment triggers, mode toggles, and the model/send toolbar.
 */
function ComposerActionBar({ p, c, refocus }: { p: ComposerProps; c: ComposerInstance; refocus: () => void }) {
  const compact = p.compact ?? false;
  const pickStage = (job: StageJob) => {
    c.modes.setOrchestrationStage(c.modes.orchestrationStage === job ? null : job);
    c.modes.setOrchestrationOff(false);
    c.modes.setPlanSelected(false);
    c.modes.setOperatorSelected(false);
    c.modes.setDraftSelected(false);
    c.modes.setResearchSelected(false);
    c.modes.setPlusOpen(false);
    refocus();
  };
  return (
    <div className="flex items-center gap-1 px-2 pb-2">
      <ComposerPlusAndModePills
        plusRef={c.plusRef}
        compact={compact}
        plusOpen={c.modes.plusOpen}
        plusMenu={p.plusMenu}
        plusLabel={p.plusLabel}
        plusChip={p.plusChip}
        attachmentsSupported={c.att.attachmentsSupported}
        attachFromPicker={c.att.attachFromPicker}
        actions={{
          hideTopBar: p.hideTopBar ?? false, sessionId: p.sessionId, harness: p.harness, model: p.model,
          draftWorkspace: p.draftWorkspace ?? false, modelHarnessAvailable: p.modelHarnessAvailable,
          onModelChange: p.onModelChange, stageRows: c.modes.stageRows,
          orchestrationActive: c.modes.orchestrationActive, orchestrationStage: c.modes.orchestrationStage,
          planActive: c.modes.planActive, operatorActive: c.modes.operatorActive, draftActive: c.modes.draftActive,
          researchSelected: c.modes.researchSelected, researchAvailable: c.modes.researchAvailable,
          canSaveDraft: p.canSaveDraft ?? false, hasSaveDraftHandler: !!p.onSaveDraft,
          whiteboardKey: c.modes.whiteboardKey, whiteboardOn: c.modes.whiteboardOn, pickStage,
          setOrchestrationStage: c.modes.setOrchestrationStage, setOrchestrationOff: c.modes.setOrchestrationOff,
          setPlanSelected: c.modes.setPlanSelected, setOperatorSelected: c.modes.setOperatorSelected,
          setDraftSelected: c.modes.setDraftSelected, setResearchSelected: c.modes.setResearchSelected,
          setPlusOpen: c.modes.setPlusOpen, clearLeadingMode: c.recall.clearLeadingMode, onRefocus: refocus,
        }}
      />
      {p.toolbarAfterPlus}
      <ComposerModelAndSendToolbar
        harness={p.harness} model={p.model} modelSettings={p.modelSettings ?? {}}
        providerAccountId={p.providerAccountId}
        allowedModelHarnesses={p.allowedModelHarnesses} modelHarnessAvailable={p.modelHarnessAvailable}
        syncActiveCli={p.syncActiveCli !== false}
        cwd={p.cwd ?? "~"} executionCwd={p.executionCwd} sessionId={p.sessionId} voiceScope={p.voiceScope}
        controlsBeside={c.modes.controlsBeside} hotkeys={p.hotkeys ?? false} enabled={p.enabled ?? true}
        compact={compact} runtimeMode={p.runtimeMode} busy={p.busy ?? false} disabled={p.disabled ?? false}
        worktreeRemoved={p.worktreeRemoved ?? false} hasValue={c.hasValue}
        allowBusySubmit={p.allowBusySubmit ?? true} draftActive={c.modes.draftActive}
        steerable={p.steerable ?? false} alternateHeld={c.modes.alternateHeld}
        planActive={c.modes.planActive} operatorActive={c.modes.operatorActive}
        leadingMode={c.ms.leadingMode} resendEdited={c.recall.resendEdited}
        onModelChange={p.onModelChange} onProviderAccountChange={p.onProviderAccountChange}
        onModelSettingsChange={p.onModelSettingsChange}
        onRuntimeModeChange={p.onRuntimeModeChange} onRefocus={refocus}
        exitEditMode={c.recall.exitEditMode} insertDictation={c.recall.insertDictation}
        submitCurrent={(spoken = false, alternate = false) =>
          c.submit(c.ref.current?.value ?? "", spoken, alternate)
        }
        readDraft={() => c.ref.current?.value ?? ""}
        clearDraft={() => {
          if (c.ref.current) {
            c.ref.current.value = "";
            c.ref.current.style.height = "auto";
          }
          c.setDraft("");
          p.onDraftChange?.("");
          c.syncHasValue("", c.att.attachmentsRef.current);
        }}
        onVoiceAside={p.onVoiceAside} onStop={p.onStop}
        actionsBeforeVoice={p.actionsBeforeVoice}
        workingAgents={p.workingAgents} onStopAgents={p.onStopAgents}
      />
    </div>
  );
}

function canToggleWorkspaceModeFromKey(p: ComposerProps, e: KeyboardEvent<HTMLDivElement>): boolean {
  return Boolean(
    !p.disabled && p.draftWorkspace && p.onWorkspaceModeChange && (p.enabled ?? true) &&
      !p.busy && !isImeComposition(e.nativeEvent) && isWorkspaceModeShortcut(e),
  );
}

function resolveVoiceHelpPage(voiceHelpPageId: string | null | undefined, hideTopBar: boolean): string | null {
  if (voiceHelpPageId !== undefined) return voiceHelpPageId;
  return hideTopBar ? null : "composer";
}

function ComposerBoxFrame({
  p,
  c,
  cwd,
  hideTopBar,
  enabled,
  busy,
  projectLogoPath,
  resolvedVoiceHelpPageId,
  refocus,
}: {
  p: ComposerProps;
  c: ComposerInstance;
  cwd: string;
  hideTopBar: boolean;
  enabled: boolean;
  busy: boolean;
  projectLogoPath?: string;
  resolvedVoiceHelpPageId: string | null;
  refocus: () => void;
}) {
  return (
    <div
      ref={c.boxRef}
      data-composer-box
      data-composer-editing={c.recall.resendEdited ? "" : undefined}
      className={composerBoxBorderClass(c.recall.resendEdited, c.fileDrag)}
    >
      {c.fileDrag ? (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-lg bg-accent/8 text-[12px] text-content/70">
          Drop files to attach
        </div>
      ) : null}
      <ComposerTopBar
        hideTopBar={hideTopBar} hideProjectPicker={Boolean(p.hideProjectPicker)}
        hideBranchPicker={Boolean(p.hideBranchPicker)} resolvedVoiceHelpPageId={resolvedVoiceHelpPageId}
        cwd={cwd} executionCwd={p.executionCwd} branch={p.branch} recents={p.recents ?? []}
        projectLogoPath={projectLogoPath} enabled={enabled} busy={busy}
        draftWorkspace={Boolean(p.draftWorkspace)} workspaceMode={p.workspaceMode}
        resolvedWorktreeBase={c.resolvedWorktreeBase} worktreeRemoved={Boolean(p.worktreeRemoved)}
        cache={p.cache ?? null} context={p.context} compactSupported={Boolean(p.compactSupported)}
        attachmentsSupported={c.att.attachmentsSupported} onUploadFile={c.att.attachFromPicker} onUploadPreset={c.att.attachFromPreset}
        onCwdChange={p.onCwdChange} onNewTerminal={p.onNewTerminal} onBranchChange={p.onBranchChange}
        onWorktreeChange={p.onWorktreeChange} onWorkspaceModeChange={p.onWorkspaceModeChange}
        onWorktreeBaseChange={p.onWorktreeBaseChange} onManageWorktrees={p.onManageWorktrees}
        onCompactContext={p.onCompactContext} onRefocus={refocus}
      />
      <ComposerContextCardsAndChips
        attachments={c.att.attachments} removeAttachment={c.att.removeAttachment} pasteError={c.att.pasteError}
        inboxCard={p.inboxCard} onInboxCardDismiss={p.onInboxCardDismiss}
        noteCard={p.noteCard} onNoteCardDismiss={p.onNoteCardDismiss}
        handoffCard={p.handoffCard} onHandoffCardDismiss={p.onHandoffCardDismiss}
      />
      <ComposerEditorSurface p={p} c={c} />
      <ComposerActionBar p={p} c={c} refocus={refocus} />
    </div>
  );
}

export function Composer(p: ComposerProps) {
  const c = useComposerInstance(p);
  const cwd = p.cwd ?? "~";
  const hideTopBar = Boolean(p.hideTopBar);
  const enabled = p.enabled !== false;
  const busy = Boolean(p.busy);
  const disabled = Boolean(p.disabled);
  const projectLogoPath = resolveTabGroupLogo(projectKey(cwd), useTabGroupLogos());
  const resolvedVoiceHelpPageId = resolveVoiceHelpPage(p.voiceHelpPageId, hideTopBar);
  const refocus = () => c.ref.current?.focus();

  const onComposerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!canToggleWorkspaceModeFromKey(p, e)) return;
    e.preventDefault();
    e.stopPropagation();
    const isCurrent = (p.workspaceMode ?? "current") === "current";
    if (isCurrent && !c.resolvedWorktreeBase) return;
    p.onWorkspaceModeChange!(isCurrent ? "worktree" : "current", isCurrent ? c.resolvedWorktreeBase : undefined);
    refocus();
  };

  const showRunner = c.modes.runnerLive && c.modes.runnerEnabled && p.runnerGame !== false && !c.modes.handsFree;

  return (
    <div
      data-composer
      className={`relative shrink-0 ${p.compact ? "" : "p-1.5 pt-0"}`}
      onMouseDown={disabled ? undefined : p.onFocus}
      onKeyDownCapture={disabled ? undefined : onComposerKeyDown}
    >
      <ComposerPreBoxNotices
        question={p.question} onQuestionReply={p.onQuestionReply} onQuestionInteraction={p.onQuestionInteraction}
        usageLimit={p.usageLimit} harness={p.harness} providerAccountId={p.providerAccountId}
        onUsageLimitResume={p.onUsageLimitResume} onUsageLimitResumeAtReset={p.onUsageLimitResumeAtReset}
        onUsageLimitDismiss={p.onUsageLimitDismiss} onUsageLimitAccountChange={p.onUsageLimitAccountChange}
        queuedMessages={p.queuedMessages ?? []} queueStatus={p.queueStatus}
        onDeleteQueuedMessage={p.onDeleteQueuedMessage} onEditQueuedMessage={p.onEditQueuedMessage}
        onQueuedMessageEditingChange={p.onQueuedMessageEditingChange}
        onSteerQueuedMessage={p.onSteerQueuedMessage} onResumeQueue={p.onResumeQueue}
      >
        {p.children}
      </ComposerPreBoxNotices>
      <div className="relative overflow-visible">
        <ComposerFloatingPickers
          textareaRef={c.ref} attachmentsRef={c.att.attachmentsRef} executionCwd={p.executionCwd}
          sessionFolderOpen={c.ms.sessionFolderOpen} sessionFolders={c.ms.sessionFolders}
          skillPickerOpen={c.ms.skillPickerOpen} rankedSkills={c.ms.rankedSkills} slash={c.ms.slash}
          skillActive={c.ms.skillActive} creatingSkill={c.ms.creatingSkill} createError={c.ms.createError}
          createBusy={c.ms.createBusy} mentionOpen={c.ms.mentionOpen} pickerOpen={c.ms.pickerOpen}
          rankedFiles={c.ms.rankedFiles} mentionQuery={c.ms.mention?.query ?? ""}
          mentionActive={c.ms.mentionActive} notesEnabled={c.ms.notesEnabled}
          setSessionFolderOpen={c.ms.setSessionFolderOpen} setSessionFolderSelected={c.ms.setSessionFolderSelected}
          onPlaceInFolder={p.onPlaceInFolder} setDraft={c.setDraft} syncHasValue={c.syncHasValue}
          setSkillActive={c.ms.setSkillActive} pickSkill={c.ms.pickSkill}
          setCreatingSkill={c.ms.setCreatingSkill} setCreateError={c.ms.setCreateError}
          syncTokensFromTextarea={c.ms.syncTokensFromTextarea} createSkillFromPicker={c.ms.createSkillFromPicker}
          setMentionActive={c.ms.setMentionActive} pickMention={c.ms.pickMention}
        />
        <ComposerBoxFrame
          p={p} c={c} cwd={cwd} hideTopBar={hideTopBar} enabled={enabled} busy={busy}
          projectLogoPath={projectLogoPath ?? undefined} resolvedVoiceHelpPageId={resolvedVoiceHelpPageId} refocus={refocus}
        />
        {showRunner ? (
          <ComposerRunner boxRef={c.boxRef} busy={busy} enabled={enabled} onExited={() => c.modes.setRunnerLive(false)} />
        ) : null}
      </div>
    </div>
  );
}
