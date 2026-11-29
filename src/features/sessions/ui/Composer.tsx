// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { worksHere } from "../../../platform/web/surface";
import {
  ArrowUp,
  AiIdea,
  Check,
  CircleDashed,
  CornerDownRight,
  CursorMagicSelection,
  FilePlus,
  Globe,
  ListEnd,
  Pause,
  Pencil,
  Play,
  Plus,
  Share,
  Square,
  StickyNote,
  Trash2,
  X,
} from "../../../shared/ui/icons";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  attachmentsFromFiles,
  attachmentsFromPaths,
  filesFromClipboard,
  isReadableHere,
  mergeAttachments,
  pickAttachments,
  readAttachment,
  revokeAttachment,
} from "../model/attachments";
import { loadReadAttachmentsLocally } from "../../settings/model/displayPrefs";
import { resizeComposer, restoreComposerSize } from "../model/composerResize";
import { VoiceButton } from "../../voice/ui/VoiceButton";
import { stopSpeaking } from "../../voice/model/speech";
import { isVoiceModeOpen, subscribeVoiceMode } from "../../voice/model/notificationSpeech";
import {
  isFileReferenceText,
  messageFilesFromClipboard,
  nativeClipboardAttachments,
} from "../../../platform/tauri/clipboard";
import {
  EXPLORER_FILE_POINTER_DRAG_EVENT,
  type ExplorerFilePointerDragDetail,
} from "../../../shared/lib/drag";
import type { ContextUsage } from "../model/contextUsage";
import {
  loadProjectFiles,
  peekProjectFiles,
  recentOpenedFiles,
  subscribeProjectFiles,
} from "../../files/model/fileIndex";
import {
  fileMentionParts,
  mentionLabel,
  mentionTokenAt,
  rankMentionFiles,
  replaceMentionToken,
  sharedMentionIndex,
  type MentionIndex,
  type MentionToken,
} from "../../files/model/fileMentions";
import type { ProjectFile } from "../../../platform/tauri/fs";
import {
  composeInboxMessage,
  type InboxComposerCard,
} from "../../inbox/model/githubTasks";
import type { HandoffComposerCard } from "../model/handoff";
import {
  looksLikeProject,
  type RecentProject,
} from "../../projects/model/recents";
import type {
  Attachment,
  HarnessId,
  MessageQueueStatus,
  QueuedMessage,
  UsageLimit,
  RuntimeMode,
  WorkspaceMode,
  ComposerTurnOptions,
} from "../model/session";
import { HARNESSES, HARNESS_TITLE, harnessSupportsAttachments } from "../model/session";
import { modelsFor } from "../model/models";
import { leadSwitch, plannerPick } from "../../orchestration/model/orchestratorRoles";
import {
  ALTERNATE_SEND_COMMAND,
  alternateModifier,
  composerFollowUp,
  isAlternateSend,
} from "../model/followUpSend";
import { IS_MAC, MOD } from "../../../platform/tauri/platform";
import { canResearch } from "../../chat/model/research";
import type {
  UserQuestionPrompt,
  UserQuestionReply,
} from "../model/userQuestion";
import { isImeComposition } from "../../../shared/lib/keyboard";
import {
  captureDraft,
  dropPastedText,
  insertRestoredText,
} from "../../../shared/lib/draftRestore";
import {
  createBlankSkill,
  rankSkills,
  hasNativeCommands,
  isNativeCommandPrompt,
  replaceSlashToken,
  skillTextParts,
  slashTokenAt,
  type Skill,
  type SlashToken,
} from "../../skills/model/skills";
import { AccessPicker } from "./AccessPicker";
import { ComposerRunner } from "./ComposerRunner";
import { ContextMeter } from "./ContextMeter";
import { CacheMeter } from "./CacheMeter";
import { VoiceHelpBlob } from "../../voice-help/ui/VoiceHelpBlob";
import { AttachmentChip } from "./AttachmentChip";
import { BranchPicker } from "../../source-control/ui/BranchPicker";
import { WorktreePicker } from "../../source-control/ui/WorktreePicker";
import {
  isWorkspaceModeShortcut,
  WorkspaceIdentity,
  WorkspacePicker,
} from "../../workspace/ui/WorkspacePicker";
import type { Worktree } from "../../source-control/model/worktrees";
import { CwdPicker } from "../../projects/ui/CwdPicker";
import { FileMentionPicker } from "./FileMentionPicker";
import { FileTypeIcon } from "../../files/ui/FileTypeIcon";
import { InboxMiniCard } from "../../inbox/ui/InboxMiniCard";
import { NoteMiniCard } from "../../notes/ui/NoteMiniCard";
import { HandoffMiniCard } from "./HandoffMiniCard";
import { ModelControlPills, ModelPicker } from "./ModelPicker";
import { QuestionForm } from "./QuestionForm";
import { SkillPicker } from "../../skills/ui/SkillPicker";
import { pathKey, projectKey } from "../../../shared/lib/paths";
import { consumeQuoteRequest, imagePathsToAttach, type QuoteRequest } from "../model/quoteDraft";
import { useTabGroupLogos } from "../../projects/hooks/useTabGroupLogos";
import { useProjectBranchesState } from "../../source-control/hooks/useProjectBranches";
import {
  COMPOSER_RUNNER_CHANGE_EVENT,
  keybindingShortcutLabel,
  loadComposerRunner,
  loadModelControls,
  loadNotesEnabled,
  subscribeModelControls,
  subscribeNotesEnabled,
  type FollowUpBehavior,
} from "../../settings/model/settings";
import {
  isNoteMentionPath,
  loadNotes,
  peekNotes,
  rankNoteFiles,
  notesAsProjectFiles,
  type Note,
  type NoteComposerCard,
} from "../../notes";
import { resolveTabGroupLogo } from "../../workspace/model/tabGroups";
import { useComposerSkills } from "./useComposerSkills";
import { Popover } from "../../../shared/ui/Popover";
import { UsageLimitNotice } from "./UsageLimitNotice";
import { UsageLimitAccountPicker } from "./UsageLimitAccountPicker";
import { consumePlanCommand, PLAN_COMMAND } from "../model/plan";
import { WhiteboardChip, WhiteboardMenuItem } from "../../whiteboard/ui/WhiteboardModeSwitch";
import { sessionChat, useWhiteboardMode, whiteboardMode } from "../../whiteboard/model/whiteboardMode";
import {
  consumeOperatorCommand,
  OPERATOR_COMMAND,
} from "../model/operatorCommand";
import {
  consumeOrchestratorCommand,
  ORCHESTRATOR_COMMAND,
} from "../model/orchestratorCommand";
import { consumeDraftCommand, DRAFT_COMMAND } from "../model/draftCommand";
import {
  draftingRequest,
  STAGE_DESCRIPTION,
  STAGE_PILL,
  type StageJob,
} from "../../orchestration/model/orchestrationStage";
import {
  leadingModeCommand,
  MODE_COMMAND_INDENT,
  ModeCommandPill,
  ModeCommandText,
  type ModeCommandToken,
} from "./modeCommands";
import {
  BTW_COMMAND,
  consumeBtwCommand,
  consumeBtwPrefix,
  supportsBtwHarness,
} from "../model/btw";
import { COMPACT_COMMAND, isCompactCommand } from "../model/compact";
import {
  consumeSessionFolderCommand,
  isSessionFolderCommand,
  runsSessionFolderCommandOnSpace,
  SESSION_FOLDER_COMMAND,
} from "../model/sessionFolderCommand";
import {
  loadSessionFolders,
  type SessionFolderTarget,
  type SessionFolder,
} from "../model/sessionFolders";
import { SessionFolderPicker } from "./SessionFolderPicker";
import { useInterruptConfirm } from "./useInterruptConfirm";
import { StopAgentsDialog } from "./StopAgentsDialog";
import { needsStopChoice, type WorkingAgent } from "../model/workingAgents";
import type { LastTurnRecall } from "../model/editLastTurn";
import { setActiveCli } from "../../providers/model/activeCli";
import { markIntroDone } from "../../explain/model/orchestratorIntro";
import {
  isOrchestratorClosed,
  setOrchestratorClosed,
  subscribeOrchestratorClosed,
} from "../model/orchestratorClosed";

type Props = {
  enabled?: boolean;
  focused: boolean;
  /** Bump to force a refocus even when `focused` was already true (e.g. window regains OS focus). */
  focusToken?: number;
  compact?: boolean;
  /**
   * The runner game while a reply is coming (`ComposerRunner.tsx`), when the
   * setting is on. Off only for a box over another composer that already runs
   * it: the `/btw` sheet (`BtwSheet.tsx`) sits on its session's chat box.
   */
  runnerGame?: boolean;
  placeholder?: string;
  inputAriaLabel?: string;
  disabled?: boolean;
  allowedModelHarnesses?: readonly HarnessId[];
  /** Whether the model picker may offer a harness; see `ModelPicker`. */
  modelHarnessAvailable?: (id: HarnessId) => boolean;
  harness: HarnessId;
  model: string;
  modelSettings?: Record<string, string>;
  runtimeMode: RuntimeMode;
  cwd?: string;
  executionCwd: string;
  sessionId?: string;
  branch?: string;
  recents?: RecentProject[];
  hideProjectPicker?: boolean;
  hideBranchPicker?: boolean;
  hideTopBar?: boolean;
  /** Override which Voice Help page the top-right orb opens; defaults to `"composer"` when the top bar is shown. */
  voiceHelpPageId?: string | null;
  /**
   * The planner role's model for this session's agent, when the Orchestrator would lead it and it is not on that model
   * (`orchestrationCatalog.ts` `leadSwitchFor`; the session pane says). While the Orchestrator is selected the composer
   * switches the model tab to it (the owner, 2026-11-21: it showed Sonnet while the lead was to be Opus), so the tab shows
   * the model the lead runs on. Null or left out: nothing to switch to.
   */
  leadModel?: string | null;
  /**
   * Replaces the + menu's contents, and shows the + even in a compact
   * composer. Given `close` so a choice can dismiss the menu.
   */
  plusMenu?: (close: () => void) => ReactNode;
  /** The +'s name, when a page's own menu does more than the default says. */
  plusLabel?: string;
  /** Shown beside the +: what the + menu has chosen for this box. */
  plusChip?: ReactNode;
  context?: ContextUsage;
  /** The prompt cache, as a circle beside the context meter: red warm, blue cold (`cacheGuard.ts` cacheDot, `CacheMeter.tsx`). */
  cache?: { warm: boolean; label: string; detail: string; plan?: string; lifetime?: string } | null;
  compactSupported?: boolean;
  /** The agent takes a message mid-turn (`canSteerHarness`), so voice sent while it works goes into the turn, not to `/btw`. */
  steerable?: boolean;
  quoteRequest?: QuoteRequest;
  initialDraft?: string;
  draftResetToken?: number;
  inboxCard?: InboxComposerCard;
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  question?: UserQuestionPrompt;
  busy?: boolean;
  /** Allow typed text to replace Stop with Send while a turn is running. */
  allowBusySubmit?: boolean;
  editLastTurnSupported?: boolean;
  lastTurnRecall?: LastTurnRecall | null;
  queuedMessages?: QueuedMessage[];
  queueStatus?: MessageQueueStatus;
  usageLimit?: UsageLimit;
  hotkeys?: boolean;
  onFocus: () => void;
  onCwdChange: (cwd: string) => void;
  onBranchChange?: () => void;
  onWorktreeChange?: (tree: Worktree) => Promise<void>;
  draftWorkspace?: boolean;
  workspaceMode?: WorkspaceMode;
  worktreeBase?: string;
  onWorkspaceModeChange?: (mode: WorkspaceMode, base?: string) => void;
  onWorktreeBaseChange?: (base: string) => void;
  /** Start this draft in a new worktree once its project is known to be a Git repository. */
  autoWorktree?: boolean;
  worktreeRemoved?: boolean;
  onManageWorktrees?: () => void;
  onNewTerminal?: () => void;
  onModelChange: (harness: HarnessId, model: string, userPick?: boolean) => void;
  onModelSettingsChange?: (settings: Record<string, string>) => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onQuoteRequestConsumed?: (id: number) => void;
  onInboxCardDismiss?: () => void;
  onNoteCardDismiss?: () => void;
  onHandoffCardDismiss?: () => void;
  onQuestionReply?: (requestId: number, reply: UserQuestionReply) => void;
  onQuestionInteraction?: (requestId: number) => void;
  onSubmit: (
    text: string,
    attachments: Attachment[],
    options?: ComposerTurnOptions,
  ) => boolean | void;
  /** `draft` opens the side question with the text unsent, for a typed `/btw `. */
  /** Voice chat mode's way to the /btw side thread, leaving this box alone (VoiceButton.tsx). */
  onVoiceAside?: (text: string) => boolean;
  onBtwCommand?: (
    text: string,
    options?: { draft?: boolean },
  ) => boolean | void;
  canSaveDraft?: boolean;
  onSaveDraft?: (text: string, attachments: Attachment[]) => boolean | void;
  /** Stop every agent working here (what Stop always did). */
  onStop?: () => void;
  /** Who is working in this chat now (`workingAgents.ts`); with two or more, Stop asks which to stop. */
  workingAgents?: () => readonly WorkingAgent[];
  /** Stop only these agents (their ids) and leave the others running. */
  onStopAgents?: (ids: readonly string[]) => void;
  onCompactContext?: () => boolean;
  onPlaceInFolder?: (target: SessionFolderTarget) => void;
  onDeleteQueuedMessage?: (messageId: string) => void;
  onEditQueuedMessage?: (messageId: string, text: string) => void;
  onQueuedMessageEditingChange?: (messageId?: string) => void;
  onSteerQueuedMessage?: (messageId: string) => void;
  onResumeQueue?: () => void;
  onUsageLimitResume?: () => void;
  onUsageLimitResumeAtReset?: (enabled: boolean) => void;
  onUsageLimitDismiss?: () => void;
  /** Continue this session under another account of its provider. */
  onUsageLimitAccountChange?: (accountId: string) => void;
  providerAccountId?: string;
  onOpenFile?: (path: string) => void;
  onDraftChange?: (text: string) => void;
  onRecallLastTurnReady?: (recall: () => void) => void;
  onEditingLastTurnChange?: (editing: boolean) => void;
  children?: ReactNode;
};

