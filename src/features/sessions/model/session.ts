// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { dropContextWindow, type ContextUsage } from "./contextUsage";
import type { UserQuestionPrompt } from "./userQuestion";
import type { PromptOrigin } from "../../../integrations/harness/core/types";
import type { HandoffComposerCard } from "./handoff";
import type { InboxComposerCard } from "../../inbox/model/githubTasks";
import type { InboxAskContext } from "../../inbox/model/inboxAsk";
import type { NoteCardMeta, NoteComposerCard } from "../../notes";
import type { OrchestrationProposal } from "../../orchestration/model/orchestrationPlan";
import type { ExplainMeta } from "../../explain/model/explainTool";
import type { LinkedWorkItemUpdateCard } from "../../inbox/model/linkedWorkItemActivity";
import {
  defaultSessionChoice,
  firstEnabledHarness,
  preferredModelId,
  preferredModelSettings,
  resolveModel,
  withDefaultEffort,
} from "./models";
import { loadProjectProviderSettings } from "./projectProviders";

export type HarnessId =
  | "claude"
  | "codex"
  | "incode"
  | "cursor"
  | "grok"
  | "opencode"
  | "pi"
  | "omp"
  | "fx"
  | "hermes"
  | "antigravity"
  | "copilot"
  | "local"
  | "api";

/**
 * Providers that only answer one-shot chat replies, never a coding session:
 * the memory engine's own model on this PC (`providers/local/localText.ts`), and the API services whose key is saved
 * (Z.ai, the Anthropic API, OpenRouter, Manthan), asked directly by the engine without Incode (`providers/api/apiText.ts`;
 * the owner, 2026-11-27: "the API models can chat too, not Incode").
 * Kept out of `HARNESSES`, which every session, settings and CLI list walks;
 * a model picker offers one only where its page asks for it by name
 * (`ModelPicker.tsx` pickerHarnesses, the Chat window's `CHAT_HARNESSES`).
 */
export const CHAT_ONLY_HARNESSES: readonly HarnessId[] = ["local", "api"];

export const HARNESSES: HarnessId[] = [
  "claude",
  "codex",
  // GitHub Copilot CLI, beside the two it is most used with (the owner, 2026-11-19: everywhere Claude is).
  "copilot",
  "incode",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
];

/**
 * The providers a model picker may offer: every session provider, narrowed to
 * `allowed` when a page limits them, and a chat-only one only when `allowed`
 * names it. Used by `ModelPicker.tsx` pickerHarnesses.
 */
export function selectableHarnesses(allowed?: readonly HarnessId[]): HarnessId[] {
  if (!allowed) return HARNESSES;
  return [...HARNESSES, ...CHAT_ONLY_HARNESSES].filter((id) => allowed.includes(id));
}

export type BlockRole =
  | "user"
  | "assistant"
  | "image"
  | "reasoning"
  | "tool"
  | "approval"
  | "tasks"
  | "plan"
  | "system"
  | "handoff";

export type TaskListItemStatus =
  "pending" | "in_progress" | "completed" | "cancelled";

export type TaskListItem = {
  /** Stable provider identity, when available, for merging status-only updates. */
  id?: string;
  text: string;
  status: TaskListItemStatus;
};

export type TaskListMeta = {
  /** Provider identity for replacing later snapshots of the same list. */
  key?: string;
  /** Provider conversation that produced this list, when the provider scopes task ids to one. */
  providerSessionId?: string;
  explanation?: string;
  items: TaskListItem[];
};

