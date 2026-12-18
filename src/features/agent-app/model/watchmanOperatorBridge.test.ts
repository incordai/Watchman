// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WATCHMAN_CHAT_SWITCH_MODEL_EVENT,
  WATCHMAN_OPERATOR_ACTIONS,
  clearPendingChatModelAccountChoice,
  normalizeWatchmanSurface,
  registerWatchmanOperatorUI,
  type WatchmanChatSwitchModelEventDetail,
  type WatchmanOperatorSessionEntry,
  type WatchmanOperatorUI,
} from "./watchmanOperatorBridge";
import { handleAgentApp, type AgentAppHost } from "./agentApp";
import {
  callIncuTool,
  tryFastIncuPlan,
} from "../../chat/model/incuClient";
import {
  newProviderAccount,
  removeProviderAccount,
  saveProviderAccount,
  selectedProviderAccountId,
} from "../../providers/model/providerAccounts";
import {
  clearAllPendingDisambiguations,
  resolveOptionDisambiguationReply,
  tryOpenWatchmanSessionByVoice,
} from "../../chat/model/optionDisambiguation";
import {
  extractDocumentTitleFromPromptOrBody,
  fetchPersonalContextWithData,
  isDocumentDraftRequest,
} from "../../chat/model/personalTools";
import type { Session } from "../../sessions/model/session";

function makeMockUI(opts?: {
  stuckOnChat?: boolean;
  sessions?: WatchmanOperatorSessionEntry[];
}) {
  const calls: string[] = [];
  let activeSurface = "chat";
  const setSurface = (next: string) => {
    if (!opts?.stuckOnChat) activeSurface = next;
  };
  const ui: WatchmanOperatorUI = {
    getState: () => ({
      activeSurface,
      projectCwd: "/tmp/demo",
      openSessionsCount: 2,
      settingsOpen: activeSurface === "settings",
      notesOpen: activeSurface === "notes",
      memoryOpen: activeSurface === "memory",
      chatOpen: activeSurface === "chat",
      networkOpen: activeSurface === "network",
      inboxOpen: activeSurface === "inbox",
      automationsOpen: activeSurface === "automations",
      designOpen: activeSurface === "design",
      searchOpen: activeSurface === "search",
      availableActions: WATCHMAN_OPERATOR_ACTIONS,
    }),
    openChat: () => {
      calls.push("chat");
      setSurface("chat");
    },
    openWorkspace: () => {
      calls.push("workspace");
      setSurface("workspace");
    },
    openNotes: () => {
      calls.push("notes");
      setSurface("notes");
    },
    openMemory: () => {
      calls.push("memory");
      setSurface("memory");
    },
    openNetwork: () => {
      calls.push("network");
      setSurface("network");
    },
    openInbox: () => {
      calls.push("inbox");
      setSurface("inbox");
    },
    openSearch: () => {
      calls.push("search");
      setSurface("search");
    },
    openAutomations: () => {
      calls.push("automations");
      setSurface("automations");
    },
    openDesign: () => {
      calls.push("design");
      setSurface("design");
    },
    openSettings: (sec) => {
      calls.push(`settings:${sec ?? "default"}`);
      setSurface("settings");
    },
    toggleTerminal: () => calls.push("terminal"),
    openCommandPalette: () => calls.push("palette"),
    openSession: async (id) => {
      calls.push(`session:${id}`);
      setSurface("workspace");
    },
    listProjectSessions: async (query?: string) => {
      const all = opts?.sessions ?? [];
      if (!query?.trim()) return all;
      const q = query.trim().toLowerCase();
      return all.filter((s) => `${s.project} ${s.title} ${s.cwd}`.toLowerCase().includes(q));
    },
  };
  return { ui, calls };
}

const dummySession = {
  id: "s1",
  title: "Test",
  cwd: "/tmp/demo",
  harness: "claude",
  model: "claude-sonnet",
  runtimeMode: "default",
  blocks: [],
  busy: false,
} as unknown as Session;

const dummyHost = {} as unknown as AgentAppHost;

