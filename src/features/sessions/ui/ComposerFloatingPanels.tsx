// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ComponentProps, MutableRefObject, ReactNode, RefObject } from "react";
import { X } from "../../../shared/ui/icons";
import { resizeComposer } from "../model/composerResize";
import { VoiceButton } from "../../voice/ui/VoiceButton";
import type { VoiceScope } from "../../voice/model/voiceSurface";
import { peekProjectFiles } from "../../files/model/fileIndex";
import type { InboxComposerCard } from "../../inbox/model/githubTasks";
import type { HandoffComposerCard } from "../model/handoff";
import { looksLikeProject } from "../../projects/model/recents";
import type {
  Attachment,
  HarnessId,
  MessageQueueStatus,
  QueuedMessage,
  RuntimeMode,
  UsageLimit,
} from "../model/session";
import { composerFollowUp } from "../model/followUpSend";
import type {
  UserQuestionPrompt,
  UserQuestionReply,
} from "../model/userQuestion";
import type { Skill, SlashToken } from "../../skills/model/skills";
import { AccessPicker } from "./AccessPicker";
import { AttachmentChip } from "./AttachmentChip";
import { FileMentionPicker } from "./FileMentionPicker";
import { InboxMiniCard } from "../../inbox/ui/InboxMiniCard";
import { NoteMiniCard } from "../../notes/ui/NoteMiniCard";
import { HandoffMiniCard } from "./HandoffMiniCard";
import { ModelControlPills, ModelPicker } from "./ModelPicker";
import { QuestionForm } from "./QuestionForm";
import { SkillPicker } from "../../skills/ui/SkillPicker";
import type { NoteComposerCard } from "../../notes";
import { UsageLimitNotice } from "./UsageLimitNotice";
import { UsageLimitAccountPicker } from "./UsageLimitAccountPicker";
import { ORCHESTRATOR_COMMAND } from "../model/orchestratorCommand";
import type { ModeCommandToken } from "./modeCommands";
import type { SessionFolder, SessionFolderTarget } from "../model/sessionFolders";
import { SessionFolderPicker } from "./SessionFolderPicker";
import type { WorkingAgent } from "../model/workingAgents";
import { setActiveCli } from "../../providers/model/activeCli";
import type { ProviderAccountProvider } from "../../providers/model/providerAccounts";
import { ComposerAction, MessageQueue } from "./ComposerMessageQueue";

export function ComposerPreBoxNotices({
  question,
  onQuestionReply,
  onQuestionInteraction,
  children,
  usageLimit,
  harness,
  providerAccountId,
  onUsageLimitResume,
  onUsageLimitResumeAtReset,
  onUsageLimitDismiss,
  onUsageLimitAccountChange,
  queuedMessages,
  queueStatus,
  onDeleteQueuedMessage,
  onEditQueuedMessage,
  onQueuedMessageEditingChange,
  onSteerQueuedMessage,
  onResumeQueue,
}: {
  question?: UserQuestionPrompt;
  onQuestionReply?: (requestId: number, reply: UserQuestionReply) => void;
  onQuestionInteraction?: (requestId: number) => void;
  children?: ReactNode;
  usageLimit?: UsageLimit;
  harness: HarnessId;
  providerAccountId?: string;
  onUsageLimitResume?: () => void;
  onUsageLimitResumeAtReset?: (enabled: boolean) => void;
  onUsageLimitDismiss?: () => void;
  onUsageLimitAccountChange?: (accountId: string) => void;
  queuedMessages: QueuedMessage[];
  queueStatus?: MessageQueueStatus;
  onDeleteQueuedMessage?: (messageId: string) => void;
  onEditQueuedMessage?: (messageId: string, text: string) => void;
  onQueuedMessageEditingChange?: (messageId?: string) => void;
  onSteerQueuedMessage?: (messageId: string) => void;
  onResumeQueue?: () => void;
}) {
  return (
    <>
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
    </>
  );
}