/** One-shot behavior selected in the composer for the next harness turn. */
export type TurnIntent = "default" | "plan" | "build" | "orchestrate";
export type EditedResendRejection = {
  /** The provider removed the old turn, so retry as a normal unsent prompt. */
  providerRewound: boolean;
};
export type ComposerTurnOptions = {
  intent?: TurnIntent;
  /**
   * Set by the session composer when the owner chose no mode for this message and Orchestrator, the default of
   * every session, applies: `intent` is then `orchestrate`, and `useSubmitSession.ts` turns it into a plain
   * turn when the session is in an orchestration run or answering something (`submitMode.ts`). Left out, the
   * intent was chosen (a typed `/orchestrator`, Plan, a plain agent) or sent by Watchman, and stands as it is.
   */
  modeDefault?: boolean;
  /**
   * An Orchestrator stage the owner picked for this one message (`orchestration/model/orchestrationStage.ts`): Planning
   * (the PRD with the proxy), Research (the proxy's research with proof) or Drafting (the orchestrator's documents-only
   * card). Left out, the message is Full. A stage does exactly its job and stops (`useSubmitSession.ts`).
   */
  orchestrationStage?: "planning" | "research" | "drafting";
  /** Small models research the web first; their findings ride along with the prompt. */
  research?: boolean;
  resendEdited?: boolean;
  /** Restore an edited prompt when the resend rejects asynchronously. */
  onResendRejected?: (recovery: EditedResendRejection) => void;
  /** Promote an existing unsent transcript block instead of appending a turn. */
  draftBlockId?: string;
  /**
   * Sent with the alternate send (Ctrl/Cmd+Enter, `followUpSend.ts`): while a
   * turn runs, this one message steers when Settings says queue, else queues.
   */
  alternateFollowUp?: boolean;
  /**
   * What the agent receives in place of the text, which the transcript shows
   * (a short line standing for longer instructions; `useSubmitSession.ts`).
   */
  agentPrompt?: string;
  /**
   * Who wrote the text: `owner` for what the owner typed or said, `automated:<reason>` for
   * anything Watchman sends on its own (a continue, a plan's Build, an orchestration's turn).
   * Left out, the turn is logged as automated, never as the owner's (`PromptOrigin`).
   */
  origin?: PromptOrigin;
  /**
   * The part of the text the owner wrote, when Watchman composed the rest around it (a reply
   * ask's answer, a cold restart's packet). Left out, the whole prompt is `origin`'s.
   */
  ownerWords?: string;
};

export type PlanStatus = "streaming" | "ready" | "building" | "built";

export type PlanBlockMeta = {
  /** Provider or turn identity used to merge streamed snapshots. */
  key?: string;
  status: PlanStatus;
  /** Provider-authored plan before any user edits. */
  originalText?: string;
  /** Exact markdown the user approved with Build. */
  approvedText?: string;
  edited?: boolean;
};

export type ModelTarget = {
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
};

export type PlanBuildTarget = ModelTarget;

export type HandoffStatus = "preparing" | "ready";

export type HandoffMeta = {
  from: HarnessId;
  to: HarnessId;
  status: HandoffStatus;
  /**
   * The next turn to `to` carries the project's handoff from Incord memory
   * (`memoryHandoff.ts` freshThreadHandoff) until that harness accepts a turn.
   */
  pending?: boolean;
  /** A plain fact for the fresh thread (the working copy moved), never a summary of the work. */
  note?: string;
};

/** One persisted question/answer in a completed turn's side conversation. */
export type BtwMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
  /** Rich harness activity for assistant replies, when available. */
  blocks?: Block[];
};

export type BtwThreadStatus = "running" | "ready" | "error";

/** Independent, read-only "by the way" conversation anchored to a turn. */
export type BtwThread = {
  id: string;
  sourceEndBlockId: string;
  createdAt: number;
  updatedAt: number;
  status: BtwThreadStatus;
  messages: BtwMessage[];
  /** Provider that answered this side thread. */
  harness?: HarnessId;
  /** Selected harness model for this side thread; absent means session default. */
  model?: string;
  /** Provider settings selected for this side thread's model. */
  modelSettings?: Record<string, string>;
  /** Provider-specific side-thread id when the text runner supports resume. */
  providerThreadId?: string;
  error?: string;
  /** Live harness blocks for the in-flight reply; not persisted. */
  pendingBlocks?: Block[];
};

/** Compact transcript card for a second-opinion or split-pane handoff turn. */
export type SecondOpinionMeta = {
  from: HarnessId;
  to: HarnessId;
  request?: string;
  files?: number;
  /** Split-pane continue. Default is a second-opinion review. */
  kind?: "handoff";
};

/** A mid-turn interjection the harness asked to surface, e.g. OMP advisor notes. */
export type InterjectionSeverity = "nit" | "concern" | "blocker";

export type InterjectionMeta = {
  customType: string;
  /** Highest severity among this interjection's retained notes, when any is known. */
  severity?: InterjectionSeverity;
};

export type ToolPreviewKind = "read" | "write" | "shell" | "search";

export type ToolPreviewLineKind = "add" | "del" | "context";