function ToolButton({
  active,
  disabled,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  label: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`grid size-6.5 shrink-0 place-items-center rounded-md ${
        active
          ? "bg-selection-emphasis text-content"
          : "bg-selection text-content/50 hover:bg-selection-hover hover:text-content"
      } disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-content/50`}
    >
      {children}
    </button>
  );
}

function MessageQueue({
  messages,
  status,
  onDelete,
  onEdit,
  onEditingChange,
  onSteer,
  onResume,
}: {
  messages: QueuedMessage[];
  status?: MessageQueueStatus;
  onDelete?: (messageId: string) => void;
  onEdit?: (messageId: string, text: string) => void;
  onEditingChange?: (messageId?: string) => void;
  onSteer?: (messageId: string) => void;
  onResume?: () => void;
}) {
  const [editingId, setEditingId] = useState<string>();
  const [editDraft, setEditDraft] = useState("");
  const onEditingChangeRef = useRef(onEditingChange);
  onEditingChangeRef.current = onEditingChange;
  const editingIdRef = useRef(editingId);
  editingIdRef.current = editingId;
  useEffect(() => {
    return () => {
      if (editingIdRef.current) onEditingChangeRef.current?.();
    };
  }, []);
  if (messages.length === 0) return null;
  const paused = status === "paused";

  const startEdit = (message: QueuedMessage) => {
    setEditingId(message.id);
    setEditDraft(message.text);
    onEditingChange?.(message.id);
  };
  const cancelEdit = () => {
    setEditingId(undefined);
    setEditDraft("");
    onEditingChange?.();
  };
  const saveEdit = (message: QueuedMessage) => {
    if (!editDraft.trim() && message.attachments.length === 0) return;
    onEdit?.(message.id, editDraft);
    setEditingId(undefined);
    setEditDraft("");
  };

  return (
    <div className="px-2 text-content/55" data-message-queue>
      <div
        className="relative z-0 rounded-t-[10px] border border-b-0 border-content/10 bg-content/3 px-2 py-1"
        data-message-queue-card
      >
        {paused ? (
          <div className="flex h-7 items-center gap-2 border-b border-stroke text-[12px]">
            <Pause className="size-3.5" />
            <span className="min-w-0 flex-1 truncate">
              Queue paused because you interrupted
            </span>
            <button
              type="button"
              onClick={onResume}
              className="flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 hover:bg-content/10 hover:text-content"
            >
              <Play className="size-3.5" />
              Resume
            </button>
          </div>
        ) : null}
        {messages.map((message, index) => {
          const editing = editingId === message.id;
          const label =
            message.text.trim() ||
            `${message.attachments.length} attachment${message.attachments.length === 1 ? "" : "s"}`;
          return (
            <div
              key={message.id}
              className={`flex min-h-7 items-center gap-2 text-[12px] ${
                index > 0 ? "border-t border-stroke" : ""
              }`}
            >
              <ListEnd className="size-3.5 shrink-0" />
              {editing ? (
                <>
                  <textarea
                    autoFocus
                    aria-label="Edit queued message"
                    value={editDraft}
                    rows={1}
                    onChange={(event) => setEditDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (isImeComposition(event.nativeEvent)) return;
                      if (event.key === "Escape") {
                        event.preventDefault();
                        cancelEdit();
                      } else if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        saveEdit(message);
                      }
                    }}
                    className="min-h-6 min-w-0 flex-1 resize-none rounded-md border border-content/15 bg-content/5 px-1.5 py-0.5 text-[12px] text-content outline-none focus:border-content/30"
                  />
                  <button
                    type="button"
                    title="Save queued message"
                    aria-label="Save queued message"
                    disabled={
                      !editDraft.trim() && message.attachments.length === 0
                    }
                    onClick={() => saveEdit(message)}
                    className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-content/10 hover:text-content disabled:opacity-30"
                  >
                    <Check className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Cancel queued message edit"
                    aria-label="Cancel queued message edit"
                    onClick={cancelEdit}
                    className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-content/10 hover:text-content"
                  >
                    <X className="size-3.5" />
                  </button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-content/80">
                    {label}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSteer?.(message.id)}
                    className="flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 hover:bg-content/10 hover:text-content"
                  >
                    <CornerDownRight className="size-3.5" />
                    Steer
                  </button>
                  <button
                    type="button"
                    title="Edit queued message"
                    aria-label="Edit queued message"
                    onClick={() => startEdit(message)}
                    className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-content/10 hover:text-content"
                  >
                    <Pencil className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Remove queued message"
                    aria-label="Remove queued message"
                    onClick={() => onDelete?.(message.id)}
                    className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-content/10 hover:text-content"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Composer({
  enabled = true,
  focused,
  focusToken,
  hotkeys = false,
  compact = false,
  runnerGame = true,
  placeholder,
  inputAriaLabel,
  disabled = false,
  harness,
  model,
  allowedModelHarnesses,
  modelHarnessAvailable,
  modelSettings = {},
  runtimeMode,
  cwd = "~",
  executionCwd,
  sessionId,
  branch,
  recents = [],
  hideProjectPicker = false,
  hideBranchPicker = false,
  hideTopBar = false,
  voiceHelpPageId,
  leadModel = null,
  plusMenu,
  plusLabel,
  plusChip,
  context,
  cache = null,
  compactSupported = false,
  steerable = false,
  quoteRequest,
  initialDraft,
  draftResetToken,
  inboxCard,
  noteCard,
  handoffCard,
  question,
  busy = false,
  allowBusySubmit = true,
  editLastTurnSupported = false,
  lastTurnRecall = null,
  queuedMessages = [],
  queueStatus,
  usageLimit,
  onFocus,
  onCwdChange,
  onBranchChange,
  onWorktreeChange,
  draftWorkspace = false,
  workspaceMode,
  worktreeBase,
  onWorkspaceModeChange,
  onWorktreeBaseChange,
  autoWorktree = false,
  worktreeRemoved = false,
  onManageWorktrees,
  onNewTerminal,
  onModelChange,
  onModelSettingsChange,
  onRuntimeModeChange,
  onQuoteRequestConsumed,
  onInboxCardDismiss,
  onBtwCommand,
  onVoiceAside,
  onNoteCardDismiss,
  onHandoffCardDismiss,
  onQuestionReply,
  onQuestionInteraction,
  onSubmit,
  canSaveDraft = false,
  onSaveDraft,
  onStop,
  workingAgents,
  onStopAgents,
  onCompactContext,
  onPlaceInFolder,
  onDeleteQueuedMessage,
  onEditQueuedMessage,
  onQueuedMessageEditingChange,
  onSteerQueuedMessage,
  onResumeQueue,
  onUsageLimitResume,
  onUsageLimitResumeAtReset,
  onUsageLimitDismiss,
  onUsageLimitAccountChange,
  providerAccountId,
  onOpenFile,
  onDraftChange,
  onRecallLastTurnReady,
  onEditingLastTurnChange,
  children,
}: Props) {
  const resolvedVoiceHelpPageId =
    voiceHelpPageId === undefined ? (hideTopBar ? null : "composer") : voiceHelpPageId;
  const ref = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const attachmentsRef = useRef<Attachment[]>([]);
  const borrowedAttachmentIdsRef = useRef(new Set<string>());
  const attachmentLifecycleRef = useRef(0);
  const consumedQuoteId = useRef<number | null>(null);
  const draftRevisionRef = useRef(0);
  const draftResetTokenRef = useRef(draftResetToken);
  /** Bumped when the draft is cleared, so a late paste cannot land on the next one. */
  const pasteGenerationRef = useRef(0);
  /** Native and file pastes still reading when Send is pressed. */
  const pasteFlightRef = useRef<Promise<void> | null>(null);
  const submitLockRef = useRef(false);
  const positionedInitialDraft = useRef(false);
  const slashRef = useRef<SlashToken | null>(null);
  const mentionRef = useRef<MentionToken | null>(null);
  const [draft, setDraft] = useState(initialDraft ?? "");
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
  }, [
    draftBranches?.current,
    draftWorkspace,
    onWorktreeBaseChange,
    workspaceMode,
    worktreeBase,
  ]);
  // A new agent starts in a worktree of its own (Settings → Worktrees) when
  // the caller says so: App.tsx asks for one only while another agent is at
  // work in the project folder (worktreeActivity.ts `mainCheckoutInUse`). The
  // current branch is known only in a Git repository, so any other folder
  // keeps the current checkout.
  useEffect(() => {
    if (
      autoWorktree &&
      draftWorkspace &&
      !workspaceMode &&
      draftBranches?.current
    ) {
      onWorkspaceModeChange?.("worktree", draftBranches.current);
    }
  }, [
    autoWorktree,
    draftBranches?.current,
    draftWorkspace,
    onWorkspaceModeChange,
    workspaceMode,
  ]);
  const [hasValue, setHasValue] = useState(
    () =>
      (initialDraft ?? "").trim().length > 0 ||
      !!inboxCard ||
      !!noteCard ||
      !!handoffCard,
  );
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [fileDrag, setFileDrag] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [planSelected, setPlanSelected] = useState(false);
  const [operatorSelected, setOperatorSelected] = useState(false);
  // Orchestrator is every session's default mode (`../model/submitMode.ts`), so it starts selected here. CLOSED STAYS
  // CLOSED (the owner, 2026-11-25): once the owner takes it off in a session, it stays off there, through tab
  // switches, remounts and restarts, until they pick it again (`../model/orchestratorClosed.ts`). A composer with no
  // session (a page's own chat) keeps it for itself. Plan, Operator and Draft are picked for one message and the pill
  // returns after it.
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
  // The Orchestrator's stage for the NEXT message (`orchestrationStage.ts`): none is Full, the whole flow. One message
  // only: the composer is Full again after the send, and when the session is shown again.
  const [orchestrationStage, setOrchestrationStage] = useState<StageJob | null>(null);
  useEffect(() => {
    if (!enabled) setOrchestrationStage(null);
  }, [enabled]);
  const [draftSelected, setDraftSelected] = useState(false);
  // Research combines with the modes above: it runs before the turn is sent.
  const [researchSelected, setResearchSelected] = useState(false);
  const researchAvailable = canResearch(harness);
  // Whiteboard mode (whiteboard/model/whiteboardMode.ts): this session's own, kept; the Chat page has its own (plusMenu).
  const whiteboardKey = sessionId && !plusMenu ? sessionChat(sessionId) : null;
  const whiteboardOn = useWhiteboardMode(whiteboardKey);
  const [slash, setSlash] = useState<SlashToken | null>(null);
  const [skillActive, setSkillActive] = useState(0);
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [sessionFolderOpen, setSessionFolderOpen] = useState(false);
  const [sessionFolders, setSessionFolders] = useState<SessionFolder[]>([]);
  const [sessionFolderSelected, setSessionFolderSelected] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  // Inactive tabs stay mounted. Their composers let go of the project listing
  // and pick it up again when shown.
  const fileCwd = enabled ? executionCwd : "";
  const [files, setFiles] = useState<ProjectFile[]>(
    () => peekProjectFiles(fileCwd) ?? [],
  );
  const notesEnabled = useSyncExternalStore(
    subscribeNotesEnabled,
    loadNotesEnabled,
    () => true,
  );
  const modelControls = useSyncExternalStore(
    subscribeModelControls,
    loadModelControls,
    () => "menu" as const,
  );
  const controlsBeside = modelControls === "beside";
  const [notes, setNotes] = useState<Note[]>(() => peekNotes() ?? []);
  const [mention, setMention] = useState<MentionToken | null>(null);
  const [mentionActive, setMentionActive] = useState(0);
  const [resendEdited, setResendEdited] = useState(false);
  const [runnerEnabled, setRunnerEnabled] = useState(loadComposerRunner);
  const [runnerLive, setRunnerLive] = useState(
    () => busy && loadComposerRunner(),
  );
  /** Hands-free voice is on, in any chat box: the jump game keeps out of it. */
  const handsFree = useSyncExternalStore(subscribeVoiceMode, isVoiceModeOpen, isVoiceModeOpen);
  const groupLogos = useTabGroupLogos();
  const projectLogoPath = resolveTabGroupLogo(projectKey(cwd), groupLogos);

  slashRef.current = slash;
  mentionRef.current = mention;

  attachmentsRef.current = attachments;

  const mentionOpen =
    mention !== null && (looksLikeProject(cwd) || notesEnabled);
  const navigationEmpty =
    draft.length === 0 &&
    attachments.length === 0 &&
    !inboxCard &&
    !noteCard &&
    !handoffCard;
  const skillPickerOpen = creatingSkill || slash !== null;
  const pickerOpen = skillPickerOpen || sessionFolderOpen;
  const skillCatalog = useComposerSkills({
    harness,
    executionCwd,
    sessionId,
    pickerOpen,
  });
  const skills = skillCatalog.skills;
  const slashItems = useMemo(
    () => [
      SESSION_FOLDER_COMMAND,
      OPERATOR_COMMAND,
      ...(hideTopBar ? [] : [ORCHESTRATOR_COMMAND]),
      PLAN_COMMAND,
      ...(canSaveDraft && onSaveDraft ? [DRAFT_COMMAND] : []),
      COMPACT_COMMAND,
      ...(supportsBtwHarness(harness) ? [BTW_COMMAND] : []),
      ...skills.filter(
        (skill) =>
          ![OPERATOR_COMMAND.name, "mono", "watchman"].includes(skill.name) &&
          (skill.kind === "native" ||
            (skill.name !== PLAN_COMMAND.name &&
              skill.name !== COMPACT_COMMAND.name &&
              skill.name !== SESSION_FOLDER_COMMAND.name &&
              skill.name !== ORCHESTRATOR_COMMAND.name &&
              skill.name !== DRAFT_COMMAND.name &&
              skill.name !== BTW_COMMAND.name)),
      ),
    ],
    [harness, skills, hideTopBar, canSaveDraft, onSaveDraft],
  );
  const skillLimit = hasNativeCommands(harness)
    ? Number.POSITIVE_INFINITY
    : undefined;
  const rankedSkills = rankSkills(slashItems, slash?.query ?? "", skillLimit);
  const attachmentsSupported = harnessSupportsAttachments(harness);
  const skillNames = useMemo(
    () => new Set(slashItems.map((skill) => skill.invocation)),
    [slashItems],
  );
  const leadingMode = leadingModeCommand(draft, skillNames);
  const modeIndent = leadingMode ? MODE_COMMAND_INDENT : undefined;
  useLayoutEffect(() => {
    // The indent can rewrap the first line after the input already resized.
    if (ref.current) resizeComposer(ref.current);
  }, [modeIndent]);
  const mentionIndex = useMemo(
    () =>
      sharedMentionIndex(files, notesEnabled ? notesAsProjectFiles(notes) : []),
    [files, notes, notesEnabled],
  );
  const mentionIndexRef = useRef<MentionIndex>(mentionIndex);
  mentionIndexRef.current = mentionIndex;
  const rankedFiles = useMemo(() => {
    if (!mentionOpen) return [];
    const fileHits = looksLikeProject(executionCwd)
      ? rankMentionFiles(
          files,
          mention?.query ?? "",
          recentOpenedFiles(executionCwd),
        )
      : [];
    const noteHits = notesEnabled
      ? rankNoteFiles(notes, mention?.query ?? "")
      : [];
    const seen = new Set(noteHits.map((file) => file.path));
    return [...noteHits, ...fileHits.filter((file) => !seen.has(file.path))];
  }, [executionCwd, files, mention?.query, mentionOpen, notes, notesEnabled]);

  const syncHasValue = useCallback(
    (text: string, files: Attachment[]) => {
      setHasValue(
        text.trim().length > 0 ||
          files.length > 0 ||
          !!inboxCard ||
          !!noteCard ||
          !!handoffCard,
      );
    },
    [inboxCard, noteCard, handoffCard],
  );

  // A leading mode command in the text shows the same pill as picking the mode.
  const operatorActive =
    operatorSelected || leadingMode?.name === OPERATOR_COMMAND.name;
  const draftActive = draftSelected || leadingMode?.name === DRAFT_COMMAND.name;
  const planActive = planSelected || leadingMode?.name === PLAN_COMMAND.name;
  // The default mode shows selected unless the owner took it off or picked another mode for this message.
  // A composer without the top bar (a chat, a side question, an Inbox ask) has no Orchestrator at all.
  const orchestrationActive =
    !hideTopBar &&
    (leadingMode?.name === ORCHESTRATOR_COMMAND.name ||
      (!orchestrationOff && !planActive && !operatorActive && !draftActive));
  // The + menu's Plan, Research and Draft rows run the Orchestrator's stage of that name while it is on (one row each:
  // the owner, 2026-11-25); `pickStage` picks one, or puts the Orchestrator back to Full when it is picked again.
  const stageRows = orchestrationActive;

  // The Orchestrator is selected, so the model tab shows the model its lead runs on: the planner role's (Settings › Agents ›
  // Orchestrator; Opus by default for Claude). Changes only when `leadModel` does, so a model the owner picks is not undone
  // until the pane names the planner's model again.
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

  /** Turning a mode off also drops its leading command from the text. */
  const clearLeadingMode = (name: string) => {
    const el = ref.current;
    if (!el || leadingModeCommand(el.value, skillNames)?.name !== name) return;
    const next = el.value.replace(/^\/[a-z]+\s?/, "");
    el.value = next;
    resizeComposer(el);
    el.setSelectionRange(0, 0);
    setDraft(next);
    onDraftChange?.(next);
    syncHasValue(next, attachmentsRef.current);
  };

  /** A + menu row picked while the Orchestrator is on: that stage for the next message, or Full when picked again. */
  const pickStage = (job: StageJob) => {
    setOrchestrationStage(orchestrationStage === job ? null : job);
    setOrchestrationOff(false);
    setPlanSelected(false);
    setOperatorSelected(false);
    setDraftSelected(false);
    setResearchSelected(false);
    setPlusOpen(false);
    ref.current?.focus();
  };

  useEffect(() => {
    syncHasValue(ref.current?.value ?? "", attachmentsRef.current);
  }, [inboxCard, noteCard, handoffCard, syncHasValue]);

  const addAttachments = useCallback(
    (incoming: Attachment[]) => {
      if (!harnessSupportsAttachments(harness) || incoming.length === 0) return;
      // Documents, images, video and audio are read on this computer as soon
      // as they are attached, so the turn hands the AI their text (the owner,
      // 2026-11-03); the chip says "Reading…" until each is done.
      const toRead = loadReadAttachmentsLocally()
        ? new Set(incoming.filter((file) => isReadableHere(file) && !file.read).map((file) => file.id))
        : new Set<string>();
      const marked = incoming.map((file) => (toRead.has(file.id) ? { ...file, reading: true } : file));
      const next = mergeAttachments(attachmentsRef.current, marked);
      attachmentsRef.current = next;
      setAttachments(next);
      setPasteError(null);
      draftRevisionRef.current += 1;
      syncHasValue(ref.current?.value ?? "", next);
      ref.current?.focus();
      for (const file of marked) {
        if (!file.reading) continue;
        void readAttachment(file).then((read) => {
          // Removed while it was being read: nothing to update.
          if (!attachmentsRef.current.some((held) => held.id === file.id)) return;
          const updated = attachmentsRef.current.map((held) => (held.id === file.id ? { ...held, ...read } : held));
          attachmentsRef.current = updated;
          setAttachments(updated);
        });
      }
    },
    [harness, syncHasValue],
  );

  const removeAttachment = useCallback(
    (id: string) => {
      const previous = attachmentsRef.current;
      const removed = previous.find((file) => file.id === id);
      if (removed && !borrowedAttachmentIdsRef.current.delete(removed.id)) {
        revokeAttachment(removed);
      }
      const next = previous.filter((file) => file.id !== id);
      attachmentsRef.current = next;
      draftRevisionRef.current += 1;
      setAttachments(next);
      setPasteError(null);
      syncHasValue(ref.current?.value ?? "", next);
      ref.current?.focus();
    },
    [syncHasValue],
  );
  useEffect(() => {
    const lifecycle = ++attachmentLifecycleRef.current;
    return () => {
      queueMicrotask(() => {
        if (attachmentLifecycleRef.current !== lifecycle) return;
        for (const file of attachmentsRef.current) {
          if (!borrowedAttachmentIdsRef.current.delete(file.id)) {
            revokeAttachment(file);
          }
        }
        attachmentsRef.current = [];
        borrowedAttachmentIdsRef.current.clear();
      });
    };
  }, []);

  useEffect(() => {
    if (harnessSupportsAttachments(harness)) return;
    const previous = attachmentsRef.current;
    if (previous.length === 0) return;
    for (const file of previous) {
      if (!borrowedAttachmentIdsRef.current.delete(file.id)) {
        revokeAttachment(file);
      }
    }
    attachmentsRef.current = [];
    setAttachments([]);
    syncHasValue(ref.current?.value ?? "", []);
  }, [harness, syncHasValue]);
  useEffect(() => {
    const refresh = () => setRunnerEnabled(loadComposerRunner());
    window.addEventListener(COMPOSER_RUNNER_CHANGE_EVENT, refresh);
    return () =>
      window.removeEventListener(COMPOSER_RUNNER_CHANGE_EVENT, refresh);
  }, []);

  // Hands-free hides the game by unmounting it, so its exit (`onExited`) never
  // runs: the game is ended here too, or it flashed back for its exit when
  // voice mode ended after the turn. Voice ending mid-turn brings it back.
  useEffect(() => {
    if (!runnerEnabled || handsFree) {
      setRunnerLive(false);
      return;
    }
    if (busy) setRunnerLive(true);
  }, [busy, runnerEnabled, handsFree]);

  // While a turn runs, holding Cmd (macOS) or Ctrl flips the send button's
  // label to what the alternate send would do (`followUpSend.ts`).
  const [alternateHeld, setAlternateHeld] = useState(false);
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

  useEffect(() => {
    setSkillActive(0);
  }, [slash?.query, cwd]);

  useEffect(() => {
    setSessionFolderOpen(false);
    setSessionFolderSelected(false);
  }, [cwd]);

  useEffect(() => {
    setSkillActive((index) =>
      rankedSkills.length === 0 ? 0 : Math.min(index, rankedSkills.length - 1),
    );
  }, [rankedSkills.length]);

  useEffect(() => {
    let cancelled = false;
    const apply = (next: ProjectFile[]) => {
      if (!cancelled) setFiles(next);
    };
    const cached = peekProjectFiles(fileCwd);
    apply(cached ?? []);
    if (!fileCwd) return;
    void loadProjectFiles(fileCwd, mentionOpen)
      .then(apply)
      .catch(() => undefined);
    const unsub = subscribeProjectFiles(() => {
      const next = peekProjectFiles(fileCwd);
      if (next) apply(next);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [fileCwd, mentionOpen]);

  useEffect(() => {
    if (!mentionOpen || !notesEnabled) return;
    let cancelled = false;
    void loadNotes().then((next) => {
      if (!cancelled) setNotes(next);
    });
    return () => {
      cancelled = true;
    };
  }, [mentionOpen, notesEnabled]);

  useEffect(() => {
    setMentionActive(0);
  }, [mention?.query, cwd]);

  useEffect(() => {
    setMentionActive((index) =>
      rankedFiles.length === 0 ? 0 : Math.min(index, rankedFiles.length - 1),
    );
  }, [rankedFiles.length]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !initialDraft) return;
    if (el.value !== initialDraft) el.value = initialDraft;
    if (!positionedInitialDraft.current) {
      const end = el.value.length;
      el.setSelectionRange(end, end);
      positionedInitialDraft.current = true;
    }
    resizeComposer(el);
  }, [initialDraft]);

  // Measure once the browser has laid out the activated pane. A synchronous
  // read here forces layout before the pooled transcript has been attached,
  // then forces it again when that transcript restores its scroll position.
  // The observer also covers inbox panes, which a parent effect portals into
  // place after this one runs, and drafts changed while the tab was hidden.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const observer = new ResizeObserver((entries) => {
      if (entries.some((entry) => entry.contentRect.width > 0))
        restoreComposerSize(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled]);

  useEffect(() => {
    onDraftChange?.(draft);
  }, [draft, onDraftChange]);
  useEffect(() => {
    if (
      draftResetToken == null ||
      draftResetTokenRef.current === draftResetToken
    ) {
      return;
    }
    draftResetTokenRef.current = draftResetToken;
    pasteGenerationRef.current += 1;
    draftRevisionRef.current += 1;
    if (ref.current) {
      ref.current.value = "";
      ref.current.style.height = "auto";
    }
    setDraft("");
    onDraftChange?.("");
    setDraftSelected(false);
    setPlanSelected(false);
    setSessionFolderSelected(false);
    setSessionFolderOpen(false);
    setPlusOpen(false);
    setSlash(null);
    setMention(null);
    setCreatingSkill(false);
    setCreateError(null);
    syncHasValue("", attachmentsRef.current);
  }, [draftResetToken, onDraftChange, syncHasValue]);

  const syncHighlightScroll = useCallback((el: HTMLTextAreaElement) => {
    const highlight = highlightRef.current;
    if (!highlight) return;
    highlight.scrollTop = el.scrollTop;
    highlight.scrollLeft = el.scrollLeft;
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    // The textarea can scroll itself to keep the caret visible before React
    // commits the updated highlight text. Sync again after that commit, when
    // the overlay has enough scrollable content to accept the same offset.
    syncHighlightScroll(el);
    const frame = requestAnimationFrame(() => {
      if (ref.current === el) syncHighlightScroll(el);
    });
    return () => cancelAnimationFrame(frame);
  }, [draft, syncHighlightScroll]);

  const syncTokensFromTextarea = (el: HTMLTextAreaElement) => {
    if (creatingSkill) return;
    const cursor = el.selectionStart ?? 0;
    const token = slashTokenAt(el.value, cursor, hasNativeCommands(harness));
    setSlash(token);
    setMention(token ? null : mentionTokenAt(el.value, cursor));
  };

  const openSessionFolderPicker = useCallback(() => {
    setSessionFolders(loadSessionFolders(cwd));
    setSessionFolderOpen(true);
  }, [cwd]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !quoteRequest) return;

    // A pick's picture goes in beside its text, once (the owner, 2026-11-12).
    const images = imagePathsToAttach(consumedQuoteId.current, quoteRequest);
    const result = consumeQuoteRequest(
      el.value,
      consumedQuoteId.current,
      quoteRequest,
    );
    consumedQuoteId.current = result.consumedId;
    // An image-only request also puts the cursor in the draft for a caption.
    if (images.length > 0) {
      void attachmentsFromPaths(images).then(addAttachments);
      if (!result.changed) el.focus();
    }
    if (result.changed) {
      el.value = result.draft;
      resizeComposer(el);
      setDraft(result.draft);
      syncHasValue(result.draft, attachmentsRef.current);
      setSlash(null);
      setMention(null);
      setCreatingSkill(false);
      setCreateError(null);
      el.setSelectionRange(result.draft.length, result.draft.length);
      el.focus();
    }
    onQuoteRequestConsumed?.(quoteRequest.id);
  }, [addAttachments, onQuoteRequestConsumed, quoteRequest, syncHasValue]);

  // `/btw ` opens the side conversation as soon as it is typed, carrying any
  // text after it over as the unsent side question.
  const enterBtwFromPrefix = useCallback(
    (el: HTMLTextAreaElement) => {
      if (!onBtwCommand || inboxCard || noteCard || handoffCard) return false;
      if (attachmentsRef.current.length > 0) return false;
      const rest = consumeBtwPrefix(el.value);
      if (rest == null || onBtwCommand(rest, { draft: true }) === false) {
        return false;
      }
      el.value = "";
      resizeComposer(el);
      draftRevisionRef.current += 1;
      setDraft("");
      onDraftChange?.("");
      syncHasValue("", attachmentsRef.current);
      setSlash(null);
      setMention(null);
      return true;
    },
    [
      handoffCard,
      inboxCard,
      noteCard,
      onBtwCommand,
      onDraftChange,
      syncHasValue,
    ],
  );

  const pickSkill = useCallback(
    (skill: Skill) => {
      const el = ref.current;
      const token = slashRef.current;
      if (!el || !token) {
        setSlash(null);
        setCreatingSkill(false);
        return;
      }
      const sessionFolderCommand =
        skill.kind === "builtin" &&
        skill.name === SESSION_FOLDER_COMMAND.name &&
        !!onPlaceInFolder;
      if (sessionFolderCommand) {
        const next = replaceSlashToken(
          el.value,
          token,
          SESSION_FOLDER_COMMAND.invocation,
        );
        el.value = next;
        resizeComposer(el);
        let cursor = token.start + SESSION_FOLDER_COMMAND.invocation.length + 1;
        if (next[cursor] === " ") cursor += 1;
        el.setSelectionRange(cursor, cursor);
        setDraft(next);
        syncHasValue(next, attachmentsRef.current);
        setSlash(null);
        setCreatingSkill(false);
        openSessionFolderPicker();
        return;
      }
      const next = replaceSlashToken(el.value, token, skill.invocation);
      el.value = next;
      resizeComposer(el);
      let cursor = token.start + skill.invocation.length + 1;
      if (next[cursor] === " ") cursor += 1;
      el.setSelectionRange(cursor, cursor);
      setDraft(next);
      syncHasValue(next, attachmentsRef.current);
      setSlash(null);
      setCreatingSkill(false);
      if (skill.kind === "builtin" && skill.name === BTW_COMMAND.name) {
        enterBtwFromPrefix(el);
      }
      el.focus();
    },
    [
      enterBtwFromPrefix,
      onPlaceInFolder,
      openSessionFolderPicker,
      syncHasValue,
    ],
  );

  const pickMention = useCallback(
    (file: ProjectFile) => {
      const el = ref.current;
      const token = mentionRef.current;
      if (!el || !token) {
        setMention(null);
        return;
      }
      const label = isNoteMentionPath(file.path)
        ? file.relative
        : mentionLabel(file, mentionIndexRef.current);
      const next = replaceMentionToken(el.value, token, label);
      el.value = next;
      resizeComposer(el);
      let cursor = token.start + label.length + 1;
      if (next[cursor] === " ") cursor += 1;
      el.setSelectionRange(cursor, cursor);
      setDraft(next);
      syncHasValue(next, attachmentsRef.current);
      setMention(null);
      el.focus();
    },
    [syncHasValue],
  );

  useEffect(() => {
    if (!focused || disabled) return;

    const composer = ref.current?.closest("[data-composer]");
    const activeComposer = document.activeElement?.closest("[data-composer]");
    const activeComposerHidden = activeComposer?.closest(
      '[aria-hidden="true"], [inert]',
    );
    // Inactive workspace tabs stay mounted, so focus can still be sitting in
    // their composer when a new session becomes active. Only preserve focus
    // for another composer that is still visible (for example, a split pane).
    if (activeComposer && activeComposer !== composer && !activeComposerHidden)
      return;

    if (
      composer?.querySelector(
        "[data-skill-picker], [data-session-folder-picker], [data-mention-picker], [data-composer-plus], [data-question-form]",
      )
    )
      return;
    // Model/access/branch/settings/file pickers render through a portal into
    // document.body (see Popover.tsx), so they never appear under this
    // composer's own DOM subtree — check the whole document for those.
    if (
      document.querySelector(
        "[data-model-picker], [data-access-picker], [data-model-settings], [data-file-picker], [data-branch-picker]",
      )
    )
      return;
    // Pane activation already positions the composer. Native focus scrolling
    // otherwise walks the entire workspace and can move transcript ancestors.
    if (ref.current && document.activeElement !== ref.current)
      ref.current.focus({ preventScroll: true });
  }, [disabled, focused, question, busy, focusToken]);

  useEffect(() => {
    if (!enabled || disabled) {
      setFileDrag(false);
      return;
    }
    const dropRoot = () =>
      boxRef.current?.closest("[data-session-drop]") as HTMLElement | null;
    let nativeDropAt = 0;

    const toClientPoint = (x: number, y: number) => {
      const scale = window.devicePixelRatio || 1;
      // Tauri types this as PhysicalPosition, but macOS wry reports logical
      // points. Only scale down when the point sits outside the CSS viewport.
      if (scale !== 1 && (x > window.innerWidth || y > window.innerHeight)) {
        return { x: x / scale, y: y / scale };
      }
      return { x, y };
    };

    const overTarget = (x: number, y: number) => {
      const root = dropRoot();
      if (!root) return false;
      const point = toClientPoint(x, y);
      const rect = root.getBoundingClientRect();
      return (
        point.x >= rect.left &&
        point.x <= rect.right &&
        point.y >= rect.top &&
        point.y <= rect.bottom
      );
    };

    const onDragOver = (event: DragEvent) => {
      const data = event.dataTransfer;
      if (!hasFiles(data)) return;
      event.preventDefault();
      if (!attachmentsSupported) return;
      data.dropEffect = "copy";
      setFileDrag(true);
    };
    const onDragLeave = (event: DragEvent) => {
      const root = dropRoot();
      if (!root) return;
      const next = event.relatedTarget as Node | null;
      if (next && root.contains(next)) return;
      setFileDrag(false);
    };
    const onDrop = (event: DragEvent) => {
      const data = event.dataTransfer;
      if (!hasFiles(data)) return;
      event.preventDefault();
      setFileDrag(false);
      if (!attachmentsSupported) return;
      if (Date.now() - nativeDropAt < 250) return;
      const files = [...data.files];
      if (files.length === 0) return;
      void attachmentsFromFiles(files).then(addAttachments);
    };

    const onExplorerFilePointerDrag = (event: Event) => {
      const detail = (event as CustomEvent<ExplorerFilePointerDragDetail>)
        .detail;
      if (!detail || detail.type === "end") {
        setFileDrag(false);
        return;
      }
      const over = overTarget(detail.x, detail.y);
      if (detail.type === "move") {
        setFileDrag(over && attachmentsSupported);
        return;
      }
      setFileDrag(false);
      if (!over || !attachmentsSupported) return;
      void attachmentsFromPaths([detail.path]).then(addAttachments);
    };

    const root = dropRoot();
    root?.addEventListener("dragover", onDragOver);
    root?.addEventListener("dragleave", onDragLeave);
    root?.addEventListener("drop", onDrop);
    window.addEventListener(
      EXPLORER_FILE_POINTER_DRAG_EVENT,
      onExplorerFilePointerDrag,
    );

    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "leave") {
          setFileDrag(false);
          return;
        }
        const { x, y } = event.payload.position;
        const over = overTarget(x, y);
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setFileDrag(over && attachmentsSupported);
          return;
        }
        if (event.payload.type !== "drop") return;
        setFileDrag(false);
        if (!over || !attachmentsSupported) return;
        nativeDropAt = Date.now();
        void attachmentsFromPaths(event.payload.paths).then(addAttachments);
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      root?.removeEventListener("dragover", onDragOver);
      root?.removeEventListener("dragleave", onDragLeave);
      root?.removeEventListener("drop", onDrop);
      window.removeEventListener(
        EXPLORER_FILE_POINTER_DRAG_EVENT,
        onExplorerFilePointerDrag,
      );
      unlisten?.();
    };
  }, [addAttachments, attachmentsSupported, enabled]);
  const restoreDraft = useCallback(
    (
      text: string,
      nextAttachments: Attachment[],
      borrowedIds: ReadonlySet<string> = borrowedAttachmentIdsRef.current,
    ) => {
      setDraft(text);
      onDraftChange?.(text);
      if (ref.current) {
        ref.current.value = text;
        ref.current.style.height = "auto";
        ref.current.style.height = `${Math.min(ref.current.scrollHeight, 240)}px`;
      }

      const nextIds = new Set(nextAttachments.map((file) => file.id));
      for (const file of attachmentsRef.current) {
        if (
          nextIds.has(file.id) ||
          borrowedAttachmentIdsRef.current.delete(file.id)
        ) {
          continue;
        }
        revokeAttachment(file);
      }
      borrowedAttachmentIdsRef.current = new Set(
        nextAttachments
          .filter((file) => borrowedIds.has(file.id))
          .map((file) => file.id),
      );
      attachmentsRef.current = nextAttachments;
      setAttachments(nextAttachments);
      syncHasValue(text, nextAttachments);
      ref.current?.focus();
    },
    [onDraftChange, syncHasValue],
  );

  const exitEditMode = useCallback(() => {
    draftRevisionRef.current += 1;
    pasteGenerationRef.current += 1;
    if (ref.current) {
      ref.current.value = "";
      ref.current.style.height = "auto";
    }
    setDraft("");
    onDraftChange?.("");
    const previous = attachmentsRef.current;
    for (const file of previous) {
      if (!borrowedAttachmentIdsRef.current.delete(file.id)) {
        revokeAttachment(file);
      }
    }
    attachmentsRef.current = [];
    setAttachments([]);
    setResendEdited(false);
    onEditingLastTurnChange?.(false);
    setPlusOpen(false);
    setSlash(null);
    setMention(null);
    syncHasValue("", []);
    ref.current?.focus();
  }, [onDraftChange, onEditingLastTurnChange, syncHasValue]);

  const recallLastTurn = useCallback(() => {
    if (!editLastTurnSupported || !lastTurnRecall) return;
    if (resendEdited) {
      exitEditMode();
      return;
    }
    restoreDraft(
      lastTurnRecall.text,
      lastTurnRecall.attachments,
      new Set(lastTurnRecall.attachments.map((file) => file.id)),
    );
    setResendEdited(true);
    onEditingLastTurnChange?.(true);
  }, [
    editLastTurnSupported,
    exitEditMode,
    lastTurnRecall,
    onEditingLastTurnChange,
    resendEdited,
    restoreDraft,
  ]);

  useEffect(() => {
    draftRevisionRef.current += 1;
    setResendEdited(false);
    onEditingLastTurnChange?.(false);
  }, [sessionId, onEditingLastTurnChange]);

  useEffect(() => {
    if (editLastTurnSupported) return;
    setResendEdited(false);
    onEditingLastTurnChange?.(false);
  }, [editLastTurnSupported, onEditingLastTurnChange]);

  useEffect(() => {
    if (!editLastTurnSupported || !onRecallLastTurnReady) return;
    onRecallLastTurnReady(recallLastTurn);
  }, [editLastTurnSupported, onRecallLastTurnReady, recallLastTurn]);

  const rememberPaste = (work: Promise<void>) => {
    const flight = work.then(
      () => undefined,
      () => undefined,
    );
    const previous = pasteFlightRef.current;
    const joined = previous ? previous.then(() => flight) : flight;
    pasteFlightRef.current = joined;
    void joined.finally(() => {
      if (pasteFlightRef.current === joined) pasteFlightRef.current = null;
    });
  };
  /**
   * `spoken`: sent by voice (VoiceButton), which a working agent takes as a
   * side question. `alternate`: the alternate send (Ctrl/Cmd+Enter or a
   * modified click, `followUpSend.ts`), which delivers a mid-turn message the
   * other way from the Settings choice.
   */
  const submit = (value: string, spoken = false, alternate = false) => {
    if (disabled || worktreeRemoved || submitLockRef.current) return;
    // A file still being read on this computer would go as the file: wait.
    if (attachmentsRef.current.some((file) => file.reading)) {
      setPasteError("Still reading the attached files on this computer. Send again in a moment.");
      return;
    }
    // A new message interrupts a reply still being read out.
    stopSpeaking();
    submitLockRef.current = true;
    void completeSubmit(value, spoken, alternate).finally(() => {
      submitLockRef.current = false;
    });
  };
  /** Writes dictated words in at the cursor, as typing them would. */
  const insertDictation = (text: string) => {
    const el = ref.current;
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
    syncHasValue(next, attachmentsRef.current);
    syncTokensFromTextarea(el);
  };
  const completeSubmit = async (
    submittedValue: string,
    spoken = false,
    alternate = false,
  ) => {
    let pending = pasteFlightRef.current;
    const generation = pasteGenerationRef.current;
    while (pending) {
      await pending;
      // A reset or an earlier send retired this draft while the read was out.
      if (pasteGenerationRef.current !== generation) return;
      pending = pasteFlightRef.current;
    }
    const value = ref.current?.value ?? submittedValue;
    if (disabled || worktreeRemoved) return;
    const draftCommand = canSaveDraft
      ? consumeDraftCommand(value)
      : { text: value, matched: false };
    if ((draftSelected || draftCommand.matched) && onSaveDraft) {
      const files = attachmentsRef.current;
      const text = draftCommand.text;
      if (!text.trim() && files.length === 0) return;
      const accepted = onSaveDraft(text, files);
      if (accepted === false || !ref.current) return;
      pasteGenerationRef.current += 1;
      ref.current.value = "";
      ref.current.style.height = "auto";
      setDraft("");
      onDraftChange?.("");
      setAttachments([]);
      setDraftSelected(false);
      setPlusOpen(false);
      setSlash(null);
      setMention(null);
      setCreatingSkill(false);
      setCreateError(null);
      syncHasValue("", []);
      return;
    }
    const folderCommand = consumeSessionFolderCommand(value);
    const btwCommand = consumeBtwCommand(value);
    // Spoken while the agent works: an agent that takes a message mid-turn
    // (`steerable`: Claude, Codex, …) hears it in the turn, as the terminal and
    // a typed message do (the owner, 2026-10-25: "in case of Claude we don't
    // need /btw"). Only one that cannot gets it as a side question (`/btw`),
    // and one with neither (BTW_HARNESSES) gets it as a message.
    const spokenAside = spoken && busy && !steerable && value.trim() !== "";
    const asideAccepted =
      (btwCommand.matched || spokenAside) &&
      onBtwCommand != null &&
      attachmentsRef.current.length === 0 &&
      !inboxCard &&
      !noteCard &&
      !handoffCard
        ? onBtwCommand(btwCommand.matched ? btwCommand.text : value) !== false
        : null;
    // A typed `/btw` the side sheet turned down stays in the box; a spoken one is sent below.
    if (asideAccepted === false && btwCommand.matched) return;
    if (asideAccepted) {
      pasteGenerationRef.current += 1;
      if (ref.current) {
        ref.current.value = "";
        ref.current.style.height = "auto";
      }
      setDraft("");
      onDraftChange?.("");
      setPlusOpen(false);
      setSlash(null);
      setMention(null);
      setCreatingSkill(false);
      setCreateError(null);
      syncHasValue("", []);
      return;
    }
    if (folderCommand.matched && onPlaceInFolder && !sessionFolderSelected) {
      openSessionFolderPicker();
      return;
    }

    if (isCompactCommand(value)) {
      if (!onCompactContext?.()) return;
      if (!ref.current) return;
      pasteGenerationRef.current += 1;
      ref.current.value = "";
      ref.current.style.height = "auto";
      setDraft("");
      onDraftChange?.("");
      setPlusOpen(false);
      setSlash(null);
      setMention(null);
      setCreatingSkill(false);
      setCreateError(null);
      syncHasValue("", attachmentsRef.current);
      return;
    }

    const command = consumePlanCommand(
      folderCommand.matched && sessionFolderSelected
        ? folderCommand.text
        : value,
    );
    const orchestratorCommand =
      !hideTopBar && !command.planning
        ? consumeOrchestratorCommand(command.text)
        : { text: command.text, matched: false };
    const text = isNativeCommandPrompt(orchestratorCommand.text, harness)
      ? orchestratorCommand.text
      : composeInboxMessage(inboxCard, orchestratorCommand.text);
    const submittedText =
      operatorSelected && !consumeOperatorCommand(text).matched
        ? `/operator ${text}`
        : text;
    const files = attachmentsRef.current;
    if (!text && files.length === 0 && !noteCard && !handoffCard) return;
    // No mode chosen for this message and the Orchestrator pill is on: the default applies. Whether the
    // session can take it (a run in progress, a pending answer) is `useSubmitSession.ts`'s to say. A raw
    // native command (`/review` on a CLI that runs them) and an Operator message are never planned.
    const orchestrationFree =
      !hideTopBar &&
      !planSelected &&
      !command.planning &&
      !operatorSelected &&
      !resendEdited &&
      !consumeOperatorCommand(text).matched &&
      !isNativeCommandPrompt(text, harness);
    // A stage the owner picked from the Orchestrator's menu: an explicit choice, so never the default (and never
    // stepped aside for a pending answer or a busy agent: it is the owner's own job). Only while nothing else is chosen.
    const stageJob = orchestrationFree ? orchestrationStage : null;
    const orchestrateByDefault = orchestrationFree && !stageJob && !orchestrationOff && !orchestratorCommand.matched;
    // Clear the parent draft before onSubmit. The app can synchronously remount
    // the composer when the first message leaves an empty session (EmptySession →
    // docked layout). If draftRef still holds the sent text, the new instance
    // resurrects it as initialDraft.
    const resendDraftRevision = draftRevisionRef.current;
    const resendBorrowedAttachmentIds = new Set(
      borrowedAttachmentIdsRef.current,
    );
    onDraftChange?.("");
    const accepted = onSubmit(submittedText, files, {
      // What the owner typed in the composer.
      origin: "owner",
      intent:
        planSelected || command.planning
          ? "plan"
          : orchestratorCommand.matched || orchestrateByDefault || stageJob
            ? "orchestrate"
            : "default",
      ...(orchestrateByDefault ? { modeDefault: true } : {}),
      ...(stageJob ? { orchestrationStage: stageJob } : {}),
      // Drafting asks the orchestrator for documents only, in words the engine also enforces (`draftingRequest`).
      ...(stageJob === "drafting" ? { agentPrompt: draftingRequest(text) } : {}),
      ...(researchSelected && researchAvailable ? { research: true } : {}),
      ...(alternate ? { alternateFollowUp: true } : {}),
      ...(resendEdited
        ? {
            resendEdited: true,
            onResendRejected: ({ providerRewound }) => {
              if (draftRevisionRef.current !== resendDraftRevision) return;
              restoreDraft(text, files, resendBorrowedAttachmentIds);
              setResendEdited(!providerRewound);
              onEditingLastTurnChange?.(!providerRewound);
            },
          }
        : {}),
    });
    // The app can reject a turn before it is recorded (for example while an
    // orchestration is paused). Keep the user's text, files and selected mode
    // intact so resolving the blocker never destroys their work.
    if (accepted === false) {
      restoreDraft(text, files);
      return;
    }
    pasteGenerationRef.current += 1;
    if (ref.current) {
      ref.current.value = "";
      ref.current.style.height = "auto";
    }
    setDraft("");
    onDraftChange?.("");
    borrowedAttachmentIdsRef.current.clear();
    attachmentsRef.current = [];
    setAttachments([]);
    setResendEdited(false);
    onEditingLastTurnChange?.(false);
    setPlanSelected(false);
    setOperatorSelected(false);
    setOrchestrationStage(null);
    setResearchSelected(false);
    setSessionFolderSelected(false);
    setSessionFolderOpen(false);
    setPlusOpen(false);
    setSlash(null);
    setMention(null);
    setCreatingSkill(false);
    setCreateError(null);
    setPasteError(null);
    syncHasValue("", []);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    if (isImeComposition(e.nativeEvent)) return;
    if (creatingSkill) return;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      consumeBtwCommand(e.currentTarget.value).matched
    ) {
      e.preventDefault();
      submit(e.currentTarget.value);
      return;
    }

    if (
      e.key === " " &&
      runsSessionFolderCommandOnSpace({
        text: e.currentTarget.value,
        selectionStart: e.currentTarget.selectionStart,
        selectionEnd: e.currentTarget.selectionEnd,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      })
    ) {
      e.preventDefault();
      openSessionFolderPicker();
      return;
    }

    if (mentionOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (rankedFiles.length === 0) return;
        setMentionActive((index) => (index + 1) % rankedFiles.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (rankedFiles.length === 0) return;
        setMentionActive(
          (index) => (index - 1 + rankedFiles.length) % rankedFiles.length,
        );
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMention(null);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const file = rankedFiles[mentionActive];
        if (file) pickMention(file);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        const file = rankedFiles[mentionActive];
        if (file) {
          e.preventDefault();
          pickMention(file);
          return;
        }
        setMention(null);
      }
    }

    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      (isCompactCommand(e.currentTarget.value) ||
        isSessionFolderCommand(e.currentTarget.value))
    ) {
      e.preventDefault();
      submit(e.currentTarget.value);
      return;
    }

    if (slash) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (rankedSkills.length === 0) return;
        setSkillActive((index) => (index + 1) % rankedSkills.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (rankedSkills.length === 0) return;
        setSkillActive(
          (index) => (index - 1 + rankedSkills.length) % rankedSkills.length,
        );
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlash(null);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const skill = rankedSkills[skillActive];
        if (skill) pickSkill(skill);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        const skill = rankedSkills[skillActive];
        if (skill) {
          e.preventDefault();
          pickSkill(skill);
          return;
        }
        if (!slash.query) {
          e.preventDefault();
          return;
        }
        setSlash(null);
      }
    }

    if (
      e.key === "ArrowUp" &&
      editLastTurnSupported &&
      navigationEmpty &&
      e.currentTarget.selectionStart === 0 &&
      e.currentTarget.selectionEnd === 0
    ) {
      e.preventDefault();
      recallLastTurn();
      return;
    }

    const alternate = isAlternateSend(e, IS_MAC);
    if (alternate || (e.key === "Enter" && !e.shiftKey)) {
      e.preventDefault();
      submit(e.currentTarget.value, false, alternate);
    }
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (
      !draftWorkspace ||
      !onWorkspaceModeChange ||
      !enabled ||
      busy ||
      isImeComposition(e.nativeEvent) ||
      !isWorkspaceModeShortcut(e)
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const next =
      (workspaceMode ?? "current") === "current" ? "worktree" : "current";
    if (next === "worktree" && !resolvedWorktreeBase) return;
    onWorkspaceModeChange(
      next,
      next === "worktree" ? resolvedWorktreeBase : undefined,
    );
    ref.current?.focus();
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    setPasteError(null);
    const messageFiles = messageFilesFromClipboard(e.clipboardData);
    if (messageFiles) {
      e.preventDefault();
      const generation = pasteGenerationRef.current;
      const captured = captureDraft(e.currentTarget);
      const text = e.clipboardData.getData("text/plain");
      if (captured) insertRestoredText(captured, text);
      if (!attachmentsSupported) return;
      rememberPaste(
        attachmentsFromFiles(messageFiles).then((pasted) => {
          if (pasteGenerationRef.current !== generation) {
            pasted.forEach(revokeAttachment);
            return;
          }
          addAttachments(pasted);
        }),
      );
      return;
    }
    const files = filesFromClipboard(e.clipboardData);
    if (files.length === 0) {
      // A webview reports a paste as text only, so a screenshot or a file
      // copied in a file manager arrives with nothing to attach; both live on
      // the native clipboard.
      if (!attachmentsSupported) return;
      const text = e.clipboardData.getData("text/plain");
      // Prose and whitespace alike are the webview's to insert.
      if (text && !isFileReferenceText(text)) return;
      // A file URI becomes a chip, so it is kept out of the draft; with no text
      // at all the paste carried an image the webview cannot see.
      e.preventDefault();
      // Captured before the read crosses an IPC hop. Send and draft reset bump
      // the generation, so a finished read cannot attach onto a draft that is gone.
      const generation = pasteGenerationRef.current;
      const captured = isFileReferenceText(text)
        ? captureDraft(e.currentTarget)
        : null;
      rememberPaste(
        nativeClipboardAttachments(text)
          .then(({ files: pasted, warning }) => {
            if (pasteGenerationRef.current !== generation) {
              pasted.forEach(revokeAttachment);
              return;
            }
            if (pasted.length) {
              // WebKit can insert the URI after preventDefault. The chip
              // replaces it, so the draft must not keep that text.
              if (captured) dropPastedText(captured, text);
              addAttachments(pasted);
            } else if (captured) insertRestoredText(captured, text);
            if (warning) setPasteError(warning);
          })
          .catch((reason: unknown) => {
            if (pasteGenerationRef.current !== generation) return;
            setPasteError(
              reason instanceof Error ? reason.message : String(reason),
            );
          }),
      );
      return;
    }
    e.preventDefault();
    if (!attachmentsSupported) return;
    const generation = pasteGenerationRef.current;
    rememberPaste(
      attachmentsFromFiles(files).then((pasted) => {
        if (pasteGenerationRef.current !== generation) {
          pasted.forEach(revokeAttachment);
          return;
        }
        addAttachments(pasted);
      }),
    );
  };

  const attachFromPicker = () => {
    if (!attachmentsSupported) return;
    void pickAttachments().then((files) => {
      addAttachments(files);
      ref.current?.focus();
    });
  };

  // The + menu's Upload file: in the default menu, and under a page's own (`plusMenu`).
  const uploadRow = worksHere("composer:upload-file") ? (
    <button
      type="button"
      disabled={!attachmentsSupported}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        setPlusOpen(false);
        attachFromPicker();
      }}
      className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10 disabled:cursor-not-allowed disabled:opacity-40"
    >
      <FilePlus className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">
        <span className="block text-[13px]">Upload file</span>
        <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
          {attachmentsSupported ? "Attach files or images" : `${HARNESS_TITLE[harness]} does not support attachments`}
        </span>
      </span>
    </button>
  ) : null;

  return (
    <div
      data-composer
      className={`relative shrink-0 ${compact ? "" : "p-1.5 pt-0"}`}
      onMouseDown={disabled ? undefined : onFocus}
      onKeyDownCapture={disabled ? undefined : onComposerKeyDown}
    >
      {question && onQuestionReply ? (
        <QuestionForm
          prompt={question}
          onReply={onQuestionReply}
          onInteraction={onQuestionInteraction}
        />
      ) : null}
      {children}
      {usageLimit ? (
        <UsageLimitNotice
          limit={usageLimit}
          onResume={onUsageLimitResume}
          onResumeAtReset={onUsageLimitResumeAtReset}
          onDismiss={onUsageLimitDismiss}
          accountPicker={
            onUsageLimitAccountChange ? (
              <UsageLimitAccountPicker
                harness={harness}
                accountId={providerAccountId}
                onSelect={onUsageLimitAccountChange}
              />
            ) : undefined
          }
        />
      ) : null}
      <MessageQueue
        messages={queuedMessages}
        status={queueStatus}
        onDelete={onDeleteQueuedMessage}
        onEdit={onEditQueuedMessage}
        onEditingChange={onQueuedMessageEditingChange}
        onSteer={onSteerQueuedMessage}
        onResume={onResumeQueue}
      />
      <div className="relative overflow-visible">
        {sessionFolderOpen ? (
          <div className="absolute inset-x-0 bottom-full z-30 mb-1">
            <SessionFolderPicker
              folders={sessionFolders}
              onPick={(target) => {
                setSessionFolderOpen(false);
                setSessionFolderSelected(true);
                onPlaceInFolder?.(target);
                const el = ref.current;
                if (!el) return;
                const cursor = el.selectionStart ?? el.value.length;
                if (/^\s*\/add-to-folder$/i.test(el.value)) {
                  el.value = `${el.value} `;
                  resizeComposer(el);
                  setDraft(el.value);
                  syncHasValue(el.value, attachmentsRef.current);
                  el.setSelectionRange(el.value.length, el.value.length);
                } else {
                  el.setSelectionRange(cursor, cursor);
                }
                requestAnimationFrame(() => el.focus());
              }}
              onDismiss={() => {
                setSessionFolderOpen(false);
                ref.current?.focus();
              }}
            />
          </div>
        ) : skillPickerOpen ? (
          <div className="absolute inset-x-0 bottom-full z-30 mb-1">
            <SkillPicker
              skills={rankedSkills}
              query={slash?.query ?? ""}
              active={skillActive}
              creating={creatingSkill}
              cwd={executionCwd}
              error={createError}
              busy={createBusy}
              onActive={setSkillActive}
              onPick={pickSkill}
              onStartCreate={() => {
                setCreatingSkill(true);
                setCreateError(null);
              }}
              onCancelCreate={() => {
                setCreatingSkill(false);
                setCreateError(null);
                const el = ref.current;
                if (el) syncTokensFromTextarea(el);
                el?.focus();
              }}
              onCreate={(name, scope) => {
                setCreateBusy(true);
                setCreateError(null);
                void createBlankSkill({ cwd: executionCwd, name, scope })
                  .then((path) => {
                    const el = ref.current;
                    const token = slashRef.current;
                    if (el && token) {
                      const rest = el.value.slice(token.end).replace(/^\s/, "");
                      const next = `${el.value.slice(0, token.start)}${rest}`;
                      el.value = next;
                      resizeComposer(el);
                      el.setSelectionRange(token.start, token.start);
                      setDraft(next);
                      syncHasValue(next, attachments);
                    }
                    setCreatingSkill(false);
                    setSlash(null);
                    setCreateError(null);
                    void skillCatalog
                      .refresh({ refresh: true })
                      .catch(() => undefined);
                    // A project skill is a file to fill in; a personal one is
                    // the engine's, edited in Settings › Skills.
                    if (path) onOpenFile?.(path);
                    el?.focus();
                  })
                  .catch((err: unknown) => {
                    setCreateError(
                      err instanceof Error ? err.message : String(err),
                    );
                  })
                  .finally(() => setCreateBusy(false));
              }}
            />
          </div>
        ) : null}
        {mentionOpen && !pickerOpen ? (
          <div className="absolute inset-x-0 bottom-full z-30 mb-1">
            <FileMentionPicker
              files={rankedFiles}
              query={mention?.query ?? ""}
              active={mentionActive}
              loading={
                looksLikeProject(executionCwd) &&
                peekProjectFiles(executionCwd) == null
              }
              includeNotes={notesEnabled}
              onActive={setMentionActive}
              onPick={pickMention}
            />
          </div>
        ) : null}
        <div
          ref={boxRef}
          data-composer-box
          data-composer-editing={resendEdited ? "" : undefined}
          // No backdrop blur: over the see-through window a blur renders as a
          // solid grey layer, and nothing scrolls behind the box to blur
          // (the owner, 2026-10-26: "make the input box a bit transparent").
          className={`relative z-10 border bg-content/[0.04] ${
            resendEdited
              ? "edit-last-turn-composer rounded-lg"
              : "rounded-lg border-content/10 has-focus:border-content/20"
          } ${
            fileDrag
              ? "border-accent/60"
              : resendEdited
                ? ""
                : "border-content/10 has-focus:border-content/20"
          }`}
        >
          {fileDrag ? (
            <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-lg bg-accent/8 text-[12px] text-content/70">
              Drop files to attach
            </div>
          ) : null}
          {hideTopBar && !resolvedVoiceHelpPageId ? null : (
            <div className="flex min-w-0 items-center gap-2.5 overflow-hidden px-3 pt-2.5">
              {hideTopBar || hideProjectPicker ? null : (
                <CwdPicker
                  cwd={cwd}
                  recents={recents}
                  projectLogoPath={projectLogoPath}
                  enabled={enabled}
                  onCwdChange={onCwdChange}
                  onNewTerminal={worktreeRemoved ? undefined : onNewTerminal}
                  onClose={() => ref.current?.focus()}
                />
              )}
              {hideTopBar || hideBranchPicker ? null : draftWorkspace &&
                onWorkspaceModeChange &&
                onWorktreeBaseChange ? (
                <>
                  <WorkspacePicker
                    cwd={executionCwd}
                    mode={workspaceMode ?? "current"}
                    base={resolvedWorktreeBase}
                    enabled={enabled && !busy}
                    onModeChange={onWorkspaceModeChange}
                    onBaseChange={onWorktreeBaseChange}
                    onSelectWorktree={onWorktreeChange}
                    onOpenSettings={onManageWorktrees}
                    onClose={() => ref.current?.focus()}
                  />
                  {(workspaceMode ?? "current") === "current" ? (
                    <BranchPicker
                      cwd={executionCwd}
                      branch={branch}
                      enabled={enabled && !busy}
                      onChange={onBranchChange}
                      onClose={() => ref.current?.focus()}
                    />
                  ) : null}
                </>
              ) : worktreeRemoved && onWorktreeChange ? (
                <WorktreePicker
                  cwd={cwd}
                  executionCwd={executionCwd}
                  enabled={enabled && !busy}
                  onSelect={onWorktreeChange}
                  worktreeRemoved={worktreeRemoved}
                  onBranchChange={onBranchChange}
                  onManage={onManageWorktrees}
                  onClose={() => ref.current?.focus()}
                />
              ) : (
                <>
                  {onWorktreeChange ? (
                    <WorkspaceIdentity
                      worktree={pathKey(cwd) !== pathKey(executionCwd)}
                    />
                  ) : null}
                  <BranchPicker
                    cwd={executionCwd}
                    branch={branch}
                    enabled={enabled && !busy}
                    onChange={onBranchChange}
                    onClose={() => ref.current?.focus()}
                  />
                </>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                {hideTopBar ? null : (
                  <>
                    {cache ? <CacheMeter cache={cache} /> : null}
                    <ContextMeter
                      usage={context}
                      onCompact={
                        compactSupported && !worktreeRemoved
                          ? onCompactContext
                          : undefined
                      }
                      compactDisabled={busy}
                    />
                  </>
                )}
                {resolvedVoiceHelpPageId ? (
                  <VoiceHelpBlob pageId={resolvedVoiceHelpPageId} variant="composer" />
                ) : null}
              </div>
            </div>
          )}

          {attachments.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 px-3 pt-2">
              {attachments.map((file) => (
                <AttachmentChip
                  key={file.id}
                  attachment={file}
                  onRemove={() => removeAttachment(file.id)}
                />
              ))}
            </div>
          ) : null}

          {pasteError ? (
            <p role="alert" className="px-3 pt-2 text-xs text-red-400">
              {pasteError}
            </p>
          ) : null}

          {inboxCard ? (
            <InboxMiniCard card={inboxCard} onDismiss={onInboxCardDismiss} />
          ) : null}

          {noteCard ? (
            <NoteMiniCard card={noteCard} onDismiss={onNoteCardDismiss} />
          ) : null}

          {handoffCard ? (
            <HandoffMiniCard
              card={handoffCard}
              onDismiss={onHandoffCardDismiss}
            />
          ) : null}

          <div className="relative">
            <div
              ref={highlightRef}
              aria-hidden
              style={{ textIndent: modeIndent }}
              className={`composer-highlight pointer-events-none absolute inset-0 max-h-40 overflow-hidden whitespace-pre-wrap wrap-break-word px-3 text-sm leading-5.5 text-content font-sans py-3`}
            >
              <ComposerHighlight
                text={draft}
                mode={leadingMode}
                names={skillNames}
                mentions={mentionIndex.labels}
              />
            </div>
            <textarea
              ref={ref}
              data-composer-empty={navigationEmpty ? "true" : undefined}
              style={{ textIndent: modeIndent }}
              rows={1}
              spellCheck={false}
              defaultValue={initialDraft}
              placeholder={
                worktreeRemoved
                  ? "Select a branch or worktree to continue…"
                  : inboxCard
                    ? "Add a note, or send to start…"
                    : noteCard
                      ? "Add a message, or send…"
                      : handoffCard
                        ? "Add context, or send to continue…"
                        : (placeholder ??
                          "Ask, build, / for commands, @ for references... ")
              }
              aria-label={inputAriaLabel}
              disabled={disabled}
              className={`composer-field scrollbar-none relative max-h-40 w-full resize-none overflow-x-hidden whitespace-pre-wrap wrap-break-word bg-transparent px-3 text-sm leading-5.5 outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap font-sans py-3`}
              onFocus={onFocus}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onScroll={(e) => syncHighlightScroll(e.currentTarget)}
              onClick={(e) => syncTokensFromTextarea(e.currentTarget)}
              onKeyUp={(e) => syncTokensFromTextarea(e.currentTarget)}
              onSelect={(e) => syncTokensFromTextarea(e.currentTarget)}
              onInput={(e) => {
                const el = e.currentTarget;
                if (enterBtwFromPrefix(el)) return;
                resizeComposer(el);
                draftRevisionRef.current += 1;
                setDraft(el.value);
                setPasteError(null);
                if (
                  sessionFolderSelected &&
                  !consumeSessionFolderCommand(el.value).matched
                ) {
                  setSessionFolderSelected(false);
                }
                syncHasValue(el.value, attachments);
                syncTokensFromTextarea(el);
              }}
            />
          </div>

          <div className="flex items-center gap-1 px-2 pb-2">
            <div
              ref={plusRef}
              className={compact && !plusMenu ? "hidden" : "relative shrink-0"}
            >
              <ToolButton
                label={plusLabel ?? (plusMenu ? "Choose who to talk to" : "Add files or choose a mode")}
                active={plusOpen}
                onClick={() => setPlusOpen((open) => !open)}
              >
                <Plus className="size-3.5" strokeWidth={1.5} />
              </ToolButton>
              {plusOpen && plusMenu ? (
                <Popover
                  anchor={plusRef}
                  side="top"
                  align="start"
                  width={250}
                  onDismiss={() => setPlusOpen(false)}
                  // A flyout from this menu is its own popover; a click in it is not outside.
                  ignore="[data-composer-plus]"
                  data-composer-plus
                  className="p-1.5"
                >
                  {plusMenu(() => setPlusOpen(false))}
                  {/* The chat's own menu keeps the upload a session's has (the owner, 2026-10-28). */}
                  {uploadRow}
                </Popover>
              ) : plusOpen ? (
                <Popover
                  anchor={plusRef}
                  side="top"
                  align="start"
                  width={250}
                  onDismiss={() => setPlusOpen(false)}
                  data-composer-plus
                  className="p-1.5"
                >
                  <p className="px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-content/40">
                    Add to message
                  </p>
                  {uploadRow}
                  {/* ONE ROW EACH (the owner, 2026-11-25): Plan, Research and Draft are the menu's only rows of those
                      names. With the Orchestrator on they run its stage of that name (`orchestrationStage.ts`: PRD
                      planning, sourced research, documents only), and say so; with it off they work as they always did. */}
                  <button
                    type="button"
                    aria-pressed={stageRows ? orchestrationStage === "planning" : planActive}
                    data-orchestration-stage={stageRows ? "planning" : undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (stageRows) {
                        pickStage("planning");
                        return;
                      }
                      setPlanSelected(!planActive);
                      if (planActive) clearLeadingMode(PLAN_COMMAND.name);
                      setOperatorSelected(false);
                      setDraftSelected(false);
                      setPlusOpen(false);
                      ref.current?.focus();
                    }}
                    className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
                  >
                    <AiIdea className="mt-0.5 size-4 shrink-0 text-yellow-300/80" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px]">Plan mode</span>
                      <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
                        {stageRows ? STAGE_DESCRIPTION.planning : "Review a plan before building"}
                      </span>
                    </span>
                    {(stageRows ? orchestrationStage === "planning" : planActive) ? (
                      <Check className="mt-0.5 size-3.5 shrink-0 text-accent" />
                    ) : null}
                  </button>
                  <button
                    type="button"
                    aria-pressed={operatorActive}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setOperatorSelected(!operatorActive);
                      if (operatorActive) {
                        clearLeadingMode(OPERATOR_COMMAND.name);
                      }
                      setPlanSelected(false);
                      setDraftSelected(false);
                      setPlusOpen(false);
                      ref.current?.focus();
                    }}
                    className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
                  >
                    <CursorMagicSelection className="mt-0.5 size-4 shrink-0 text-accent/80" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px]">Operator</span>
                      <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
                        Give this thread access to Watchman
                      </span>
                    </span>
                    {operatorActive ? (
                      <Check className="mt-0.5 size-3.5 shrink-0 text-accent/80" />
                    ) : null}
                  </button>
                  {!hideTopBar && (
                    <button
                      type="button"
                      aria-pressed={orchestrationActive}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        // A stage is picked: this row goes back to Full, the whole flow, and leaves the mode on.
                        if (orchestrationActive && orchestrationStage) {
                          setOrchestrationStage(null);
                          setPlusOpen(false);
                          ref.current?.focus();
                          return;
                        }
                        // On by default: this row takes it off, or puts it back (and leaves Plan, Operator, Draft).
                        setOrchestrationOff(orchestrationActive);
                        setOrchestrationStage(null);
                        if (orchestrationActive) {
                          clearLeadingMode(ORCHESTRATOR_COMMAND.name);
                          // Closing the orchestrator leaves the normal greeting: its intro ends for this session.
                          if (sessionId) markIntroDone(sessionId);
                        } else {
                          // The lead is the planner role of the agent picked here (Settings › Agents › Orchestrator: each
                          // agent that can lead keeps its own setup); the picker still shows it and the owner can change
                          // it before sending. A new conversation takes the planner's agent and model. One that has begun
                          // keeps its agent (switching it would hand the conversation over) but takes the planner's
                          // model on that agent: the live test, 2026-11-18, turned the orchestrator on in a project's
                          // conversation that had begun on Sonnet, and the whole project was led on Sonnet, not Opus.
                          const installed = HARNESSES.filter((id) => modelHarnessAvailable?.(id) ?? true);
                          const next = leadSwitch(plannerPick(installed, modelsFor, harness), { harness, model }, Boolean(draftWorkspace));
                          if (next) onModelChange(next.harness, next.model);
                        }
                        setPlanSelected(false);
                        setOperatorSelected(false);
                        setDraftSelected(false);
                        setPlusOpen(false);
                        ref.current?.focus();
                      }}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
                    >
                      <Share className="mt-0.5 size-4 shrink-0 text-fuchsia-300/65" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px]">Orchestrator</span>
                        <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
                          Plan and coordinate agent work
                        </span>
                      </span>
                      {orchestrationActive && !orchestrationStage && (
                        <Check className="mt-0.5 size-3.5 shrink-0 text-fuchsia-300/80" />
                      )}
                    </button>
                  )}
                  {stageRows || (canSaveDraft && onSaveDraft) ? (
                    <button
                      type="button"
                      aria-pressed={stageRows ? orchestrationStage === "drafting" : draftActive}
                      data-orchestration-stage={stageRows ? "drafting" : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        if (stageRows) {
                          pickStage("drafting");
                          return;
                        }
                        setDraftSelected(!draftActive);
                        if (draftActive) clearLeadingMode(DRAFT_COMMAND.name);
                        setPlanSelected(false);
                        setOperatorSelected(false);
                        setPlusOpen(false);
                        ref.current?.focus();
                      }}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
                    >
                      <CircleDashed className="mt-0.5 size-4 shrink-0 text-content/60" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px]">Draft</span>
                        <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
                          {stageRows ? STAGE_DESCRIPTION.drafting : "Save this message without starting the agent"}
                        </span>
                      </span>
                      {(stageRows ? orchestrationStage === "drafting" : draftActive) ? (
                        <Check className="mt-0.5 size-3.5 shrink-0 text-accent" />
                      ) : null}
                    </button>
                  ) : null}
                  {stageRows || researchAvailable ? (
                    <button
                      type="button"
                      aria-pressed={stageRows ? orchestrationStage === "research" : researchSelected}
                      data-orchestration-stage={stageRows ? "research" : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        if (stageRows) {
                          pickStage("research");
                          return;
                        }
                        setResearchSelected((selected) => !selected);
                        setDraftSelected(false);
                        setPlusOpen(false);
                        ref.current?.focus();
                      }}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10"
                    >
                      <Globe className="mt-0.5 size-4 shrink-0 text-accent/80" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px]">Research</span>
                        <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
                          {stageRows ? STAGE_DESCRIPTION.research : "Small models search the web before the turn"}
                        </span>
                      </span>
                      {(stageRows ? orchestrationStage === "research" : researchSelected) ? (
                        <Check className="mt-0.5 size-3.5 shrink-0 text-accent/80" />
                      ) : null}
                    </button>
                  ) : null}
                  {whiteboardKey ? (
                    <WhiteboardMenuItem
                      on={whiteboardOn}
                      onToggle={() => {
                        whiteboardMode.set(whiteboardKey, !whiteboardOn);
                        setPlusOpen(false);
                        ref.current?.focus();
                      }}
                    />
                  ) : null}
                </Popover>
              ) : null}
            </div>
            {plusChip}
            {!compact && operatorActive ? (
              <ModeCommandPill
                name={OPERATOR_COMMAND.name}
                onClear={() => {
                  setOperatorSelected(false);
                  clearLeadingMode(OPERATOR_COMMAND.name);
                  ref.current?.focus();
                }}
              />
            ) : null}
            {!compact && orchestrationActive ? (
              <ModeCommandPill
                name={ORCHESTRATOR_COMMAND.name}
                stage={orchestrationStage ? STAGE_PILL[orchestrationStage] : undefined}
                onClear={() => {
                  // With a stage picked the X goes back to Full; without one it turns the mode off.
                  if (orchestrationStage) {
                    setOrchestrationStage(null);
                  } else {
                    setOrchestrationOff(true);
                    clearLeadingMode(ORCHESTRATOR_COMMAND.name);
                    // Closing the orchestrator leaves the normal greeting: its intro ends for this session
                    // (the owner, 2026-11-25).
                    if (sessionId) markIntroDone(sessionId);
                  }
                  ref.current?.focus();
                }}
              />
            ) : null}
            {!compact && planActive ? (
              <ModeCommandPill
                name={PLAN_COMMAND.name}
                onClear={() => {
                  setPlanSelected(false);
                  clearLeadingMode(PLAN_COMMAND.name);
                  ref.current?.focus();
                }}
              />
            ) : null}
            {!compact && draftActive ? (
              <ModeCommandPill
                name={DRAFT_COMMAND.name}
                onClear={() => {
                  setDraftSelected(false);
                  clearLeadingMode(DRAFT_COMMAND.name);
                  ref.current?.focus();
                }}
              />
            ) : null}
            {!compact && whiteboardKey ? (
              <WhiteboardChip
                on={whiteboardOn}
                onClear={() => {
                  whiteboardMode.set(whiteboardKey, false);
                  ref.current?.focus();
                }}
              />
            ) : null}
            {!compact && researchSelected && researchAvailable ? (
              <button
                type="button"
                title="Turn off Research"
                aria-label="Turn off Research"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setResearchSelected(false);
                  ref.current?.focus();
                }}
                className="flex h-6.5 shrink-0 items-center gap-1 rounded-md bg-accent/15 px-1.5 text-[11px] font-medium text-accent hover:bg-accent/20"
              >
                <Globe className="size-3.5" />
                Research
                <X className="size-3" />
              </button>
            ) : null}
            <div
              className="composer-toolbar flex min-w-0 flex-1 items-center"
              onWheel={(e) => {
                if (
                  e.target instanceof Element &&
                  e.target.closest(
                    "[data-model-picker], [data-model-control], [data-access-picker], [data-model-settings]",
                  )
                ) {
                  return;
                }
                const el = e.currentTarget;
                if (el.scrollWidth <= el.clientWidth) return;
                if (e.deltaX === 0 && e.deltaY !== 0) el.scrollLeft += e.deltaY;
              }}
            >
              <div className="flex shrink-0 items-center gap-1">
                <ModelPicker
                  harness={harness}
                  model={model}
                  values={modelSettings}
                  allowedHarnesses={allowedModelHarnesses}
                  harnessAvailable={modelHarnessAvailable}
                  project={cwd}
                  hideSettings={controlsBeside}
                  hotkeys={hotkeys && enabled}
                  onChange={(pickedHarness, pickedModel) => {
                    // The CLI picked here is the one every background job follows now (`activeCli.ts`).
                    setActiveCli(pickedHarness, pickedModel);
                    onModelChange(pickedHarness, pickedModel);
                  }}
                  onSettingsChange={(settings) =>
                    onModelSettingsChange?.(settings)
                  }
                  onClose={() => ref.current?.focus()}
                />
                {controlsBeside ? (
                  <ModelControlPills
                    harness={harness}
                    model={model}
                    values={modelSettings}
                    onSettingsChange={(settings) =>
                      onModelSettingsChange?.(settings)
                    }
                    onClose={() => ref.current?.focus()}
                  />
                ) : null}
                {!compact && harness !== "fx" ? (
                  <AccessPicker
                    value={runtimeMode}
                    busy={busy}
                    onChange={onRuntimeModeChange}
                    onClose={() => ref.current?.focus()}
                  />
                ) : null}
              </div>
            </div>

            {resendEdited ? (
              <button
                type="button"
                title="Stop editing last message"
                aria-label="Stop editing last message"
                onMouseDown={(event) => event.preventDefault()}
                onClick={exitEditMode}
                className="edit-last-turn-button flex h-6.5 shrink-0 items-center gap-1 rounded-md border border-current/20 px-2 text-[11px] font-medium transition-[background-color,color,border-color] hover:border-current/35 hover:bg-content/15 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                <X className="size-3" strokeWidth={1.8} />
                <span>Cancel edit</span>
              </button>
            ) : null}
            <div className="flex shrink-0 items-center gap-1">
              <VoiceButton
                sessionId={sessionId}
                cwd={looksLikeProject(executionCwd) ? executionCwd : ""}
                disabled={disabled || worktreeRemoved}
                busy={busy}
                onText={insertDictation}
                onSend={() => submit(ref.current?.value ?? "", true)}
                onAside={onVoiceAside}
              />
              <ComposerAction
                busy={busy}
                disabled={disabled}
                hasValue={hasValue && !worktreeRemoved}
                allowBusySubmit={allowBusySubmit}
                label={draftActive ? "Save draft" : "Send"}
                followUp={
                  draftActive
                    ? null
                    : composerFollowUp({
                        busy,
                        steerable,
                        alternate: alternateHeld,
                        // The default Orchestrator does not make a mid-turn message a mode turn: it steers
                        // or queues behind the running turn (`submitMode.ts`, reason busy).
                        modeTurn:
                          planActive ||
                          operatorActive ||
                          leadingMode?.name === ORCHESTRATOR_COMMAND.name,
                      })
                }
                onSend={(alternate) =>
                  submit(ref.current?.value ?? "", false, alternate)
                }
                onStop={() => onStop?.()}
                workingAgents={workingAgents}
                onStopAgents={onStopAgents}
              />
            </div>
          </div>
        </div>
        {/* One game per chat box: the `/btw` sheet's box, busy while its side
            question runs, would start a second copy over the session's, so it
            passes `runnerGame={false}`. Other compact boxes (the Chat page)
            keep theirs. While hands-free voice is on there is none, seen or
            heard (the owner, 2026-10-30): the voice figure stands there. */}
        {runnerLive && runnerEnabled && runnerGame && !handsFree ? (
          <ComposerRunner
            boxRef={boxRef}
            busy={busy}
            enabled={enabled}
            onExited={() => setRunnerLive(false)}
          />
        ) : null}
      </div>
    </div>
  );
}

