// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { START_TABS, closeTab, openBeside, showInTabs, withNewTab, type ChatTab } from "../model/chatTabs";
import { ChatTabs } from "./ChatTabs";
import { ChatBrowserBar, ChatBrowserPage, ChatListHeaderActions, ChatTopBarActions, ChatTopBarSlot } from "./chatTopBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { setActiveCli, useActiveCli, useActiveModel } from "../../providers/model/activeCli";
import { INCODE_DRIVES } from "../../providers/model/incodeFollow";
import { canRunHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import { preferredModelId } from "../../sessions/model/models";
import { DEFAULT_RUNTIME_MODE, HARNESS_TITLE, type Attachment, type Block, type HarnessId } from "../../sessions/model/session";
import { modelText } from "../model/chatFiles";
import { Composer } from "../../sessions/ui/Composer";
import { ConfirmDialog, type PendingConfirm } from "../../team/ui/parts";
import { deleteMemoryChat, fetchMemoryChat, listMemoryChats, saveTurns, type MemoryChat } from "../model/chatMemory";
import { STOPPED_MARK } from "../model/chatPrompt";
import { sessionTopicId } from "../../memory/model/topicMemory";
import { workerModel, type ResearchProgress } from "../model/research";
import { ResearchChip, ResearchMenuItem } from "./ChatResearch";
import { WhiteboardChip, WhiteboardMenuItem } from "../../whiteboard/ui/WhiteboardModeSwitch";
import { PageShownContext } from "../../../app/shell/KeptOpen";
import { pageChat, setNewChatWhiteboardActive, setShownPageChat, useWhiteboardMode, whiteboardMode } from "../../whiteboard/model/whiteboardMode";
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
import { CHAT_WINDOW_SCOPE } from "../model/chatScope";
import { moveGroupChatsToPersonal, renameGroupMemory, withGroupMemory } from "../model/chatGroups";
import { useGroupMemory } from "./useGroupMemory";
import { mergeChat, pushChatChange, pushChatDeleted, usePushChat, useReceiveChats } from "../model/chatStream";
import { useReplyOnBar } from "../../minibar/hooks/useChatReplies";
import {
  addWorkspace,
  CHAT_HARNESSES,
  chatStore,
  isChatHarness,
  removeChat,
  removeWorkspace,
  renameWorkspace,
  startChat,
  titleFrom,
  updateChat,
  upsertChat,
  withExplain,
  type ChatMessage,
  type ChatState,
  type ChatThread,
} from "../model/chatStore";
import { explainBlock } from "../../explain/model/explainTool";
import { ADD_TO_CHAT_EVENT, acknowledgeQuoteRequest, type AddToChatRequest, type QuoteRequest } from "../../sessions/model/quoteDraft";
import { ProxyChat } from "../../automations/ui/builtin/ConsoleChat";
import { TeamChat } from "./TeamChat";
import { ProfileCard } from "../../profile/ui/ProfileForm";
import { profileCardShown } from "../model/profileCardShown";
import { useUserProfile } from "../../profile/ui/ProfilePage";
import { clearError, reasonText, reportError, reportInfo } from "../../notifications/model/errorNotices";
import { acknowledgeSend, readReplyAloud } from "../../voice/model/readAloud";
import { beginChatSpeech, finishChatSpeech, observeChatText } from "../../voice/model/turnSpeech";
import { tabTarget, targetTab, type ChatTarget } from "../model/chatTarget";
import { projectLabel } from "../../automations/ui/builtin/ProxyEditor";
import { type SidebarChat } from "./ChatSidebar";
import {
  applyPromptTransform,
  ChatSidebarSlot,
  ChatTranscriptArea,
  withExtraSystemContext,
  type ChatPageProps,
} from "./chatPageSlots";
import { ChatWorkspaces } from "./ChatWorkspaces";
import { useListEdge } from "./useListEdge";
import { ChatTargetChip, ChatTargetMenu } from "./ChatTarget";
import { usePhoneSplit } from "../../../app/mobile/phoneSplit";

/*
 * Chat answers come from a model provider's CLI run one-shot and isolated —
 * Claude, Codex or Antigravity (`agy`), whichever the chat picked: no coding
 * session of its own, so nothing is captured anywhere but the chat memory.
 * The reply itself runs in `model/chatReply.ts`; this page keeps the chat.
 */

const messageId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// Who the window talks to survives closing and reopening Chat within one run.
let rememberedTarget: ChatTarget = null;


/**
 * A chat, apart from any project. By default the Chat window, whose turns go to
 * the local user's chat memory; given another `scope` — an agent, a company or
 * one of its departments — the same page keeps its chats and its memory
 * entirely apart. Nothing here ever touches a project.
 */
export function ChatPage({
  scope: pageScope = CHAT_WINDOW_SCOPE,
  renderSidebar,
  aboveTranscript,
  afterTranscript,
  composerTop,
  renderComposer,
  transformPrompt,
  extraSystemContext,
  onActiveChatChange,
  onDraftChange,
  onTurnSettled,
  bridgeRef,
}: ChatPageProps) {
  const store = chatStore(pageScope.storeKey);
  const state = useSyncExternalStore(store.subscribe, store.load, store.load);
  // The Chat window saves to and recalls from the open group's own memory
  // (`model/chatGroups.ts`): Personal's own chat, or Office's, Family's, ….
  const scope = useMemo(
    () => withExtraSystemContext(withGroupMemory(pageScope, state), extraSystemContext),
    [pageScope, state, extraSystemContext],
  );
  /** Applies an update to the stored state; returns the storage failure, if any. */
  const commit = (change: (current: ChatState) => ChatState): string | null => store.save(change(store.load()));
  const errorKey = (thing: string) => `${scope.errorKey}:${thing}`;
  // The page opens on the last chat, not a new one (the owner, 2026-10-28).
  const [activeChatId, setActiveChatId] = useState<string | null>(() => {
    const saved = store.load();
    const latest = saved.chats
      .filter((c) => c.workspaceId === saved.activeWorkspaceId)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return latest?.id ?? null;
  });
  // The open conversations as tabs in the top bar (`model/chatTabs.ts`), kept
  // in step with the one shown: opening a chat from the list, or sending the
  // new chat's first message, puts it in a tab.
  // The proxy or the team, when talked to, has a tab of its own (`model/chatTarget.ts`).
  const [tabs, setTabs] = useState<ChatTab[]>(() =>
    scope.chatWindow && rememberedTarget ? [...START_TABS, targetTab(rememberedTarget)] : [...START_TABS],
  );
  const shownBefore = useRef<ChatTab>(null);
  useEffect(() => {
    // Read before the update: React may run the updater later, after the line
    // below has moved the ref on, and the new chat's tab would then stay.
    const previous = shownBefore.current;
    setTabs((current) => showInTabs(current, previous, activeChatId));
    shownBefore.current = activeChatId;
  }, [activeChatId]);
  const tabSlot = useContext(ChatTopBarSlot);
  const pageRef = useRef<HTMLDivElement>(null);
  // A phone shows the conversation; the history slides in over it from the
  // top bar's menu button (`app/mobile/phoneSplit.tsx`).
  const split = usePhoneSplit();
  // The list's line runs up through the top bar, the tabs past it (`useListEdge.ts`).
  const [listEl, setListEl] = useState<HTMLElement | null>(null);
  const listEdge = useListEdge(tabSlot, listEl, split.beside);
  const listActions = useContext(ChatListHeaderActions);
  // A browser page open on the top bar takes the conversation's place, right of
  // the list; the list stays (`chatTopBar.ts` ChatBrowserPage).
  const browserPage = useContext(ChatBrowserPage);
  const browserBar = useContext(ChatBrowserBar);
  const browsing = browserBar?.active != null;
  const [memoryChats, setMemoryChats] = useState<MemoryChat[]>([]);
  const [busy, setBusy] = useState(false);
  // Every notice goes to a notification card, never into the chat window
  // (notifications/model/errorNotices.ts): `info` cards for what is not a failure.
  const notify = (thing: string, title: string, detail = "") => reportInfo(errorKey(thing), title, detail);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  /** The reply as it streams in; stored once it is finished, not on every token. */
  const [live, setLive] = useState<{ id: string; text: string } | null>(null);
  // What the transcript adds to the message box (an explanation's scene asked about, a selection): quoted there,
  // as in a session (`SessionPane.tsx` addSelectionToChat).
  const [quoteRequest, setQuoteRequest] = useState<QuoteRequest>();
  const [draftResetToken, setDraftResetToken] = useState(0);
  const quoteId = useRef(0);
  const addToChat = (text: string, mode?: "quote" | "plain") => {
    quoteId.current += 1;
    setQuoteRequest({ id: quoteId.current, text, mode });
  };
  const abort = useRef<AbortController | null>(null);
  const [target, setTargetState] = useState<ChatTarget>(rememberedTarget);
  // Screenshots from a Browser on this page go to this composer. Return to
  // it so the owner can add a caption and decide when to send the image.
  useEffect(() => {
    if (!scope.chatWindow || !browserBar) return;
    const attachScreenshot = (event: Event) => {
      const request = (event as CustomEvent<AddToChatRequest>).detail;
      if (!request?.imagePaths?.length || !browserBar.tabs.some((tab) => tab.id === request.browserTabId)) return;
      if (browserBar.active === request.browserTabId) browserBar.onLeave();
      rememberedTarget = null;
      setTargetState(null);
      quoteId.current += 1;
      setQuoteRequest({ id: quoteId.current, text: request.text, mode: request.mode, imagePaths: request.imagePaths });
    };
    window.addEventListener(ADD_TO_CHAT_EVENT, attachScreenshot);
    return () => window.removeEventListener(ADD_TO_CHAT_EVENT, attachScreenshot);
  }, [browserBar, scope.chatWindow]);
  /** Shows `next` (null: the chat), leaving the tabs as they are. */
  const showTarget = (next: ChatTarget) => {
    rememberedTarget = next;
    setTargetState(next);
  };
  // The tab shown: the proxy's or the team's while one is talked to, else the chat's.
  const talking = scope.chatWindow ? target : null;
  const shownTab: ChatTab = talking ? targetTab(talking) : activeChatId;
  /** Chosen from the + menu: the proxy or the team opens in its own tab beside the one shown. */
  const setTarget = (next: ChatTarget) => {
    if (next) setTabs((current) => openBeside(current, shownTab, targetTab(next)));
    showTarget(next);
  };
  // Research mode: small models of the chat's provider search the web first.
  const [researchOn, setResearchOn] = useState(false);
  const [researchProgress, setResearchProgress] = useState<ResearchProgress | null>(null);
  // Who is asking: the profile card shows while none is saved, closed for
  // this chat only — a new or another chat asks again until the name is given.
  const profile = useUserProfile();
  const [profileDismissed, setProfileDismissed] = useState(false);
  // Whiteboard mode (whiteboard/model/whiteboardMode.ts): per chat, kept; a chat not started yet keeps the choice
  // here until its first message makes it.
  const whiteboardKey = activeChatId ? pageChat(activeChatId) : null;
  const storedWhiteboard = useWhiteboardMode(whiteboardKey);
  const [newChatWhiteboard, setNewChatWhiteboard] = useState(false);
  const whiteboardOn = whiteboardKey ? storedWhiteboard : newChatWhiteboard;
  const setWhiteboard = (on: boolean) => (whiteboardKey ? whiteboardMode.set(whiteboardKey, on) : setNewChatWhiteboard(on));
  const pageShown = useContext(PageShownContext);
  // The voice on the board speaks for the chat shown here (whiteboard/model/voiceOnBoard.ts).
  useEffect(() => {
    setShownPageChat(pageShown ? whiteboardKey : null);
    setNewChatWhiteboardActive(pageShown && !whiteboardKey && newChatWhiteboard);
    return () => {
      setShownPageChat(null);
      setNewChatWhiteboardActive(false);
    };
  }, [pageShown, whiteboardKey, newChatWhiteboard]);
  const plusMenu = (close: () => void) => (
    <>
      <ChatTargetMenu target={target} onChange={setTarget} close={close} />
      <ResearchMenuItem
        on={researchOn}
        onToggle={() => {
          setResearchOn((on) => !on);
          close();
        }}
      />
      <WhiteboardMenuItem
        on={whiteboardOn}
        onToggle={() => {
          setWhiteboard(!whiteboardOn);
          close();
        }}
      />
    </>
  );
  const plusChip = (
    <>
      <ChatTargetChip target={target} onClear={() => (talking ? closeChatTab(targetTab(talking)) : showTarget(null))} />
      <ResearchChip on={researchOn} onClear={() => setResearchOn(false)} />
      <WhiteboardChip on={whiteboardOn} onClear={() => setWhiteboard(false)} />
    </>
  );

  const harness = state.harness;
  const model = state.model || preferredModelId(harness);

  // Which providers the chat's picker shows as installed is the sessions' own answer: one probe for every
  // page (`harness/core/availability.ts`, the sessions' own binary lookup), kept current by the picker itself.
  const harnessAvailable = isHarnessAvailable;
  const pickModel = (next: HarnessId, nextModel: string) => {
    if (!isChatHarness(next)) return;
    // The CLI picked here is the one every background job follows now (`activeCli.ts`; a chat's `local` model is no CLI).
    setActiveCli(next, nextModel);
    reportStorage(commit((s) => ({ ...s, harness: next, model: nextModel })));
  };

  // THE CHAT FOLLOWS THE ACTIVE PROVIDER TOO (the owner, 2026-11-23: "the chat model should also change to the same provider,
  // like in a session"): a CLI picked in any session or composer moves the chat to that provider, on the model research uses
  // there by default (`research.ts` `workerModel`: Gemini 3.8 Flash on agy, Haiku on Claude, Luna on Codex). A pick made
  // here sets the active CLI itself, so it does not come back round.
  const active = useActiveCli();
  const activePicked = useActiveModel();
  useEffect(() => {
    if (!active) return;
    if (active === "incode" && activePicked) {
      const sep = activePicked.indexOf("::");
      const route = sep > 0 ? activePicked.slice(0, sep).trim() : "";
      const driven = (Object.entries(INCODE_DRIVES) as [HarnessId, string][]).find(([, agent]) => agent === route)?.[0];
      if (driven && isChatHarness(driven)) {
        if (harness === driven) return;
        const fallback = preferredModelId(driven);
        reportStorage(commit((s) => ({ ...s, harness: driven, model: workerModel(driven, fallback).model || fallback })));
        return;
      }
      if (route) {
        const apiModel = `api:${activePicked}`;
        if (harness === "api" && state.model === apiModel) return;
        reportStorage(commit((s) => ({ ...s, harness: "api", model: apiModel })));
        return;
      }
    }
    if (active === harness || !isChatHarness(active)) return;
    const fallback = preferredModelId(active);
    reportStorage(commit((s) => ({ ...s, harness: active, model: workerModel(active, fallback).model || fallback })));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the active CLI/API only, never the chat's own pick
  }, [active, activePicked]);

  // Chats memory holds that this machine does not — after a reinstall, or trimmed from the local list.
  // Keyed by text: an agent's or company's scope is rebuilt on every render.
  const saveKey = scope.save ? ("space" in scope.save ? `space:${scope.save.space}` : "user-chat") : "";
  useEffect(() => {
    if (!scope.save) {
      setMemoryChats([]);
      return;
    }
    listMemoryChats(scope.idPrefix, scope.save).then(setMemoryChats, () => setMemoryChats([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `saveKey` stands for `scope.save`
  }, [scope.idPrefix, saveKey]);

  useEffect(() => () => abort.current?.abort(), []);

  const activeChat = state.chats.find((c) => c.id === activeChatId) ?? null;
  const homeWorkspaceId = state.workspaces[0]?.id;

  // LIVE ON EVERY DEVICE (`model/chatStream.ts`): the chat this page last ran
  // is pushed while its reply runs and once as it ends; what another device
  // runs is merged in as it arrives, but never into the chat running here.
  const [runningChatId, setRunningChatId] = useState<string | null>(null);
  const runningChat = state.chats.find((c) => c.id === runningChatId) ?? null;
  usePushChat(scope.storeKey, runningChat, live, busy);
  // The floating bar's pet and label follow a reply here as they do a session.
  useReplyOnBar(runningChatId, runningChat?.title ?? "", busy, Boolean(live?.text));
  useReceiveChats(scope.storeKey, (incoming, deleted) => {
    if (busy && incoming.id === runningChatId) return;
    if (deleted) {
      forgetHere(incoming.id);
      return;
    }
    reportStorage(
      commit((s) =>
        upsertChat(
          s,
          mergeChat(
            s.chats.find((c) => c.id === incoming.id),
            incoming,
            s.workspaces[0]?.id ?? s.activeWorkspaceId,
          ),
        ),
      ),
    );
  });

  const sidebarChats: SidebarChat[] = useMemo(() => {
    const local = state.chats.filter((c) => c.workspaceId === state.activeWorkspaceId);
    const known = new Set(state.chats.map((c) => c.id));
    // Memory-only chats have no workspace of their own; they show in the first one.
    const fromMemory =
      state.activeWorkspaceId === homeWorkspaceId
        ? memoryChats
            .filter((c) => !known.has(c.id))
            .map((c) => ({ id: c.id, title: c.title || "Earlier chat", updatedAt: c.updatedAt, inMemoryOnly: true }))
        : [];
    return [...local.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt })), ...fromMemory];
  }, [state.chats, state.activeWorkspaceId, homeWorkspaceId, memoryChats]);

  const blocks: Block[] = useMemo(
    () =>
      (activeChat?.messages ?? []).flatMap((m): Block[] => {
        // A reply's spoken explanations come first, as the agent gave them before its text (`features/explain`).
        const explains = (m.explains ?? []).map(({ id, ...explain }) => explainBlock(`${m.id}:${id}`, id, explain));
        if (m.id === live?.id) return [...explains, { id: m.id, role: m.role, text: live.text, streaming: true }];
        // Its files show as a session's attachments do; their text is for the model.
        const attachments = m.files?.length ? m.files.map(({ text: _text, ...file }) => file) : undefined;
        // A message whose reply is done carries what the reply used: the turn's footer shows it.
        if (m.usage) {
          return [
            ...explains,
            {
              id: m.id,
              role: m.role,
              text: m.text,
              attachments,
              startedAt: m.usage.startedAt,
              durationMs: m.usage.durationMs,
              turnMetrics: usageTotal(m.usage),
              turnMetricsParts: m.usage.parts,
              turnSavings: m.usage.saved,
            },
          ];
        }
        return [...explains, { id: m.id, role: m.role, text: m.text, attachments }];
      }),
    [activeChat, live],
  );

  // A group other than Personal gets its own memory the first time it is open.
  useGroupMemory(pageScope.chatWindow, state, {
    load: store.load,
    save: (change) => reportStorage(commit(change)),
    key: errorKey("group-memory"),
  });

  const reportStorage = (failure: string | null) => {
    if (failure) {
      reportError(
        errorKey("local-copy"),
        "Couldn't keep a local copy of the chat",
        { say: "This chat is still saved in memory. It is just not stored on this computer.", details: failure },
      );
    } else {
      clearError(errorKey("local-copy"));
    }
  };

  /** Saves every unsaved turn of a chat to memory, marking what landed. */
  const saveToMemory = async (chat: ChatThread) => {
    const pending = chat.messages.filter((m) => !m.saved && m.text.trim());
    if (!pending.length) return;
    // No engine id for this agent or company yet: its turns stay unsaved, and
    // go in once it is registered (the view says why in an error card).
    if (!scope.save) return;
    try {
      await saveTurns(chat.id, pending, scope.save);
      const savedIds = new Set(pending.map((m) => m.id));
      reportStorage(
        commit((s) =>
          updateChat(s, chat.id, (c) => ({
            ...c,
            messages: c.messages.map((m) => (savedIds.has(m.id) ? { ...m, saved: true } : m)),
          })),
        ),
      );
      clearError(errorKey("save-memory"));
    } catch (reason) {
      // The card offers the retry: the latest copy of the chat, so turns added since are saved too.
      reportError(errorKey("save-memory"), "Couldn't save the chat to memory", { say: "This chat is not saved to memory yet. Press Save again.", details: reasonText(reason) }, {
        label: "Save again",
        run: () => {
          const latest = store.load().chats.find((c) => c.id === chat.id);
          if (latest) void saveToMemory(latest);
        },
      });
    }
  };

  const send = (raw: string, attached: readonly Attachment[] = []): boolean => {
    const text = raw.trim();
    if ((!text && !attached.length) || busy) return false;
    if (!canRunHarnessTextPrompt(harness)) {
      reportError(
        errorKey("reply"),
        `${HARNESS_TITLE[harness]} isn't connected yet`,
        { say: "Sign in under Settings, then Providers, then send your message again." },
      );
      return false;
    }

    let chat = activeChat;
    // Fixed for this reply, as Research is.
    const withWhiteboard = whiteboardOn;
    if (!chat) {
      const [next, created] = startChat(store.load(), text || attached[0]!.name, Date.now(), scope.idPrefix);
      reportStorage(store.save(next));
      chat = created;
      setActiveChatId(created.id);
      // Whiteboard mode chosen before the chat began goes with the chat.
      if (newChatWhiteboard) {
        whiteboardMode.set(pageChat(created.id), true);
        setNewChatWhiteboard(false);
      }
    }
    const chatId = chat.id;
    const history = chat.messages;
    const now = Date.now();
    const user: ChatMessage = { id: messageId(), role: "user", text, at: now };
    const reply: ChatMessage = { id: messageId(), role: "assistant", text: "", at: now };
    reportStorage(
      commit((s) =>
        updateChat(s, chatId, (c) => ({ ...c, updatedAt: now, messages: [...c.messages, user, reply] })),
      ),
    );

    const controller = new AbortController();
    // Research is the Chat window's own (its + menu); interactive replies are
    // every chat's, the Chat window's and each agent's, company's and
    // department's alike. Fixed for this reply.
    // Incord Mini is a small model with no tools and a 4,096-token window: it
    // gets the conversation itself (chatPrompt.ts plainChatTurns), with no
    // Research, interactive pieces, memory or instructions added.
    const local = harness === "local";
    if (local && researchOn && scope.chatWindow) {
      notify("research-local", "Incord Mini answers from what it knows", "Research needs Claude, Codex or agy.");
    } else {
      clearError(errorKey("research-local"));
    }
    const withResearch = researchOn && scope.chatWindow && !local;
    abort.current = controller;
    setRunningChatId(chatId);
    setBusy(true);
    setLive({ id: reply.id, text: "" });
    // Hands-free says it heard, by name, while the answer is made.
    beginChatSpeech();
    acknowledgeSend(withResearch ? "research" : "answer");

    const setReply = (next: string) =>
      commit((s) =>
        updateChat(s, chatId, (c) => ({
          ...c,
          messages: c.messages.map((m) => (m.id === reply.id ? { ...m, text: next } : m)),
        })),
      );

    void (async () => {
      const read = await readTurnFiles(attached, harness);
      if (read.refused.length) {
        reportError(
          errorKey("files"),
          read.refused.length === 1 ? "A file wasn't sent with your message" : "Some files weren't sent with your message",
          {
            say: "Remove those files or use smaller or supported ones, then send your message again.",
            details: read.refused.map((r) => `${r.name}: ${r.why}`).join("\n"),
          },
        );
      } else {
        clearError(errorKey("files"));
      }
      if (read.files.length) {
        reportStorage(
          commit((s) =>
            updateChat(s, chatId, (c) => ({
              ...c,
              messages: c.messages.map((m) => (m.id === user.id ? { ...m, files: read.files } : m)),
            })),
          ),
        );
      }
      // What the model reads as this message: its words and its files.
      const asked = modelText({ text: applyPromptTransform(text, transformPrompt), files: read.files });
      // A message of files alone is recalled by their names.
      const recallQuery = text || read.files.map((f) => f.name).join(", ");

      // This chat's memory topic, and what past chats remember by topic, if
      // the engine answers quickly; otherwise answer with the topic alone.
      const topic = await sessionTopicId(chatId);
      // Recall for every model: the built prompt carries it, and the local
      // model gets its top 5 on the message (`plainChatTurns`). The local
      // model was given none (the owner, 2026-10-28).
      const recalled = await recallForTurn(recallQuery, scope, chatId, local);
      if (recalled) {
        clearError(errorKey("recall"));
      } else {
        notify("recall", "This reply doesn't draw on past chats", "Memory recall didn't answer in time.");
      }
      const memory = recalled ?? [];

      // What each step of this reply used, for the turn's usage footer (chatUsage.ts).
      const turn = newReplyTurn();
      const hooks: ReplyHooks = {
        onText: (next) => {
          setLive({ id: reply.id, text: next });
          observeChatText(next);
        },
        onProgress: setResearchProgress,
        notice: notify,
        fail: (thing, title, detail) =>
          reportError(errorKey(thing), title, { say: "Your answer carried on without it. Try again later if you need it.", details: detail }),
        // Kept on the reply, so the card is in the chat's history (one per call, the latest words of it).
        onExplain: (id, explain) =>
          reportStorage(
            commit((s) =>
              updateChat(s, chatId, (c) => ({
                ...c,
                messages: c.messages.map((m) =>
                  m.id === reply.id ? { ...m, explains: withExplain(m.explains ?? [], { id, ...explain }) } : m,
                ),
              })),
            ),
          ),
      };
      try {
        const said = await produceReply(
          {
            harness,
            model,
            modelSettings: state.modelSettings,
            scope,
            chatId,
            text,
            asked,
            history,
            images: read.images,
            memory,
            topic,
            withResearch,
            whiteboard: withWhiteboard,
            signal: controller.signal,
          },
          hooks,
          turn,
        );
        setReply(said);
        clearError(errorKey("reply"));
        // Chat answers through its own call, not a session turn, so it is
        // read aloud here (when the owner turned that on).
        if (!finishChatSpeech()) {
          void readReplyAloud({ from: "chat", reply: said, harness, cwd: turn.cwd ?? "" }).catch(() => undefined);
        }
      } catch (reason) {
        const streamed = turn.streamed;
        if (controller.signal.aborted) {
          setReply(streamed ? `${streamed}\n\n${STOPPED_MARK}` : STOPPED_MARK);
        } else {
          setReply(streamed);
          // Never silent: the log line says which CLI failed and why (`chat.<cli> error=…`), and the card says it
          // in plain words with what to check (`chatReply.ts` chatFailure).
          const failure = chatFailure(harness, reason);
          logChatFailure(harness, reason);
          // `chatFailure` writes the plain sentence and what to check; the raw reason is in the log line above.
          reportError(errorKey("reply"), failure.title, { say: failure.detail });
        }
      } finally {
        abort.current = null;
        setLive(null);
        setBusy(false);
        setResearchProgress(null);
        // The model has started (or failed to): its starting card no longer applies.
        clearError(errorKey("model-start"));
        const latest = store.load().chats.find((c) => c.id === chatId);
        if (latest) {
          // What the reply used, kept on the message that asked for it.
          const cleaned = settledChat(latest, user.id, turnUsage(turn, now, Date.now()));
          reportStorage(commit((s) => updateChat(s, chatId, () => cleaned)));
          void saveToMemory(cleaned);
        }
        onTurnSettled?.();
      }
    })();
    return true;
  };

  const openChat = async (id: string) => {
    if (busy) return;
    if (state.chats.some((c) => c.id === id)) {
      setActiveChatId(id);
      return;
    }
    // Only in memory: bring it back into this machine's list, then open it.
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
      reportStorage(commit((s) => upsertChat(s, chat)));
      setActiveChatId(id);
      clearError(errorKey("open"));
    } catch (reason) {
      reportError(errorKey("open"), "Couldn't open that chat from memory", { say: "The chat did not open. Try opening it again.", details: reasonText(reason) });
    }
  };

  // Other devices hear of a rename or delete by the chat stream (`model/chatStream.ts`).
  const tellOtherDevices = (sent: Promise<void>) =>
    sent.then(
      () => clearError(errorKey("sync")),
      (reason: unknown) => reportError(errorKey("sync"), "Your other devices didn't get this change", { say: "This change is saved here. Your other devices have not received it yet, because syncing between devices is not instant, so they may show the old version until they catch up.", details: reasonText(reason) }),
    );

  /** Chat `id` gone from this device: its list, its tab, and the page if it was shown. */
  const forgetHere = (id: string) => {
    reportStorage(commit((s) => removeChat(s, id)));
    setMemoryChats((list) => list.filter((c) => c.id !== id));
    setTabs((current) => closeTab(current, id, shownTab).tabs);
    if (activeChatId === id) setActiveChatId(null);
  };

  const renameChat = (id: string, title: string) => {
    reportStorage(commit((s) => updateChat(s, id, (c) => ({ ...c, title }))));
    const renamed = store.load().chats.find((c) => c.id === id);
    if (renamed) void tellOtherDevices(pushChatChange(scope.storeKey, renamed));
  };

  const deleteChat = (id: string) => {
    const title = sidebarChats.find((c) => c.id === id)?.title ?? "this chat";
    setConfirm({
      title: `Delete "${title}"?`,
      body: "It is removed from this list and forgotten from your chat memory. This cannot be undone.",
      confirmLabel: "Delete chat",
      danger: true,
      run: () => {
        forgetHere(id);
        void tellOtherDevices(pushChatDeleted(scope.storeKey, id));
        if (!scope.save) return;
        deleteMemoryChat(id, scope.save).then(
          () => clearError(errorKey("delete")),
          (reason: unknown) =>
            reportError(errorKey("delete"), "Removed here, but memory still has it", { say: "The chat is gone from this list, but its copy in memory was not deleted. Try deleting it again.", details: reasonText(reason) }),
        );
      },
    });
  };

  const removeWorkspaceConfirmed = (id: string) => {
    const name = state.workspaces.find((w) => w.id === id)?.name ?? "this workspace";
    setConfirm({
      title: `Remove "${name}"?`,
      body: "Its chats and their memory move to Personal — nothing is deleted.",
      confirmLabel: "Remove workspace",
      run: () => {
        const before = store.load();
        reportStorage(commit((s) => removeWorkspace(s, id)));
        void moveGroupChatsToPersonal(before, id).then((failed) => {
          if (!failed.length) return;
          reportError(
            errorKey("group-memory"),
            `Some chats' memory stayed with "${name}"`,
            {
              say: `Those chats moved to Personal, but their memory is still kept with "${name}". Nothing is lost.`,
              details: failed.join(", "),
            },
          );
        });
      },
    });
  };

  const titleOf = (id: string) => {
    const talk = tabTarget(id);
    if (talk) return talk.kind === "team" ? "Team" : `Proxy · ${projectLabel(talk.project)}`;
    return sidebarChats.find((c) => c.id === id)?.title ?? "";
  };
  const showTab = (tab: ChatTab) => {
    const talk = tabTarget(tab);
    showTarget(talk);
    if (talk) return;
    if (tab === null) {
      if (!busy) setActiveChatId(null);
    } else {
      void openChat(tab);
    }
  };

  // Search chats from the top bar: the list comes out (a drawer on a phone)
  // with its search box ready, in this page only (another chat page may be
  // kept open, hidden, `app/shell/KeptOpen.tsx`).
  const searchChats = () => {
    split.showList();
    requestAnimationFrame(() =>
      pageRef.current?.querySelector<HTMLInputElement>('input[aria-label="Search chats"]')?.focus(),
    );
  };

  const closeChatTab = (tab: ChatTab) => {
    if (busy && tab === activeChatId) return;
    const next = closeTab(tabs, tab, shownTab);
    setTabs(next.tabs);
    if (next.shown !== shownTab) showTab(next.shown);
  };

  const newChatTab = () => {
    if (busy) return;
    setTabs(withNewTab);
    showTarget(null);
    setActiveChatId(null);
  };
  useEffect(() => {
    onActiveChatChange?.(activeChatId);
  }, [activeChatId, onActiveChatChange]);
  if (bridgeRef) {
    bridgeRef.current = {
      activeChatId,
      openChat: (id) => {
        split.showDetail();
        setProfileDismissed(false);
        showTab(id);
      },
      newChat: () => {
        newChatTab();
        setProfileDismissed(false);
        split.showDetail();
      },
      ensureChat: (seedTitle) => {
        const current = store.load();
        if (activeChatId && current.chats.some((c) => c.id === activeChatId)) return activeChatId;
        const [next, created] = startChat(current, seedTitle || "New design", Date.now(), scope.idPrefix);
        reportStorage(store.save(next));
        setActiveChatId(created.id);
        return created.id;
      },
      clearDraft: () => setDraftResetToken((n) => n + 1),
      replaceDraft: (nextText) => {
        setDraftResetToken((n) => n + 1);
        if (nextText.trim()) addToChat(nextText.trim(), "plain");
      },
      insertIntoChat: (nextText, mode = "plain") => addToChat(nextText, mode),
    };
  }
  // Search chats and New chat go to the top bar's icon row, after Notes
  // (`chatTopBar.ts`); registered once, calling this render's versions.
  const latestActions = useRef({ searchChats, newChatTab });
  latestActions.current = { searchChats, newChatTab };
  const setTopBarActions = useContext(ChatTopBarActions);
  useEffect(() => {
    setTopBarActions({
      onSearch: () => latestActions.current.searchChats(),
      onNew: () => latestActions.current.newChatTab(),
    });
    return () => setTopBarActions({});
  }, [setTopBarActions]);

  // "Personal ▾", the Chat window's own (`ChatWorkspaces.tsx`): in the top bar
  // over the list where the list sits beside the chat, and at the top of the
  // list where it slides in on a phone (the owner, 2026-10-29: "in mobile the
  // dropdown goes in the slider, not the top bar").
  const workspacePicker = scope.chatWindow ? (
    <ChatWorkspaces
      workspaces={state.workspaces}
      activeWorkspaceId={state.activeWorkspaceId}
      onSelect={(id) => {
        reportStorage(commit((s) => ({ ...s, activeWorkspaceId: id })));
        setActiveChatId(null);
      }}
      onAdd={(name) => {
        reportStorage(commit((s) => addWorkspace(s, name)));
        setActiveChatId(null);
      }}
      onRename={(id, name) => {
        const before = store.load();
        reportStorage(commit((s) => renameWorkspace(s, id, name)));
        renameGroupMemory(before, id, name).catch((reason: unknown) =>
          reportError(errorKey("group-memory"), "Couldn't rename the group's memory", { say: "The group has its new name, but its memory still has the old one. Try renaming it again.", details: reasonText(reason) }),
        );
      }}
      onRemove={removeWorkspaceConfirmed}
    />
  ) : null;

  return (
    <div ref={pageRef} className="flex min-h-0 min-w-0 flex-1">
      {tabSlot
        ? createPortal(
            <>
              {/* "Personal ▾" before the tabs, over the list and behind its line;
                  the tabs start past it. On a phone it heads the list instead. */}
              <div
                data-chat-list-cap
                className={listEdge ? "flex shrink-0 items-center self-stretch border-r border-stroke" : "contents"}
                style={listEdge ? { width: listEdge } : undefined}
              >
                {split.beside ? workspacePicker : null}
                {/* The icon row heads the list while the rail is open, as a
                    session's Workspace header does (`chatTopBar.ts` ChatListHeaderActions). */}
                {listActions && listEdge ? (
                  <div data-chat-list-actions className="ml-auto pr-1.5">
                    <WorkspaceTitleActions {...listActions} />
                  </div>
                ) : null}
              </div>
              <ChatTabs tabs={tabs} shown={shownTab} titleOf={titleOf} harnessOf={(tab) => (tab && tabTarget(tab) ? null : harness)} onShow={showTab} onClose={closeChatTab} />
              {/* No list beside the chat to head: the row stays in the bar. */}
              {listActions && !listEdge ? <WorkspaceTitleActions {...listActions} /> : null}
            </>,
            tabSlot,
          )
        : null}
      {split.scrim}
      <ChatSidebarSlot
        renderSidebar={renderSidebar}
        sidebarProps={{
          ref: setListEl,
          top: split.beside ? undefined : workspacePicker,
          className: split.listClass,
          chats: sidebarChats,
          activeChatId,
          onNewChat: () => {
            newChatTab();
            setProfileDismissed(false);
            split.showDetail();
          },
          onOpenChat: (id) => {
            split.showDetail();
            setProfileDismissed(false);
            showTab(id);
          },
          onRenameChat: renameChat,
          onDeleteChat: deleteChat,
        }}
      />

      {scope.chatWindow && target?.kind === "proxy" ? (
        <section className={`min-h-0 min-w-0 flex-1 flex-col ${browsing ? "hidden" : "flex"}`} aria-label="Conversation with the proxy">
          <ProxyChat
            key={target.project}
            project={target.project}
            harness={harness}
            model={model}
            modelSettings={state.modelSettings}
            onModelChange={pickModel}
            onModelSettingsChange={(settings) => reportStorage(commit((s) => ({ ...s, modelSettings: settings })))}
            plusMenu={plusMenu}
            plusChip={plusChip}
            voiceHelpPageId={scope.chatWindow ? "chat" : "spaces"}
          />
        </section>
      ) : null}

      {scope.chatWindow && target?.kind === "team" ? (
        <section className={`min-h-0 min-w-0 flex-1 flex-col ${browsing ? "hidden" : "flex"}`} aria-label="Conversation with your team">
          <TeamChat
            harness={harness}
            model={model}
            modelSettings={state.modelSettings}
            onModelChange={pickModel}
            onModelSettingsChange={(settings) => reportStorage(commit((s) => ({ ...s, modelSettings: settings })))}
            plusMenu={plusMenu}
            plusChip={plusChip}
            voiceHelpPageId={scope.chatWindow ? "chat" : "spaces"}
          />
        </section>
      ) : null}

      {/* Hidden, not unmounted, while the proxy, the team or a browser page is shown: a reply still streaming keeps going, and the chat is where it was on the way back. */}
      <section
        className={`min-h-0 min-w-0 flex-1 flex-col ${(scope.chatWindow && target) || browsing ? "hidden" : "flex"}`}
        aria-label="Conversation"
      >
        <ChatTranscriptArea
          hasActiveChat={Boolean(activeChat)}
          hasMessages={(activeChat?.messages.length ?? 0) > 0}
          blocks={blocks}
          busy={busy}
          researchProgress={researchProgress}
          harness={harness}
          model={model}
          modelSettings={state.modelSettings}
          heading={scope.heading}
          blurb={scope.blurb}
          aboveTranscript={aboveTranscript}
          afterTranscript={afterTranscript}
          onAddToChat={(text) => addToChat(text, "quote")}
        />

        {profileCardShown(profile.status, profileDismissed, activeChat?.messages.length ?? 0, scope.errorKey) ? (
          // Only on a NEW chat, gone once the owner starts chatting (the owner, 2026-11-21: it stayed
          // fixed in the chat window). Gives way before the message box does (the owner, 2026-11-04: in a
          // short window it pushed the box out of view): it shrinks and scrolls inside.
          <div className="max-h-[70%] min-h-0 overflow-y-auto overscroll-contain px-3 pb-2" data-profile-card-slot>
            <ProfileCard onClose={() => setProfileDismissed(true)} onSaved={() => setProfileDismissed(false)} />
          </div>
        ) : null}

        <div data-chat-composer className="mx-auto w-full max-w-4xl shrink-0 p-1.5 pt-0">
          {renderComposer ? (
            renderComposer({
              busy,
              placeholder: activeChat ? scope.placeholder : scope.placeholder,
              onSubmitChat: (text) => send(text, []),
              onStopChat: () => abort.current?.abort(),
            })
          ) : (
            <>
              {composerTop}
              <Composer
                compact
                focused={false}
                harness={harness}
                model={model}
                modelSettings={state.modelSettings}
                runtimeMode={DEFAULT_RUNTIME_MODE}
                cwd="~"
                executionCwd="~"
                hideProjectPicker
                hideBranchPicker
                hideTopBar
                voiceHelpPageId={scope.chatWindow ? "chat" : "spaces"}
                placeholder={activeChat ? "Reply…" : scope.placeholder}
                inputAriaLabel={scope.placeholder.replace(/…$/, "")}
                allowedModelHarnesses={CHAT_HARNESSES}
                modelHarnessAvailable={harnessAvailable}
                busy={busy}
                allowBusySubmit={false}
                draftResetToken={draftResetToken}
                onDraftChange={onDraftChange}
                onStop={() => abort.current?.abort()}
                onFocus={() => undefined}
                onCwdChange={() => undefined}
                onModelChange={pickModel}
                onModelSettingsChange={(settings) => reportStorage(commit((s) => ({ ...s, modelSettings: settings })))}
                onRuntimeModeChange={() => undefined}
                onSubmit={(text, files) => send(text, files)}
                quoteRequest={quoteRequest}
                onQuoteRequestConsumed={(id) => setQuoteRequest((current) => acknowledgeQuoteRequest(current, id))}
                // Every chat's + adds files; the Chat window's also picks who to talk to.
                plusMenu={scope.chatWindow ? plusMenu : () => null}
                plusLabel={scope.chatWindow ? "Add files or choose who to talk to" : "Add files"}
                plusChip={scope.chatWindow ? plusChip : undefined}
              />
            </>
          )}
        </div>
      </section>

      {/* The browser pages, in the conversation's place while one is active; the panel hides
          itself otherwise and stays mounted, so its pages keep their state. */}
      {browserPage}

      {confirm ? (
        <ConfirmDialog
          {...confirm}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            confirm.run();
          }}
        />
      ) : null}
    </div>
  );
}
