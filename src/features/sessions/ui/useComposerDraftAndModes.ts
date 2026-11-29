// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
  type RefObject,
} from "react";
import { resizeComposer, restoreComposerSize } from "../model/composerResize";
import { isVoiceModeOpen, subscribeVoiceMode } from "../../voice/model/notificationSpeech";
import { attachmentsFromPaths, revokeAttachment } from "../model/attachments";
import type { Attachment, HarnessId, WorkspaceMode } from "../model/session";
import { alternateModifier } from "../model/followUpSend";
import { IS_MAC } from "../../../platform/tauri/platform";
import { canResearch } from "../../chat/model/research";
import {
  consumeQuoteRequest,
  imagePathsToAttach,
  type QuoteRequest,
} from "../model/quoteDraft";
import { useProjectBranchesState } from "../../source-control/hooks/useProjectBranches";
import {
  COMPOSER_RUNNER_CHANGE_EVENT,
  loadComposerRunner,
  loadModelControls,
  subscribeModelControls,
} from "../../settings/model/settings";
import { PLAN_COMMAND } from "../model/plan";
import { sessionChat, useWhiteboardMode } from "../../whiteboard/model/whiteboardMode";
import { OPERATOR_COMMAND } from "../model/operatorCommand";
import { ORCHESTRATOR_COMMAND } from "../model/orchestratorCommand";
import { DRAFT_COMMAND } from "../model/draftCommand";
import type { StageJob } from "../../orchestration/model/orchestrationStage";
import { leadingModeCommand, type ModeCommandToken } from "./modeCommands";
import {
  isOrchestratorClosed,
  setOrchestratorClosed,
  subscribeOrchestratorClosed,
} from "../model/orchestratorClosed";
import type { LastTurnRecall } from "../model/editLastTurn";

export function useComposerWorktreeSync({
  executionCwd,
  branch,
  enabled,
  busy,
  draftWorkspace,
  workspaceMode,
  worktreeBase,
  autoWorktree,
  onWorktreeBaseChange,
  onWorkspaceModeChange,
}: {
  executionCwd: string;
  branch?: string;
  enabled: boolean;
  busy: boolean;
  draftWorkspace: boolean;
  workspaceMode?: WorkspaceMode;
  worktreeBase?: string;
  autoWorktree: boolean;
  onWorktreeBaseChange?: (base: string) => void;
  onWorkspaceModeChange?: (mode: WorkspaceMode, base?: string) => void;
}) {
  const { branches: draftBranches } = useProjectBranchesState(
    executionCwd,
    draftWorkspace && enabled && !busy,
  );
  const resolvedWorktreeBase =
    worktreeBase && worktreeBase !== "HEAD"
      ? worktreeBase
      : branch || draftBranches?.current || worktreeBase || undefined;

  useEffect(() => {
    if (
      draftWorkspace &&
      workspaceMode === "worktree" &&
      worktreeBase === "HEAD" &&
      draftBranches?.current
    ) {
      onWorktreeBaseChange?.(draftBranches.current);
    }
  }, [draftBranches?.current, draftWorkspace, onWorktreeBaseChange, workspaceMode, worktreeBase]);

  useEffect(() => {
    if (autoWorktree && draftWorkspace && !workspaceMode && draftBranches?.current) {
      onWorkspaceModeChange?.("worktree", draftBranches.current);
    }
  }, [autoWorktree, draftBranches?.current, draftWorkspace, onWorkspaceModeChange, workspaceMode]);

  return resolvedWorktreeBase;
}

function useRunnerAndAlternateState(enabled: boolean, busy: boolean) {
  const [runnerEnabled, setRunnerEnabled] = useState(loadComposerRunner);
  const [runnerLive, setRunnerLive] = useState(() => busy && loadComposerRunner());
  const handsFree = useSyncExternalStore(subscribeVoiceMode, isVoiceModeOpen, isVoiceModeOpen);
  const [alternateHeld, setAlternateHeld] = useState(false);

  useEffect(() => {
    const refresh = () => setRunnerEnabled(loadComposerRunner());
    window.addEventListener(COMPOSER_RUNNER_CHANGE_EVENT, refresh);
    return () => window.removeEventListener(COMPOSER_RUNNER_CHANGE_EVENT, refresh);
  }, []);

  useEffect(() => {
    if (!runnerEnabled || handsFree) return setRunnerLive(false);
    if (busy) setRunnerLive(true);
  }, [busy, runnerEnabled, handsFree]);

  useEffect(() => {
    setAlternateHeld(false);
    if (!busy) return;
    const update = (event: globalThis.KeyboardEvent) =>
      setAlternateHeld(alternateModifier(event, IS_MAC));
    const release = () => setAlternateHeld(false);
    window.addEventListener("keydown", update);
    window.addEventListener("keyup", update);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", update);
      window.removeEventListener("keyup", update);
      window.removeEventListener("blur", release);
    };
  }, [busy]);

  return { enabled, runnerEnabled, runnerLive, setRunnerLive, handsFree, alternateHeld };
}

