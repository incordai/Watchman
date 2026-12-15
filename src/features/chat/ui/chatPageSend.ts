// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { canRunHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import { HARNESS_TITLE, type Attachment, type Block } from "../../sessions/model/session";
import { modelText } from "../model/chatFiles";
import { deleteMemoryChat, fetchMemoryChat, saveTurns, type MemoryChat } from "../model/chatMemory";
import { STOPPED_MARK } from "../model/chatPrompt";
import { sessionTopicId } from "../../memory/model/topicMemory";
import { withoutReplyTopic } from "../../memory/model/memoryTopic";
import type { ResearchProgress } from "../model/research";
import type { LiveSystemContext } from "../model/inagentClient";
import { pageChat, whiteboardMode } from "../../whiteboard/model/whiteboardMode";
import { usageTotal } from "../model/chatUsage";
import {
  chatFailure,
  logChatFailure,
  newReplyTurn,
  produceReply,
  readTurnFiles,
  recallForTurn,
  settledChat,
  turnUsage,
  type ReplyHooks,
} from "../model/chatReply";
import type { ChatScope } from "../model/chatScope";
import {
  startChat,
  titleFrom,
  updateChat,
  upsertChat,
  withExplain,
  type ChatHarness,
  type ChatMessage,
  type ChatState,
  type ChatThread,
} from "../model/chatStore";
import { explainBlock } from "../../explain/model/explainTool";
import { clearError, reasonText, reportError, reportInfo } from "../../notifications/model/errorNotices";
import { acknowledgeSend, readReplyAloud } from "../../voice/model/readAloud";
import { chatAcknowledgement } from "../../voice/model/acknowledgements";
import { beginChatSpeech, finishChatSpeech, observeChatText } from "../../voice/model/turnSpeech";
import { applyPromptTransform } from "./chatPageSlots";

const messageId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export interface ChatStoreAccess {
  load: () => ChatState;
  save: (next: ChatState) => string | null;
  commit: (change: (current: ChatState) => ChatState) => string | null;
  reportStorage: (failure: string | null) => void;
  errorKey: (thing: string) => string;
}

function formatAiViewBlock(m: ChatMessage): Block | null {
  const trace = m.usage?.aiTrace;
  if (!trace) return null;
  const lines: string[] = [];
  const shield = trace.privacyProtected
    ? trace.tokensProtected.length
      ? `Privacy Shield: ON · Masked locally: ${trace.tokensProtected.join(", ")}`
      : "Privacy Shield: ON · No raw PII matched in this message"
    : "Privacy Shield: Local model / OFF";
  lines.push(shield);
  if (trace.sentProfile) {
    lines.push(`\nProfile sent to AI:\n${trace.sentProfile}`);
  }
  if (trace.sentPromptPreview) {
    lines.push(`\nMessage sent to AI:\n${trace.sentPromptPreview}`);
  }
  const steps = [...(m.usage?.parts.map((p) => p.label) ?? []), ...(trace.toolsUsed ?? [])];
  if (steps.length) {
    lines.push(`\nSteps & tools used: ${steps.join(" → ")}`);
  }
  if (trace.thinking) {
    lines.push(`\nAI thinking:\n${trace.thinking}`);
  }
  return {
    id: `${m.id}:ai-view`,
    role: "reasoning",
    text: lines.join("\n"),
  };
}