afterEach(() => {
  registerWatchmanOperatorUI(null);
  clearAllPendingDisambiguations();
  vi.restoreAllMocks();
});

describe("Watchman App Operator & Incu connection", () => {
  it("normalizes surface aliases cleanly", () => {
    expect(normalizeWatchmanSurface("Memory Graph")).toBe("graph");
    expect(normalizeWatchmanSurface("Hang Live")).toBe("live");
    expect(normalizeWatchmanSurface("Pages")).toBe("notes");
    expect(normalizeWatchmanSurface("Team Chat")).toBe("network");
    expect(normalizeWatchmanSurface("Preferences")).toBe("settings");
  });

  it("handles app.state, app.navigate, graph.open, and sessions.open through handleAgentApp", async () => {
    const { ui, calls } = makeMockUI();
    registerWatchmanOperatorUI(ui);

    const state = (await handleAgentApp(dummySession, "r1", "app.state", {}, dummyHost)) as {
      activeSurface: string;
      availableActions: string[];
    };
    expect(state.activeSurface).toBe("chat");
    expect(state.availableActions).toContain("notes.surgical_edit");
    expect(state.availableActions).toContain("graph.open");
    expect(state.availableActions).toContain("whiteboard.open");

    await handleAgentApp(
      dummySession,
      "r2",
      "app.navigate",
      { surface: "settings", section: "voice" },
      dummyHost,
    );
    await handleAgentApp(dummySession, "r3", "graph.open", { layout: "3d" }, dummyHost);
    await handleAgentApp(dummySession, "r4", "sessions.open", { sessionId: "sess-42" }, dummyHost);

    expect(calls).toEqual(["settings:voice", "memory", "session:sess-42"]);
  });

  it("routes incu callIncuTool watchman_operator and open_app('Watchman Settings') directly into Watchman Operator", async () => {
    const { ui, calls } = makeMockUI();
    registerWatchmanOperatorUI(ui);

    const res1 = await callIncuTool("watchman_operator", {
      action: "app.navigate",
      input: { surface: "notes" },
    });
    expect(res1.ok).toBe(true);

    const res2 = await callIncuTool("open_app", { name: "Watchman Settings" });
    expect(res2.ok).toBe(true);

    const res3 = await tryFastIncuPlan("open memory graph");
    expect(res3.matched).toBe(true);
    expect(res3.ok).toBe(true);

    expect(calls).toEqual(["notes", "settings:default", "memory"]);
  });

  it("opens a project's saved old session by name with closed-loop verification, or offers Option A/B/C when multiple exist", async () => {
    const invedaSessions: WatchmanOperatorSessionEntry[] = [
      {
        id: "inv-2",
        title: "NSE Chart & Scanner API",
        cwd: "/Users/me/inveda",
        project: "inveda",
        updatedAt: Date.UTC(2026, 11, 16),
        open: false,
      },
      {
        id: "inv-1",
        title: "Portfolio Risk Engine",
        cwd: "/Users/me/inveda",
        project: "inveda",
        updatedAt: Date.UTC(2026, 11, 10),
        open: false,
      },
    ];

    // Single match -> opens directly and verifies transition out of Chat into Workspace
    const single = makeMockUI({ sessions: [invedaSessions[0]!] });
    registerWatchmanOperatorUI(single.ui);
    const direct = await tryOpenWatchmanSessionByVoice({
      chatId: "chat-inv",
      userText: "open the old satio of inveda project",
    });
    expect(direct.matched).toBe(true);
    expect(direct.ok).toBe(true);
    expect(direct.reply).toContain("NSE Chart & Scanner API");
    expect(single.calls).toEqual(["session:inv-2"]);

    // Multiple matches -> offers Option A / Option B and opens chosen session on "open b"
    const multi = makeMockUI({ sessions: invedaSessions });
    registerWatchmanOperatorUI(multi.ui);
    const offered = await tryOpenWatchmanSessionByVoice({
      chatId: "chat-inv",
      userText: "open the old session of inveda project",
    });
    expect(offered.matched).toBe(true);
    expect(offered.ok).toBe(true);
    expect(offered.reply).toContain("**Option A**: NSE Chart & Scanner API");
    expect(offered.reply).toContain("**Option B**: Portfolio Risk Engine");

    const picked = await resolveOptionDisambiguationReply({
      chatId: "chat-inv",
      userText: "open b",
    });
    expect(picked.kind).toBe("executed");
    if (picked.kind === "executed") {
      expect(picked.ok).toBe(true);
      expect(picked.reply).toContain("Portfolio Risk Engine");
    }
    expect(multi.calls).toEqual(["session:inv-1"]);
  });

  it("retries once and reports an honest failure if Watchman stays stuck on Chat instead of switching to Workspace", async () => {
    const stuck = makeMockUI({
      stuckOnChat: true,
      sessions: [
        {
          id: "inv-99",
          title: "Inveda Research",
          cwd: "/Users/me/inveda",
          project: "inveda",
          updatedAt: Date.UTC(2026, 11, 15),
          open: false,
        },
      ],
    });
    registerWatchmanOperatorUI(stuck.ui);

    const res = await tryOpenWatchmanSessionByVoice({
      chatId: "chat-stuck",
      userText: "open the old session of inveda project",
    });
    expect(res.matched).toBe(true);
    expect(res.ok).toBe(false);
    expect(res.reply).toContain('stayed on "chat"');
    // Confirmed initial attempt + 1 retry (openWorkspace + openSession)
    expect(stuck.calls).toEqual(["session:inv-99", "workspace", "session:inv-99"]);
  });

  it("detects document/page draft requests (including typos) and injects notes.create_explainer tool instructions", async () => {
    expect(isDocumentDraftRequest("draft a dacument about our Q1 launch plan")).toBe(true);
    expect(isDocumentDraftRequest("write an explainer page for Watchman architecture")).toBe(true);
    expect(isDocumentDraftRequest("draft a tweet about AI")).toBe(false);

    const ctx = await fetchPersonalContextWithData("draft a dacument about our Q1 launch plan");
    expect(ctx.block).toContain("notes.create_explainer");
    expect(ctx.block).toContain("notes.surgical_edit");
    expect(extractDocumentTitleFromPromptOrBody("draft a document about Q1 launch plan", "# Q1 Launch Plan\n\nSummary")).toBe(
      "Q1 Launch Plan",
    );
  });

  it("Watchman Operator chat.switch_model asks which account when multiple accounts exist, then switches model & account on reply", async () => {
    clearPendingChatModelAccountChoice();
    const xyz = newProviderAccount("codex", "XYZ Work");
    saveProviderAccount(xyz);
    const events: WatchmanChatSwitchModelEventDetail[] = [];
    const onSwitch = (ev: Event) => {
      events.push((ev as CustomEvent<WatchmanChatSwitchModelEventDetail>).detail);
    };
    window.addEventListener(WATCHMAN_CHAT_SWITCH_MODEL_EVENT, onSwitch);
    try {
      // Turn 1 (Voice / Chat): "change to codex model" -> detects 2 Codex accounts -> asks user which account!
      const ask = await tryFastIncuPlan("change to codex model");
      expect(ask.matched).toBe(true);
      expect(ask.ok).toBe(true);
      expect(ask.reply).toContain("Which Codex account do you want to use?");
      expect(ask.reply).toContain("Option A: Default account");
      expect(ask.reply).toContain("Option B: XYZ Work");
      expect(events).toHaveLength(0);

      // Turn 2 (Voice / Chat): user replies "xyz account" -> immediately switches account & emits live chat model switch!
      const done = await tryFastIncuPlan("xyz account");
      expect(done.matched).toBe(true);
      expect(done.ok).toBe(true);
      expect(done.reply).toContain("Switched chat to Codex");
      expect(done.reply).toContain("XYZ Work");
      expect(selectedProviderAccountId("codex", undefined)).toBe(xyz.id);
      expect(events).toHaveLength(1);
      expect(events[0]!.harness).toBe("codex");
      expect(events[0]!.accountId).toBe(xyz.id);

      // Operator tool call directly (`watchman_switch_chat_model` with explicit account) works in 1 shot!
      const direct = await callIncuTool("watchman_switch_chat_model", {
        provider: "codex",
        account: "Default account",
      });
      expect(direct.ok).toBe(true);
      expect(selectedProviderAccountId("codex", undefined)).toBe("default");

      // STT phonetic/typo variants — including real Mac Whisper transcripts ("Can you change the model to codeex?")
      for (const variant of [
        "Can you change the model to codeex?",
        "Can you flip the AI model to coodex please?",
        "change moder to codex",
        "switch model to coddex",
        "change to chat chpt",
        "switch to chatgpt",
        "use gpt",
      ]) {
        clearPendingChatModelAccountChoice();
        const res = await tryFastIncuPlan(variant);
        expect(res.matched, variant).toBe(true);
        expect(res.ok, variant).toBe(true);
        expect(res.reply, variant).toContain("Which Codex account do you want to use?");
      }

      // All other agents (Grok / Gork, Hermes, Incode, Cursor, OpenCode) resolve cleanly too!
      clearPendingChatModelAccountChoice();
      const gorkRes = await tryFastIncuPlan("change model to gork");
      expect(gorkRes.matched).toBe(true);
      expect(gorkRes.ok).toBe(true);
      expect(gorkRes.reply).toContain("Grok");
    } finally {
      window.removeEventListener(WATCHMAN_CHAT_SWITCH_MODEL_EVENT, onSwitch);
      removeProviderAccount("codex", xyz.id);
      clearPendingChatModelAccountChoice();
    }
  });

  it("Watchman Operator switches EVERY tab/surface via natural voice/chat phrasings (including 'Can you change the tab to memory?')", async () => {
    const { ui, calls } = makeMockUI();
    registerWatchmanOperatorUI(ui);

    const cases: Array<{ phrase: string; expectedCall: string }> = [
      { phrase: "Can you change the tab to memory?", expectedCall: "memory" },
      { phrase: "open memory insights", expectedCall: "memory" },
      { phrase: "open memory topics", expectedCall: "memory" },
      { phrase: "open tool records", expectedCall: "memory" },
      { phrase: "open memory graph", expectedCall: "memory" },
      { phrase: "open notepad", expectedCall: "notes" },
      { phrase: "open notemap", expectedCall: "notes" },
      { phrase: "switch to notes", expectedCall: "notes" },
      { phrase: "open pages", expectedCall: "notes" },
      { phrase: "switch the tab to inbox", expectedCall: "inbox" },
      { phrase: "open inbox", expectedCall: "inbox" },
      { phrase: "go to projects", expectedCall: "workspace" },
      { phrase: "switch to coding tab", expectedCall: "workspace" },
      { phrase: "open station", expectedCall: "workspace" },
      { phrase: "switch tab to design", expectedCall: "design" },
      { phrase: "open automations", expectedCall: "automations" },
      { phrase: "open search", expectedCall: "search" },
      { phrase: "switch to team", expectedCall: "network" },
      { phrase: "open hang live", expectedCall: "network" },
      { phrase: "open voice settings", expectedCall: "settings:voice" },
      { phrase: "open gestures settings", expectedCall: "settings:gestures" },
      { phrase: "open local models settings", expectedCall: "settings:local-models" },
      { phrase: "open user dna", expectedCall: "settings:dna" },
      { phrase: "open connectors", expectedCall: "settings:connectors" },
      { phrase: "open keybindings", expectedCall: "settings:keybindings" },
      { phrase: "open command palette", expectedCall: "palette" },
      { phrase: "toggle terminal", expectedCall: "terminal" },
      { phrase: "switch tab to chat", expectedCall: "chat" },
    ];

    for (const c of cases) {
      calls.length = 0;
      const res = await tryFastIncuPlan(c.phrase);
      expect(res.matched, c.phrase).toBe(true);
      expect(res.ok, `${c.phrase}: ${res.reply}`).toBe(true);
      expect(calls, c.phrase).toContain(c.expectedCall);
    }
  });
});