export type ToolPreviewLine = {
  number?: number;
  kind: ToolPreviewLineKind;
  text: string;
};

export type ToolPreview = {
  kind: ToolPreviewKind;
  title?: string;
  path?: string;
  fileName?: string;
  startLine?: number;
  additions?: number;
  deletions?: number;
  /** Write supplied new contents without the previous file to compare. */
  contentOnly?: boolean;
  query?: string;
  lines?: ToolPreviewLine[];
  output?: string;
};

/** One thing a subagent did, mirrored into the parent transcript. */
export type AgentStepKind = "tool" | "message" | "reasoning";

export type AgentStep = {
  /** Provider step identity, so repeats merge instead of stacking up. */
  id: string;
  kind: AgentStepKind;
  /** Tool label, or the prose the subagent wrote. */
  text: string;
  toolKind?: string;
  status?: string;
  detail?: string;
  preview?: ToolPreview;
};

/**
 * The inside of a delegated run: what the subagent is called, and the trail it
 * left. Held on the parent Agent tool block so the transcript can open it
 * without a second session.
 */
export type AgentRunMeta = {
  /** What the subagent is called, e.g. "Correctness review". */
  name: string;
  /** Provider agent type, e.g. "code-reviewer". */
  agentType?: string;
  /** Model reported for the child, which may differ from its parent. */
  model?: string;
  steps: AgentStep[];
};

export type AttachmentKind = "image" | "audio" | "file";

export type GeneratedImageMeta = {
  path: string;
  name: string;
  mimeType: string;
  size: number;
  alt?: string;
};

export type Attachment = {
  /** Live transcript only; deliberately excluded from persisted attachments. */
  copyFromPath?: boolean;
  id: string;
  name: string;
  mimeType: string;
  kind: AttachmentKind;
  size: number;
  /** Absolute path when the file lives on disk. */
  path?: string;
  /** Base64 payload for vision images (and pasted blobs) sent to the harness. */
  data?: string;
  /** Object URL for in-session thumbnails. Not persisted. */
  previewUrl?: string;
  /**
   * The file's text, read on this computer before the turn is sent
   * (`attachments.ts` prepareAttachments, `attachment_read.rs`): the agent is
   * handed this instead of the file. Not persisted.
   */
  read?: AttachmentRead;
  /** Being read on this computer now; the turn waits for it. Not persisted. */
  reading?: boolean;
  /** Reading it here failed: it goes to the agent as the file. Not persisted. */
  readFailed?: boolean;
};

/** What `attachment_read` (src-tauri/src/attachment_read.rs) answers. */
export type AttachmentRead = {
  kind: "document" | "image" | "video" | "audio";
  text: string;
  truncated: boolean;
  notes: string[];
  /**
   * A video with no speech: a few of its frames (PNG paths), sent to a model
   * that sees pictures so it gets an idea of what the video shows
   * (`attachment_read.rs` read_media, `attachments.ts` videoFrameImages).
   */
  frames?: string[];
};

export type QueuedMessage = {
  id: string;
  text: string;
  attachments: Attachment[];
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  intent?: TurnIntent;
};

export type MessageQueueStatus = "active" | "paused" | "resuming";

/** The provider stopped the last turn at a usage limit. */
export type UsageLimit = {
  /** Epoch ms when the provider's window resets, once known. */
  resetsAt?: number;
  /** Send a continue turn once the window resets. */
  resumeAtReset?: boolean;
};

/** Provider/model provenance captured when a user turn is submitted. */
export type TurnModel = {
  harness: HarnessId;
  id: string;
  name: string;
};

/** Provider-reported token accounting for one user turn. */
export type TurnMetrics = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /**
   * Thinking the provider reports apart from its output (agy's `thinking_tokens`): billed as output, so the
   * turn's price counts it (`turnPrice.ts`). Absent where the output already includes it (Codex, Claude).
   */
  thinkingTokens?: number;
  /** Provider-normalized share of input served from cache, as a percentage. */
  cacheHitPercent?: number;
  /**
   * How long the cache this turn wrote lives, in ms, as the provider reported
   * it (Claude: `usage.cache_creation`). Absent when it wrote none or the
   * provider does not say; the cache guard (`cacheGuard.ts`) acts only on it.
   */
  cacheTtlMs?: number;
  /**
   * What this turn cost at the provider's API list price, as the provider
   * reports it (a subscription is billed differently; this is the equivalent).
   */
  costUsd?: number;
  /**
   * The provider's running cost total for its own session after this turn.
   * Claude reports a total that carries over a resume, so a turn's cost is
   * this minus the previous turn's total for the same `costSessionId`.
   */
  costTotalUsd?: number;
  costSessionId?: string;
  /**
   * `costUsd` was worked out from the price table (`turnPrice.ts`: an agent that reports tokens only), not
   * reported by the provider; it is worked out again as the turn's tokens grow.
   */
  costPriced?: true;
};

