// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { START_TABS, closeTab, openBeside, showInTabs, withNewTab, type ChatTab } from "../model/chatTabs";
import { ChatTabs } from "./ChatTabs";
import { ChatBrowserBar, ChatBrowserPage, ChatListHeaderActions, ChatTopBarActions, ChatTopBarSlot } from "./chatTopBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import {
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { preferredModelId } from "../../sessions/model/models";
import { DEFAULT_RUNTIME_MODE, type Attachment, type HarnessId } from "../../sessions/model/session";
import { Composer } from "../../sessions/ui/Composer";
import { ConfirmDialog, type PendingConfirm } from "../../team/ui/parts";
import { listMemoryChats, type MemoryChat } from "../model/chatMemory";
import { type ResearchProgress } from "../model/research";
import { ResearchChip, ResearchMenuItem } from "./ChatResearch";
import { WhiteboardChip, WhiteboardMenuItem } from "../../whiteboard/ui/WhiteboardModeSwitch";
import { PageShownContext } from "../../../app/shell/KeptOpen";
import { pageChat, setNewChatWhiteboardActive, setShownPageChat, useWhiteboardMode, whiteboardMode } from "../../whiteboard/model/whiteboardMode";
import { CHAT_WINDOW_SCOPE, type ChatScope } from "../model/chatScope";
import { moveGroupChatsToPersonal, renameGroupMemory, withGroupMemory } from "../model/chatGroups";
import { useGroupMemory } from "./useGroupMemory";
import { mergeChat, pushChatChange, pushChatDeleted, usePushChat, useReceiveChats } from "../model/chatStream";
import { useReplyOnBar } from "../../minibar/hooks/useChatReplies";
import {
  addWorkspace,
  CHAT_HARNESSES,
  CHAT_STORE_KEY,
  chatStore,
  isChatHarness,
  removeChat,
  removeWorkspace,
  renameWorkspace,
  startChat,
  updateChat,
  upsertChat,
  type ChatHarness,
  type ChatState,
} from "../model/chatStore";
import { ADD_TO_CHAT_EVENT, acknowledgeQuoteRequest, type AddToChatRequest, type QuoteRequest } from "../../sessions/model/quoteDraft";
import { WATCHMAN_SPATIAL_CHAT_PROMPT_EVENT } from "../../spatial/model/spatialHudCatalog";
import { ProxyChat } from "../../automations/ui/builtin/ConsoleChat";
import { TeamChat } from "./TeamChat";
import { LiveBroadcastIcon } from "../../live/ui/LiveBroadcastIcon";
import { umaLiveRoomId, umaLiveShareUrl } from "../../live/model/liveLinks";
import { checkLivePermissions } from "../../live/model/livePermissions";
import { isAddressedToUma, saveDecodedReportToWatchmanNotes } from "../../live/model/liveMeetingNotes";
import { recordUmaLiveVisualObservation, type DecodedMeetingReport } from "../../live/model/umaMeetingDecoder";
import {
  captureUmaLiveVisionFrames,
  getUmaLiveStageChatContext,
  getUmaMeetingPromptContext,
  getUmaMeetingVoiceMode,
  isUmaLiveActive,
  isUmaMeetingPublic,
  recordUmaMeetingUtterance,
  setUmaLiveActive,
  setUmaLiveStageBubble,
  stopUmaLiveVoice,
} from "../../live/model/umaLiveVoiceBridge";
import { chatSeesImages } from "../model/chatFiles";
import { LivePermissionsGate } from "../../live/ui/LivePermissionsGate";
import { WatchmanLiveStage } from "../../live/ui/WatchmanLiveStage";
import type { PermissionEntry } from "../../permissions/model/permissions";
import { speechLevel, subscribeSpeaking } from "../../voice/model/speech";
import { ProfileCard } from "../../profile/ui/ProfileForm";
import { profileCardShown } from "../model/profileCardShown";
import { useUserProfile } from "../../profile/ui/ProfilePage";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { tabTarget, targetTab, type ChatTarget } from "../model/chatTarget";
import { projectLabel } from "../../automations/ui/builtin/ProxyEditor";
import { type SidebarChat } from "./ChatSidebar";
import {
  ChatSidebarSlot,
  ChatTranscriptArea,
  withExtraSystemContext,
  type ChatPageProps,
} from "./chatPageSlots";
import { ChatWorkspaces } from "./ChatWorkspaces";
import { useListEdge } from "./useListEdge";
import { ChatTargetChip, ChatTargetMenu } from "./ChatTarget";
import { usePhoneSplit } from "../../../app/mobile/phoneSplit";
import {
  buildTranscriptBlocks,
  deleteChatFromMemory,
  openStoredOrMemoryChat,
  startChatTurn,
  type ChatStoreAccess,
} from "./chatPageSend";
import { useAssistantComposerControls, usePersonalAssistant } from "./AssistantModeBar";
import { AssistantOnboardingCard } from "./AssistantOnboardingCard";
import { AssistantFeedbackCard, shouldAutoShowFeedbackCheckIn } from "./AssistantFeedbackCard";
import { useAssistantActivityTimeline } from "./AssistantActivityCards";
import { ComputerUseConfirmBanner } from "./ComputerUseConfirmBanner";
import {
  createQueuedChatMessage,
  enqueueChatMessage,
  popNextQueuedMessage,
  queuedForChat,
  removeQueuedChatMessage,
  updateQueuedChatMessage,
  type QueuedChatMessage,
} from "../model/chatQueue";
import {
  consumePrewarmedKb,
  prewarmQueuedTurn,
  stripDnaCuriosityForComputerUse,
} from "../model/haruQueuePrewarm";
import { isComputerUseRequest } from "../model/incuClient";
import {
  WATCHMAN_CHAT_SWITCH_MODEL_EVENT,
  type WatchmanChatSwitchModelEventDetail,
} from "../../agent-app/model/watchmanOperatorBridge";
import { DocsBox } from "./DocsBox";
import { NewsBox } from "./NewsBox";
import { RadarChartBox } from "./RadarChartBox";
import { WeatherBox } from "./WeatherBox";
import {
  computeLearnedMorningTime,
  currentGreetingSlot,
  detectOutboundDraftCommand,
  saveAssistantSettings,
} from "../model/assistantModes";
import { fetchAiKbJoke, queryAiKb } from "../../dna/model/dnaEngine";
import { appLog } from "../../../shared/appLog";
import { initialChatChoice } from "../model/chatStore";
import {
  fetchDailyFeed,
  pushResearchChatSignals,
  triggerDailyBriefing,
} from "../model/inagentClient";
import { CHAT_VOICE_SCOPE } from "../../voice/model/voiceSurface";
import { seedUserVoiceContext } from "../../voice/model/haruVoiceFilter";
import { hasLastSpokenReply, isRepeatLastRequest, repeatLastReplyAloud } from "../../voice/model/readAloud";
import { chatDateKey, dailyChatTitle, ensureTodayAssistantChat, isDailyAssistantChat, localDateKey } from "../model/dailyRollover";

/*
 * Chat answers come from a model provider's CLI run one-shot and isolated —
 * Claude, Codex or Antigravity (`agy`), whichever the chat picked: no coding
 * session of its own, so nothing is captured anywhere but the chat memory.
 * The reply itself runs in `model/chatReply.ts`; this page keeps the chat.
 */

// Who the window talks to survives closing and reopening Chat within one run.
let rememberedTarget: ChatTarget = null;

function useBrowserScreenshotAttach(
  chatWindow: boolean,
  browserBar: React.ContextType<typeof ChatBrowserBar>,
  quoteId: React.RefObject<number>,
  setTargetState: (next: ChatTarget) => void,
  setQuoteRequest: (next: QuoteRequest) => void,
) {
  useEffect(() => {
    if (!chatWindow || !browserBar) return;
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
    const handleSpatialPrompt = (event: Event) => {
      const detail = (event as CustomEvent<{ prompt?: string }>).detail;
      const prompt = detail?.prompt?.trim();
      if (!prompt) return;
      rememberedTarget = null;
      setTargetState(null);
      quoteId.current += 1;
      setQuoteRequest({ id: quoteId.current, text: prompt, mode: "plain" });
    };
    window.addEventListener(WATCHMAN_SPATIAL_CHAT_PROMPT_EVENT, handleSpatialPrompt);
    return () => {
      window.removeEventListener(ADD_TO_CHAT_EVENT, attachScreenshot);
      window.removeEventListener(WATCHMAN_SPATIAL_CHAT_PROMPT_EVENT, handleSpatialPrompt);
    };
  }, [browserBar, chatWindow, quoteId, setTargetState, setQuoteRequest]);
}