export function buildTranscriptBlocks(
  activeChat: ChatThread | null,
  live: { id: string; text: string } | null,
  showAiView = false,
): Block[] {
  return (activeChat?.messages ?? []).flatMap((m): Block[] => {
    const explains = (m.explains ?? []).map(({ id, ...explain }) => explainBlock(`${m.id}:${id}`, id, explain));
    // The reply's leading `Topic:` line stays in `chatStore` & Inmem for topic filing,
    // never shown or copied in the Chat transcript (matching Sessions' `withoutReplyTopic`).
    const visibleText = (raw: string, streaming = false) =>
      m.role === "assistant" ? withoutReplyTopic(raw, streaming) : raw;
    if (m.id === live?.id) {
      return [...explains, { id: m.id, role: m.role, text: visibleText(live.text, true), sentAt: m.at, streaming: true }];
    }
    const attachments = m.files?.length ? m.files.map(({ text: _text, ...file }) => file) : undefined;
    const text = visibleText(m.text, false);
    if (!m.usage) return [...explains, { id: m.id, role: m.role, text, attachments, sentAt: m.at }];
    const aiViewBlock = showAiView ? formatAiViewBlock(m) : null;
    return [
      ...explains,
      {
        id: m.id,
        role: m.role,
        text,
        attachments,
        sentAt: m.at,
        startedAt: m.usage.startedAt,
        durationMs: m.usage.durationMs,
        turnMetrics: usageTotal(m.usage),
        turnMetricsParts: m.usage.parts,
        turnSavings: m.usage.saved,
      },
      ...(aiViewBlock ? [aiViewBlock] : []),
    ];
  });
}

export async function saveChatToMemory(chat: ChatThread, scope: ChatScope, access: ChatStoreAccess) {
  const pending = chat.messages.filter((m) => !m.saved && m.text.trim());
  if (!pending.length || !scope.save) return;
  try {
    await saveTurns(chat.id, pending, scope.save);
    const savedIds = new Set(pending.map((m) => m.id));
    access.reportStorage(
      access.commit((s) =>
        updateChat(s, chat.id, (c) => ({
          ...c,
          messages: c.messages.map((m) => (savedIds.has(m.id) ? { ...m, saved: true } : m)),
        })),
      ),
    );
    clearError(access.errorKey("save-memory"));
  } catch (reason) {
    reportError(
      access.errorKey("save-memory"),
      "Couldn't save the chat to memory",
      { say: "This chat is not saved to memory yet. Press Save again.", details: reasonText(reason) },
      {
        label: "Save again",
        run: () => {
          const latest = access.load().chats.find((c) => c.id === chat.id);
          if (latest) void saveChatToMemory(latest, scope, access);
        },
      },
    );
  }
}

export async function openStoredOrMemoryChat(params: {
  id: string;
  state: ChatState;
  homeWorkspaceId: string | undefined;
  memoryChats: MemoryChat[];
  scope: ChatScope;
  access: ChatStoreAccess;
  setActiveChatId: (id: string) => void;
}) {
  const { id, state, homeWorkspaceId, memoryChats, scope, access, setActiveChatId } = params;
  if (state.chats.some((c) => c.id === id)) {
    setActiveChatId(id);
    return;
  }
  if (!scope.save) return;
  try {
    const turns = await fetchMemoryChat(id, scope.save);
    const meta = memoryChats.find((c) => c.id === id);
    const chat: ChatThread = {
      id,
      workspaceId: homeWorkspaceId ?? state.activeWorkspaceId,
      title: meta?.title || titleFrom(turns.find((t) => t.role === "user")?.text ?? ""),
      createdAt: meta?.createdAt || turns[0]?.at || Date.now(),
      updatedAt: meta?.updatedAt || turns[turns.length - 1]?.at || Date.now(),
      messages: turns.map((t) => ({ ...t, saved: true })),
    };
    access.reportStorage(access.commit((s) => upsertChat(s, chat)));
    setActiveChatId(id);
    clearError(access.errorKey("open"));
  } catch (reason) {
    reportError(access.errorKey("open"), "Couldn't open that chat from memory", {
      say: "The chat did not open. Try opening it again.",
      details: reasonText(reason),
    });
  }
}

export function deleteChatFromMemory(id: string, scope: ChatScope, errorKey: (thing: string) => string) {
  if (!scope.save) return;
  deleteMemoryChat(id, scope.save).then(
    () => clearError(errorKey("delete")),
    (reason: unknown) =>
      reportError(errorKey("delete"), "Removed here, but memory still has it", {
        say: "The chat is gone from this list, but its copy in memory was not deleted. Try deleting it again.",
        details: reasonText(reason),
      }),
  );
}

