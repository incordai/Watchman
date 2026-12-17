// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WATCHMAN_OPERATOR_ACTIONS,
  normalizeWatchmanSurface,
  registerWatchmanOperatorUI,
  type WatchmanOperatorUI,
} from "./watchmanOperatorBridge";
import { handleAgentApp, type AgentAppHost } from "./agentApp";
import { callIncuTool, tryFastIncuPlan } from "../../chat/model/incuClient";
import type { Session } from "../../sessions/model/session";

function makeMockUI() {
  const calls: string[] = [];
  const ui: WatchmanOperatorUI = {
    getState: () => ({
      activeSurface: "chat",
      projectCwd: "/tmp/demo",
      openSessionsCount: 2,
      settingsOpen: false,
      notesOpen: false,
      memoryOpen: false,
      chatOpen: true,
      networkOpen: false,
      inboxOpen: false,
      automationsOpen: false,
      designOpen: false,
      searchOpen: false,
      availableActions: WATCHMAN_OPERATOR_ACTIONS,
    }),
    openChat: () => calls.push("chat"),
    openWorkspace: () => calls.push("workspace"),
    openNotes: () => calls.push("notes"),
    openMemory: () => calls.push("memory"),
    openNetwork: () => calls.push("network"),
    openInbox: () => calls.push("inbox"),
    openSearch: () => calls.push("search"),
    openAutomations: () => calls.push("automations"),
    openDesign: () => calls.push("design"),
    openSettings: (sec) => calls.push(`settings:${sec ?? "default"}`),
    toggleTerminal: () => calls.push("terminal"),
    openCommandPalette: () => calls.push("palette"),
    openSession: async (id) => {
      calls.push(`session:${id}`);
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
});