function useChatMemoryList(scope: ChatScope) {
  const [memoryChats, setMemoryChats] = useState<MemoryChat[]>([]);
  const saveKey = scope.save ? ("space" in scope.save ? `space:${scope.save.space}` : "user-chat") : "";
  useEffect(() => {
    if (!scope.save) {
      setMemoryChats([]);
      return;
    }
    listMemoryChats(scope.idPrefix, scope.save).then(setMemoryChats, () => setMemoryChats([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `saveKey` stands for `scope.save`
  }, [scope.idPrefix, saveKey]);
  return [memoryChats, setMemoryChats] as const;
}

function useChatWhiteboardSync(activeChatId: string | null) {
  const whiteboardKey = activeChatId ? pageChat(activeChatId) : null;
  const storedWhiteboard = useWhiteboardMode(whiteboardKey);
  const [newChatWhiteboard, setNewChatWhiteboard] = useState(false);
  const whiteboardOn = whiteboardKey ? storedWhiteboard : newChatWhiteboard;
  const setWhiteboard = (on: boolean) => (whiteboardKey ? whiteboardMode.set(whiteboardKey, on) : setNewChatWhiteboard(on));
  const pageShown = useContext(PageShownContext);
  useEffect(() => {
    setShownPageChat(pageShown ? whiteboardKey : null);
    setNewChatWhiteboardActive(pageShown && !whiteboardKey && newChatWhiteboard);
    return () => {
      setShownPageChat(null);
      setNewChatWhiteboardActive(false);
    };
  }, [pageShown, whiteboardKey, newChatWhiteboard]);
  return { whiteboardOn, setWhiteboard, newChatWhiteboard, setNewChatWhiteboard };
}

function computeSidebarChats(state: ChatState, homeWorkspaceId: string | undefined, memoryChats: MemoryChat[]): SidebarChat[] {
  const local = state.chats.filter((c) => c.workspaceId === state.activeWorkspaceId);
  const known = new Set(state.chats.map((c) => c.id));
  const fromMemory =
    state.activeWorkspaceId === homeWorkspaceId
      ? memoryChats
          .filter((c) => !known.has(c.id))
          .map((c) => ({ id: c.id, title: c.title || "Earlier chat", updatedAt: c.updatedAt, inMemoryOnly: true }))
      : [];
  return [...local.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt })), ...fromMemory];
}

function useChatStoreAccess(storeKey: string, scopeErrorKey: string) {
  const store = chatStore(storeKey);
  const state = useSyncExternalStore(store.subscribe, store.load, store.load);
  const errorKey = (thing: string) => `${scopeErrorKey}:${thing}`;
  const commit = (change: (current: ChatState) => ChatState): string | null => store.save(change(store.load()));
  const reportStorage = (failure: string | null) => {
    if (failure) {
      reportError(errorKey("local-copy"), "Couldn't keep a local copy of the chat", {
        say: "This chat is still saved in memory. It is just not stored on this computer.",
        details: failure,
      });
    } else {
      clearError(errorKey("local-copy"));
    }
  };
  const access: ChatStoreAccess = { load: store.load, save: store.save, commit, reportStorage, errorKey };
  return { store, state, access };
}

function useChatTabsAndTargets(
  chatWindow: boolean,
  activeChatId: string | null,
  busy: boolean,
  setActiveChatId: (id: string | null) => void,
  openChat: (id: string) => Promise<void>,
) {
  const [tabs, setTabs] = useState<ChatTab[]>(() =>
    chatWindow && rememberedTarget ? [...START_TABS, targetTab(rememberedTarget)] : [...START_TABS],
  );
  const shownBefore = useRef<ChatTab>(null);
  useEffect(() => {
    const previous = shownBefore.current;
    setTabs((current) => showInTabs(current, previous, activeChatId));
    shownBefore.current = activeChatId;
  }, [activeChatId]);

  const [target, setTargetState] = useState<ChatTarget>(rememberedTarget);
  const showTarget = (next: ChatTarget) => {
    rememberedTarget = next;
    setTargetState(next);
  };
  const talking = chatWindow ? target : null;
  const shownTab: ChatTab = talking ? targetTab(talking) : activeChatId;
  const setTarget = (next: ChatTarget) => {
    if (next) setTabs((current) => openBeside(current, shownTab, targetTab(next)));
    showTarget(next);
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

  return { tabs, setTabs, target, setTargetState, showTarget, talking, shownTab, setTarget, showTab, closeChatTab, newChatTab };
}

function useChatBridgeAndTopBar(params: {
  bridgeRef: ChatPageProps["bridgeRef"];
  activeChatId: string | null;
  onActiveChatChange?: (id: string | null) => void;
  scopeIdPrefix: string;
  access: ChatStoreAccess;
  pageRef: React.RefObject<HTMLDivElement | null>;
  split: ReturnType<typeof usePhoneSplit>;
  showTab: (tab: ChatTab) => void;
  newChatTab: () => void;
  setActiveChatId: (id: string | null) => void;
  setProfileDismissed: (dismissed: boolean) => void;
  setDraftResetToken: React.Dispatch<React.SetStateAction<number>>;
  addToChat: (text: string, mode?: "quote" | "plain") => void;
}) {
  const {
    bridgeRef,
    activeChatId,
    onActiveChatChange,
    scopeIdPrefix,
    access,
    pageRef,
    split,
    showTab,
    newChatTab,
    setActiveChatId,
    setProfileDismissed,
    setDraftResetToken,
    addToChat,
  } = params;
  useEffect(() => {
    onActiveChatChange?.(activeChatId);
  }, [activeChatId, onActiveChatChange]);

  const searchChats = () => {
    split.showList();
    requestAnimationFrame(() =>
      pageRef.current?.querySelector<HTMLInputElement>('input[aria-label="Search chats"]')?.focus(),
    );
  };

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
        const current = access.load();
        if (activeChatId && current.chats.some((c) => c.id === activeChatId)) return activeChatId;
        const [next, created] = startChat(current, seedTitle || "New design", Date.now(), scopeIdPrefix);
        access.reportStorage(access.save(next));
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
}

function useChatCrudActions(params: {
  state: ChatState;
  sidebarChats: SidebarChat[];
  scope: ChatScope;
  access: ChatStoreAccess;
  shownTab: ChatTab;
  activeChatId: string | null;
  setActiveChatId: (id: string | null) => void;
  setMemoryChats: React.Dispatch<React.SetStateAction<MemoryChat[]>>;
  setTabs: React.Dispatch<React.SetStateAction<ChatTab[]>>;
  setConfirm: (next: PendingConfirm | null) => void;
}) {
  const { state, sidebarChats, scope, access, shownTab, activeChatId, setActiveChatId, setMemoryChats, setTabs, setConfirm } =
    params;
  const tellOtherDevices = (sent: Promise<void>) =>
    sent.then(
      () => clearError(access.errorKey("sync")),
      (reason: unknown) =>
        reportError(access.errorKey("sync"), "Your other devices didn't get this change", {
          say: "This change is saved here. Your other devices have not received it yet, because syncing between devices is not instant, so they may show the old version until they catch up.",
          details: reasonText(reason),
        }),
    );

  const forgetHere = (id: string) => {
    access.reportStorage(access.commit((s) => removeChat(s, id)));
    setMemoryChats((list) => list.filter((c) => c.id !== id));
    setTabs((current) => closeTab(current, id, shownTab).tabs);
    if (activeChatId === id) setActiveChatId(null);
  };

  const renameChat = (id: string, title: string) => {
    access.reportStorage(access.commit((s) => updateChat(s, id, (c) => ({ ...c, title }))));
    const renamed = access.load().chats.find((c) => c.id === id);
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
        deleteChatFromMemory(id, scope, access.errorKey);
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
        const before = access.load();
        access.reportStorage(access.commit((s) => removeWorkspace(s, id)));
        void moveGroupChatsToPersonal(before, id).then((failed) => {
          if (!failed.length) return;
          reportError(access.errorKey("group-memory"), `Some chats' memory stayed with "${name}"`, {
            say: `Those chats moved to Personal, but their memory is still kept with "${name}". Nothing is lost.`,
            details: failed.join(", "),
          });
        });
      },
    });
  };

  return { forgetHere, renameChat, deleteChat, removeWorkspaceConfirmed };
}

/**
 * Topic: standalone Chat controller
 * Owns ChatPage's local model/harness state, CRUD actions, and message turns without mutating session `activeCli`.
 */