async function prepareTurnInputs(params: {
  attached: readonly Attachment[];
  harness: ChatHarness;
  text: string;
  chatId: string;
  userId: string;
  local: boolean;
  scope: ChatScope;
  transformPrompt?: (text: string) => string;
  access: ChatStoreAccess;
}) {
  const { attached, harness, text, chatId, userId, local, scope, transformPrompt, access } = params;
  const read = await readTurnFiles(attached, harness);
  if (read.refused.length) {
    reportError(
      access.errorKey("files"),
      read.refused.length === 1 ? "A file wasn't sent with your message" : "Some files weren't sent with your message",
      {
        say: "Remove those files or use smaller or supported ones, then send your message again.",
        details: read.refused.map((r) => `${r.name}: ${r.why}`).join("\n"),
      },
    );
  } else {
    clearError(access.errorKey("files"));
  }
  if (read.files.length) {
    access.reportStorage(
      access.commit((s) =>
        updateChat(s, chatId, (c) => ({
          ...c,
          messages: c.messages.map((m) => (m.id === userId ? { ...m, files: read.files } : m)),
        })),
      ),
    );
  }
  const asked = modelText({ text: applyPromptTransform(text, transformPrompt), files: read.files });
  const recallQuery = text || read.files.map((f) => f.name).join(", ");
  const topic = await sessionTopicId(chatId);
  const recalled = await recallForTurn(recallQuery, scope, chatId, local);
  if (recalled) {
    clearError(access.errorKey("recall"));
  } else {
    reportInfo(access.errorKey("recall"), "This reply doesn't draw on past chats", "Memory recall didn't answer in time.");
  }
  return { images: read.images, asked, topic, memory: recalled ?? [] };
}

function createReplyTurnHooks(params: {
  chatId: string;
  replyId: string;
  access: ChatStoreAccess;
  setLive: (next: { id: string; text: string } | null) => void;
  setResearchProgress: (next: ResearchProgress | null) => void;
}): ReplyHooks {
  const { chatId, replyId, access, setLive, setResearchProgress } = params;
  return {
    onText: (next) => {
      setLive({ id: replyId, text: next });
      observeChatText(next);
    },
    onProgress: setResearchProgress,
    notice: (thing, title, detail = "") => reportInfo(access.errorKey(thing), title, detail),
    fail: (thing, title, detail) =>
      reportError(access.errorKey(thing), title, {
        say: "Your answer carried on without it. Try again later if you need it.",
        details: detail,
      }),
    onExplain: (id, explain) =>
      access.reportStorage(
        access.commit((s) =>
          updateChat(s, chatId, (c) => ({
            ...c,
            messages: c.messages.map((m) =>
              m.id === replyId ? { ...m, explains: withExplain(m.explains ?? [], { id, ...explain }) } : m,
            ),
          })),
        ),
      ),
  };
}

function finalizeChatTurn(params: {
  chatId: string;
  userId: string;
  startedAt: number;
  turn: ReturnType<typeof newReplyTurn>;
  scope: ChatScope;
  access: ChatStoreAccess;
  clearAbort: () => void;
  aborted?: boolean;
  replyText?: string;
  setLive: (next: { id: string; text: string } | null) => void;
  setBusy: (busy: boolean) => void;
  setResearchProgress: (next: ResearchProgress | null) => void;
  onTurnSettled?: (info?: { chatId: string; aborted: boolean; replyText?: string }) => void;
}) {
  params.clearAbort();
  params.setLive(null);
  params.setBusy(false);
  params.setResearchProgress(null);
  clearError(params.access.errorKey("model-start"));
  const latest = params.access.load().chats.find((c) => c.id === params.chatId);
  if (latest) {
    const cleaned = settledChat(latest, params.userId, turnUsage(params.turn, params.startedAt, Date.now()));
    params.access.reportStorage(params.access.commit((s) => updateChat(s, params.chatId, () => cleaned)));
    void saveChatToMemory(cleaned, params.scope, params.access);
  }
  params.onTurnSettled?.({
    chatId: params.chatId,
    aborted: Boolean(params.aborted),
    replyText: params.replyText,
  });
}

