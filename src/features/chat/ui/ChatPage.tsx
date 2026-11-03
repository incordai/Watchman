import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { START_TABS, closeTab, openBeside, showInTabs, withNewTab, type ChatTab } from "../model/chatTabs";
import { ChatTabs } from "./ChatTabs";
import { ChatListHeaderActions, ChatTopBarActions, ChatTopBarSlot } from "./chatTopBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { resolveAgyCliBinary } from "../../../integrations/harness/core/child";
import {
  canRunHarnessTextPrompt,
  refreshHarnessCatalogs,
  runHarnessTextPrompt,
} from "../../../integrations/harness/core/registry";
import type { HarnessEvent } from "../../../integrations/harness/core/types";
import { findModel, nativeModelId, preferredModelId } from "../../sessions/model/models";
import { DEFAULT_RUNTIME_MODE, HARNESS_TITLE, type Attachment, type Block, type HarnessId } from "../../sessions/model/session";
import { readTextFile } from "../../../platform/tauri/fs";
import { modelText, readChatFiles } from "../model/chatFiles";
import { readUnreadAttachments } from "../../sessions/model/attachments";
import { AgentTranscript } from "../../sessions/ui/AgentTranscript";
import { Composer } from "../../sessions/ui/Composer";
import { ConfirmDialog, type PendingConfirm } from "../../team/ui/parts";
import {
  deleteMemoryChat,
  fetchMemoryChat,
  listMemoryChats,
  recallAcross,
  recallChatMemory,
  saveTurns,
  type MemoryChat,
} from "../model/chatMemory";
import { buildChatPrompt, plainChatTurns, recentHistory, STOPPED_MARK } from "../model/chatPrompt";
import {
  localMaxPromptTokens,
  localModelAvailable,
  localModelLoaded,
} from "../../../integrations/harness/providers/local/localText";
import { chatNewsTools, chatToolPlan } from "../model/chatTools";
import { loadChatAgentTools } from "../../settings/model/settings";
import { chatTopicMemory } from "../model/chatTopics";
import { sessionTopicId } from "../../memory/model/topicMemory";
import { chatWorkspaceDir } from "../model/chatWorkspace";
import { findingsBlock, research, researchStatus, type ResearchProgress } from "../model/research";
import { ResearchChip, ResearchMenuItem } from "./ChatResearch";
import { loadResearchSettings } from "../model/research/researchSettings";
import { LOCAL_READER_NAME, localWebReader, newTally, webReaderAvailable } from "../model/webReader";
import {
  MetricsMeter,
  READER_NOTE,
  modelPart,
  readingSavings,
  researchParts,
  usageTotal,
  type ChatUsage,
} from "../model/chatUsage";
import { WEB_TOOL_RULES, mayBeSearchRequest, runSearches, searchRequests } from "../model/webTool";
import type { TurnMetrics, TurnMetricsPart } from "../../sessions/model/session";
import type { ResearchUsage } from "../model/research";
import { CHAT_WINDOW_SCOPE, type ChatScope } from "../model/chatScope";
import {
  groupToRegister,
  moveGroupChatsToPersonal,
  registerGroup,
  renameGroupMemory,
  withGroupMemory,
  withGroupMemoryId,
} from "../model/chatGroups";

/** Chat groups being registered now, so two renders never register one twice. */
const registering = new Set<string>();
import { mergeChat, pushChatChange, pushChatDeleted, usePushChat, useReceiveChats } from "../model/chatStream";
import { useReplyOnBar } from "../../minibar/hooks/useChatReplies";
import { interestHeadlines, loadMcpSources } from "../../plugins/model/mcpSources";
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
  type ChatMessage,
  type ChatState,
  type ChatThread,
} from "../model/chatStore";
import { ProxyChat } from "../../automations/ui/builtin/ConsoleChat";
import { TeamChat } from "./TeamChat";
import { loadProfile, profileBlock, profileSnapshot } from "../../profile/model/userProfile";
import { ProfileCard } from "../../profile/ui/ProfileForm";
import { useUserProfile } from "../../profile/ui/ProfilePage";
import { clearError, reasonText, reportError, reportInfo } from "../../notifications/model/errorNotices";
import { acknowledgeSend, readReplyAloud } from "../../voice/model/readAloud";
import { tabTarget, targetTab, type ChatTarget } from "../model/chatTarget";
import { projectLabel } from "../../automations/ui/builtin/ProxyEditor";
import { ChatSidebar, type SidebarChat } from "./ChatSidebar";
import { ChatWorkspaces } from "./ChatWorkspaces";
import { useListEdge } from "./useListEdge";
import { ChatTargetChip, ChatTargetMenu } from "./ChatTarget";
import { usePhoneSplit } from "../../../app/mobile/phoneSplit";

