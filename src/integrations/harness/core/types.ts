// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  AgentStepKind,
  Attachment,
  InterjectionMeta,
  RuntimeMode,
  TaskListItem,
  ToolPreview,
  TurnIntent,
  TurnMetrics,
} from "../../../features/sessions/model/session";
import type { ExplainMeta } from "../../../features/explain/model/explainTool";
import type { UserQuestion } from "../../../features/sessions/model/userQuestion";

export type HarnessEvent =
  | { type: "session.started" }
  | { type: "session.ended"; code?: number | null }
  | { type: "session.error"; message: string }
  | { type: "session.providerBound"; providerSessionId: string }
  | { type: "turn.started"; providerTurnId: string }
  | {
      type: "session.configChanged";
      model?: string;
      modelSettings?: Record<string, string>;
      /** `model` answered the latest turn (a standby took over): that turn's reply is labelled with it too. */
      answered?: boolean;
    }
  | { type: "status"; text: string; key?: string }
  /** The provider refused the turn until its usage window resets (epoch ms). */
  | { type: "usage.limited"; resetsAt?: number }
  /**
   * The agent has yielded but the turn is not over: work it started is still
   * running and will wake it again. Empty once it is back at work.
   */
  | { type: "background.updated"; tasks: string[] }
  | ({ type: "interjection"; text: string } & InterjectionMeta)
  | { type: "message.delta"; text: string }
  | { type: "message.completed" }
  | {
      type: "image.generated";
      itemId: string;
      data: string;
      name: string;
      alt?: string;
    }
  | {
      type: "image.generated";
      itemId: string;
      path: string;
      name: string;
      mimeType: string;
      size: number;
      alt?: string;
    }
  | { type: "reasoning.delta"; text: string }
  | { type: "reasoning.completed" }
  | {
      type: "tool.started";
      agentModel?: string;
      callId: string;
      title: string;
      kind?: string;
      status?: string;
      /** Work the agent left running when it yielded. */
      background?: boolean;
      preview?: ToolPreview;
      /** Every path affected when one structured edit changes multiple files. */
      paths?: string[];
      /** The engine's `explain` tool's sentences (`features/explain/model/explainTool.ts` explainField). */
      explain?: ExplainMeta;
    }
  | {
      type: "tool.updated";
      agentModel?: string;
      callId: string;
      title?: string;
      kind?: string;
      status?: string;
      detail?: string;
      preview?: ToolPreview;
      /** Every path affected when one structured edit changes multiple files. */
      paths?: string[];
      /** The engine's `explain` tool's sentences (`features/explain/model/explainTool.ts` explainField). */
      explain?: ExplainMeta;
    }
  /** Something a subagent did, mirrored onto its parent Agent tool call. */
  | {
      type: "agent.step";
      /** Tool call id of the parent Agent/Task call. */
      callId: string;
      /** Provider step identity; repeats merge onto the same row. */
      stepId: string;
      kind: AgentStepKind;
      text: string;
      /** Tool kind for a "tool" step, so it gets the right icon. */
      toolKind?: string;
      status?: string;
      detail?: string;
      preview?: ToolPreview;
      /** The subagent's own name, when the provider only reveals it here. */
      agentName?: string;
      agentType?: string;
    }
  | {
      type: "approval.requested";
      requestId: number;
      title: string;
      kind?: string;
      callId?: string;
      preview?: ToolPreview;
    }
  | {
      type: "approval.resolved";
      requestId: number;
      /** "cancelled" = a PermissionRequest hook decided before the user could. */
      decision: "allow" | "deny" | "cancelled";
    }
  | {
      type: "question.asked";
      requestId: number;
      title?: string;
      questions: UserQuestion[];
      callId?: string;
      autoResolveAt?: number;
      /** Answered by the owner's next message (`UserQuestionPrompt.answerAsMessage`). */
      answerAsMessage?: boolean;
    }
  | {
      type: "question.updated";
      requestId: number;
      autoResolveAt?: number;
    }
  | {
      type: "question.resolved";
      requestId: number;
      decision: "answered" | "skipped" | "cancelled";
    }
  | {
      type: "tasks.updated";
      key?: string;
      explanation?: string;
      /** Merge changed items into the existing list instead of replacing it. */
      merge?: boolean;
      /** This snapshot owns its labels, so a changed item text is a rename. */
      authoritative?: boolean;
      /** Provider conversation that owns these items. */
      providerSessionId?: string;
      items: TaskListItem[];
    }
  | {
      type: "plan";
      text: string;
      /** Merge identity for deltas and the authoritative completed item. */
      key?: string;
      /** Append a stream delta instead of replacing the current snapshot. */
      append?: boolean;
      /** False marks the plan ready for review. */
      streaming?: boolean;
    }
  /**
   * Context-window level after the harness's latest request.
   *
   * `compacted` marks a compaction boundary rather than a measurement: the
   * harness has rebuilt the conversation and not sized the result, so the held
   * level describes the one that was replaced. Pair it with `window` to keep
   * learning the denominator. The next event carrying `used` clears it.
   *
   * `reset` drops the window without offering a level, for when the model
   * changed and the held window describes the one just left.
   */
  | {
      type: "context";
      used?: number;
      window?: number;
      compacted?: boolean;
      reset?: boolean;
    }
  /** Provider token accounting for the active user turn. */
  | ({ type: "turn.metrics" } & TurnMetrics);