function ComposerFolderPickerOverlay({
  textareaRef,
  attachmentsRef,
  sessionFolders,
  setSessionFolderOpen,
  setSessionFolderSelected,
  onPlaceInFolder,
  setDraft,
  syncHasValue,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  attachmentsRef: MutableRefObject<Attachment[]>;
  sessionFolders: SessionFolder[];
  setSessionFolderOpen: (open: boolean) => void;
  setSessionFolderSelected: (selected: boolean) => void;
  onPlaceInFolder?: (target: SessionFolderTarget) => void;
  setDraft: (next: string) => void;
  syncHasValue: (text: string, files: Attachment[]) => void;
}) {
  return (
    <div className="absolute inset-x-0 bottom-full z-30 mb-1">
      <SessionFolderPicker
        folders={sessionFolders}
        onPick={(target) => {
          setSessionFolderOpen(false);
          setSessionFolderSelected(true);
          onPlaceInFolder?.(target);
          const el = textareaRef.current;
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
          textareaRef.current?.focus();
        }}
      />
    </div>
  );
}

export function ComposerFloatingPickers(props: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  attachmentsRef: MutableRefObject<Attachment[]>;
  executionCwd: string;
  sessionFolderOpen: boolean;
  sessionFolders: SessionFolder[];
  skillPickerOpen: boolean;
  rankedSkills: Skill[];
  slash: SlashToken | null;
  skillActive: number;
  creatingSkill: boolean;
  createError: string | null;
  createBusy: boolean;
  mentionOpen: boolean;
  pickerOpen: boolean;
  rankedFiles: ComponentProps<typeof FileMentionPicker>["files"];
  mentionQuery: string;
  mentionActive: number;
  notesEnabled: boolean;
  setSessionFolderOpen: (open: boolean) => void;
  setSessionFolderSelected: (selected: boolean) => void;
  onPlaceInFolder?: (target: SessionFolderTarget) => void;
  setDraft: (next: string) => void;
  syncHasValue: (text: string, files: Attachment[]) => void;
  setSkillActive: (index: number) => void;
  pickSkill: (skill: Skill) => void;
  setCreatingSkill: (creating: boolean) => void;
  setCreateError: (error: string | null) => void;
  syncTokensFromTextarea: (el: HTMLTextAreaElement) => void;
  createSkillFromPicker: ComponentProps<typeof SkillPicker>["onCreate"];
  setMentionActive: (index: number) => void;
  pickMention: ComponentProps<typeof FileMentionPicker>["onPick"];
}) {
  return (
    <>
      {props.sessionFolderOpen ? (
        <ComposerFolderPickerOverlay
          textareaRef={props.textareaRef}
          attachmentsRef={props.attachmentsRef}
          sessionFolders={props.sessionFolders}
          setSessionFolderOpen={props.setSessionFolderOpen}
          setSessionFolderSelected={props.setSessionFolderSelected}
          onPlaceInFolder={props.onPlaceInFolder}
          setDraft={props.setDraft}
          syncHasValue={props.syncHasValue}
        />
      ) : props.skillPickerOpen ? (
        <div className="absolute inset-x-0 bottom-full z-30 mb-1">
          <SkillPicker
            skills={props.rankedSkills}
            query={props.slash?.query ?? ""}
            active={props.skillActive}
            creating={props.creatingSkill}
            cwd={props.executionCwd}
            error={props.createError}
            busy={props.createBusy}
            onActive={props.setSkillActive}
            onPick={props.pickSkill}
            onStartCreate={() => {
              props.setCreatingSkill(true);
              props.setCreateError(null);
            }}
            onCancelCreate={() => {
              props.setCreatingSkill(false);
              props.setCreateError(null);
              const el = props.textareaRef.current;
              if (el) props.syncTokensFromTextarea(el);
              el?.focus();
            }}
            onCreate={props.createSkillFromPicker}
          />
        </div>
      ) : null}
      {props.mentionOpen && !props.pickerOpen ? (
        <div className="absolute inset-x-0 bottom-full z-30 mb-1">
          <FileMentionPicker
            files={props.rankedFiles}
            query={props.mentionQuery}
            active={props.mentionActive}
            loading={
              looksLikeProject(props.executionCwd) &&
              peekProjectFiles(props.executionCwd) == null
            }
            includeNotes={props.notesEnabled}
            onActive={props.setMentionActive}
            onPick={props.pickMention}
          />
        </div>
      ) : null}
    </>
  );
}

