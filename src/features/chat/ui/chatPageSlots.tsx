// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ComponentProps, MutableRefObject, ReactNode } from "react";
import type { ChatScope } from "../model/chatScope";
import { findModel } from "../../sessions/model/models";
import type { Block, HarnessId } from "../../sessions/model/session";
import { AgentTranscript } from "../../sessions/ui/AgentTranscript";
import { WatchmanEmptyStage } from "../../../shared/ui/WatchmanEmptyStage";
import { researchStatus, type ResearchProgress } from "../model/research";
import { ChatSidebar } from "./ChatSidebar";

export type ChatPageBridge = {
  activeChatId: string | null;
  openChat: (id: string) => void;
  newChat: () => void;
  ensureChat: (seedTitle: string) => string;
  clearDraft: () => void;
  replaceDraft: (text: string) => void;
  insertIntoChat: (text: string, mode?: "quote" | "plain") => void;
};

export type ChatComposerSlotProps = {
  busy: boolean;
  placeholder: string;
  onSubmitChat: (text: string) => void;
  onStopChat: () => void;
};

export type ChatPageProps = {
  scope?: ChatScope;
  /** Replaces `<ChatSidebar>` when provided, preserving ref, phone split classes, and chat handlers. */
  renderSidebar?: (props: ComponentProps<typeof ChatSidebar>) => ReactNode;
  /** Rendered above the chat transcript (e.g. active Design Studio creation canvas and job cards). */
  aboveTranscript?: ReactNode;
  /** Rendered immediately below the chat transcript. */
  afterTranscript?: ReactNode;
  /** Rendered inside the composer container above `<Composer>` when using the standard composer. */
  composerTop?: ReactNode;
  /** Replaces `<Composer>` with a single unified host composer (e.g. Design Studio's unified box). */
  renderComposer?: (props: ChatComposerSlotProps) => ReactNode;
  /** Transforms the user prompt sent to the model while keeping the displayed user bubble clean. */
  transformPrompt?: (text: string) => string;
  /** Extra dynamic studio/page instructions appended to `scope.instructions` for every reply. */
  extraSystemContext?: string;
  /** Notified whenever the active chat thread id changes. */
  onActiveChatChange?: (chatId: string | null) => void;
  /** Notified whenever the composer draft text changes. */
  onDraftChange?: (draft: string) => void;
  /** Notified after a reply turn settles (e.g. so DesignView refreshes studio history created via MCP). */
  onTurnSettled?: () => void;
  /** Imperative bridge allowing host views (such as DesignView) to open/create threads and update draft text. */
  bridgeRef?: MutableRefObject<ChatPageBridge | null>;
  /** Explicitly disables the Personal Assistant bar, daily auto-rollover, and activity cards (e.g. Design Studio). */
  disablePersonalAssistant?: boolean;
};

export function withExtraSystemContext(scope: ChatScope, extraSystemContext?: string): ChatScope {
  const extra = extraSystemContext?.trim();
  if (!extra) return scope;
  const combined = [scope.instructions?.trim(), extra].filter(Boolean).join("\n\n");
  return { ...scope, instructions: combined };
}

export function applyPromptTransform(text: string, transformPrompt?: (text: string) => string): string {
  if (!transformPrompt) return text;
  const next = transformPrompt(text).trim();
  return next || text;
}

export function ChatSidebarSlot({
  renderSidebar,
  sidebarProps,
}: {
  renderSidebar?: (props: ComponentProps<typeof ChatSidebar>) => ReactNode;
  sidebarProps: ComponentProps<typeof ChatSidebar>;
}) {
  if (renderSidebar) return <>{renderSidebar(sidebarProps)}</>;
  return <ChatSidebar {...sidebarProps} />;
}

export function ChatTranscriptArea({
  hasActiveChat,
  hasMessages,
  blocks,
  busy,
  researchProgress,
  harness,
  model,
  modelSettings,
  heading,
  blurb,
  aboveTranscript,
  afterTranscript,
  inlineTimeline,
  inlineCards,
  onAddToChat,
}: {
  hasActiveChat: boolean;
  hasMessages: boolean;
  blocks: Block[];
  busy: boolean;
  researchProgress: ResearchProgress | null;
  harness: HarnessId;
  model: string;
  modelSettings?: Record<string, string>;
  heading: string;
  blurb: string;
  aboveTranscript?: ReactNode;
  afterTranscript?: ReactNode;
  /** Daily assistant cards interleaved chronologically inside the same scrollable Chat stream. */
  inlineTimeline?: readonly { id: string; timestampMs: number; node: ReactNode }[];
  /** Legacy footer slot when no chronological timeline items are supplied. */
  inlineCards?: ReactNode;
  onAddToChat: (text: string) => void;
}) {
  const hasConversation = hasMessages || (inlineTimeline?.length ?? 0) > 0 || busy;
  const showTranscript = hasActiveChat && (hasConversation || Boolean(inlineCards));
  const liveStatus =
    busy && researchProgress
      ? researchStatus(researchProgress, findModel(model)?.name ?? model)
      : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {aboveTranscript ? (
        <div
          className={
            showTranscript
              ? "max-h-[56%] min-h-0 shrink-0 overflow-y-auto border-b border-stroke"
              : "flex min-h-0 flex-1 flex-col overflow-y-auto"
          }
        >
          {aboveTranscript}
        </div>
      ) : null}

      {showTranscript ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <AgentTranscript
            blocks={blocks}
            busy={busy}
            liveStatus={liveStatus}
            cwd="~"
            harness={harness}
            model={model}
            modelSettings={modelSettings}
            inlineTimeline={inlineTimeline}
            inlineFooter={inlineCards}
            onAddToChat={onAddToChat}
          />
        </div>
      ) : !aboveTranscript ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4 py-3">
          <WatchmanEmptyStage harness={harness} model={model} />
          {!hasActiveChat ? (
            <div className="mt-1 max-w-md text-center">
              <h1 className="text-[18px] font-semibold text-content">{heading}</h1>
              <p className="mt-1 text-[12px] leading-relaxed text-content/45">{blurb}</p>
            </div>
          ) : null}
        </div>
      ) : null}

      {afterTranscript ? <div className="shrink-0">{afterTranscript}</div> : null}
    </div>
  );
}
