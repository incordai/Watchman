// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import type { ContextUsage } from "../model/contextUsage";
import type { InboxComposerCard } from "../../inbox/model/githubTasks";
import type { HandoffComposerCard } from "../model/handoff";
import type { RecentProject } from "../../projects/model/recents";
import type {
  Attachment,
  ComposerTurnOptions,
  HarnessId,
  MessageQueueStatus,
  QueuedMessage,
  RuntimeMode,
  UsageLimit,
  WorkspaceMode,
} from "../model/session";
import type {
  UserQuestionPrompt,
  UserQuestionReply,
} from "../model/userQuestion";
import type { Worktree } from "../../source-control/model/worktrees";
import type { QuoteRequest } from "../model/quoteDraft";
import type { NoteComposerCard } from "../../notes";
import type { SessionFolderTarget } from "../model/sessionFolders";
import type { WorkingAgent } from "../model/workingAgents";
import type { LastTurnRecall } from "../model/editLastTurn";
import type { ProviderAccountProvider } from "../../providers/model/providerAccounts";
import type { VoiceScope } from "../../voice/model/voiceSurface";

export type ComposerCacheInfo = {
  warm: boolean;
  label: string;
  detail: string;
  plan?: string;
  lifetime?: string;
};

/**
 * Topic: composer toolbar and activeCli sync
 * Props configuring a session or Chat `Composer` instance, including `syncActiveCli` isolation.
 */
export type ComposerProps = {
  enabled?: boolean;
  focused: boolean;
  focusToken?: number;
  compact?: boolean;
  runnerGame?: boolean;
  placeholder?: string;
  inputAriaLabel?: string;
  disabled?: boolean;
  allowedModelHarnesses?: readonly HarnessId[];
  modelHarnessAvailable?: (id: HarnessId) => boolean;
  /** Whether picking a model here updates the session-wide `activeCli` followed by Proxy/Auditor/background jobs. Defaults to true; false on Chat pages. */
  syncActiveCli?: boolean;
  harness: HarnessId;
  model: string;
  modelSettings?: Record<string, string>;
  runtimeMode: RuntimeMode;
  cwd?: string;
  executionCwd: string;
  sessionId?: string;
  /** Conversation surface owning this composer (`"chat"` or `"station:<id>"`), for hands-free auto-follow. */
  voiceScope?: VoiceScope;
  branch?: string;
  recents?: RecentProject[];
  hideProjectPicker?: boolean;
  hideBranchPicker?: boolean;
  hideTopBar?: boolean;
  voiceHelpPageId?: string | null;
  leadModel?: string | null;
  plusMenu?: (close: () => void) => ReactNode;
  plusLabel?: string;
  plusChip?: ReactNode;
  /** Optional compact icon buttons rendered right after the upload / `+` button inside the input toolbar. */
  toolbarAfterPlus?: ReactNode;
  /** Optional compact icon buttons rendered right beside the Mic / Voice button inside the input toolbar. */
  actionsBeforeVoice?: ReactNode;
  context?: ContextUsage;
  cache?: ComposerCacheInfo | null;
  compactSupported?: boolean;
  steerable?: boolean;
  quoteRequest?: QuoteRequest;
  initialDraft?: string;
  draftResetToken?: number;
  inboxCard?: InboxComposerCard;
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  question?: UserQuestionPrompt;
  busy?: boolean;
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
  onVoiceAside?: (text: string) => boolean;
  onBtwCommand?: (text: string, options?: { draft?: boolean }) => boolean | void;
  canSaveDraft?: boolean;
  onSaveDraft?: (text: string, attachments: Attachment[]) => boolean | void;
  onStop?: () => void;
  workingAgents?: () => readonly WorkingAgent[];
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
  onUsageLimitAccountChange?: (accountId: string) => void;
  providerAccountId?: string;
  onProviderAccountChange?: (
    provider: ProviderAccountProvider,
    accountId: string,
  ) => void;
  onOpenFile?: (path: string) => void;
  onDraftChange?: (text: string) => void;
  onRecallLastTurnReady?: (recall: () => void) => void;
  onEditingLastTurnChange?: (editing: boolean) => void;
  children?: ReactNode;
};