export function ComposerContextCardsAndChips({
  attachments,
  removeAttachment,
  pasteError,
  inboxCard,
  onInboxCardDismiss,
  noteCard,
  onNoteCardDismiss,
  handoffCard,
  onHandoffCardDismiss,
}: {
  attachments: Attachment[];
  removeAttachment: (id: string) => void;
  pasteError: string | null;
  inboxCard?: InboxComposerCard;
  onInboxCardDismiss?: () => void;
  noteCard?: NoteComposerCard;
  onNoteCardDismiss?: () => void;
  handoffCard?: HandoffComposerCard;
  onHandoffCardDismiss?: () => void;
}) {
  return (
    <>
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
      {inboxCard ? <InboxMiniCard card={inboxCard} onDismiss={onInboxCardDismiss} /> : null}
      {noteCard ? <NoteMiniCard card={noteCard} onDismiss={onNoteCardDismiss} /> : null}
      {handoffCard ? (
        <HandoffMiniCard card={handoffCard} onDismiss={onHandoffCardDismiss} />
      ) : null}
    </>
  );
}

/**
 * Topic: composer toolbar and activeCli sync
 * Horizontally scrollable model, effort/settings pill, and runtime-access strip; updates `activeCli` only when `syncActiveCli` is enabled.
 */