export function useComposerModeAndRunnerState({
  enabled,
  busy,
  harness,
  sessionId,
  hideTopBar,
  hasPlusMenu,
  leadModel,
  leadingMode,
  onModelChange,
}: {
  enabled: boolean;
  busy: boolean;
  harness: HarnessId;
  sessionId?: string;
  hideTopBar: boolean;
  hasPlusMenu: boolean;
  leadModel: string | null;
  leadingMode: ModeCommandToken | null;
  onModelChange: (harness: HarnessId, model: string, userPick?: boolean) => void;
}) {
  const [plusOpen, setPlusOpen] = useState(false);
  const [planSelected, setPlanSelected] = useState(false);
  const [operatorSelected, setOperatorSelected] = useState(false);
  const [localOrchestrationOff, setLocalOrchestrationOff] = useState(false);
  const storedOrchestrationOff = useSyncExternalStore(
    subscribeOrchestratorClosed,
    () => (sessionId ? isOrchestratorClosed(sessionId) : false),
    () => false,
  );
  const orchestrationOff = sessionId ? storedOrchestrationOff : localOrchestrationOff;
  const setOrchestrationOff = (off: boolean) => {
    if (sessionId) setOrchestratorClosed(sessionId, off);
    else setLocalOrchestrationOff(off);
  };
  const [orchestrationStage, setOrchestrationStage] = useState<StageJob | null>(null);
  useEffect(() => {
    if (!enabled) setOrchestrationStage(null);
  }, [enabled]);
  const [draftSelected, setDraftSelected] = useState(false);
  const [researchSelected, setResearchSelected] = useState(false);
  const researchAvailable = canResearch(harness);
  const whiteboardKey = sessionId && !hasPlusMenu ? sessionChat(sessionId) : null;
  const whiteboardOn = useWhiteboardMode(whiteboardKey);
  const modelControls = useSyncExternalStore(
    subscribeModelControls,
    loadModelControls,
    () => "menu" as const,
  );
  const runner = useRunnerAndAlternateState(enabled, busy);

  const operatorActive = operatorSelected || leadingMode?.name === OPERATOR_COMMAND.name;
  const draftActive = draftSelected || leadingMode?.name === DRAFT_COMMAND.name;
  const planActive = planSelected || leadingMode?.name === PLAN_COMMAND.name;
  const orchestrationActive =
    !hideTopBar &&
    (leadingMode?.name === ORCHESTRATOR_COMMAND.name ||
      (!orchestrationOff && !planActive && !operatorActive && !draftActive));

  const appliedLead = useRef<string | null>(null);
  useEffect(() => {
    if (!orchestrationActive || !leadModel) {
      appliedLead.current = null;
      return;
    }
    if (appliedLead.current === leadModel) return;
    appliedLead.current = leadModel;
    onModelChange(harness, leadModel, false);
  }, [orchestrationActive, leadModel, harness, onModelChange]);

  return {
    plusOpen, setPlusOpen, planSelected, setPlanSelected, operatorSelected, setOperatorSelected,
    orchestrationOff, setOrchestrationOff, orchestrationStage, setOrchestrationStage,
    draftSelected, setDraftSelected, researchSelected, setResearchSelected, researchAvailable,
    whiteboardKey, whiteboardOn, controlsBeside: modelControls === "beside",
    runnerEnabled: runner.runnerEnabled, runnerLive: runner.runnerLive,
    setRunnerLive: runner.setRunnerLive, handsFree: runner.handsFree,
    alternateHeld: runner.alternateHeld, operatorActive, draftActive, planActive,
    orchestrationActive, stageRows: orchestrationActive,
  };
}

