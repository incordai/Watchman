// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { START_TABS, closeTab, openBeside, showInTabs, withNewTab, type ChatTab } from "../model/chatTabs";
import { ChatTabs } from "./ChatTabs";
import { ChatBrowserBar, ChatBrowserPage, ChatListHeaderActions, ChatTopBarActions, ChatTopBarSlot } from "./chatTopBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { setActiveCli, useActiveCli, useActiveModel } from "../../providers/model/activeCli";
import { INCODE_DRIVES } from "../../providers/model/incodeFollow";
import { preferredModelId } from "../../sessions/model/models";
import { DEFAULT_RUNTIME_MODE, type Attachment, type HarnessId } from "../../sessions/model/session";
import { Composer } from "../../sessions/ui/Composer";
import { ConfirmDialog, type PendingConfirm } from "../../team/ui/parts";
import { listMemoryChats, type MemoryChat } from "../model/chatMemory";
import { workerModel, type ResearchProgress } from "../model/research";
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
import { ProxyChat } from "../../automations/ui/builtin/ConsoleChat";
import { TeamChat } from "./TeamChat";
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

/*
 * Chat answers come from a model provider's CLI run one-shot and isolated —
 * Claude, Codex or Antigravity (`agy`), whichever the chat picked: no coding
 * session of its own, so nothing is captured anywhere but the chat memory.
 * The reply itself runs in `model/chatReply.ts`; this page keeps the chat.
 */

// Who the window talks to survives closing and reopening Chat within one run.
let rememberedTarget: ChatTarget = null;

function useFollowActiveCli(harness: ChatHarness, stateModel: string, access: ChatStoreAccess) {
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
        access.reportStorage(
          access.commit((s) => ({ ...s, harness: driven, model: workerModel(driven, fallback).model || fallback })),
        );
        return;
      }
      if (route) {
        const apiModel = `api:${activePicked}`;
        if (harness === "api" && stateModel === apiModel) return;
        access.reportStorage(access.commit((s) => ({ ...s, harness: "api", model: apiModel })));
        return;
      }
    }
    if (active === harness || !isChatHarness(active)) return;
    const fallback = preferredModelId(active);
    access.reportStorage(
      access.commit((s) => ({ ...s, harness: active, model: workerModel(active, fallback).model || fallback })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the active CLI/API only, never the chat's own pick
  }, [active, activePicked]);
}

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
    return () => window.removeEventListener(ADD_TO_CHAT_EVENT, attachScreenshot);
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