async function runChatTurnAsync(params: {
  chatId: string;
  userId: string;
  replyId: string;
  startedAt: number;
  text: string;
  attached: readonly Attachment[];
  /** Ephemeral background vision frames (e.g. Uma Live camera/screen) sent to the model without rendering as user message attachments. */
  backgroundImages?: readonly Attachment[];
  history: ChatMessage[];
  harness: ChatHarness;
  model: string;
  modelSettings: Record<string, string>;
  scope: ChatScope;
  local: boolean;
  withResearch: boolean;
  withWhiteboard: boolean;
  liveContext?: LiveSystemContext | null;
  controller: AbortController;
  transformPrompt?: (text: string) => string;
  access: ChatStoreAccess;
  setLive: (next: { id: string; text: string } | null) => void;
  setBusy: (busy: boolean) => void;
  setResearchProgress: (next: ResearchProgress | null) => void;
  clearAbort: () => void;
  onTurnSettled?: (info?: { chatId: string; aborted: boolean; replyText?: string }) => void;
}) {
  const { chatId, userId, replyId, startedAt, text, attached, backgroundImages, history, harness, model, modelSettings, scope, local, withResearch, withWhiteboard, liveContext, controller, transformPrompt, access, setLive, setBusy, setResearchProgress, clearAbort, onTurnSettled } =
    params;

  const setReply = (next: string, visualCards?: typeof turn.visualCards) =>
    access.commit((s) =>
      updateChat(s, chatId, (c) => ({
        ...c,
        messages: c.messages.map((m) =>
          m.id === replyId ? { ...m, text: next, ...(visualCards ? { visualCards } : {}) } : m,
        ),
      })),
    );

  const prepared = await prepareTurnInputs({ attached, harness, text, chatId, userId, local, scope, transformPrompt, access });
  const allImages = backgroundImages?.length ? [...prepared.images, ...backgroundImages] : prepared.images;
  const turn = newReplyTurn();
  const hooks = createReplyTurnHooks({ chatId, replyId, access, setLive, setResearchProgress });
  let finalReplyText = "";

  try {
    const said = await produceReply(
      {
        harness,
        model,
        modelSettings,
        scope,
        chatId,
        text,
        asked: prepared.asked,
        history,
        images: allImages,
        memory: prepared.memory,
        topic: prepared.topic,
        withResearch,
        whiteboard: withWhiteboard,
        liveContext,
        signal: controller.signal,
      },
      hooks,
      turn,
    );
    finalReplyText = said;
    setReply(said, turn.visualCards);
    clearError(access.errorKey("reply"));
    if (!finishChatSpeech()) {
      void readReplyAloud({ from: "chat", reply: said, harness, cwd: turn.cwd ?? "" }).catch(() => undefined);
    }
  } catch (reason) {
    const streamed = turn.streamed;
    if (controller.signal.aborted) {
      setReply(streamed ? `${streamed}\n\n${STOPPED_MARK}` : STOPPED_MARK);
    } else {
      setReply(streamed);
      const failure = chatFailure(harness, reason);
      logChatFailure(harness, reason);
      reportError(access.errorKey("reply"), failure.title, { say: failure.detail });
    }
  } finally {
    finalizeChatTurn({
      chatId,
      userId,
      startedAt,
      turn,
      scope,
      access,
      clearAbort,
      aborted: controller.signal.aborted,
      replyText: finalReplyText,
      setLive,
      setBusy,
      setResearchProgress,
      onTurnSettled,
    });
  }
}