function useComposerQuoteAndFocus(opts: {
  ref: RefObject<HTMLTextAreaElement | null>;
  focused: boolean;
  disabled: boolean;
  busy: boolean;
  focusToken?: number;
  question: unknown;
  quoteRequest?: QuoteRequest;
  attachmentsRef: MutableRefObject<Attachment[]>;
  setDraft: (next: string) => void;
  syncHasValue: (text: string, files: Attachment[]) => void;
  addAttachments: (incoming: Attachment[]) => void;
  onQuoteRequestConsumed?: (id: number) => void;
  onResetOverlays: () => void;
}) {
  const {
    ref, focused, disabled, busy, focusToken, question, quoteRequest,
    attachmentsRef, setDraft, syncHasValue, addAttachments, onQuoteRequestConsumed, onResetOverlays,
  } = opts;
  const consumedQuoteId = useRef<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !quoteRequest) return;
    const images = imagePathsToAttach(consumedQuoteId.current, quoteRequest);
    const result = consumeQuoteRequest(el.value, consumedQuoteId.current, quoteRequest);
    consumedQuoteId.current = result.consumedId;
    if (images.length > 0) {
      void attachmentsFromPaths(images).then(addAttachments);
      if (!result.changed) el.focus();
    }
    if (result.changed) {
      el.value = result.draft;
      resizeComposer(el);
      setDraft(result.draft);
      syncHasValue(result.draft, attachmentsRef.current);
      onResetOverlays();
      el.setSelectionRange(result.draft.length, result.draft.length);
      el.focus();
    }
    onQuoteRequestConsumed?.(quoteRequest.id);
  }, [
    addAttachments, attachmentsRef, onQuoteRequestConsumed, onResetOverlays,
    quoteRequest, ref, setDraft, syncHasValue,
  ]);

  useEffect(() => {
    if (!focused || disabled) return;
    const composer = ref.current?.closest("[data-composer]");
    const activeComposer = document.activeElement?.closest("[data-composer]");
    const activeHidden = activeComposer?.closest('[aria-hidden="true"], [inert]');
    if (activeComposer && activeComposer !== composer && !activeHidden) return;
    if (
      composer?.querySelector(
        "[data-skill-picker], [data-session-folder-picker], [data-mention-picker], [data-composer-plus], [data-question-form]",
      )
    ) {
      return;
    }
    if (
      document.querySelector(
        "[data-model-picker], [data-access-picker], [data-model-settings], [data-file-picker], [data-branch-picker]",
      )
    ) {
      return;
    }
    if (ref.current && document.activeElement !== ref.current) {
      ref.current.focus({ preventScroll: true });
    }
  }, [disabled, focused, question, busy, focusToken, ref]);
}

export function useComposerDraftLifecycle(opts: {
  ref: RefObject<HTMLTextAreaElement | null>;
  highlightRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  focused: boolean;
  disabled: boolean;
  busy: boolean;
  focusToken?: number;
  question: unknown;
  initialDraft?: string;
  draft: string;
  draftResetToken?: number;
  quoteRequest?: QuoteRequest;
  attachmentsRef: MutableRefObject<Attachment[]>;
  draftRevisionRef: MutableRefObject<number>;
  pasteGenerationRef: MutableRefObject<number>;
  setDraft: (next: string) => void;
  syncHasValue: (text: string, files: Attachment[]) => void;
  addAttachments: (incoming: Attachment[]) => void;
  onDraftChange?: (text: string) => void;
  onQuoteRequestConsumed?: (id: number) => void;
  onResetOverlays: () => void;
}) {
  const {
    ref, highlightRef, enabled, initialDraft, draft, draftResetToken,
    attachmentsRef, draftRevisionRef, pasteGenerationRef,
    setDraft, syncHasValue, onDraftChange, onResetOverlays,
  } = opts;
  const positionedInitialDraft = useRef(false);
  const draftResetTokenRef = useRef(draftResetToken);

  const syncHighlightScroll = useCallback(
    (el: HTMLTextAreaElement) => {
      const highlight = highlightRef.current;
      if (!highlight) return;
      highlight.scrollTop = el.scrollTop;
      highlight.scrollLeft = el.scrollLeft;
    },
    [highlightRef],
  );

  useEffect(() => {
    const el = ref.current;
    if (!el || !initialDraft) return;
    if (el.value !== initialDraft) el.value = initialDraft;
    if (!positionedInitialDraft.current) {
      el.setSelectionRange(el.value.length, el.value.length);
      positionedInitialDraft.current = true;
    }
    resizeComposer(el);
  }, [initialDraft, ref]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const observer = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.contentRect.width > 0)) restoreComposerSize(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, ref]);

  useEffect(() => {
    onDraftChange?.(draft);
  }, [draft, onDraftChange]);

  useEffect(() => {
    if (draftResetToken == null || draftResetTokenRef.current === draftResetToken) return;
    draftResetTokenRef.current = draftResetToken;
    pasteGenerationRef.current += 1;
    draftRevisionRef.current += 1;
    if (ref.current) {
      ref.current.value = "";
      ref.current.style.height = "auto";
    }
    setDraft("");
    onDraftChange?.("");
    onResetOverlays();
    syncHasValue("", attachmentsRef.current);
  }, [
    attachmentsRef, draftResetToken, draftRevisionRef, onDraftChange,
    onResetOverlays, pasteGenerationRef, ref, setDraft, syncHasValue,
  ]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    syncHighlightScroll(el);
    const frame = requestAnimationFrame(() => {
      if (ref.current === el) syncHighlightScroll(el);
    });
    return () => cancelAnimationFrame(frame);
  }, [draft, ref, syncHighlightScroll]);

  useComposerQuoteAndFocus(opts);
  return { syncHighlightScroll };
}