/**
 * One step of a turn that ran several model calls (or none): a Chat reply's
 * research planning, its web reading and its answer (chat/model/chatUsage.ts).
 * `metrics` absent means the step used no model at all; `note` says why.
 */
export type TurnMetricsPart = { label: string; metrics?: TurnMetrics; note?: string };

/** What a turn did not spend because Watchman did the work itself (chat/model/chatUsage.ts `readingSavings`). */
export type TurnSavings = { tokens: number; usd?: number };

/** Everything a session's turns cost, where the provider reports it. */
export function sessionCostUsd(blocks: readonly { turnMetrics?: TurnMetrics }[]): number | undefined {
  let total: number | undefined;
  for (const block of blocks) {
    const cost = block.turnMetrics?.costUsd;
    if (cost != null) total = (total ?? 0) + cost;
  }
  return total;
}

export type Block = {
  id: string;
  role: BlockRole;
  text: string;
  image?: GeneratedImageMeta;
  attachments?: Attachment[];
  streaming?: boolean;
  /** Epoch ms when this user turn started. */
  startedAt?: number;
  /** How long the agent worked on this user turn, in ms. */
  durationMs?: number;
  /**
   * Epoch ms when this message joined a turn that was already running. Set by
   * `appendSteerUser` (src/integrations/harness/core/apply.ts); read by
   * `joinedTurnStart` (src/features/sessions/model/transcriptActivity.ts) to
   * time the turn.
   */
  sentAt?: number;
  /** Stable model label for this turn. Present on newly created user blocks. */
  turnModel?: TurnModel;
  /** Provider turn boundary used to replace this user message, when known. */
  providerTurnId?: string;
  /** User turn saved to the session but not submitted to the harness yet. */
  draft?: boolean;
  /** This user turn activated Watchman app access for its thread. */
  watchman?: boolean;
  /** The Plan or Orchestrator mode this user turn was sent in. */
  intent?: Extract<TurnIntent, "plan" | "orchestrate">;
  /** Stable CLI request that submitted this turn, for safe retries. */
  appRequestId?: string;
  /** Provider-reported token metrics for this user turn, when available. */
  turnMetrics?: TurnMetrics;
  /** What each step of the turn used, when it ran several (Chat replies). */
  turnMetricsParts?: TurnMetricsPart[];
  /** What Watchman saved the turn, shown as a box under it. */
  turnSavings?: TurnSavings;
  tool?: {
    callId?: string;
    title?: string;
    kind?: string;
    status?: string;
    detail?: string;
    preview?: ToolPreview;
    /** Left running by the agent when it yielded; the turn waits on it. */
    background?: boolean;
    /** Epoch ms when a subagent's call began (Agent tool calls only), for how long it has run. */
    startedAt?: number;
  };
  approval?: {
    requestId: number;
    decided?: "allow" | "deny" | "cancelled";
  };
  /** Inner activity of a delegated run. Present on Agent/Task tool blocks. */
  agentRun?: AgentRunMeta;
  taskList?: TaskListMeta;
  /** An `explain` tool call's sentences: the call is shown as the spoken dot-art card (`features/explain`). */
  explain?: ExplainMeta;
  plan?: PlanBlockMeta;
  orchestration?: OrchestrationProposal;
  /** Parent conversation for an internal orchestration worker. */
  orchestrationLeadId?: string;
  /**
   * A turn the app wrote on the user's behalf to keep an orchestration moving.
   * The harness needs it; the transcript hides it, so a run reads as one
   * conversation rather than the user narrating their own agents.
   */
  internal?: boolean;
  handoff?: HandoffMeta;
  secondOpinion?: SecondOpinionMeta;
  /** Independent read-only side conversations anchored to this user turn. */
  btwThreads?: BtwThread[];
  noteCard?: NoteCardMeta;
  /** Exact CI repair instructions and evidence supplied with this user turn. */
  ciContext?: string;
  /** Mid-turn interjection chrome; system blocks only. Body lives in text. */
  interjection?: InterjectionMeta;
  /**
   * A system row the reader must not miss — an error or an interruption —
   * rather than turn chrome like a status ping. Never folds into the trail.
   */
  notice?: "error" | "interrupt";
  statusKey?: string;
  /**
   * A question card answered by the owner's next message (`UserQuestionPrompt.answerAsMessage`),
   * kept with the transcript so it opens again after a restart (`sessionStore.ts` recordToSession),
   * and how it was closed. System blocks only; written by `apply.ts`.
   */
  askedQuestion?: {
    prompt: UserQuestionPrompt;
    closed?: "answered" | "skipped" | "cancelled";
  };
};