function ComposerHighlight({
  text,
  mode,
  names,
  mentions,
}: {
  text: string;
  mode: ModeCommandToken | null;
  names: ReadonlySet<string>;
  mentions: ReadonlyMap<string, ProjectFile>;
}) {
  const rest = mode ? text.slice(mode.end) : text;
  const parts = skillTextParts(rest, names);
  return (
    <>
      {mode ? <ModeCommandText text={text} mode={mode} /> : null}
      {parts.map((part, index) =>
        part.skill ? (
          <span key={index} className="text-skill">
            {part.text}
          </span>
        ) : (
          // Skill tokens always end on whitespace, so each remaining run still
          // starts on a boundary `@mention` matching can rely on.
          <MentionRuns key={index} text={part.text} mentions={mentions} />
        ),
      )}
      {text.endsWith("\n") ? "\n" : null}
    </>
  );
}

function MentionRuns({
  text,
  mentions,
}: {
  text: string;
  mentions: ReadonlyMap<string, ProjectFile>;
}) {
  const parts = fileMentionParts(text, mentions);
  return (
    <>
      {parts.map((part, index) =>
        part.file ? (
          <span key={index} className="text-mention">
            {/* The `@` keeps its width so the textarea underneath stays in
                lockstep; the file icon sits on top of it. */}
            <span className="relative text-transparent">
              {"@"}
              {/* `indent-0`: a leading mode command indents the first line,
                  and this box would otherwise inherit that indent. */}
              <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 indent-0">
                {part.file && isNoteMentionPath(part.file.path) ? (
                  <StickyNote className="size-3.5" strokeWidth={1.75} />
                ) : (
                  <FileTypeIcon
                    name={part.file.name}
                    isDir={Boolean(part.file.isDir)}
                    size={13}
                  />
                )}
              </span>
            </span>
            {part.text.slice(1)}
          </span>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

const FOLLOW_UP_ACTION: Record<
  FollowUpBehavior,
  { label: string; title: string; other: string }
> = {
  steer: { label: "Steer", title: "Steer this turn: the agent reads it now", other: "queue it" },
  queue: { label: "Queue", title: "Queue for after this turn", other: "steer instead" },
};

/**
 * The composer's send / stop button. While a turn runs and text is typed,
 * `followUp` (`followUpSend.ts` composerFollowUp) names what the send does —
 * Steer or Queue — and a click with Cmd (macOS) or Ctrl sends it the other
 * way. Called by `Composer`; calls `onSend` with whether the click was the
 * alternate send, `onStop` through the interrupt confirmation, and
 * `keybindingShortcutLabel` for the alternate send's shortcut in the title.
 */
export function ComposerAction({
  busy,
  disabled = false,
  hasValue,
  allowBusySubmit = true,
  label = "Send",
  followUp = null,
  onSend,
  onStop,
  workingAgents,
  onStopAgents,
}: {
  busy: boolean;
  disabled?: boolean;
  hasValue: boolean;
  allowBusySubmit?: boolean;
  label?: string;
  /** What a send does mid-turn; null shows the plain `label`. */
  followUp?: FollowUpBehavior | null;
  onSend: (alternate: boolean) => void;
  /** Stop all: every agent working here. */
  onStop: () => void;
  /** Who is working here; with two or more, Stop opens `StopAgentsDialog` instead of stopping. */
  workingAgents?: () => readonly WorkingAgent[];
  /** Stop only the ticked agents. */
  onStopAgents?: (ids: readonly string[]) => void;
}) {
  const interrupt = useInterruptConfirm();
  const [choosing, setChoosing] = useState(false);
  if (disabled) {
    return (
      <button
        type="button"
        title={label}
        aria-label={label}
        disabled
        className="composer-send primary-action grid size-6.5 place-items-center rounded-md disabled:cursor-default"
      >
        <ArrowUp className="size-3.5" strokeWidth={2.25} />
      </button>
    );
  }
  if (busy) {
    const action = followUp ? FOLLOW_UP_ACTION[followUp] : null;
    const shortcut = action
      ? keybindingShortcutLabel(ALTERNATE_SEND_COMMAND, `${MOD}Enter`)
      : null;
    const title = action
      ? shortcut
        ? `${action.title} (${shortcut} to ${action.other})`
        : action.title
      : label;
    const Icon =
      followUp === "steer"
        ? CornerDownRight
        : followUp === "queue"
          ? ListEnd
          : ArrowUp;
    return hasValue && allowBusySubmit ? (
      <button
        type="button"
        title={title}
        aria-label={action?.label ?? label}
        data-follow-up={followUp ?? undefined}
        onClick={(event) => onSend(alternateModifier(event, IS_MAC))}
        className="composer-send primary-action grid size-6.5 place-items-center rounded-md"
      >
        <Icon className="size-3.5" strokeWidth={2.25} />
      </button>
    ) : (
      <>
        <button
          type="button"
          title="Stop"
          aria-label="Stop"
          onClick={() => {
            // One agent working: stop it as always. More than one: ask which.
            if (onStopAgents && needsStopChoice(workingAgents?.() ?? [])) setChoosing(true);
            else interrupt.ask("stop", onStop);
          }}
          className="grid size-6.5 place-items-center rounded-md bg-white text-black hover:bg-white/90"
        >
          <Square className="size-2.5 fill-current" strokeWidth={0} />
        </button>
        {interrupt.dialog}
        {choosing && workingAgents && onStopAgents ? (
          <StopAgentsDialog
            getAgents={workingAgents}
            onClose={() => setChoosing(false)}
            onStopAll={() => {
              setChoosing(false);
              onStop();
            }}
            onStopSome={(ids) => {
              setChoosing(false);
              onStopAgents(ids);
            }}
          />
        ) : null}
      </>
    );
  }

  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={!hasValue}
      onClick={() => onSend(false)}
      className="composer-send primary-action grid size-6.5 place-items-center rounded-md disabled:cursor-default"
    >
      <ArrowUp className="size-3.5" strokeWidth={2.25} />
    </button>
  );
}

function hasFiles(data: DataTransfer | null): data is DataTransfer {
  if (!data) return false;
  return [...data.types].some(
    (type) => type === "Files" || type === "application/x-moz-file",
  );
}