function useChatPageController(params: {
  pageScope: ChatScope;
  extraSystemContext?: ChatPageProps["extraSystemContext"];
  transformPrompt?: ChatPageProps["transformPrompt"];
  onActiveChatChange?: ChatPageProps["onActiveChatChange"];
  onTurnSettled?: ChatPageProps["onTurnSettled"];
  bridgeRef?: ChatPageProps["bridgeRef"];
  pageRef: React.RefObject<HTMLDivElement | null>;
  split: ReturnType<typeof usePhoneSplit>;
}) {
  const { pageScope, extraSystemContext, transformPrompt, onActiveChatChange, onTurnSettled, bridgeRef, pageRef, split } = params;
  const { store, state, access } = useChatStoreAccess(pageScope.storeKey, pageScope.errorKey);
  const scope = useMemo(() => withExtraSystemContext(withGroupMemory(pageScope, state), extraSystemContext), [pageScope, state, extraSystemContext]);
  access.errorKey = (thing: string) => `${scope.errorKey}:${thing}`;

  const [activeChatId, setActiveChatId] = useState<string | null>(() => {
    const saved = store.load();
    return saved.chats.filter((c) => c.workspaceId === saved.activeWorkspaceId).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null;
  });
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
  const openChat = async (id: string) => {
    if (!busy) await openStoredOrMemoryChat({ id, state, homeWorkspaceId, memoryChats, scope, access, setActiveChatId });
  };
  const tabCtl = useChatTabsAndTargets(scope.chatWindow, activeChatId, busy, setActiveChatId, openChat);
  useBrowserScreenshotAttach(scope.chatWindow, browserBar, quoteId, tabCtl.setTargetState, setQuoteRequest);

  const [researchOn, setResearchOn] = useState(false);
  const [researchProgress, setResearchProgress] = useState<ResearchProgress | null>(null);
  const profile = useUserProfile();
  const [profileDismissed, setProfileDismissed] = useState(false);
  const wb = useChatWhiteboardSync(activeChatId);

  const harness = state.harness;
  const model = state.model || preferredModelId(harness);
  const pickModel = (next: HarnessId, nextModel: string) => {
    if (!isChatHarness(next)) return;
    setActiveCli(next, nextModel);
    access.reportStorage(access.commit((s) => ({ ...s, harness: next, model: nextModel })));
  };
  useFollowActiveCli(harness, state.model, access);

  const activeChat = state.chats.find((c) => c.id === activeChatId) ?? null;
  const [runningChatId, setRunningChatId] = useState<string | null>(null);
  const runningChat = state.chats.find((c) => c.id === runningChatId) ?? null;
  usePushChat(scope.storeKey, runningChat, live, busy);
  useReplyOnBar(runningChatId, runningChat?.title ?? "", busy, Boolean(live?.text));

  const sidebarChats = useMemo(() => computeSidebarChats(state, homeWorkspaceId, memoryChats), [state, homeWorkspaceId, memoryChats]);
  const crud = useChatCrudActions({
    state, sidebarChats, scope, access, shownTab: tabCtl.shownTab, activeChatId,
    setActiveChatId, setMemoryChats, setTabs: tabCtl.setTabs, setConfirm,
  });
  useChatSyncEffects({ pageScope, scope, state, store, access, busy, runningChatId, forgetHere: crud.forgetHere });
  const blocks = useMemo(() => buildTranscriptBlocks(activeChat, live), [activeChat, live]);

  const send = (raw: string, attached: readonly Attachment[] = []) =>
    startChatTurn({
      raw, attached, busy, harness, model, modelSettings: state.modelSettings, activeChat, scope,
      researchOn, whiteboardOn: wb.whiteboardOn, newChatWhiteboard: wb.newChatWhiteboard, transformPrompt,
      access, abortRef: abort, setActiveChatId, setNewChatWhiteboard: wb.setNewChatWhiteboard,
      setRunningChatId, setBusy, setLive, setResearchProgress, onTurnSettled,
    });
  useChatBridgeAndTopBar({
    bridgeRef, activeChatId, onActiveChatChange, scopeIdPrefix: scope.idPrefix, access, pageRef, split,
    showTab: tabCtl.showTab, newChatTab: tabCtl.newChatTab, setActiveChatId, setProfileDismissed, setDraftResetToken, addToChat,
  });

  return {
    state, scope, access, tabCtl, browsing: browserBar?.active != null, sidebarChats, activeChatId, setActiveChatId,
    activeChat, blocks, busy, harness, model, pickModel, researchOn, setResearchOn, researchProgress,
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
}: ChatPageProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const split = usePhoneSplit();
  const browserPage = useContext(ChatBrowserPage);
  const ctl = useChatPageController({
    pageScope, extraSystemContext, transformPrompt, onActiveChatChange, onTurnSettled, bridgeRef, pageRef, split,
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
      className={`min-h-0 min-w-0 flex-1 flex-col ${browsing ? "hidden" : "flex"}`}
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
  const showProfile = profileCardShown(
    ctl.profileStatus,
    ctl.profileDismissed,
    ctl.activeChat?.messages.length ?? 0,
    ctl.scope.errorKey,
  );
  return (
    <section
      className={`min-h-0 min-w-0 flex-1 flex-col ${(ctl.scope.chatWindow && ctl.tabCtl.target) || ctl.browsing ? "hidden" : "flex"}`}
      aria-label="Conversation"
    >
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
        onAddToChat={(text) => ctl.addToChat(text, "quote")}
      />
      {showProfile ? (
        <div className="max-h-[70%] min-h-0 overflow-y-auto overscroll-contain px-3 pb-2" data-profile-card-slot>
          <ProfileCard onClose={() => ctl.setProfileDismissed(true)} onSaved={() => ctl.setProfileDismissed(false)} />
        </div>
      ) : null}
      <ChatMainComposer
        ctl={ctl}
        plusMenu={props.plusMenu}
        plusChip={props.plusChip}
        composerTop={props.composerTop}
        renderComposer={props.renderComposer}
        onDraftChange={props.onDraftChange}
        onModelSettingsChange={props.onModelSettingsChange}
      />
    </section>
  );
}

function ChatMainComposer(props: {
  ctl: ChatPageController;
  plusMenu: (close: () => void) => ReactNode;
  plusChip: ReactNode;
  composerTop: ChatPageProps["composerTop"];
  renderComposer: ChatPageProps["renderComposer"];
  onDraftChange: ChatPageProps["onDraftChange"];
  onModelSettingsChange: (settings: Record<string, string>) => void;
}) {
  const { ctl } = props;
  return (
    <div data-chat-composer className="mx-auto w-full max-w-4xl shrink-0 p-1.5 pt-0">
      {props.renderComposer ? (
        props.renderComposer({
          busy: ctl.busy,
          placeholder: ctl.scope.placeholder,
          onSubmitChat: (text) => ctl.send(text, []),
          onStopChat: () => ctl.abort.current?.abort(),
        })
      ) : (
        <>
          {props.composerTop}
          <Composer
            compact
            focused={false}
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
            placeholder={ctl.activeChat ? "Reply…" : ctl.scope.placeholder}
            inputAriaLabel={ctl.scope.placeholder.replace(/…$/, "")}
            allowedModelHarnesses={CHAT_HARNESSES}
            modelHarnessAvailable={isHarnessAvailable}
            busy={ctl.busy}
            allowBusySubmit={false}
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
            plusMenu={ctl.scope.chatWindow ? props.plusMenu : () => null}
            plusLabel={ctl.scope.chatWindow ? "Add files or choose who to talk to" : "Add files"}
            plusChip={ctl.scope.chatWindow ? props.plusChip : undefined}
          />
        </>
      )}
    </div>
  );
}