function clearLeadingCommandInElement(
  el: HTMLTextAreaElement | null,
  name: string,
  skillNames: ReadonlySet<string>,
  attachments: Attachment[],
  setDraft: (next: string) => void,
  onDraftChange: ((text: string) => void) | undefined,
  syncHasValue: (text: string, files: Attachment[]) => void,
) {
  if (!el || leadingModeCommand(el.value, skillNames)?.name !== name) return;
  const next = el.value.replace(/^\/[a-z]+\s?/, "");
  el.value = next;
  resizeComposer(el);
  el.setSelectionRange(0, 0);
  setDraft(next);
  onDraftChange?.(next);
  syncHasValue(next, attachments);
}

function insertDictationIntoElement(
  el: HTMLTextAreaElement | null,
  text: string,
  draftRevisionRef: MutableRefObject<number>,
  attachments: Attachment[],
  setDraft: (next: string) => void,
  syncHasValue: (text: string, files: Attachment[]) => void,
  syncTokensFromTextarea: (el: HTMLTextAreaElement) => void,
) {
  if (!el || !text) return;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  const before = el.value.slice(0, start);
  const after = el.value.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^\s/.test(after) ? " " : "";
  const next = `${before}${lead}${text}${trail}${after}`;
  el.value = next;
  resizeComposer(el);
  const cursor = before.length + lead.length + text.length;
  el.setSelectionRange(cursor, cursor);
  draftRevisionRef.current += 1;
  setDraft(next);
  syncHasValue(next, attachments);
  syncTokensFromTextarea(el);
}

type RecallAndDictationOpts = {
  ref: RefObject<HTMLTextAreaElement | null>;
  sessionId?: string;
  editLastTurnSupported: boolean;
  lastTurnRecall: LastTurnRecall | null;
  skillNames: ReadonlySet<string>;
  attachmentsRef: MutableRefObject<Attachment[]>;
  borrowedAttachmentIdsRef: MutableRefObject<Set<string>>;
  draftRevisionRef: MutableRefObject<number>;
  pasteGenerationRef: MutableRefObject<number>;
  setDraft: (next: string) => void;
  setAttachments: (next: Attachment[]) => void;
  syncHasValue: (text: string, files: Attachment[]) => void;
  syncTokensFromTextarea: (el: HTMLTextAreaElement) => void;
  onDraftChange?: (text: string) => void;
  onEditingLastTurnChange?: (editing: boolean) => void;
  onRecallLastTurnReady?: (recall: () => void) => void;
  onExitEditOverlays: () => void;
};

function replaceRecalledAttachments(
  nextAttachments: Attachment[],
  borrowedIds: ReadonlySet<string>,
  attachmentsRef: MutableRefObject<Attachment[]>,
  borrowedAttachmentIdsRef: MutableRefObject<Set<string>>,
  setAttachments: (next: Attachment[]) => void,
) {
  const nextIds = new Set(nextAttachments.map((file) => file.id));
  for (const file of attachmentsRef.current) {
    if (nextIds.has(file.id) || borrowedAttachmentIdsRef.current.delete(file.id)) continue;
    revokeAttachment(file);
  }
  borrowedAttachmentIdsRef.current = new Set(
    nextAttachments.filter((file) => borrowedIds.has(file.id)).map((file) => file.id),
  );
  attachmentsRef.current = nextAttachments;
  setAttachments(nextAttachments);
}