/*
 * Chat answers come from a model provider's CLI run one-shot and isolated —
 * Claude, Codex or Antigravity (`agy`), whichever the chat picked: no coding
 * session of its own, so nothing is captured anywhere but the chat memory.
 */
const REPLY_TIMEOUT_MS = 180_000;
/** How much of the conversation the research planner sees. */
const RESEARCH_CONTEXT_CHARS = 4_000;
/** Recall is a nicety: a slow memory engine must not hold up the answer. */
const RECALL_TIMEOUT_MS = 2_500;

const messageId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// Who the window talks to survives closing and reopening Chat within one run.
let rememberedTarget: ChatTarget = null;


/**
 * A chat, apart from any project. By default the Chat window, whose turns go to
 * the local user's chat memory; given another `scope` — an agent, a company or
 * one of its departments — the same page keeps its chats and its memory
 * entirely apart. Nothing here ever touches a project.
 */
export function ChatPage({ scope: pageScope = CHAT_WINDOW_SCOPE }: { scope?: ChatScope }) {
  const store = chatStore(pageScope.storeKey);
  const state = useSyncExternalStore(store.subscribe, store.load, store.load);
  // The Chat window saves to and recalls from the open group's own memory
  // (`model/chatGroups.ts`): Personal's own chat, or Office's, Family's, ….
  const scope = useMemo(() => withGroupMemory(pageScope, state), [pageScope, state]);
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
  const [memoryChats, setMemoryChats] = useState<MemoryChat[]>([]);
  const [busy, setBusy] = useState(false);
  // Every notice goes to a notification card, never into the chat window
  // (notifications/model/errorNotices.ts): `info` cards for what is not a failure.
  const notify = (thing: string, title: string, detail = "") => reportInfo(errorKey(thing), title, detail);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  /** The reply as it streams in; stored once it is finished, not on every token. */
  const [live, setLive] = useState<{ id: string; text: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [target, setTargetState] = useState<ChatTarget>(rememberedTarget);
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
    </>
  );
  const plusChip = (
    <>
      <ChatTargetChip target={target} onClear={() => (talking ? closeChatTab(targetTab(talking)) : showTarget(null))} />
      <ResearchChip on={researchOn} onClear={() => setResearchOn(false)} />
    </>
  );

  const harness = state.harness;
  const model = state.model || preferredModelId(harness);

  // Chat runs Antigravity through the `agy` CLI, not the ACP server coding
  // sessions need (which Windows lacks), so it is offered when the CLI is there.
  const [agyFound, setAgyFound] = useState(false);
  useEffect(() => {
    let live = true;
    resolveAgyCliBinary().then(
      () => {
        if (!live) return;
        setAgyFound(true);
        void refreshHarnessCatalogs(["antigravity"]);
      },
      () => {
        if (live) setAgyFound(false);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  // Incord Mini is the memory engine's model: offered when the engine says it can run it.
  const [localFound, setLocalFound] = useState(false);
  useEffect(() => {
    let live = true;
    void localModelAvailable().then((found) => {
      if (live) setLocalFound(found);
    });
    return () => {
      live = false;
    };
  }, []);
  const harnessAvailable = useCallback(
    (id: HarnessId) =>
      id === "antigravity" ? agyFound : id === "local" ? localFound : isHarnessAvailable(id),
    [agyFound, localFound],
  );
  const pickModel = (next: HarnessId, nextModel: string) => {
    if (!isChatHarness(next)) return;
    reportStorage(commit((s) => ({ ...s, harness: next, model: nextModel })));
  };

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
      (activeChat?.messages ?? []).map((m): Block => {
        if (m.id === live?.id) return { id: m.id, role: m.role, text: live.text, streaming: true };
        // Its files show as a session's attachments do; their text is for the model.
        const attachments = m.files?.length ? m.files.map(({ text: _text, ...file }) => file) : undefined;
        // A message whose reply is done carries what the reply used: the turn's footer shows it.
        if (m.usage) {
          return {
            id: m.id,
            role: m.role,
            text: m.text,
            attachments,
            startedAt: m.usage.startedAt,
            durationMs: m.usage.durationMs,
            turnMetrics: usageTotal(m.usage),
            turnMetricsParts: m.usage.parts,
            turnSavings: m.usage.saved,
          };
        }
        return { id: m.id, role: m.role, text: m.text, attachments };
      }),
    [activeChat, live],
  );

  // A group other than Personal gets its own memory the first time it is open:
  // the engine registers it, and its chats saved before then move into it.
  const groupPending = pageScope.chatWindow ? groupToRegister(state) : null;
  const groupId = groupPending?.id;
  const groupName = groupPending?.name;
  /** This render's page helpers, for the registering effect, which runs once per group (not per render). */
  const groupActions = useRef<{ load: () => ChatState; save: (change: (s: ChatState) => ChatState) => void; key: string }>(
    null!,
  );
  groupActions.current = {
    load: store.load,
    save: (change) => reportStorage(commit(change)),
    key: errorKey("group-memory"),
  };
  useEffect(() => {
    if (!groupId || groupName === undefined || registering.has(groupId)) return;
    const group = { id: groupId, name: groupName };
    const page = groupActions.current;
    registering.add(group.id);
    registerGroup(page.load(), group)
      .then(({ memoryId, failed }) => {
        page.save((s) => withGroupMemoryId(s, group.id, memoryId));
        if (failed.length) {
          reportError(
            page.key,
            `Some chats stayed in Personal's memory`,
            `${failed.join(", ")} could not move into "${group.name}"'s memory. They are still kept in Personal's.`,
          );
        } else {
          clearError(page.key);
        }
      })
      .catch((reason: unknown) =>
        reportError(
          page.key,
          `Couldn't give "${group.name}" a memory of its own`,
          `${reasonText(reason)}. Its chats are not saved to memory until it has one; opening it again tries again.`,
        ),
      )
      .finally(() => registering.delete(group.id));
  }, [groupId, groupName]);

  const reportStorage = (failure: string | null) => {
    if (failure) {
      reportError(
        errorKey("local-copy"),
        "Couldn't keep a local copy of the chat",
        `${failure}. The chat is still saved in memory.`,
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
      reportError(errorKey("save-memory"), "Couldn't save the chat to memory", reasonText(reason), {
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
        "Sign in under Settings › Providers, then try again.",
      );
      return false;
    }

    let chat = activeChat;
    if (!chat) {
      const [next, created] = startChat(store.load(), text || attached[0]!.name, Date.now(), scope.idPrefix);
      reportStorage(store.save(next));
      chat = created;
      setActiveChatId(created.id);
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
    acknowledgeSend(withResearch ? "research" : "answer");

    const setReply = (next: string) =>
      commit((s) =>
        updateChat(s, chatId, (c) => ({
          ...c,
          messages: c.messages.map((m) => (m.id === reply.id ? { ...m, text: next } : m)),
        })),
      );

    void (async () => {
      // The files from the +: text read once and kept with the message, so
      // later turns see it too; images go with this turn only (`model/chatFiles.ts`).
      // Documents, images, video and audio are read on this computer first
      // (most already were, in the input box), so the model gets their text.
      const read = attached.length
        ? await readChatFiles(await readUnreadAttachments(attached), harness, HARNESS_TITLE[harness], readTextFile)
        : { files: [], images: [], refused: [] };
      if (read.refused.length) {
        reportError(
          errorKey("files"),
          read.refused.length === 1 ? "A file wasn't sent with your message" : "Some files weren't sent with your message",
          read.refused.map((r) => `${r.name}: ${r.why}`).join("\n"),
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
      const asked = modelText({ text, files: read.files });
      // A message of files alone is recalled by their names.
      const recallQuery = text || read.files.map((f) => f.name).join(", ");

      // This chat's memory topic, and what past chats remember by topic, if
      // the engine answers quickly; otherwise answer with the topic alone.
      const topic = await sessionTopicId(chatId);
      let memory: string[] = [];
      // Recall for every model: the built prompt carries it, and the local
      // model gets its top 5 on the message (`plainChatTurns`). The local
      // model was given none (the owner, 2026-10-28).
      {
        const recallTimer = new AbortController();
        const timer = window.setTimeout(() => recallTimer.abort(), RECALL_TIMEOUT_MS);
        try {
          const hits =
            scope.recall.length === 1
              ? await recallChatMemory(recallQuery, recallTimer.signal, scope.recall[0])
              : await recallAcross(recallQuery, scope.recall, recallTimer.signal);
          const recalled = await chatTopicMemory(hits, chatId);
          // Incord Mini gets the plain notes: the topic headings made it answer an older question.
          memory = local ? recalled.notes : recalled.lines;
          clearError(errorKey("recall"));
        } catch {
          notify("recall", "This reply doesn't draw on past chats", "Memory recall didn't answer in time.");
        } finally {
          window.clearTimeout(timer);
        }
      }

      let streamed = "";
      // What each step of this reply used, for the turn's usage footer (chatUsage.ts).
      const parts: TurnMetricsPart[] = [];
      const answerer = findModel(model)?.name ?? model;
      // What the web reader saved: its reading (both paths) and Research's worker calls.
      const webRead = newTally();
      let researchUsage: ResearchUsage | undefined;
      let answerMetrics: TurnMetrics | undefined;
      try {
        if (!asked.trim()) throw new Error("None of the files could be read, and the message had no words.");
        // The first reply after a start or 10 idle minutes loads the model first.
        if (local && (await localModelLoaded()) === false) {
          notify("model-start", "Starting Incord Mini on this PC", "This first reply takes about 20 seconds longer.");
        }
        // Its own empty folder: chat never runs an AI in a project or in home.
        const cwd = await chatWorkspaceDir();
        // Who looks things up (chatTools.ts): the agent with its own tools (Settings ›
        // Chat), or this machine's web reader, Research's searches and a plain reply's own (webTool.ts).
        const agentTools = loadChatAgentTools();
        const tools = chatToolPlan({
          agentTools,
          research: withResearch,
          readerInstalled: !agentTools && !local && (await webReaderAvailable()),
          toolless: local,
        });
        const reader = tools.localReader ? localWebReader : undefined;
        let findings: string | undefined;
        if (withResearch) {
          // A failed search costs the findings, not the reply: answer without
          // them, as a coding turn does (research `researchForTurn`).
          try {
            const found = await research({
              harness,
              pickedModel: model,
              question: text || asked,
              context: recentHistory(history, RESEARCH_CONTEXT_CHARS)
                .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text.trim()}`)
                .join("\n"),
              cwd,
              // This page's memory (the open group's, or the agent's or company's):
              // read before searching, every finding saved there.
              memory: { kind: "chat", scope: scope.save },
              sessionId: chatId,
              signal: controller.signal,
              timeoutMs: REPLY_TIMEOUT_MS,
              onProgress: setResearchProgress,
              onMemoryError: (message: string) =>
                reportError(errorKey("research-memory"), "Research couldn't use memory", message),
              // Searched and read on this machine when it has a reader: no model tokens.
              reader,
              // The last-30-days sources, as Settings › Research has them (research/stage.ts).
              community: { settings: loadResearchSettings() },
              // A paid web search or a connector refused (bad key, log in again, rate limit): the notice names it.
              onSourceNotice: (message: string) =>
                reportError(errorKey("research-source"), "A research source needs you", message),
            });
            parts.push(...researchParts(found.usage, found.worker.name));
            researchUsage = found.usage;
            if (found.findings.length) findings = findingsBlock(found.findings);
          } catch (reason) {
            if (controller.signal.aborted) throw reason;
            reportError(errorKey("research"), "Research failed, answering without it", reasonText(reason));
          }
          setResearchProgress({ stage: "answering" });
        }
        // One call of the picked model, its use recorded as one step. `holdSearch`:
        // the reply may be a search request (webTool.ts), not shown while it may be.
        // The local model is sent the chat as plain turns instead of a built prompt.
        // Who is asking (Settings › Profile): the built prompt's block, and Incord Mini's name to use.
        const profile = await loadProfile().catch(() => profileSnapshot());
        const owner =
          profile.status === "saved"
            ? { name: profile.profile.name, about: profile.line, dob: profile.profile.dob }
            : undefined;
        // Cut to the engine's limit of the moment: 1,024 tokens when the model
        // is on the processor, 4,096 on the GPU (localText.ts localMaxPromptTokens).
        const plainTurns = local
          ? plainChatTurns(history, asked, {
              memory,
              owner,
              news: interestHeadlines(),
              maxPromptTokens: await localMaxPromptTokens(),
            })
          : undefined;
        const ask = async (prompt: string, holdSearch: boolean): Promise<string> => {
          const meter = new MetricsMeter();
          streamed = "";
          try {
            const answer = await runHarnessTextPrompt({
              harness,
              cwd,
              model: nativeModelId(model) || undefined,
              modelSettings: state.modelSettings,
              intent: "plan",
              research: tools.agentTools,
              prompt,
              messages: plainTurns,
              attachments: read.images.length ? read.images : undefined,
              timeoutMs: REPLY_TIMEOUT_MS,
              signal: controller.signal,
              onEvent: (event: HarnessEvent) => {
                meter.onEvent(event);
                if (event.type === "message.delta") {
                  streamed += event.text;
                  if (!holdSearch || !mayBeSearchRequest(streamed)) setLive({ id: reply.id, text: streamed });
                }
              },
            });
            return answer.trim() ? answer : streamed;
          } finally {
            answerMetrics = meter.total;
            parts.push(modelPart(`Answer · ${answerer}`, answerMetrics));
          }
        };
        // As the engine's own hooks put it for its agents.
        const who = profileBlock(profile);
        const prompt = {
          history,
          message: asked,
          memory,
          topic,
          who,
          instructions: scope.instructions,
          agentTools: tools.agentTools,
          // Only when this reply really has the news source's tools (chatTools.ts chatNewsTools).
          newsSource: chatNewsTools({ harness, agentTools: tools.agentTools, sources: loadMcpSources() }).length > 0,
        };
        // A plain reply may search the web itself, on this machine; Research plans its own searches.
        const webTool = tools.webTool;
        let said = await ask(
          buildChatPrompt({ ...prompt, findings, tools: webTool ? WEB_TOOL_RULES : undefined }),
          webTool,
        );
        const searches = webTool && reader ? searchRequests(said) : null;
        if (searches && reader) {
          parts[parts.length - 1] = { ...parts[parts.length - 1]!, label: `Deciding to search the web · ${answerer}` };
          setLive({ id: reply.id, text: "" });
          const progress = (done: number) =>
            setResearchProgress({ stage: "researching", worker: LOCAL_READER_NAME, tasks: searches, done });
          progress(0);
          const searched = await runSearches(searches, text, reader, progress, webRead);
          parts.push({ label: `Searching and reading the web · ${LOCAL_READER_NAME}`, note: READER_NOTE });
          setResearchProgress({ stage: "answering" });
          said = await ask(buildChatPrompt({ ...prompt, findings: findingsBlock(searched) }), false);
        }
        setReply(said);
        clearError(errorKey("reply"));
        // Chat answers through its own call, not a session turn, so it is
        // read aloud here (when the owner turned that on).
        void readReplyAloud({ from: "chat", reply: said, harness, cwd }).catch(() => undefined);
      } catch (reason) {
        if (controller.signal.aborted) {
          setReply(streamed ? `${streamed}\n\n${STOPPED_MARK}` : STOPPED_MARK);
        } else {
          setReply(streamed);
          reportError(errorKey("reply"), "No reply", reasonText(reason));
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
          const saved = researchUsage?.read
            ? readingSavings({
                read: researchUsage.read,
                answer: answerMetrics,
                calls: researchUsage.tasks,
                perCall: researchUsage.planning,
              })
            : readingSavings({ read: webRead, answer: answerMetrics });
          const usage: ChatUsage = { startedAt: now, durationMs: Date.now() - now, parts, ...(saved ? { saved } : {}) };
          // An empty reply (a failure before any text) is not a turn worth keeping.
          const cleaned = {
            ...latest,
            messages: latest.messages
              .filter((m) => m.text.trim() || (m.role === "user" && m.files?.length))
              .map((m) => (m.id === user.id && parts.length ? { ...m, usage } : m)),
          };
          reportStorage(commit((s) => updateChat(s, chatId, () => cleaned)));
          void saveToMemory(cleaned);
        }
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
      reportError(errorKey("open"), "Couldn't open that chat from memory", reasonText(reason));
    }
  };

  // Other devices hear of a rename or delete by the chat stream (`model/chatStream.ts`).
  const tellOtherDevices = (sent: Promise<void>) =>
    sent.then(
      () => clearError(errorKey("sync")),
      (reason: unknown) => reportError(errorKey("sync"), "Your other devices didn't get this change", reasonText(reason)),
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
            reportError(errorKey("delete"), "Removed here, but memory still has it", reasonText(reason)),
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
            `${failed.join(", ")} moved to Personal, but their memory could not; it is still kept in "${name}"'s.`,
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
          reportError(errorKey("group-memory"), "Couldn't rename the group's memory", reasonText(reason)),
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
              <ChatTabs tabs={tabs} shown={shownTab} titleOf={titleOf} onShow={showTab} onClose={closeChatTab} />
              {/* No list beside the chat to head: the row stays in the bar. */}
              {listActions && !listEdge ? <WorkspaceTitleActions {...listActions} /> : null}
            </>,
            tabSlot,
          )
        : null}
      {split.scrim}
      <ChatSidebar
        ref={setListEl}
        top={split.beside ? undefined : workspacePicker}
        className={split.listClass}
        chats={sidebarChats}
        activeChatId={activeChatId}
        onNewChat={() => {
          newChatTab();
          setProfileDismissed(false);
          split.showDetail();
        }}
        onOpenChat={(id) => {
          split.showDetail();
          setProfileDismissed(false);
          showTab(id);
        }}
        onRenameChat={renameChat}
        onDeleteChat={deleteChat}
      />

      {scope.chatWindow && target?.kind === "proxy" ? (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Conversation with the proxy">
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
          />
        </section>
      ) : null}

      {scope.chatWindow && target?.kind === "team" ? (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Conversation with your team">
          <TeamChat
            harness={harness}
            model={model}
            modelSettings={state.modelSettings}
            onModelChange={pickModel}
            onModelSettingsChange={(settings) => reportStorage(commit((s) => ({ ...s, modelSettings: settings })))}
            plusMenu={plusMenu}
            plusChip={plusChip}
          />
        </section>
      ) : null}

      {/* Hidden, not unmounted, while the proxy or the team is shown: a reply still streaming keeps going, and the chat is where it was on the way back. */}
      <section
        className={`min-h-0 min-w-0 flex-1 flex-col ${scope.chatWindow && target ? "hidden" : "flex"}`}
        aria-label="Conversation"
      >
        <div className="min-h-0 flex-1">
          {activeChat ? (
            <AgentTranscript
              blocks={blocks}
              busy={busy}
              // The web search and Research steps, on the reply's own live line.
              liveStatus={
                busy && researchProgress
                  ? researchStatus(researchProgress, findModel(model)?.name ?? model)
                  : undefined
              }
              cwd="~"
              harness={harness}
              model={model}
              modelSettings={state.modelSettings}
            />
          ) : (
            <div className="grid h-full place-items-center px-6">
              <div className="max-w-md text-center">
                <h1 className="text-[20px] font-semibold text-content">{scope.heading}</h1>
                <p className="mt-2 text-[12.5px] leading-relaxed text-content/45">{scope.blurb}</p>
              </div>
            </div>
          )}
        </div>

        {profile.status === "none" && !profileDismissed ? (
          <div className="shrink-0 px-3 pb-2">
            <ProfileCard onClose={() => setProfileDismissed(true)} onSaved={() => setProfileDismissed(false)} />
          </div>
        ) : null}

        <div className="shrink-0 p-1.5 pt-0">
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
            placeholder={activeChat ? "Reply…" : scope.placeholder}
            inputAriaLabel={scope.placeholder.replace(/…$/, "")}
            allowedModelHarnesses={CHAT_HARNESSES}
            modelHarnessAvailable={harnessAvailable}
            busy={busy}
            allowBusySubmit={false}
            onStop={() => abort.current?.abort()}
            onFocus={() => undefined}
            onCwdChange={() => undefined}
            onModelChange={pickModel}
            onModelSettingsChange={(settings) => reportStorage(commit((s) => ({ ...s, modelSettings: settings })))}
            onRuntimeModeChange={() => undefined}
            onSubmit={(text, files) => send(text, files)}
            // Every chat's + adds files; the Chat window's also picks who to talk to.
            plusMenu={scope.chatWindow ? plusMenu : () => null}
            plusLabel={scope.chatWindow ? "Add files or choose who to talk to" : "Add files"}
            plusChip={scope.chatWindow ? plusChip : undefined}
          />
        </div>
      </section>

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