function useChatPageController(params: {
  pageScope: ChatScope;
  personalAssistantEnabled: boolean;
  extraSystemContext?: ChatPageProps["extraSystemContext"];
  transformPrompt?: ChatPageProps["transformPrompt"];
  onActiveChatChange?: ChatPageProps["onActiveChatChange"];
  onTurnSettled?: ChatPageProps["onTurnSettled"];
  bridgeRef?: ChatPageProps["bridgeRef"];
  pageRef: React.RefObject<HTMLDivElement | null>;
  split: ReturnType<typeof usePhoneSplit>;
}) {
  const {
    pageScope,
    personalAssistantEnabled,
    extraSystemContext,
    transformPrompt,
    onActiveChatChange,
    onTurnSettled,
    bridgeRef,
    pageRef,
    split,
  } = params;
  const { store, state, access } = useChatStoreAccess(pageScope.storeKey, pageScope.errorKey);
  const assistant = usePersonalAssistant(personalAssistantEnabled);
  const combinedExtraSystemContext = useMemo(
    () => [extraSystemContext?.trim(), assistant.systemContext].filter(Boolean).join("\n\n") || undefined,
    [extraSystemContext, assistant.systemContext],
  );
  const scope = useMemo(
    () => withExtraSystemContext(withGroupMemory(pageScope, state), combinedExtraSystemContext),
    [pageScope, state, combinedExtraSystemContext],
  );
  access.errorKey = (thing: string) => `${scope.errorKey}:${thing}`;

  const [activeChatId, setActiveChatId] = useState<string | null>(() => {
    const saved = store.load();
    const workspaceChats = saved.chats.filter((c) => c.workspaceId === saved.activeWorkspaceId);
    if (personalAssistantEnabled && saved.activeWorkspaceId === saved.workspaces[0]?.id) {
      const todayKey = localDateKey();
      const todayTitle = dailyChatTitle(todayKey);
      const todayChat = workspaceChats.find((c) => c.dailyDate === todayKey || c.title === todayTitle);
      return todayChat?.id ?? null;
    }
    return workspaceChats.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null;
  });
  const [feedRefreshToken, setFeedRefreshToken] = useState(0);
  const bumpFeedRefresh = useCallback(() => setFeedRefreshToken((n) => n + 1), []);
  const lastRolloverDate = useRef<string | null>(null);
  const [carryOverDate, setCarryOverDate] = useState<string | null>(null);
  const browserBar = useContext(ChatBrowserBar);
  const [memoryChats, setMemoryChats] = useChatMemoryList(scope);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [live, setLive] = useState<{ id: string; text: string } | null>(null);
  const [quoteRequest, setQuoteRequest] = useState<QuoteRequest>();
  const [draftResetToken, setDraftResetToken] = useState(0);
  const quoteId = useRef(0);
  const addToChat = (text: string, mode?: "quote" | "plain") => {
    quoteId.current += 1;
    setQuoteRequest({ id: quoteId.current, text, mode });
  };
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const homeWorkspaceId = state.workspaces[0]?.id;

  // Daily auto-rollover for standalone Personal Chat: ensures today's fresh dated chat
  // exists on open and rolls over automatically across midnight (60s check interval).
  const runDailyRollover = useCallback(() => {
    if (!personalAssistantEnabled) return;
    const current = store.load();
    const personalWsId = current.workspaces[0]?.id;
    if (!personalWsId || current.activeWorkspaceId !== personalWsId) return;

    const now = new Date();
    const todayKey = localDateKey(now);
    const personalChats = current.chats.filter((c) => c.workspaceId === personalWsId);
    const result = ensureTodayAssistantChat(
      personalChats,
      (dateKey, title, createdAtDate) => {
        const [next, created] = startChat(
          current,
          title,
          createdAtDate.getTime(),
          pageScope.idPrefix,
          dateKey,
        );
        access.reportStorage(access.save(next));
        return created;
      },
      now,
    );

    const dayChanged = lastRolloverDate.current !== todayKey;
    lastRolloverDate.current = todayKey;
    setCarryOverDate(result.carryOverDate);
    if (result.created || dayChanged) {
      // Only open today's chat on initial load when no chat is selected yet — never yank a user out of New Chat.
      setActiveChatId((prev) => prev ?? result.chat.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `store` and `pageScope.idPrefix` are stable for a scope
  }, [personalAssistantEnabled, store, pageScope.idPrefix]);

  useEffect(() => {
    if (!personalAssistantEnabled) return;
    if (state.activeWorkspaceId === homeWorkspaceId && lastRolloverDate.current !== localDateKey()) {
      runDailyRollover();
    }
    const timer = window.setInterval(() => {
      if (localDateKey() !== lastRolloverDate.current) {
        runDailyRollover();
        bumpFeedRefresh();
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [personalAssistantEnabled, state.activeWorkspaceId, homeWorkspaceId, runDailyRollover, bumpFeedRefresh]);

  // Keep today's Daily Assistant History chat updated with the exact recorded date & time
  // whenever notifications arrive, and open it if no chat is currently open in Personal.
  const recordNotificationInHistory = useCallback(
    (latestMs: number, autoOpenIfEmpty: boolean) => {
      if (!personalAssistantEnabled) return;
      const current = store.load();
      const personalWsId = current.workspaces[0]?.id;
      if (!personalWsId) return;
      const now = new Date(latestMs > 0 ? latestMs : Date.now());
      const todayKey = localDateKey(now);
      const todayTitle = dailyChatTitle(todayKey);
      const personalChats = current.chats.filter((c) => c.workspaceId === personalWsId);
      const existing = personalChats.find((c) => c.dailyDate === todayKey || c.title === todayTitle);
      let targetChatId: string;
      if (existing) {
        targetChatId = existing.id;
        if (latestMs > existing.updatedAt || !existing.dailyDate) {
          access.reportStorage(
            access.commit((s) =>
              updateChat(s, existing.id, (c) => ({
                ...c,
                dailyDate: c.dailyDate ?? todayKey,
                updatedAt: Math.max(c.updatedAt, latestMs > 0 ? latestMs : Date.now()),
              })),
            ),
          );
        }
      } else {
        const ts = latestMs > 0 ? latestMs : Date.now();
        const [next, created] = startChat(
          { ...current, activeWorkspaceId: personalWsId },
          todayTitle,
          ts,
          pageScope.idPrefix,
          todayKey,
        );
        const restored = { ...next, activeWorkspaceId: current.activeWorkspaceId };
        access.reportStorage(access.save(restored));
        targetChatId = created.id;
      }
      if (autoOpenIfEmpty && current.activeWorkspaceId === personalWsId) {
        setActiveChatId((prev) => prev ?? targetChatId);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `store` and `pageScope.idPrefix` are stable
    [personalAssistantEnabled, store, pageScope.idPrefix],
  );

  const lastSeenNotificationMsRef = useRef<number>(0);

  // Live background poll so newly arriving assistant notifications immediately record date & time
  // in the History tab and open the Daily Assistant History chat instead of an empty window.
  useEffect(() => {
    if (!personalAssistantEnabled) return;
    let cancelled = false;
    const pollTodayNotifications = async () => {
      const todayKey = localDateKey();
      const res = await fetchDailyFeed(todayKey);
      if (cancelled || !res.ok) return;
      const count = res.data.cards.length + res.data.earned_autonomy.length;
      if (count === 0) return;
      let latestMs = 0;
      for (const c of res.data.cards) {
        if (c.timestamp) {
          const parsed = Date.parse(c.timestamp);
          if (!Number.isNaN(parsed) && parsed > latestMs) latestMs = parsed;
        }
        if (c.created_at_unix && c.created_at_unix > 0) {
          const ms = c.created_at_unix * 1000;
          if (ms > latestMs) latestMs = ms;
        }
      }
      const effectiveMs = latestMs > 0 ? latestMs : Date.now();
      const isNewArrival = effectiveMs > lastSeenNotificationMsRef.current;
      if (isNewArrival) {
        lastSeenNotificationMsRef.current = effectiveMs;
      }
      // Record the notification timestamp in History without forcibly hijacking an open New Chat window.
      recordNotificationInHistory(effectiveMs, false);
    };
    void pollTodayNotifications();
    const timer = window.setInterval(() => {
      void pollTodayNotifications();
    }, 30_000);
    window.addEventListener("focus", pollTodayNotifications);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", pollTodayNotifications);
    };
  }, [personalAssistantEnabled, feedRefreshToken, recordNotificationInHistory]);

  // Learn the owner's real morning app-open time (05:00-11:30) and trigger the
  // 4 fixed daily greeting slots (Morning, Afternoon, Evening, Night) once per day per slot.
  // Only mark a slot completed AFTER Inagent confirms success so boot/timeout hiccups retry cleanly.
  const dailyBriefingCheckedRef = useRef<string>("");
  const dailyBriefingInFlightRef = useRef<string>("");
  useEffect(() => {
    if (!personalAssistantEnabled || !assistant.settingsLoaded) return;
    const checkSlot = () => {
      const now = new Date();
      const todayKey = localDateKey(now);
      const slot = currentGreetingSlot(now);
      const slotKey = `${todayKey}:${slot}`;
      if (dailyBriefingCheckedRef.current === slotKey || dailyBriefingInFlightRef.current === slotKey) return;
      dailyBriefingInFlightRef.current = slotKey;

      if (slot === "morning") {
        const learned = computeLearnedMorningTime(assistant.settings.morning_briefing_time, now);
        if (learned) {
          void saveAssistantSettings({
            ...assistant.settings,
            morning_briefing_time: learned,
          }).then((res) => {
            if (res.ok) assistant.setSettings(res.data);
          });
        }
      }
      void triggerDailyBriefing(slot, todayKey)
        .then((res) => {
          if (res.ok) {
            dailyBriefingCheckedRef.current = slotKey;
            if (res.data.created) bumpFeedRefresh();
          }
        })
        .finally(() => {
          if (dailyBriefingInFlightRef.current === slotKey) {
            dailyBriefingInFlightRef.current = "";
          }
        });
    };
    checkSlot();
    const timer = window.setInterval(checkSlot, 60_000);
    return () => window.clearInterval(timer);
  }, [personalAssistantEnabled, assistant.settingsLoaded, assistant.settings, assistant.setSettings, bumpFeedRefresh]);

  const openChat = async (id: string) => {
    if (!busy) await openStoredOrMemoryChat({ id, state, homeWorkspaceId, memoryChats, scope, access, setActiveChatId });
  };
  const tabCtl = useChatTabsAndTargets(scope.chatWindow, activeChatId, busy, setActiveChatId, openChat);
  useBrowserScreenshotAttach(scope.chatWindow, browserBar, quoteId, tabCtl.setTargetState, setQuoteRequest);

  const [researchOn, setResearchOn] = useState(false);
  const [researchProgress, setResearchProgress] = useState<ResearchProgress | null>(null);
  const [showAiView, setShowAiView] = useState(false);
  const profile = useUserProfile();
  const [profileDismissed, setProfileDismissed] = useState(false);
  const wb = useChatWhiteboardSync(activeChatId);

  const harness = state.harness;
  const model = state.model || preferredModelId(harness);
  const pickModel = (next: HarnessId, nextModel: string) => {
    if (!isChatHarness(next)) return;
    access.reportStorage(access.commit((s) => ({ ...s, harness: next, model: nextModel })));
  };

  // Listen to Watchman Operator / Voice model switch events ("change to codex model" -> account -> live switch!)
  useEffect(() => {
    const onOperatorSwitch = (event: Event) => {
      const detail = (event as CustomEvent<WatchmanChatSwitchModelEventDetail>).detail;
      if (!detail?.harness || !isChatHarness(detail.harness)) return;
      access.reportStorage(
        access.commit((s) => ({
          ...s,
          harness: detail.harness as ChatHarness,
          model: detail.model || preferredModelId(detail.harness),
        })),
      );
    };
    window.addEventListener(WATCHMAN_CHAT_SWITCH_MODEL_EVENT, onOperatorSwitch);
    return () => window.removeEventListener(WATCHMAN_CHAT_SWITCH_MODEL_EVENT, onOperatorSwitch);
  }, [access]);

  // Never stay stuck on `local` (Incord Mini) when the engine reports it unavailable
  // (e.g. systems with <10 GB RAM where Incord Mini is never downloaded or offered).
  useEffect(() => {
    if (harness !== "local") return;
    const maybeFallback = () => {
      if (!hasProbedHarnessAvailability() || isHarnessAvailable("local")) return;
      const preferred = initialChatChoice();
      const fallbacks: ChatHarness[] = [
        ...(preferred.harness !== "local" ? [preferred.harness] : []),
        "antigravity",
        "claude",
        "codex",
        "api",
        "copilot",
      ];
      const nextHarness = fallbacks.find((h) => isHarnessAvailable(h)) ?? (preferred.harness !== "local" ? preferred.harness : "claude");
      const nextModel = nextHarness === preferred.harness ? preferred.model : "";
      access.reportStorage(access.commit((s) => (s.harness === "local" ? { ...s, harness: nextHarness, model: nextModel } : s)));
    };
    maybeFallback();
    return subscribeHarnessAvailability(maybeFallback);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-check when harness becomes local
  }, [harness]);

  const activeChat = state.chats.find((c) => c.id === activeChatId) ?? null;
  const selectedChatDate = useMemo(() => chatDateKey(activeChat), [activeChat]);
  useEffect(() => {
    if (!activeChat) return;
    const recentUserTurns = activeChat.messages
      .filter((m) => m.role === "user" && m.text.trim().length > 0)
      .slice(-4)
      .map((m) => m.text);
    if (recentUserTurns.length > 0) {
      seedUserVoiceContext(recentUserTurns, CHAT_VOICE_SCOPE);
    }
  }, [activeChat?.id, activeChat?.messages.length]);
  const [runningChatId, setRunningChatId] = useState<string | null>(null);
  const dispatchingRef = useRef(false);
  const [queuedMessages, setQueuedMessages] = useState<QueuedChatMessage[]>([]);
  const queuedMessagesRef = useRef<QueuedChatMessage[]>([]);
  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(null);
  const editingQueuedIdRef = useRef<string | null>(null);
  editingQueuedIdRef.current = editingQueuedId;
  const setQueue = useCallback((updater: (prev: QueuedChatMessage[]) => QueuedChatMessage[]) => {
    const next = updater(queuedMessagesRef.current);
    queuedMessagesRef.current = next;
    setQueuedMessages(next);
  }, []);
  const runningChat = state.chats.find((c) => c.id === runningChatId) ?? null;
  usePushChat(scope.storeKey, runningChat, live, busy);
  useReplyOnBar(runningChatId, runningChat?.title ?? "", busy, Boolean(live?.text));

  const sidebarChats = useMemo(() => computeSidebarChats(state, homeWorkspaceId, memoryChats), [state, homeWorkspaceId, memoryChats]);
  const crud = useChatCrudActions({
    state, sidebarChats, scope, access, shownTab: tabCtl.shownTab, activeChatId,
    setActiveChatId, setMemoryChats, setTabs: tabCtl.setTabs, setConfirm,
  });
  useChatSyncEffects({ pageScope, scope, state, store, access, busy, runningChatId, forgetHere: crud.forgetHere });
  const blocks = useMemo(() => buildTranscriptBlocks(activeChat, live, showAiView), [activeChat, live, showAiView]);

  const sendRef = useRef<(raw: string, attached?: readonly Attachment[], opts?: { bypassBusy?: boolean; targetChatId?: string }) => boolean>(() => false);

  const drainNextQueued = useCallback((settledChatId: string) => {
    if (abort.current !== null || dispatchingRef.current) return;
    const { head, rest } = popNextQueuedMessage(
      queuedMessagesRef.current,
      settledChatId,
      editingQueuedIdRef.current,
    );
    if (!head) return;
    queuedMessagesRef.current = rest;
    setQueuedMessages(rest);
    sendRef.current(head.text, head.attached, { bypassBusy: true, targetChatId: settledChatId });
  }, []);

  const removeQueued = useCallback((id: string) => {
    setQueue((prev) => removeQueuedChatMessage(prev, id));
    setEditingQueuedId((cur) => (cur === id ? null : cur));
  }, [setQueue]);

  const saveQueuedEdit = useCallback((id: string, nextText: string) => {
    setQueue((prev) => updateQueuedChatMessage(prev, id, nextText));
    setEditingQueuedId(null);
  }, [setQueue]);

  const send = (
    raw: string,
    attached: readonly Attachment[] = [],
    opts?: { bypassBusy?: boolean; targetChatId?: string },
  ): boolean => {
    if (!raw.trim() && attached.length === 0) return false;
    if (!opts?.bypassBusy && (busy || abort.current !== null || dispatchingRef.current)) {
      const targetKey = opts?.targetChatId ?? activeChatId ?? runningChatId;
      const item = createQueuedChatMessage(targetKey, raw.trim(), attached);
      setQueue((prev) => enqueueChatMessage(prev, item));
      // Immediately pre-warm Haru hybrid RAG + topic-indexed Uma memory in the background
      // while the current turn finishes so queued messages execute with 0ms context lag.
      prewarmQueuedTurn(raw.trim());
      return true;
    }
    const targetChat = opts?.targetChatId
      ? (access.load().chats.find((c) => c.id === opts.targetChatId) ?? activeChat)
      : activeChat;
    let liveTurnHasCam = false;
    let liveTurnActiveWindow: string | undefined;
    const handleSettled = (info?: { chatId: string; aborted: boolean; replyText?: string }) => {
      dispatchingRef.current = false;
      if (personalAssistantEnabled) bumpFeedRefresh();
      if (pageScope.chatWindow && isUmaLiveActive() && info && !info.aborted && info.replyText?.trim()) {
        setUmaLiveStageBubble(info.replyText);
        if (getUmaMeetingVoiceMode() === "on_demand" || isUmaMeetingPublic()) {
          recordUmaMeetingUtterance(assistant.settings.assistant_name || "Uma", info.replyText);
        }
        // Persist Uma's Live visual observations (appearance, outfit, what user showed/was doing)
        // into Agent DNA & Inmem AI KB so normal chat remembers and can naturally ask about it!
        void recordUmaLiveVisualObservation({
          userText: raw,
          umaReply: info.replyText,
          hasCamera: liveTurnHasCam,
          activeWindowLabel: liveTurnActiveWindow,
        });
      }
      onTurnSettled?.();
      if (info && !info.aborted) {
        window.setTimeout(() => drainNextQueued(info.chatId), 0);
      }
    };
    // Zero-token local replay: if the user says "come again" / "can you repeat
    // that" / "say that again", re-read the previous assistant reply directly
    // instead of spending LLM tokens on a brand-new chat turn.
    if (attached.length === 0 && isRepeatLastRequest(raw)) {
      const msgs = activeChat?.messages ?? [];
      let lastAssistant = "";
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        if (msgs[i]?.role === "assistant" && msgs[i]?.text.trim()) {
          lastAssistant = msgs[i]!.text;
          break;
        }
      }
      if (lastAssistant || hasLastSpokenReply(CHAT_VOICE_SCOPE)) {
        appLog("chat.repeat", `zero_tokens=true chars=${lastAssistant.length}`);
        void repeatLastReplyAloud(lastAssistant, CHAT_VOICE_SCOPE);
        return true;
      }
    }
    // Public Meeting & Silent / Talk-on-Demand routing when Uma Live is open:
    // - "silent": STT-only scribe — record every spoken line into Watchman Notes, never speak or call LLM.
    // - "on_demand": record every spoken line into Watchman Notes, and only invoke Uma when someone
    //   addresses Uma by name or asks for Uma's opinion/question.
    const liveMeetingActive = pageScope.chatWindow && isUmaLiveActive();
    const liveMeetingMode = liveMeetingActive ? getUmaMeetingVoiceMode() : "talk";
    const liveMeetingPublic = liveMeetingActive && isUmaMeetingPublic();
    if (liveMeetingActive && raw.trim()) {
      const speakerName = assistant.ownerName?.trim() || "You";
      if (liveMeetingMode === "silent" && attached.length === 0) {
        recordUmaMeetingUtterance(speakerName, raw);
        appLog("live.meeting", `mode=silent captured_chars=${raw.trim().length}`);
        return true;
      }
      if (liveMeetingMode === "on_demand") {
        recordUmaMeetingUtterance(speakerName, raw);
        const addressed = isAddressedToUma(raw, assistant.settings.assistant_name || "Uma");
        if (!addressed && attached.length === 0) {
          appLog("live.meeting", `mode=on_demand silent_logged_chars=${raw.trim().length}`);
          return true;
        }
        appLog("live.meeting", `mode=on_demand addressed_uma=true chars=${raw.trim().length}`);
      } else if (liveMeetingPublic) {
        recordUmaMeetingUtterance(speakerName, raw);
      }
    }
    dispatchingRef.current = true;
    const dispatch = async () => {
      // Fast local Hybrid RAG lookup (Haru + Tantivy BM25 + Embedder, bounded fail-soft).
      // Skip life-coaching/KB lookup on Computer-Use commands so desktop tasks stay instant
      // and quiet with zero unsolicited suggestions, and reuse any Haru background pre-warm!
      let kbRagBlock = "";
      let soulOverride = "";
      const isComputerTask = isComputerUseRequest(raw);
      const umaLiveNow = pageScope.chatWindow && isUmaLiveActive();
      // Real-time Uma Live Vision: whenever Uma Live is open, send the live Camera ("me", #1 priority)
      // + Shared Screen / Open Window frame(s) SILENTLY in the background (never shown as message attachments,
      // and temporary frame files are deleted automatically as soon as the turn finishes!).
      let liveBackgroundImages: Attachment[] | undefined;
      let liveVisionDirective = "";
      if (umaLiveNow) {
        const seesImages = chatSeesImages(harness);
        const snap = await captureUmaLiveVisionFrames({
          includeWindowText: !seesImages,
          timeoutMs: 2500,
        }).catch(() => null);
        if (snap) {
          if (seesImages && snap.frames.length > 0) {
            liveBackgroundImages = snap.frames.map((frame, idx) => ({
              id: `uma-live-frame-${Date.now()}-${idx}`,
              name: frame.name,
              mimeType: frame.mimeType,
              kind: "image",
              size: Math.round((frame.data.length * 3) / 4),
              data: frame.data,
            }));
          }
          const hasCam = snap.frames.some((f) => f.name.includes("camera"));
          liveTurnHasCam = hasCam;
          liveTurnActiveWindow = snap.activeWindowLabel;
          appLog(
            "live.vision",
            `harness=${harness} seesImages=${seesImages} frames=${snap.frames.length} cam=${hasCam} names=${snap.frames.map((f) => f.name).join(",") || "none"}`,
          );
          const lines: string[] = [
            "UMA LIVE CAMERA & SCREEN VISION IS ACTIVE RIGHT NOW (zero recording needed — you can see live):",
            hasCam
              ? "- PRIMARY FOCUS IS THE LIVE CAMERA OF THE USER (live-camera-me.jpg): give your full attention to real visual details of the user live right now — confirm you can see them, notice what they look like, what they are wearing, their expression/posture, what they are doing, what they are holding or showing to the camera, and their surroundings."
              : "- Live screen/window view is active right now.",
            "- If BOTH the user's live camera AND a shared screen/open window are attached, inspect BOTH and respond accurately to whichever the user is talking about or showing.",
            "- STAY 100% FOCUSED ON THIS LIVE MOMENT: do NOT drift into unrelated topics, old chat topics, daily briefs, or DNA questions. Never say you cannot see the camera or ask the user to record a video first.",
          ];
          if (snap.activeWindowLabel) lines.push(`- Live screen/window view: ${snap.activeWindowLabel}`);
          if (snap.openWindowsSummary) lines.push(`- All open desktop windows: ${snap.openWindowsSummary}`);
          if (seesImages && snap.frames.length > 0) {
            lines.push(
              `- Attached live frame(s) in order: ${snap.frames.map((f) => `${f.name} (${f.label})`).join(" | ")}.`,
            );
          } else if (snap.windowTextContext) {
            lines.push(`- Live visible window UI/text snapshot:\n${snap.windowTextContext}`);
          }
          liveVisionDirective = lines.join("\n");
        }
      }
      if (raw.trim().length >= 2 && !isComputerTask && !umaLiveNow) {
        try {
          const ragController = new AbortController();
          const ragTimer = window.setTimeout(() => ragController.abort(), 3000);
          const wantsJoke = /\b(joke|jokes|funny|make me laugh|cheer me up|humor|pun|roast me|crack me up)\b/i.test(raw);
          const prewarmedKb = consumePrewarmedKb(raw);
          const [ragRes, directJokeRes] = await Promise.all([
            prewarmedKb ??
              queryAiKb(raw, {
                top_k: 5,
                use_haru: true,
                live_chat: true,
                signal: ragController.signal,
              }),
            wantsJoke
              ? fetchAiKbJoke(String(Date.now()), ragController.signal).catch(() => null)
              : Promise.resolve(null),
          ]);
          window.clearTimeout(ragTimer);
          if (ragRes?.ok) {
            kbRagBlock = ragRes.data.prompt_block;
            soulOverride = ragRes.data.soul_anchor_block;
            const cls = ragRes.data.classification;
            const sources = [...new Set(ragRes.data.matches.map((m) => m.card.source))].join(",") || "none";
            appLog(
              "chat.ai_kb",
              `topic=${cls.topic} emotion=${cls.emotion} strategy=${cls.strategy} matches=${ragRes.data.matches.length} sources=${sources} block_chars=${kbRagBlock.length}`,
            );
          }
          if (wantsJoke && directJokeRes?.ok && directJokeRes.data?.example_reply?.trim()) {
            const directJoke = directJokeRes.data.example_reply.trim();
            if (!kbRagBlock.includes(directJoke.slice(0, 32))) {
              const jokeLine = `JokeGPT Local Knowledge Base — the user asked for a joke; deliver this clean joke naturally:\n- "${directJoke}"`;
              kbRagBlock = kbRagBlock.trim() ? `${jokeLine}\n\n${kbRagBlock.trim()}` : jokeLine;
            }
          }
        } catch {
          // Fail-soft when offline or timed out
        }
      }
      if (!personalAssistantEnabled) {
        const kbWithHeader = kbRagBlock.trim()
          ? `Local Incord AI Knowledge Base (Inmem · 11,785+ hybrid-RAG cards across Business, Marketing, Finance, Organizational Behavior, Goal Planning, Social Reasoning, Daily Psychology, Life Coach, Medical Psychology, JokeGPT, ESConv, and VentSet — queried locally per turn with zero MCP):\n${kbRagBlock.trim()}`
          : "";
        const kbExtra = [liveVisionDirective, soulOverride.trim(), kbWithHeader].filter(Boolean).join("\n\n") || undefined;
        const plainScope = kbExtra ? withExtraSystemContext(scope, kbExtra) : scope;
        const started = startChatTurn({
          raw, attached, backgroundImages: liveBackgroundImages, busy: opts?.bypassBusy ? false : busy, harness, model, modelSettings: state.modelSettings, activeChat: targetChat, scope: plainScope,
          researchOn, whiteboardOn: wb.whiteboardOn, newChatWhiteboard: wb.newChatWhiteboard, transformPrompt,
          access, abortRef: abort, setActiveChatId, setNewChatWhiteboard: wb.setNewChatWhiteboard,
          setRunningChatId, setBusy, setLive, setResearchProgress,
          onTurnSettled: handleSettled,
        });
        if (!started) dispatchingRef.current = false;
        return;
      }
      const rawRoutedContext = assistant.classifyMessage(raw, undefined, kbRagBlock, soulOverride);
      const routedSystemContext = umaLiveNow
        ? stripDnaCuriosityForComputerUse(rawRoutedContext)
        : rawRoutedContext;
      const draftCmd = detectOutboundDraftCommand(raw);
      // Zero-extra-token drafting: instead of firing a second separate LLM call to Inagent,
      // have the Chat AI already answering this turn write the finished ready-to-send message
      // directly into `draft_text` of a ```watchman draft_reply``` block. Inagent queues a Draft
      // card in draft-only mode OR dispatches immediately when auto-reply is enabled.
      const draftDirective = draftCmd
        ? [
            `OUTBOUND MESSAGE / DRAFT REQUEST (platform: ${draftCmd.platform}):`,
            "Write the finished, ready-to-send message yourself in THIS reply — do NOT trigger a separate drafting model and NEVER put instructions like 'Draft a reply...' inside `draft_text`.",
            "Include ONE fenced ```watchman``` JSON line with the exact ready message in `draft_text` (and `contact_name` / `target` when known):",
            "```watchman",
            `{"tool":"draft_reply","args":{"platform":"${draftCmd.platform}","contact_name":"${draftCmd.contact_name ?? ""}","target":"${draftCmd.target ?? draftCmd.contact_name ?? ""}","is_reply":${draftCmd.is_reply ? "true" : "false"},"draft_text":"<exact ready-to-send message>"}}`,
            "```",
          ].join("\n")
        : "";
      const liveStageChatDirective = umaLiveNow ? getUmaLiveStageChatContext() : "";
      const meetingContextDirective =
        umaLiveNow && (liveMeetingMode === "on_demand" || liveMeetingPublic)
          ? getUmaMeetingPromptContext()
          : "";
      const mergedExtra =
        [
          liveVisionDirective,
          liveStageChatDirective,
          meetingContextDirective,
          extraSystemContext?.trim(),
          routedSystemContext,
          draftDirective,
        ]
          .filter(Boolean)
          .join("\n\n") || undefined;
      const turnScope = withExtraSystemContext(withGroupMemory(pageScope, state), mergedExtra);
      // Cross-check Reddit communities (`r/...`) or websites shared in chat with the Personal Research Template.
      if (/(?:\br\/[a-z0-9_]{2,32}\b|https?:\/\/)/i.test(raw)) {
        void pushResearchChatSignals([raw.slice(0, 400)]);
      }
      const started = startChatTurn({
        raw, attached, backgroundImages: liveBackgroundImages, busy: opts?.bypassBusy ? false : busy, harness, model, modelSettings: state.modelSettings, activeChat: targetChat, scope: turnScope,
        researchOn, whiteboardOn: wb.whiteboardOn, newChatWhiteboard: wb.newChatWhiteboard,
        liveContext: assistant.liveContext, transformPrompt,
        access, abortRef: abort, setActiveChatId, setNewChatWhiteboard: wb.setNewChatWhiteboard,
        setRunningChatId, setBusy, setLive, setResearchProgress,
        onTurnSettled: handleSettled,
      });
      if (!started) dispatchingRef.current = false;
    };
    void dispatch();
    return true;
  };
  sendRef.current = send;
  useChatBridgeAndTopBar({
    bridgeRef, activeChatId, onActiveChatChange, scopeIdPrefix: scope.idPrefix, access, pageRef, split,
    showTab: tabCtl.showTab, newChatTab: tabCtl.newChatTab, setActiveChatId, setProfileDismissed, setDraftResetToken, addToChat,
  });

  return {
    state, scope, access, personalAssistantEnabled, homeWorkspaceId, assistant, carryOverDate, selectedChatDate,
    feedRefreshToken, bumpFeedRefresh, recordNotificationInHistory, tabCtl, browsing: browserBar?.active != null, sidebarChats, activeChatId, setActiveChatId,
    activeChat, blocks, busy, queuedMessages, editingQueuedId, setEditingQueuedId, removeQueued, saveQueuedEdit,
    harness, model, pickModel, researchOn, setResearchOn, researchProgress,
    showAiView, setShowAiView,
    wb, profileStatus: profile.status, profileDismissed, setProfileDismissed, draftResetToken, quoteRequest,
    setQuoteRequest, confirm, setConfirm, crud, send, abort, addToChat,
  };
}

function useChatSyncEffects(params: {
  pageScope: ChatScope;
  scope: ChatScope;
  state: ChatState;
  store: ReturnType<typeof useChatStoreAccess>["store"];
  access: ChatStoreAccess;
  busy: boolean;
  runningChatId: string | null;
  forgetHere: (id: string) => void;
}) {
  useReceiveChats(params.scope.storeKey, (incoming, deleted) => {
    if (params.busy && incoming.id === params.runningChatId) return;
    if (deleted) {
      params.forgetHere(incoming.id);
      return;
    }
    params.access.reportStorage(
      params.access.commit((s) =>
        upsertChat(s, mergeChat(s.chats.find((c) => c.id === incoming.id), incoming, s.workspaces[0]?.id ?? s.activeWorkspaceId)),
      ),
    );
  });
  useGroupMemory(params.pageScope.chatWindow, params.state, {
    load: params.store.load,
    save: (change) => params.access.reportStorage(params.access.commit(change)),
    key: params.access.errorKey("group-memory"),
  });
}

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
  disablePersonalAssistant,
}: ChatPageProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const split = usePhoneSplit();
  const browserPage = useContext(ChatBrowserPage);
  const personalAssistantEnabled = Boolean(
    pageScope.chatWindow &&
      !disablePersonalAssistant &&
      !aboveTranscript &&
      !renderComposer &&
      pageScope.storeKey === CHAT_STORE_KEY &&
      pageScope.errorKey !== "design",
  );
  const ctl = useChatPageController({
    pageScope, personalAssistantEnabled, extraSystemContext, transformPrompt, onActiveChatChange, onTurnSettled, bridgeRef, pageRef, split,
  });

  return (
    <ChatPageLayout
      pageRef={pageRef}
      split={split}
      browserPage={browserPage}
      ctl={ctl}
      renderSidebar={renderSidebar}
      aboveTranscript={aboveTranscript}
      afterTranscript={afterTranscript}
      composerTop={composerTop}
      renderComposer={renderComposer}
      onDraftChange={onDraftChange}
    />
  );
}

type ChatPageController = ReturnType<typeof useChatPageController>;

function buildChatWorkspacePicker(ctl: ChatPageController): ReactNode {
  if (!ctl.scope.chatWindow) return null;
  return (
    <ChatWorkspaces
      workspaces={ctl.state.workspaces}
      activeWorkspaceId={ctl.state.activeWorkspaceId}
      onSelect={(id) => {
        ctl.access.reportStorage(ctl.access.commit((s) => ({ ...s, activeWorkspaceId: id })));
        ctl.setActiveChatId(null);
      }}
      onAdd={(name) => {
        ctl.access.reportStorage(ctl.access.commit((s) => addWorkspace(s, name)));
        ctl.setActiveChatId(null);
      }}
      onRename={(id, name) => {
        const before = ctl.access.load();
        ctl.access.reportStorage(ctl.access.commit((s) => renameWorkspace(s, id, name)));
        renameGroupMemory(before, id, name).catch((reason: unknown) =>
          reportError(ctl.access.errorKey("group-memory"), "Couldn't rename the group's memory", {
            say: "The group has its new name, but its memory still has the old one. Try renaming it again.",
            details: reasonText(reason),
          }),
        );
      }}
      onRemove={ctl.crud.removeWorkspaceConfirmed}
    />
  );
}

function buildChatPlusAddons(ctl: ChatPageController) {
  const plusMenu = (close: () => void) => (
    <>
      <ChatTargetMenu target={ctl.tabCtl.target} onChange={ctl.tabCtl.setTarget} close={close} />
      <ResearchMenuItem
        on={ctl.researchOn}
        onToggle={() => {
          ctl.setResearchOn((on) => !on);
          close();
        }}
      />
      <WhiteboardMenuItem
        on={ctl.wb.whiteboardOn}
        onToggle={() => {
          ctl.wb.setWhiteboard(!ctl.wb.whiteboardOn);
          close();
        }}
      />
    </>
  );
  const plusChip = (
    <>
      <ChatTargetChip
        target={ctl.tabCtl.target}
        onClear={() => (ctl.tabCtl.talking ? ctl.tabCtl.closeChatTab(targetTab(ctl.tabCtl.talking)) : ctl.tabCtl.showTarget(null))}
      />
      <ResearchChip on={ctl.researchOn} onClear={() => ctl.setResearchOn(false)} />
      <WhiteboardChip on={ctl.wb.whiteboardOn} onClear={() => ctl.wb.setWhiteboard(false)} />
    </>
  );
  return { plusMenu, plusChip };
}

function ChatPageLayout(props: {
  pageRef: React.RefObject<HTMLDivElement | null>;
  split: ReturnType<typeof usePhoneSplit>;
  browserPage: ReactNode;
  ctl: ChatPageController;
  renderSidebar: ChatPageProps["renderSidebar"];
  aboveTranscript: ChatPageProps["aboveTranscript"];
  afterTranscript: ChatPageProps["afterTranscript"];
  composerTop: ChatPageProps["composerTop"];
  renderComposer: ChatPageProps["renderComposer"];
  onDraftChange: ChatPageProps["onDraftChange"];
}) {
  const { ctl, split } = props;
  const tabSlot = useContext(ChatTopBarSlot);
  const [listEl, setListEl] = useState<HTMLElement | null>(null);
  const listEdge = useListEdge(tabSlot, listEl, split.beside);
  const listActions = useContext(ChatListHeaderActions);
  const { plusMenu, plusChip } = buildChatPlusAddons(ctl);
  const workspacePicker = buildChatWorkspacePicker(ctl);
  const titleOf = (id: string) => {
    const talk = tabTarget(id);
    if (talk) return talk.kind === "team" ? "Team" : `Proxy · ${projectLabel(talk.project)}`;
    return ctl.sidebarChats.find((c) => c.id === id)?.title ?? "";
  };
  const onModelSettingsChange = (settings: Record<string, string>) =>
    ctl.access.reportStorage(ctl.access.commit((s) => ({ ...s, modelSettings: settings })));

  return (
    <div ref={props.pageRef} className="flex min-h-0 min-w-0 flex-1">
      {tabSlot
        ? createPortal(
            <ChatTopBarPortalContent
              beside={split.beside}
              listEdge={listEdge}
              listActions={listActions}
              workspacePicker={workspacePicker}
              tabs={ctl.tabCtl.tabs}
              shownTab={ctl.tabCtl.shownTab}
              harness={ctl.harness}
              titleOf={titleOf}
              onShow={ctl.tabCtl.showTab}
              onClose={ctl.tabCtl.closeChatTab}
            />,
            tabSlot,
          )
        : null}
      {split.scrim}
      <ChatSidebarSlot
        renderSidebar={props.renderSidebar}
        sidebarProps={{
          ref: setListEl,
          top: split.beside ? undefined : workspacePicker,
          className: split.listClass,
          chats: ctl.sidebarChats,
          activeChatId: ctl.activeChatId,
          onNewChat: () => { ctl.tabCtl.newChatTab(); ctl.setProfileDismissed(false); split.showDetail(); },
          onOpenChat: (id) => { split.showDetail(); ctl.setProfileDismissed(false); ctl.tabCtl.showTab(id); },
          onRenameChat: ctl.crud.renameChat,
          onDeleteChat: ctl.crud.deleteChat,
        }}
      />
      <ChatTargetPanes
        scope={ctl.scope} target={ctl.tabCtl.target} browsing={ctl.browsing}
        harness={ctl.harness} model={ctl.model} modelSettings={ctl.state.modelSettings}
        plusMenu={plusMenu} plusChip={plusChip} onPickModel={ctl.pickModel}
        onModelSettingsChange={onModelSettingsChange}
      />
      <ChatMainSection
        ctl={ctl} plusMenu={plusMenu} plusChip={plusChip}
        aboveTranscript={props.aboveTranscript} afterTranscript={props.afterTranscript}
        composerTop={props.composerTop} renderComposer={props.renderComposer}
        onDraftChange={props.onDraftChange} onModelSettingsChange={onModelSettingsChange}
      />
      {props.browserPage}
      {ctl.confirm ? (
        <ConfirmDialog
          {...ctl.confirm}
          onCancel={() => ctl.setConfirm(null)}
          onConfirm={() => {
            ctl.setConfirm(null);
            ctl.confirm!.run();
          }}
        />
      ) : null}
    </div>
  );
}

function ChatTopBarPortalContent({
  beside,
  listEdge,
  listActions,
  workspacePicker,
  tabs,
  shownTab,
  harness,
  titleOf,
  onShow,
  onClose,
}: {
  beside: boolean;
  listEdge: number | null;
  listActions: React.ContextType<typeof ChatListHeaderActions>;
  workspacePicker: ReactNode;
  tabs: ChatTab[];
  shownTab: ChatTab;
  harness: ChatHarness;
  titleOf: (id: string) => string;
  onShow: (tab: ChatTab) => void;
  onClose: (tab: ChatTab) => void;
}) {
  return (
    <>
      <div
        data-chat-list-cap
        className={listEdge ? "flex shrink-0 items-center self-stretch border-r border-stroke" : "contents"}
        style={listEdge ? { width: listEdge } : undefined}
      >
        {beside ? workspacePicker : null}
        {listActions && listEdge ? (
          <div data-chat-list-actions className="ml-auto pr-1.5">
            <WorkspaceTitleActions {...listActions} />
          </div>
        ) : null}
      </div>
      <ChatTabs
        tabs={tabs}
        shown={shownTab}
        titleOf={titleOf}
        harnessOf={(tab) => (tab && tabTarget(tab) ? null : harness)}
        onShow={onShow}
        onClose={onClose}
      />
      {listActions && !listEdge ? <WorkspaceTitleActions {...listActions} /> : null}
    </>
  );
}

function ChatTargetPanes({
  scope,
  target,
  browsing,
  harness,
  model,
  modelSettings,
  plusMenu,
  plusChip,
  onPickModel,
  onModelSettingsChange,
}: {
  scope: ChatScope;
  target: ChatTarget;
  browsing: boolean;
  harness: ChatHarness;
  model: string;
  modelSettings: Record<string, string>;
  plusMenu: (close: () => void) => ReactNode;
  plusChip: ReactNode;
  onPickModel: (next: HarnessId, nextModel: string) => void;
  onModelSettingsChange: (settings: Record<string, string>) => void;
}) {
  if (!scope.chatWindow || !target) return null;
  const voiceHelpPageId = scope.chatWindow ? "chat" : "spaces";
  if (target.kind === "proxy") {
    return (
      <section
        className={`min-h-0 min-w-0 flex-1 flex-col ${browsing ? "hidden" : "flex"}`}
        aria-label="Conversation with the proxy"
      >
        <ProxyChat
          key={target.project}
          project={target.project}
          harness={harness}
          model={model}
          modelSettings={modelSettings}
          onModelChange={onPickModel}
          onModelSettingsChange={onModelSettingsChange}
          plusMenu={plusMenu}
          plusChip={plusChip}
          voiceHelpPageId={voiceHelpPageId}
        />
      </section>
    );
  }
  return (
    <section
      className={`min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${browsing ? "hidden" : "flex"}`}
      aria-label="Conversation with your team"
    >
      <TeamChat
        harness={harness}
        model={model}
        modelSettings={modelSettings}
        onModelChange={onPickModel}
        onModelSettingsChange={onModelSettingsChange}
        plusMenu={plusMenu}
        plusChip={plusChip}
        voiceHelpPageId={voiceHelpPageId}
      />
    </section>
  );
}

function ChatMainSection(props: {
  ctl: ChatPageController;
  plusMenu: (close: () => void) => ReactNode;
  plusChip: ReactNode;
  aboveTranscript: ChatPageProps["aboveTranscript"];
  afterTranscript: ChatPageProps["afterTranscript"];
  composerTop: ChatPageProps["composerTop"];
  renderComposer: ChatPageProps["renderComposer"];
  onDraftChange: ChatPageProps["onDraftChange"];
  onModelSettingsChange: (settings: Record<string, string>) => void;
}) {
  const { ctl } = props;
  const showDailyTimeline =
    ctl.personalAssistantEnabled &&
    Boolean(ctl.activeChat) &&
    ctl.activeChat?.workspaceId === ctl.homeWorkspaceId &&
    isDailyAssistantChat(ctl.activeChat);
  const onAskToDraft = useCallback((prompt: string) => ctl.addToChat(prompt, "plain"), [ctl]);
  const onActivityLoaded = useCallback(
    (latestMs: number) => ctl.recordNotificationInHistory(latestMs, false),
    [ctl],
  );
  const inlineTimeline = useAssistantActivityTimeline({
    enabled: showDailyTimeline,
    date: ctl.selectedChatDate,
    refreshToken: ctl.feedRefreshToken,
    liveContext: ctl.assistant.liveContext,
    onAskToDraft,
    onActivityLoaded,
  });
  const combinedTimeline = useMemo(() => {
    const visualItems = (ctl.activeChat?.messages ?? [])
      .filter((m) => m.role === "assistant" && m.visualCards)
      .map((m) => {
        const vc = m.visualCards!;
        const hasCharts = Boolean(vc.charts && vc.charts.length > 0);
        const hasWeather = Boolean(vc.weather);
        const hasNews = Boolean(vc.news && vc.news.length > 0);
        const hasDocs = Boolean(vc.docs && vc.docs.length > 0);
        return {
          id: `chat-visual:${m.id}`,
          timestampMs: m.at + 1,
          node: (
            <div
              className="wm-msg-draft-card liquid-glass min-w-0 max-w-full overflow-hidden"
              data-chat-turn-visuals={m.id}
            >
              {hasCharts && vc.charts ? (
                <RadarChartBox assets={vc.charts} embedded embeddedFirst />
              ) : null}
              {hasWeather && vc.weather ? (
                <WeatherBox weather={vc.weather} embedded embeddedFirst={!hasCharts} />
              ) : null}
              {hasNews && vc.news ? (
                <NewsBox
                  items={vc.news}
                  embedded
                  embeddedFirst={!hasCharts && !hasWeather}
                  onAskAboutNews={(item) =>
                    onAskToDraft(`Summarize and draft a note about "${item.title}" (${item.source}).`)
                  }
                />
              ) : null}
              {hasDocs && vc.docs ? (
                <DocsBox
                  items={vc.docs}
                  embedded
                  embeddedFirst={!hasCharts && !hasWeather && !hasNews}
                />
              ) : null}
            </div>
          ),
        };
      });
    const baseTimeline = visualItems.length > 0 ? [...inlineTimeline, ...visualItems] : inlineTimeline;
    const needsOnboarding =
      ctl.personalAssistantEnabled &&
      ctl.assistant.settingsLoaded &&
      !ctl.assistant.settings.onboarding_completed;
    if (!needsOnboarding) return baseTimeline;
    const onboardingItem = {
      id: "assistant-onboarding-inline",
      timestampMs: 0,
      node: (
        <AssistantOnboardingCard
          ownerName={ctl.assistant.ownerName}
          settings={ctl.assistant.settings}
          onSettingsSaved={ctl.assistant.setSettings}
        />
      ),
    };
    return [onboardingItem, ...baseTimeline];
  }, [
    ctl.activeChat?.messages,
    ctl.personalAssistantEnabled,
    ctl.assistant.settingsLoaded,
    ctl.assistant.settings,
    ctl.assistant.ownerName,
    ctl.assistant.setSettings,
    inlineTimeline,
    onAskToDraft,
  ]);
  const showProfile = profileCardShown(
    ctl.profileStatus,
    ctl.profileDismissed,
    ctl.activeChat?.messages.length ?? 0,
    ctl.scope.errorKey,
  );
  const [feedbackDismissed, setFeedbackDismissed] = useState(false);
  const messageCount = ctl.activeChat?.messages.length ?? 0;
  const autoShowFeedback =
    !feedbackDismissed &&
    shouldAutoShowFeedbackCheckIn(
      ctl.personalAssistantEnabled,
      Boolean(ctl.assistant.settingsLoaded && ctl.assistant.settings.onboarding_completed),
      messageCount,
    );
  const showFeedbackCard = ctl.personalAssistantEnabled && autoShowFeedback;
  const assistantDock = useAssistantComposerControls({
    enabled: ctl.personalAssistantEnabled,
    onSettingsChange: ctl.assistant.setSettings,
    onSyncComplete: ctl.bumpFeedRefresh,
  });
  const [umaLiveOpen, setUmaLiveOpen] = useState(false);
  const [umaLiveGateEntries, setUmaLiveGateEntries] = useState<PermissionEntry[] | null>(null);
  const [umaSpeaking, setUmaSpeaking] = useState(false);
  const [umaDecodedNotice, setUmaDecodedNotice] = useState<string | null>(null);
  useEffect(() => subscribeSpeaking(setUmaSpeaking), []);
  useEffect(() => () => stopUmaLiveVoice(), []);

  const closeUmaLive = useCallback(() => {
    setUmaLiveOpen(false);
    stopUmaLiveVoice();
  }, []);

  const openUmaLiveNow = useCallback(() => {
    setUmaLiveGateEntries(null);
    setUmaLiveActive(true);
    setUmaLiveOpen(true);
  }, []);

  const toggleUmaLive = useCallback(async () => {
    if (umaLiveOpen) {
      closeUmaLive();
      return;
    }
    const perm = await checkLivePermissions();
    if (!perm.allowed) {
      setUmaLiveGateEntries(perm.entries);
      return;
    }
    openUmaLiveNow();
  }, [umaLiveOpen, closeUmaLive, openUmaLiveNow]);

  const handleUmaMeetingDecoded = useCallback(
    (report: DecodedMeetingReport) => {
      const shareLink = isUmaMeetingPublic() ? umaLiveShareUrl(report.roomId) : undefined;
      void saveDecodedReportToWatchmanNotes(report, ctl.activeChat?.title || undefined, shareLink);
      setUmaDecodedNotice(
        `Saved to Watchman Notes & Uma memory (${report.topics.slice(0, 3).join(", ") || "meeting"}${
          report.actionItems.length ? ` · ${report.actionItems.length} action item(s)` : ""
        })`,
      );
      window.setTimeout(() => setUmaDecodedNotice(null), 6000);
    },
    [ctl.activeChat?.title],
  );
  const umaLiveAction = ctl.scope.chatWindow ? (
    <button
      type="button"
      data-uma-live-toggle="true"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void toggleUmaLive()}
      aria-label={umaLiveOpen ? "Close Uma live video" : "Open Uma live video"}
      aria-pressed={umaLiveOpen}
      title={umaLiveOpen ? "Close Uma live video" : "Start Uma live video call"}
      className={`relative grid size-7 shrink-0 place-items-center rounded-md transition-colors ${
        umaLiveOpen ? "text-red-500 motion-safe:animate-pulse" : "text-content hover:bg-content/10"
      }`}
    >
      <LiveBroadcastIcon className="size-[18px]" />
    </button>
  ) : null;
  return (
    <section
      className={`min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${(ctl.scope.chatWindow && ctl.tabCtl.target) || ctl.browsing ? "hidden" : "flex"}`}
      aria-label="Conversation"
    >
      {umaLiveGateEntries ? (
        <LivePermissionsGate
          title="Allow permissions to start Uma Live"
          initialEntries={umaLiveGateEntries}
          onAllowed={openUmaLiveNow}
          onClose={() => setUmaLiveGateEntries(null)}
        />
      ) : null}
      {umaDecodedNotice ? (
        <p className="shrink-0 px-4 pt-1.5 text-[11.5px] text-emerald-400">{umaDecodedNotice}</p>
      ) : null}
      <div data-chat-view-area className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <ChatTranscriptArea
          hasActiveChat={Boolean(ctl.activeChat)}
          hasMessages={(ctl.activeChat?.messages.length ?? 0) > 0}
          blocks={ctl.blocks}
          busy={ctl.busy}
          researchProgress={ctl.researchProgress}
          harness={ctl.harness}
          model={ctl.model}
          modelSettings={ctl.state.modelSettings}
          heading={ctl.scope.heading}
          blurb={ctl.scope.blurb}
          aboveTranscript={props.aboveTranscript}
          afterTranscript={props.afterTranscript}
          inlineTimeline={combinedTimeline}
          onAddToChat={(text) => ctl.addToChat(text, "quote")}
        />
        {umaLiveOpen && ctl.scope.chatWindow ? (
          <div
            data-uma-live-overlay="true"
            className="pointer-events-none absolute inset-0 z-20 flex flex-col overflow-hidden px-3 py-2"
          >
            <WatchmanLiveStage
              mode="uma"
              roomId={umaLiveRoomId(ctl.activeChat?.id)}
              title={`${ctl.assistant.settings.assistant_name || "Uma"} · Live`}
              localLabel={ctl.assistant.ownerName || "You"}
              umaState={ctl.busy ? "thinking" : umaSpeaking ? "speaking" : "listening"}
              umaAudioLevel={umaSpeaking ? Math.max(0.35, speechLevel()) : 0.14}
              onMeetingDecoded={handleUmaMeetingDecoded}
              onClose={closeUmaLive}
            />
          </div>
        ) : null}
        {showFeedbackCard && !assistantDock.slideInPanel ? (
          <div
            data-chat-feedback-overlay
            className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-end p-2.5 sm:p-3"
          >
            <div className="pointer-events-auto mx-auto flex max-h-full w-full max-w-4xl flex-col overflow-y-auto overscroll-contain">
              <AssistantFeedbackCard
                assistantName={ctl.assistant.settings.assistant_name}
                ownerName={ctl.assistant.ownerName}
                settings={ctl.assistant.settings}
                onSettingsSaved={ctl.assistant.setSettings}
                onSoulUpdated={ctl.assistant.setSoulAnchorBlock}
                onClose={() => {
                  setFeedbackDismissed(true);
                }}
              />
            </div>
          </div>
        ) : null}
        {assistantDock.slideInPanel ? (
          <div
            data-chat-assistant-overlay
            className="pointer-events-none absolute inset-0 z-20 flex flex-col justify-end p-2.5 sm:p-3"
          >
            <div className="pointer-events-auto mx-auto flex max-h-full min-h-0 w-full max-w-4xl flex-col overflow-hidden">
              {assistantDock.slideInPanel}
            </div>
          </div>
        ) : null}
      </div>
      {showProfile ? (
        <div className="max-h-[45%] min-h-0 shrink-0 overflow-y-auto overscroll-contain px-3 pb-2" data-profile-card-slot>
          <ProfileCard onClose={() => ctl.setProfileDismissed(true)} onSaved={() => ctl.setProfileDismissed(false)} />
        </div>
      ) : null}
      <ChatMainComposer
        ctl={ctl}
        plusMenu={props.plusMenu}
        plusChip={props.plusChip}
        toolbarAfterPlus={assistantDock.toolbarIcons}
        actionsBeforeVoice={umaLiveAction}
        composerTop={props.composerTop}
        renderComposer={props.renderComposer}
        onDraftChange={props.onDraftChange}
        onModelSettingsChange={props.onModelSettingsChange}
      />
    </section>
  );
}

/**
 * Topic: standalone Chat controller
 * Renders the Chat composer with `syncActiveCli={false}` so Chat model picks stay scoped to Chat.
 */
function ChatMainComposer(props: {
  ctl: ChatPageController;
  plusMenu: (close: () => void) => ReactNode;
  plusChip: ReactNode;
  toolbarAfterPlus?: ReactNode;
  actionsBeforeVoice?: ReactNode;
  composerTop: ChatPageProps["composerTop"];
  renderComposer: ChatPageProps["renderComposer"];
  onDraftChange: ChatPageProps["onDraftChange"];
  onModelSettingsChange: (settings: Record<string, string>) => void;
}) {
  const { ctl } = props;
  const [editDraft, setEditDraft] = useState("");
  const activeQueued = useMemo(
    () => queuedForChat(ctl.queuedMessages, ctl.activeChatId),
    [ctl.queuedMessages, ctl.activeChatId],
  );
  return (
    <div data-chat-composer className="mx-auto w-full max-w-4xl shrink-0 p-1.5 pt-0">
      <ComputerUseConfirmBanner />
      {props.renderComposer ? (
        props.renderComposer({
          busy: ctl.busy,
          placeholder: ctl.scope.placeholder,
          onSubmitChat: (text) => ctl.send(text, []),
          onStopChat: () => ctl.abort.current?.abort(),
        })
      ) : (
        <>
          {props.composerTop ? (
            <div className="max-h-[35vh] overflow-y-auto overscroll-contain">{props.composerTop}</div>
          ) : null}
          {activeQueued.length > 0 ? (
            <div
              data-chat-queued-strip="true"
              className="mb-1.5 flex flex-col gap-1 rounded-lg border border-stroke/60 bg-content/[0.03] px-2.5 py-1.5"
            >
              <span className="text-[10.5px] font-semibold uppercase tracking-wide text-content/55">
                Queued ({activeQueued.length}) · will send after current reply
              </span>
              {activeQueued.map((item) => {
                const isEditing = ctl.editingQueuedId === item.id;
                return (
                  <div key={item.id} className="flex items-center justify-between gap-2 text-[12px] text-content/85">
                    {isEditing ? (
                      <input
                        type="text"
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            ctl.saveQueuedEdit(item.id, editDraft);
                          } else if (e.key === "Escape") {
                            ctl.setEditingQueuedId(null);
                          }
                        }}
                        className="min-w-0 flex-1 rounded border border-stroke bg-transparent px-2 py-0.5 text-[12px] text-content outline-none focus:border-accent"
                        aria-label="Edit queued message"
                      />
                    ) : (
                      <span className="truncate">{item.text}</span>
                    )}
                    <div className="flex shrink-0 items-center gap-1">
                      {isEditing ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs text-accent"
                          onClick={() => ctl.saveQueuedEdit(item.id, editDraft)}
                        >
                          Save
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => {
                            setEditDraft(item.text);
                            ctl.setEditingQueuedId(item.id);
                          }}
                        >
                          Edit
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => ctl.removeQueued(item.id)}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
          <Composer
            compact
            focused={false}
            syncActiveCli={false}
            harness={ctl.harness}
            model={ctl.model}
            modelSettings={ctl.state.modelSettings}
            runtimeMode={DEFAULT_RUNTIME_MODE}
            cwd="~"
            executionCwd="~"
            hideProjectPicker
            hideBranchPicker
            hideTopBar
            voiceHelpPageId={ctl.scope.chatWindow ? "chat" : "spaces"}
            voiceScope={ctl.scope.chatWindow ? CHAT_VOICE_SCOPE : undefined}
            placeholder={ctl.activeChat ? "Reply…" : ctl.scope.placeholder}
            inputAriaLabel={ctl.scope.placeholder.replace(/…$/, "")}
            allowedModelHarnesses={CHAT_HARNESSES}
            modelHarnessAvailable={isHarnessAvailable}
            busy={ctl.busy}
            allowBusySubmit={true}
            draftResetToken={ctl.draftResetToken}
            onDraftChange={props.onDraftChange}
            onStop={() => ctl.abort.current?.abort()}
            onFocus={() => undefined}
            onCwdChange={() => undefined}
            onModelChange={ctl.pickModel}
            onModelSettingsChange={props.onModelSettingsChange}
            onRuntimeModeChange={() => undefined}
            onSubmit={(text, files) => ctl.send(text, files)}
            quoteRequest={ctl.quoteRequest}
            onQuoteRequestConsumed={(id) => ctl.setQuoteRequest((current) => acknowledgeQuoteRequest(current, id))}
            plusMenu={ctl.scope.chatWindow ? props.plusMenu : undefined}
            plusLabel={ctl.scope.chatWindow ? "Choose who to talk to" : undefined}
            plusChip={ctl.scope.chatWindow ? props.plusChip : undefined}
            toolbarAfterPlus={props.toolbarAfterPlus}
            actionsBeforeVoice={props.actionsBeforeVoice}
          />
        </>
      )}
    </div>
  );
}