export type RuntimeMode =
  "supervised" | "auto-accept-edits" | "auto" | "full-access";

/** One GitHub issue or pull request associated with a coding session. */
export type LinkedWorkItem = {
  kind: "issue" | "pr";
  repo: string;
  number: number;
  url: string;
};

/**
 * A session's link to Incord memory (`sessionMemory.ts`): the project memory
 * files it under, by the id the engine minted, the topics its work is about,
 * and the engine session ids its work was kept under. Read when the session's
 * agent starts, so it begins from what memory holds; saved with the session
 * (`sessionStore.ts` sanitizeMemoryLink, SQLite `memory_link_json`).
 */
export type SessionMemoryLink = {
  project: string;
  topics: string[];
  /**
   * The ids memory knows this session's work by, oldest first: each agent's
   * own session id it ran under (Claude's is the conversation the engine
   * captures and the session record its hooks write; a switch to another
   * agent adds that agent's), and `wsession-<id>`, the conversation Watchman
   * saves its turns to when the engine captures none itself.
   */
  sessions: string[];
  /** When memory was last read for this session, ms. */
  at: number;
  /**
   * The engine's title last given to this session (`sessionTitle.ts`
   * engineTitleUpdate): the engine names a session once its title job has
   * run, and Watchman's own title is only the placeholder until then (the
   * owner, 2026-10-24: "ONE system").
   */
  engineTitle?: string;
  /** The owner named this session (App.tsx onRenameHistorySession): no engine title replaces that. */
  ownerTitle?: boolean;
};

/** The most engine session ids a session keeps a link to; the oldest go first. */
export const MEMORY_LINK_SESSIONS = 8;

/**
 * `link` with `id` among its sessions, kept last as the newest. Called when a
 * session's agent binds its own session id (`apply.ts` session.providerBound)
 * and when memory is read for it (`sessionMemory.ts`).
 */
export function linkMemorySession(link: SessionMemoryLink, id: string | undefined): SessionMemoryLink {
  const trimmed = id?.trim();
  if (!trimmed || link.sessions[link.sessions.length - 1] === trimmed) return link;
  const sessions = [...link.sessions.filter((known) => known !== trimmed), trimmed].slice(-MEMORY_LINK_SESSIONS);
  return { ...link, sessions };
}

export const RUNTIME_MODES: RuntimeMode[] = [
  "supervised",
  "auto-accept-edits",
  "auto",
  "full-access",
];

export const DEFAULT_RUNTIME_MODE: RuntimeMode = "supervised";