export function useComposerRecallAndDictation(o: RecallAndDictationOpts) {
  const [resendEdited, setResendEdited] = useState(false);

  const restoreDraft = useCallback(
    (
      text: string,
      nextAttachments: Attachment[],
      borrowedIds: ReadonlySet<string> = o.borrowedAttachmentIdsRef.current,
    ) => {
      o.setDraft(text);
      o.onDraftChange?.(text);
      if (o.ref.current) {
        o.ref.current.value = text;
        o.ref.current.style.height = "auto";
        o.ref.current.style.height = `${Math.min(o.ref.current.scrollHeight, 240)}px`;
      }
      replaceRecalledAttachments(
        nextAttachments, borrowedIds, o.attachmentsRef, o.borrowedAttachmentIdsRef, o.setAttachments,
      );
      o.syncHasValue(text, nextAttachments);
      o.ref.current?.focus();
    },
    [o.attachmentsRef, o.borrowedAttachmentIdsRef, o.onDraftChange, o.ref, o.setAttachments, o.setDraft, o.syncHasValue],
  );

  const exitEditMode = useCallback(() => {
    o.draftRevisionRef.current += 1;
    o.pasteGenerationRef.current += 1;
    if (o.ref.current) {
      o.ref.current.value = "";
      o.ref.current.style.height = "auto";
    }
    o.setDraft("");
    o.onDraftChange?.("");
    replaceRecalledAttachments([], new Set(), o.attachmentsRef, o.borrowedAttachmentIdsRef, o.setAttachments);
    setResendEdited(false);
    o.onEditingLastTurnChange?.(false);
    o.onExitEditOverlays();
    o.syncHasValue("", []);
    o.ref.current?.focus();
  }, [
    o.attachmentsRef, o.borrowedAttachmentIdsRef, o.draftRevisionRef, o.onDraftChange,
    o.onEditingLastTurnChange, o.onExitEditOverlays, o.pasteGenerationRef, o.ref,
    o.setAttachments, o.setDraft, o.syncHasValue,
  ]);

  const recallLastTurn = useCallback(() => {
    if (!o.editLastTurnSupported || !o.lastTurnRecall) return;
    if (resendEdited) return exitEditMode();
    restoreDraft(
      o.lastTurnRecall.text,
      o.lastTurnRecall.attachments,
      new Set(o.lastTurnRecall.attachments.map((file) => file.id)),
    );
    setResendEdited(true);
    o.onEditingLastTurnChange?.(true);
  }, [exitEditMode, o.editLastTurnSupported, o.lastTurnRecall, o.onEditingLastTurnChange, resendEdited, restoreDraft]);

  useEffect(() => {
    o.draftRevisionRef.current += 1;
    setResendEdited(false);
    o.onEditingLastTurnChange?.(false);
  }, [o.draftRevisionRef, o.sessionId, o.onEditingLastTurnChange]);

  useEffect(() => {
    if (o.editLastTurnSupported) return;
    setResendEdited(false);
    o.onEditingLastTurnChange?.(false);
  }, [o.editLastTurnSupported, o.onEditingLastTurnChange]);

  useEffect(() => {
    if (o.editLastTurnSupported && o.onRecallLastTurnReady) o.onRecallLastTurnReady(recallLastTurn);
  }, [o.editLastTurnSupported, o.onRecallLastTurnReady, recallLastTurn]);

  return {
    resendEdited, setResendEdited, restoreDraft, exitEditMode, recallLastTurn,
    clearLeadingMode: (name: string) =>
      clearLeadingCommandInElement(
        o.ref.current, name, o.skillNames, o.attachmentsRef.current, o.setDraft, o.onDraftChange, o.syncHasValue,
      ),
    insertDictation: (text: string) =>
      insertDictationIntoElement(
        o.ref.current, text, o.draftRevisionRef, o.attachmentsRef.current, o.setDraft, o.syncHasValue, o.syncTokensFromTextarea,
      ),
  };
}