export function startChatTurn(params: {
  raw: string;
  attached: readonly Attachment[];
  /** Ephemeral background vision frames (e.g. Uma Live camera/screen) sent silently without showing as message attachments. */
  backgroundImages?: readonly Attachment[];
  busy: boolean;
  harness: ChatHarness;
  model: string;
  modelSettings: Record<string, string>;
  activeChat: ChatThread | null;
  scope: ChatScope;
  researchOn: boolean;
  whiteboardOn: boolean;
  newChatWhiteboard: boolean;
  liveContext?: LiveSystemContext | null;
  transformPrompt?: (text: string) => string;
  access: ChatStoreAccess;
  abortRef: React.RefObject<AbortController | null>;
  setActiveChatId: (id: string) => void;
  setNewChatWhiteboard: (on: boolean) => void;
  setRunningChatId: (id: string) => void;
  setBusy: (busy: boolean) => void;
  setLive: (next: { id: string; text: string } | null) => void;
  setResearchProgress: (next: ResearchProgress | null) => void;
  onTurnSettled?: (info?: { chatId: string; aborted: boolean; replyText?: string }) => void;
}): boolean {
  const text = params.raw.trim();
  // Guard synchronously on `abortRef.current` as well as React state `busy` so rapid double-Enter / double-click
  // can never spawn duplicate concurrent chat turns before React commits `setBusy(true)`.
  if ((!text && !params.attached.length) || params.busy || params.abortRef.current !== null) return false;
  if (!canRunHarnessTextPrompt(params.harness)) {
    reportError(params.access.errorKey("reply"), `${HARNESS_TITLE[params.harness]} isn't connected yet`, {
      say: "Sign in under Settings, then Providers, then send your message again.",
    });
    return false;
  }

  let chat = params.activeChat;
  const withWhiteboard = params.whiteboardOn;
  if (!chat) {
    const [next, created] = startChat(params.access.load(), text || params.attached[0]!.name, Date.now(), params.scope.idPrefix);
    params.access.reportStorage(params.access.save(next));
    chat = created;
    params.setActiveChatId(created.id);
    if (params.newChatWhiteboard) {
      whiteboardMode.set(pageChat(created.id), true);
      params.setNewChatWhiteboard(false);
    }
  }
  const now = Date.now();
  const user: ChatMessage = { id: messageId(), role: "user", text, at: now };
  const reply: ChatMessage = { id: messageId(), role: "assistant", text: "", at: now };
  params.access.reportStorage(
    params.access.commit((s) =>
      updateChat(s, chat.id, (c) => ({ ...c, updatedAt: now, messages: [...c.messages, user, reply] })),
    ),
  );

  const local = params.harness === "local";
  if (local && params.researchOn && params.scope.chatWindow) {
    reportInfo(params.access.errorKey("research-local"), "Incord Mini answers from what it knows", "Research needs Claude, Codex or agy.");
  } else {
    clearError(params.access.errorKey("research-local"));
  }
  const withResearch = params.researchOn && params.scope.chatWindow && !local;
  const controller = new AbortController();
  params.abortRef.current = controller;
  params.setRunningChatId(chat.id);
  params.setBusy(true);
  params.setLive({ id: reply.id, text: "" });
  beginChatSpeech();
  acknowledgeSend(chatAcknowledgement({ withResearch, history: chat.messages, userText: text }));

  void runChatTurnAsync({
    chatId: chat.id,
    userId: user.id,
    replyId: reply.id,
    startedAt: now,
    text,
    attached: params.attached,
    backgroundImages: params.backgroundImages,
    history: chat.messages,
    harness: params.harness,
    model: params.model,
    modelSettings: params.modelSettings,
    scope: params.scope,
    local,
    withResearch,
    withWhiteboard,
    liveContext: params.liveContext,
    controller,
    transformPrompt: params.transformPrompt,
    access: params.access,
    setLive: params.setLive,
    setBusy: params.setBusy,
    setResearchProgress: params.setResearchProgress,
    clearAbort: () => {
      params.abortRef.current = null;
    },
    onTurnSettled: params.onTurnSettled,
  });
  return true;
}