function ComposerModelScrollStrip({
  harness,
  model,
  modelSettings,
  providerAccountId,
  allowedModelHarnesses,
  modelHarnessAvailable,
  syncActiveCli = true,
  cwd,
  controlsBeside,
  hotkeys,
  enabled,
  compact,
  runtimeMode,
  busy,
  onModelChange,
  onProviderAccountChange,
  onModelSettingsChange,
  onRuntimeModeChange,
  onRefocus,
}: {
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  providerAccountId?: string;
  allowedModelHarnesses?: readonly HarnessId[];
  modelHarnessAvailable?: (id: HarnessId) => boolean;
  syncActiveCli?: boolean;
  cwd: string;
  controlsBeside: boolean;
  hotkeys: boolean;
  enabled: boolean;
  compact: boolean;
  runtimeMode: RuntimeMode;
  busy: boolean;
  onModelChange: (harness: HarnessId, model: string, userPick?: boolean) => void;
  onProviderAccountChange?: (provider: ProviderAccountProvider, accountId: string) => void;
  onModelSettingsChange?: (settings: Record<string, string>) => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onRefocus: () => void;
}) {
  return (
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
          providerAccountId={providerAccountId}
          onProviderAccountChange={onProviderAccountChange}
          allowedHarnesses={allowedModelHarnesses}
          harnessAvailable={modelHarnessAvailable}
          project={cwd}
          hideSettings={controlsBeside}
          hotkeys={hotkeys && enabled}
          onChange={(pickedHarness, pickedModel) => {
            if (syncActiveCli !== false) setActiveCli(pickedHarness, pickedModel);
            onModelChange(pickedHarness, pickedModel);
          }}
          onSettingsChange={(settings) => onModelSettingsChange?.(settings)}
          onClose={onRefocus}
        />
        {controlsBeside ? (
          <ModelControlPills
            harness={harness}
            model={model}
            values={modelSettings}
            onSettingsChange={(settings) => onModelSettingsChange?.(settings)}
            onClose={onRefocus}
          />
        ) : null}
        {!compact && harness !== "fx" ? (
          <AccessPicker
            value={runtimeMode}
            busy={busy}
            projectCwd={cwd}
            onChange={onRuntimeModeChange}
            onClose={onRefocus}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Topic: composer toolbar and activeCli sync */
type ComposerModelAndSendToolbarProps = {
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  providerAccountId?: string;
  allowedModelHarnesses?: readonly HarnessId[];
  modelHarnessAvailable?: (id: HarnessId) => boolean;
  syncActiveCli?: boolean;
  cwd: string;
  executionCwd: string;
  sessionId?: string;
  voiceScope?: VoiceScope;
  controlsBeside: boolean;
  hotkeys: boolean;
  enabled: boolean;
  compact: boolean;
  runtimeMode: RuntimeMode;
  busy: boolean;
  disabled: boolean;
  worktreeRemoved: boolean;
  hasValue: boolean;
  allowBusySubmit: boolean;
  draftActive: boolean;
  steerable: boolean;
  alternateHeld: boolean;
  planActive: boolean;
  operatorActive: boolean;
  leadingMode: ModeCommandToken | null;
  resendEdited: boolean;
  onModelChange: (harness: HarnessId, model: string, userPick?: boolean) => void;
  onProviderAccountChange?: (provider: ProviderAccountProvider, accountId: string) => void;
  onModelSettingsChange?: (settings: Record<string, string>) => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onRefocus: () => void;
  exitEditMode: () => void;
  insertDictation: (text: string) => void;
  submitCurrent: (spoken?: boolean, alternate?: boolean) => void;
  readDraft?: () => string;
  clearDraft?: () => void;
  onVoiceAside?: (text: string) => boolean;
  actionsBeforeVoice?: ReactNode;
  onStop?: () => void;
  workingAgents?: () => readonly WorkingAgent[];
  onStopAgents?: (ids: readonly string[]) => void;
};

/**
 * Topic: composer toolbar and activeCli sync
 * Combines `ComposerModelScrollStrip` with voice dictation and send/stop controls.
 */
export function ComposerModelAndSendToolbar(props: ComposerModelAndSendToolbarProps) {
  return (
    <>
      <ComposerModelScrollStrip
        harness={props.harness}
        model={props.model}
        modelSettings={props.modelSettings}
        providerAccountId={props.providerAccountId}
        allowedModelHarnesses={props.allowedModelHarnesses}
        modelHarnessAvailable={props.modelHarnessAvailable}
        syncActiveCli={props.syncActiveCli}
        cwd={props.cwd}
        controlsBeside={props.controlsBeside}
        hotkeys={props.hotkeys}
        enabled={props.enabled}
        compact={props.compact}
        runtimeMode={props.runtimeMode}
        busy={props.busy}
        onModelChange={props.onModelChange}
        onProviderAccountChange={props.onProviderAccountChange}
        onModelSettingsChange={props.onModelSettingsChange}
        onRuntimeModeChange={props.onRuntimeModeChange}
        onRefocus={props.onRefocus}
      />
      {props.resendEdited ? (
        <button
          type="button"
          title="Stop editing last message"
          aria-label="Stop editing last message"
          onMouseDown={(event) => event.preventDefault()}
          onClick={props.exitEditMode}
          className="edit-last-turn-button flex h-6.5 shrink-0 items-center gap-1 rounded-md border border-current/20 px-2 text-[11px] font-medium transition-[background-color,color,border-color] hover:border-current/35 hover:bg-content/15 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <X className="size-3" strokeWidth={1.8} />
          <span>Cancel edit</span>
        </button>
      ) : null}
      <div className="flex shrink-0 items-center gap-1">
        {props.actionsBeforeVoice}
        <VoiceButton
          sessionId={props.sessionId}
          voiceScope={props.voiceScope}
          cwd={looksLikeProject(props.executionCwd) ? props.executionCwd : ""}
          disabled={props.disabled || props.worktreeRemoved}
          busy={props.busy}
          onText={props.insertDictation}
          onSend={() => props.submitCurrent(true, false)}
          readDraft={props.readDraft}
          clearDraft={props.clearDraft}
          onAside={props.onVoiceAside}
        />
        <ComposerAction
          busy={props.busy}
          disabled={props.disabled}
          hasValue={props.hasValue && !props.worktreeRemoved}
          allowBusySubmit={props.allowBusySubmit}
          label={props.draftActive ? "Save draft" : "Send"}
          followUp={
            props.draftActive
              ? null
              : composerFollowUp({
                  busy: props.busy,
                  steerable: props.steerable,
                  alternate: props.alternateHeld,
                  modeTurn:
                    props.planActive ||
                    props.operatorActive ||
                    props.leadingMode?.name === ORCHESTRATOR_COMMAND.name,
                })
          }
          onSend={(alternate) => props.submitCurrent(false, alternate)}
          onStop={() => props.onStop?.()}
          workingAgents={props.workingAgents}
          onStopAgents={props.onStopAgents}
        />
      </div>
    </>
  );
}