export const RUNTIME_MODE_LABEL: Record<RuntimeMode, string> = {
  supervised: "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

export const RUNTIME_MODE_HINT: Record<RuntimeMode, string> = {
  supervised: "Ask before commands and file changes.",
  "auto-accept-edits": "Auto-approve edits, ask before other actions.",
  auto: "An AI reviewer approves or denies actions: the Incord Proxy on Claude, Codex and Antigravity.",
  "full-access":
    "Allow commands, edits, and supported MCP confirmations in non-plan turns without prompts.",
};

export type WorkspaceMode = "current" | "worktree";

export type Session = {
  /** Receipt for an acknowledged floating-composer handoff. */
  quickLaunchAccepted?: boolean;
  /** Internal worker: displayed in its lead's panel rather than a workspace tab. */
  orchestrationLeadId?: string;
  /** Temporary Inbox conversation: shares the runtime, never saved as a session. */
  inboxAsk?: InboxAskContext;
  id: string;
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: RuntimeMode;
  title: string;
  /** Project / working directory for this session. */
  cwd: string;
  blocks: Block[];
  /**
   * The phone holds only the newest part of a large session: how many older
   * blocks the desktop did not send (`src-tauri/src/runtime/session_pages.rs`).
   * "Show older" loads them; a save puts them back on the desktop.
   */
  olderBlocks?: number;
  /** True while a harness turn is in flight. */
  busy?: boolean;
  /**
   * What the live turn is waiting on after the agent yielded with work still
   * running in the background. In-memory only.
   */
  backgroundTasks?: string[];
  /** Follow-ups waiting for current turn. In-memory only. */
  queuedMessages?: QueuedMessage[];
  /** Paused after user stops current turn; resuming waits for continued turn. */
  queueStatus?: MessageQueueStatus;
  /** Prevent auto-dispatch while this queued row is being edited. In-memory only. */
  editingQueuedMessageId?: string;
  /** Last turn hit a provider usage limit; cleared by the next send. In-memory only. */
  usageLimit?: UsageLimit;
  /** Provider-side conversation id (Cursor ACP session id). */
  providerSessionId?: string;
  /** Named local credential profile used by Claude or Codex. */
  providerAccountId?: string;
  /** Context-window level reported by the harness. Absent until it reports. */
  context?: ContextUsage;
  /**
   * Epoch ms of the agent's last response: each one renews the provider's
   * prompt cache (`cacheGuard.ts`). Set by `core/apply.ts` on a `context`
   * reading and on `message.completed`; kept in memory only, so a reloaded
   * session falls back to its turns' times.
   */
  cacheUsedAt?: number;
  /**
   * Epoch ms the agent's context was cleared after its handoff reached memory
   * (App.tsx `onClearAtExpiry`): the old cache is gone, so `cacheGuard.ts`
   * shows nothing until the fresh conversation's first request.
   */
  cacheClearedAt?: number;
  /**
   * Composer switched providers, but the previous child is still live.
   * Handoff runs on the next send, not on picker change.
   */
  pendingSwitch?: PendingHarnessSwitch;
  /** Last known branch in the session's working copy. */
  branch?: string;
  /** Selected working copy; cwd remains the project identity. */
  worktreeCwd?: string;
  /** Blank-composer choice; consumed when the first turn starts. */
  workspaceMode?: WorkspaceMode;
  /** Base ref for a worktree that will be created on first send. */
  worktreeBase?: string;
  /** Internal guard while the first turn creates its selected worktree. */
  worktreePreparing?: boolean;
  /**
   * Internal guard while Watchman compacts the session (`useHandoffAndCompact.ts`
   * onCompactContext): a message sent meanwhile is queued, not steered into the
   * compaction's hidden handoff turn (`followUpSend.ts` followUpBehaviorFor).
   */
  compacting?: boolean;
  /** Select a working copy before continuing after the previous one was deleted. */
  worktreeRemoved?: boolean;
  /** One-shot composer text when opening a session from Inbox. */
  composerSeed?: string;
  /** Queued messages returned to the composer input when the user stops a turn. In-memory only. */
  restoredDraft?: { id: number; text: string; imagePaths?: string[] };
  /** Inbox issue/PR chip shown above the composer. In-memory, one-shot. */
  inboxCard?: InboxComposerCard;
  /** GitHub issue or pull request shown on the persisted session card. */
  linkedWorkItem?: LinkedWorkItem;
  /** The session's project and topics in Incord memory, once memory was read for it. */
  memoryLink?: SessionMemoryLink;
  /** New linked-item activity shown above the composer. In-memory, one-shot. */
  linkedWorkItemUpdateCard?: LinkedWorkItemUpdateCard;
  /** Note chip shown above the composer. In-memory, one-shot. */
  noteCard?: NoteComposerCard;
  /** Handoff chip shown above the composer. In-memory, one-shot. */
  handoffCard?: HandoffComposerCard;
  /** Idempotency key for quick launches whose delivery id is not a UUID. */
  quickLaunchDeliveryId?: string;
  /**
   * Live clarifying questions from AskUserQuestion / ask_question / etc.
   * In-memory; request ids do not survive restarts.
   */
  pendingQuestion?: UserQuestionPrompt;
};

export type PendingHarnessSwitch = {
  from: HarnessId;
  fromModel: string;
  fromSettings: Record<string, string>;
  fromProviderSessionId?: string;
  fromProviderAccountId?: string;
  /** The outgoing account hit its usage limit, so it cannot write a recap;
   * the handoff brief is built from the transcript alone. */
  skipOutgoingRecap?: boolean;
};

export const HARNESS_LABEL: Record<HarnessId, string> = {
  claude: "claude",
  codex: "codex",
  incode: "incode",
  cursor: "cursor",
  grok: "grok",
  opencode: "opencode",
  pi: "pi",
  omp: "omp",
  fx: "fx",
  hermes: "hermes",
  antigravity: "antigravity",
  copilot: "copilot",
  local: "local",
  api: "api",
};

/**
 * EVERY AGENT BY ITS MAIN NAME ONLY (the owner, 2026-11-27: "stop with the full name, just the main name: Copilot, Codex,
 * Claude, Incode, Local"): what every picker, tab and row says. The API services carry their own short names in their
 * headings (`settings/model/apiSources.ts` shortHeading).
 */
export const HARNESS_TITLE: Record<HarnessId, string> = {
  claude: "Claude",
  codex: "Codex",
  incode: "Incode",
  cursor: "Cursor",
  grok: "Grok",
  opencode: "OpenCode",
  pi: "Pi",
  omp: "omp",
  fx: "fx",
  hermes: "Hermes",
  antigravity: "Antigravity",
  copilot: "Copilot",
  local: "Local",
  api: "API",
};

/** fx ACP rejects attachment prompt blocks. */
export function harnessSupportsAttachments(id: HarnessId): boolean {
  return id !== "fx";
}

export function newSession(
  harness: HarnessId = "claude",
  cwd = "~",
  model?: string,
  runtimeMode: RuntimeMode = DEFAULT_RUNTIME_MODE,
  modelSettings?: Record<string, string>,
): Session {
  const resolved = resolveModel(harness, model ?? preferredModelId(harness));
  const started = preferredModelSettings(resolved, modelSettings);
  return {
    id: crypto.randomUUID(),
    harness,
    model: resolved.id,
    // Given none, it starts at its CLI's effort from Settings › Providers (`models.ts` withDefaultEffort).
    modelSettings: modelSettings ? started : withDefaultEffort(resolved, started),
    runtimeMode,
    title: HARNESS_LABEL[harness],
    cwd,
    blocks: [],
  };
}

/** New conversation using the Providers defaults. */
export function newDefaultSession(
  cwd = "~",
  runtimeMode: RuntimeMode = DEFAULT_RUNTIME_MODE,
): Session {
  const choice = defaultSessionChoice(cwd);
  return newSession(choice.harness, cwd, choice.model, runtimeMode);
}

/**
 * Provider and model a seeded session should use in `cwd`. The project's own
 * default provider and model win over the seed; when the project has neither,
 * the seed's provider and model are carried. A provider the project hides is
 * swapped for its first enabled one.
 */
function projectSessionChoice(
  seed: Pick<Session, "harness" | "model"> | undefined,
  cwd: string,
): { harness: HarnessId; model?: string } {
  const project = loadProjectProviderSettings(cwd);
  const fallback = seed ? undefined : defaultSessionChoice(cwd);
  const seedHarness = seed?.harness ?? fallback?.harness ?? "claude";
  const seedModel = seed?.model ?? fallback?.model;
  const harness = firstEnabledHarness(
    cwd,
    project.defaultHarness ?? seedHarness,
  );
  const model =
    project.models?.[harness] ??
    (project.defaultHarness === harness ? project.defaultModel : undefined) ??
    (project.defaultHarness == null && harness === seedHarness
      ? seedModel
      : undefined);
  return { harness, model };
}

/**
 * New conversation for a project. The project's default provider and model win
 * over the seed's; a provider the project has hidden is swapped for its first
 * enabled one.
 */
export function newSessionForProject(
  seed: Session | undefined,
  cwd: string,
): Session {
  const { harness, model } = projectSessionChoice(seed, cwd);
  const carriesSeed =
    model != null && model === seed?.model && harness === seed?.harness;
  return newSession(
    harness,
    cwd,
    model,
    seed?.runtimeMode,
    carriesSeed ? seed?.modelSettings : undefined,
  );
}

/**
 * Retarget an existing session (typically a blank one) to a project, adopting
 * that project's provider defaults while keeping its id, blocks and composer
 * seed.
 */
export function retargetSessionToProject(
  session: Session,
  cwd: string,
): Session {
  const { harness, model } = projectSessionChoice(session, cwd);
  const resolved = resolveModel(harness, model ?? preferredModelId(harness));
  const carriesSeed =
    model != null && model === session.model && harness === session.harness;
  return {
    ...session,
    cwd,
    harness,
    model: resolved.id,
    modelSettings: preferredModelSettings(
      resolved,
      carriesSeed ? session.modelSettings : undefined,
    ),
    title: HARNESS_LABEL[harness],
    ...(harness === session.harness
      ? {}
      : { providerSessionId: undefined, providerAccountId: undefined }),
    // The account was chosen for the old project. The new project reads its
    // own stored choice, so a stamp carried over would show the wrong account.
    ...(cwd === session.cwd ? {} : { providerAccountId: undefined }),
    ...(resolved.id === session.model
      ? {}
      : { context: dropContextWindow(session.context) }),
  };
}

/** New conversation carrying another session's harness, model and settings. */
export function newSessionLike(
  seed: Session | undefined,
  cwd: string,
): Session {
  return newSession(
    seed?.harness ?? "claude",
    cwd,
    seed?.model,
    seed?.runtimeMode,
    seed?.modelSettings,
  );
}

/** First line of a prompt, truncated for the tab strip. */
export function titleFromPrompt(
  prompt: string,
  harness: HarnessId,
  attachments: Attachment[] = [],
): string {
  const line = prompt.trim().split(/\r?\n/)[0]?.trim() ?? "";
  const fromFiles =
    !line && attachments.length > 0
      ? attachments
          .map((file) => file.name)
          .filter(Boolean)
          .slice(0, 3)
          .join(", ")
      : "";
  const seed = line || fromFiles;
  if (!seed) return HARNESS_LABEL[harness];
  const max = 72;
  const short = seed.length > max ? `${seed.slice(0, max - 1)}…` : seed;
  return formatSessionTitle(harness, short);
}

export function formatSessionTitle(harness: HarnessId, title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return HARNESS_LABEL[harness];
  return `${HARNESS_LABEL[harness]} · ${trimmed}`;
}

/** True when the stored title is still a placeholder the LLM may replace. */
export function canReplaceSessionTitle(
  current: string,
  harness: HarnessId,
  seed: string,
): boolean {
  return (
    current === seed ||
    current === HARNESS_LABEL[harness] ||
    current === HARNESS_TITLE[harness]
  );
}

export function hasPendingApproval(blocks: Block[]): boolean {
  return blocks.some((block) => block.approval && !block.approval.decided);
}

export function sessionNeedsInput(session: Session): boolean {
  return (
    !session.worktreeRemoved &&
    (hasPendingApproval(session.blocks) || session.pendingQuestion != null)
  );
}

/** The single unsent user turn held by a session, when present. */
export function sessionDraftBlock(
  session: Pick<Session, "blocks">,
): Block | undefined {
  return session.blocks.find((block) => block.role === "user" && block.draft);
}

/** Remove one saved draft without disturbing the conversation before it. */
export function removeSessionDraft(
  session: Session,
  draftBlockId: string,
): Session | undefined {
  const draft = session.blocks.find(
    (block) =>
      block.id === draftBlockId && block.role === "user" && block.draft,
  );
  if (!draft) return undefined;
  const blocks = session.blocks.filter((block) => block.id !== draftBlockId);
  const draftTitle = titleFromPrompt(
    draft.text,
    session.harness,
    draft.attachments,
  );
  return {
    ...session,
    blocks,
    title:
      blocks.length === 0 && session.title === draftTitle
        ? HARNESS_LABEL[session.harness]
        : session.title,
  };
}

/** Title without the harness prefix stored for the tab strip. */
export function sessionDisplayTitle(title: string, harness: HarnessId): string {
  const prefix = `${HARNESS_LABEL[harness]} · `;
  if (title.startsWith(prefix)) return title.slice(prefix.length);
  if (title === HARNESS_LABEL[harness] || title === HARNESS_TITLE[harness]) {
    return "New session";
  }
  return title;
}

/** Working copy the agent and session git UIs should use. */
export function sessionWorkCwd(session: {
  cwd: string;
  worktreeCwd?: string;
}): string {
  return session.worktreeCwd || session.cwd;
}
