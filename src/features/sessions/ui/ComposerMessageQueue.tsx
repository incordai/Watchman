// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUp,
  Check,
  CornerDownRight,
  ListEnd,
  Pause,
  Pencil,
  Play,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  X,
} from "../../../shared/ui/icons";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { skillTextParts } from "../../skills/model/skills";
import { fileMentionParts } from "../../files/model/fileMentions";
import type { ProjectFile } from "../../../platform/tauri/fs";
import type { MessageQueueStatus, QueuedMessage } from "../model/session";
import {
  ALTERNATE_SEND_COMMAND,
  alternateModifier,
} from "../model/followUpSend";
import { IS_MAC, MOD } from "../../../platform/tauri/platform";
import { FileTypeIcon } from "../../files/ui/FileTypeIcon";
import {
  keybindingShortcutLabel,
  type FollowUpBehavior,
} from "../../settings/model/settings";
import { isNoteMentionPath } from "../../notes";
import { ModeCommandText, type ModeCommandToken } from "./modeCommands";
import { useInterruptConfirm } from "./useInterruptConfirm";
import { StopAgentsDialog } from "./StopAgentsDialog";
import { needsStopChoice, type WorkingAgent } from "../model/workingAgents";

export function ToolButton({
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

function EditingQueuedMessageFields({
  message,
  editDraft,
  onChangeEditDraft,
  onSaveEdit,
  onCancelEdit,
}: {
  message: QueuedMessage;
  editDraft: string;
  onChangeEditDraft: (next: string) => void;
  onSaveEdit: (message: QueuedMessage) => void;
  onCancelEdit: () => void;
}) {
  return (
    <>
      <textarea
        autoFocus
        aria-label="Edit queued message"
        value={editDraft}
        rows={1}
        onChange={(event) => onChangeEditDraft(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposition(event.nativeEvent)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onCancelEdit();
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            onSaveEdit(message);
          }
        }}
        className="min-h-6 min-w-0 flex-1 resize-none rounded-md border border-content/15 bg-content/5 px-1.5 py-0.5 text-[12px] text-content outline-none focus:border-content/30"
      />
      <button
        type="button"
        title="Save queued message"
        aria-label="Save queued message"
        disabled={!editDraft.trim() && message.attachments.length === 0}
        onClick={() => onSaveEdit(message)}
        className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-content/10 hover:text-content disabled:opacity-30"
      >
        <Check className="size-3.5" />
      </button>
      <button
        type="button"
        title="Cancel queued message edit"
        aria-label="Cancel queued message edit"
        onClick={onCancelEdit}
        className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-content/10 hover:text-content"
      >
        <X className="size-3.5" />
      </button>
    </>
  );
}

function QueuedMessageRow({
  message,
  index,
  editing,
  editDraft,
  onChangeEditDraft,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onSteer,
  onDelete,
}: {
  message: QueuedMessage;
  index: number;
  editing: boolean;
  editDraft: string;
  onChangeEditDraft: (next: string) => void;
  onStartEdit: (message: QueuedMessage) => void;
  onSaveEdit: (message: QueuedMessage) => void;
  onCancelEdit: () => void;
  onSteer?: (messageId: string) => void;
  onDelete?: (messageId: string) => void;
}) {
  const label =
    message.text.trim() ||
    `${message.attachments.length} attachment${message.attachments.length === 1 ? "" : "s"}`;

  return (
    <div
      className={`flex min-h-7 items-center gap-2 text-[12px] ${
        index > 0 ? "border-t border-stroke" : ""
      }`}
    >
      <ListEnd className="size-3.5 shrink-0" />
      {editing ? (
        <EditingQueuedMessageFields
          message={message}
          editDraft={editDraft}
          onChangeEditDraft={onChangeEditDraft}
          onSaveEdit={onSaveEdit}
          onCancelEdit={onCancelEdit}
        />
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate text-content/80">{label}</span>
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
            onClick={() => onStartEdit(message)}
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
}

export function MessageQueue({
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
        {status === "paused" ? (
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
        {messages.map((message, index) => (
          <QueuedMessageRow
            key={message.id}
            message={message}
            index={index}
            editing={editingId === message.id}
            editDraft={editDraft}
            onChangeEditDraft={setEditDraft}
            onStartEdit={startEdit}
            onSaveEdit={saveEdit}
            onCancelEdit={cancelEdit}
            onSteer={onSteer}
            onDelete={onDelete}
          />
        ))}
      </div>
    </div>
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
            <span className="relative text-transparent">
              {"@"}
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

export function ComposerHighlight({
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
          <MentionRuns key={index} text={part.text} mentions={mentions} />
        ),
      )}
      {text.endsWith("\n") ? "\n" : null}
    </>
  );
}

const FOLLOW_UP_ACTION: Record<
  FollowUpBehavior,
  { label: string; title: string; other: string }
> = {
  auto: {
    label: "Smart Auto",
    title: "Smart Auto via Haru: steers same-task corrections now, queues new tasks",
    other: "steer immediately",
  },
  steer: { label: "Steer", title: "Steer this turn: the agent reads it now", other: "queue it" },
  queue: { label: "Queue", title: "Queue for after this turn", other: "steer instead" },
};

function BusyComposerAction({
  hasValue,
  allowBusySubmit,
  label,
  followUp,
  onSend,
  onStop,
  workingAgents,
  onStopAgents,
}: {
  hasValue: boolean;
  allowBusySubmit: boolean;
  label: string;
  followUp: FollowUpBehavior | null;
  onSend: (alternate: boolean) => void;
  onStop: () => void;
  workingAgents?: () => readonly WorkingAgent[];
  onStopAgents?: (ids: readonly string[]) => void;
}) {
  const interrupt = useInterruptConfirm();
  const [choosing, setChoosing] = useState(false);

  if (hasValue && allowBusySubmit) {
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
        : followUp === "auto"
          ? Sparkles
          : followUp === "queue"
            ? ListEnd
            : ArrowUp;
    return (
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
    );
  }

  return (
    <>
      <button
        type="button"
        title="Stop"
        aria-label="Stop"
        onClick={() => {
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
  followUp?: FollowUpBehavior | null;
  onSend: (alternate: boolean) => void;
  onStop: () => void;
  workingAgents?: () => readonly WorkingAgent[];
  onStopAgents?: (ids: readonly string[]) => void;
}) {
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
    return (
      <BusyComposerAction
        hasValue={hasValue}
        allowBusySubmit={allowBusySubmit}
        label={label}
        followUp={followUp}
        onSend={onSend}
        onStop={onStop}
        workingAgents={workingAgents}
        onStopAgents={onStopAgents}
      />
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