export type ApprovalDecision = "allow" | "deny";

export type HarnessSessionInput = {
  sessionId: string;
  cwd: string;
  model: string;
  modelSettings?: Record<string, string>;
  providerAccountId?: string;
  runtimeMode: RuntimeMode;
  intent?: TurnIntent;
  /**
   * This session drives Watchman's control CLI, which reaches the app over
   * loopback. Sandboxes deny network by default, so a lead that cannot open
   * that socket cannot supervise its agents at all.
   */
  controlsAgents?: boolean;
  /** Grants this normal turn access to Watchman's scoped app CLI. */
  appAccess?: boolean;
  /**
   * This session is an orchestration worker, in its own worktree. An agent that cannot ask before an edit may then
   * work inside our sandbox's run pool instead of being refused (agy on its CLI: `antigravityCli.ts`).
   */
  orchestrationWorker?: boolean;
  onEvent: (event: HarnessEvent) => void;
};

/**
 * Who wrote a prompt Watchman sends an agent: `owner` for the owner's own words, or
 * `automated:<reason>` (lowercase letters, digits and `_`) for anything Watchman wrote itself:
 * `compaction`, `handoff`, `memory_packet`, `watchman_instructions`, `auto_continue`,
 * `orchestration`, ... The session event log keeps it so memory can take the owner's words by
 * the mark and leave the rest, never by how a prompt reads (`src-tauri/src/session_events.rs`).
 */
export type PromptOrigin = "owner" | "proxy" | `automated:${string}`;

/**
 * Who answered an approval: the owner at the prompt, or the proxy that represents the owner.
 * The proxy counts as the owner for memory and is kept apart by its own origin.
 */
export type ApprovalDecider = "owner" | "proxy";

/**
 * A stretch of a prompt's text and who wrote it. A prompt of one origin is `[{ origin }]`; one
 * put together from several (the owner's words with a memory packet before them) lists every
 * stretch in order with its `text`, and the texts joined are the prompt. A write that carries
 * no parts is recorded as automated.
 */
export type PromptPart = { origin: PromptOrigin; text?: string };

export type SendTurnInput = HarnessSessionInput & {
  text: string;
  attachments?: Attachment[];
  /** Who wrote the text, part by part. Left out, the log records it as automated. */
  promptParts?: PromptPart[];
  /** Called once the provider has accepted the user turn. */
  onAccepted?: () => void;
};

export type CompactContextInput = HarnessSessionInput;

export type SteerTurnInput = {
  sessionId: string;
  cwd: string;
  model: string;
  modelSettings?: Record<string, string>;
  text: string;
  attachments?: Attachment[];
  /** Who wrote the text, part by part. Left out, the log records it as automated. */
  promptParts?: PromptPart[];
};

export type RewindLastTurnInput = CompactContextInput & {
  /** Provider turn boundary for the visible user message, when known. */
  providerTurnId?: string;
  /** When set, Cursor may resend via session/edit_prompt in one RPC. */
  text?: string;
  attachments?: Attachment[];
};

export type RewindLastTurnResult = {
  /** True when the harness already ran the replacement turn. */
  submitted: boolean;
};

/**
 * What stopping ONE subagent came to (`HarnessAdapter.stopTask`): the agent CLI
 * accepted the stop, or why it did not, in words the owner is shown as they are.
 */
export type StopTaskResult = { stopped: true } | { stopped: false; reason: string };
