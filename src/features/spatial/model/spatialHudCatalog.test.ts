// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { registerWatchmanOperatorUI } from "../../agent-app/model/watchmanOperatorBridge";
import {
  BUILTIN_SPATIAL_TILES,
  closeSpatialHud,
  executeSpatialTile,
  executeSpatialTileMainPage,
  getSpatialHudUiState,
  isGestureToggleVoicePhrase,
  isSpatialHudOpenVoicePhrase,
  loadSpatialHudPrefs,
  matchGestureToggleVoicePhrase,
  openSpatialHud,
  registerSpatialHudCommandHandler,
  resolveSubActionsForTile,
  saveSpatialHudPrefs,
  setSpatialIncuTestInvoker,
  splitSpatialVoiceCommands,
  tryHandleSpatialHudVoice,
  type SpatialHudCommand,
} from "./spatialHudCatalog";

afterEach(() => {
  closeSpatialHud();
  registerWatchmanOperatorUI(null);
  setSpatialIncuTestInvoker(null);
});

describe("Module 2 — Unified Spatial Air-Menu (Gesture + Voice + Sub-Menus)", () => {
  it("recognizes voice commands to open the menu ('show menu', 'open items', 'open air menu')", async () => {
    expect(isSpatialHudOpenVoicePhrase("show menu")).toBe(true);
    expect(isSpatialHudOpenVoicePhrase("open items")).toBe(true);
    expect(isSpatialHudOpenVoicePhrase("Hey Uma, open air menu")).toBe(true);
    expect(isSpatialHudOpenVoicePhrase("fix the auth bug")).toBe(false);

    const res = await tryHandleSpatialHudVoice("open items");
    expect(res.handled).toBe(true);
    expect(getSpatialHudUiState().open).toBe(true);
    expect(getSpatialHudUiState().activeSubmenuTileId).toBeNull();
  });

  it("drills into X sub-menu (Post / Search / Home / Notifications) and back via voice or tile trigger", async () => {
    openSpatialHud();
    const toX = await tryHandleSpatialHudVoice("open x");
    expect(toX.handled).toBe(true);
    expect(getSpatialHudUiState().activeSubmenuTileId).toBe("x");

    const xTile = BUILTIN_SPATIAL_TILES.find((t) => t.id === "x")!;
    const xSubs = resolveSubActionsForTile(xTile);
    expect(xSubs.map((s) => s.label)).toContain("Create Post");
    expect(xSubs.map((s) => s.label)).toContain("Search X");

    const back = await tryHandleSpatialHudVoice("back");
    expect(back.handled).toBe(true);
    expect(getSpatialHudUiState().activeSubmenuTileId).toBeNull();
  });

  it("dynamically populates the Projects sub-menu from Watchman's real projects and switches project on Option A", async () => {
    const selectProject = vi.fn();
    const openWorkspace = vi.fn();
    registerWatchmanOperatorUI({
      getState: () => ({
        activeSurface: "chat",
        projectCwd: "/Users/test/watchman",
        openSessionsCount: 1,
        settingsOpen: false,
        notesOpen: false,
        memoryOpen: false,
        chatOpen: true,
        networkOpen: false,
        inboxOpen: false,
        automationsOpen: false,
        designOpen: false,
        searchOpen: false,
        availableActions: [],
      }),
      openChat: vi.fn(),
      openWorkspace,
      openNotes: vi.fn(),
      openMemory: vi.fn(),
      openNetwork: vi.fn(),
      openInbox: vi.fn(),
      openSearch: vi.fn(),
      openAutomations: vi.fn(),
      openDesign: vi.fn(),
      openSettings: vi.fn(),
      toggleTerminal: vi.fn(),
      openCommandPalette: vi.fn(),
      openSession: vi.fn(async () => undefined),
      selectProject,
      listProjects: () => [
        { cwd: "/Users/test/Desktop/Projects/watchman", name: "watchman" },
        { cwd: "/Users/test/Desktop/Projects/inveda", name: "inveda" },
      ],
    });

    openSpatialHud();
    const toProjects = await tryHandleSpatialHudVoice("projects");
    expect(toProjects.handled).toBe(true);
    expect(getSpatialHudUiState().activeSubmenuTileId).toBe("projects");

    const pickB = await tryHandleSpatialHudVoice("option B");
    expect(pickB.handled).toBe(true);
    expect(selectProject).toHaveBeenCalledWith("/Users/test/Desktop/Projects/inveda");
    expect(openWorkspace).toHaveBeenCalled();
    expect(getSpatialHudUiState().open).toBe(false);
  });

  it("routes voice 'close', 'minimize app', 'yes', 'no', and 'cancel' through the Air-HUD command bus", async () => {
    const received: SpatialHudCommand[] = [];
    const unreg = registerSpatialHudCommandHandler((cmd) => {
      received.push(cmd);
      return { handled: true, summary: `handled:${cmd}` };
    });
    try {
      openSpatialHud();
      expect((await tryHandleSpatialHudVoice("close")).summary).toBe("handled:close");
      expect((await tryHandleSpatialHudVoice("no")).summary).toBe("handled:cycle_no");
      expect((await tryHandleSpatialHudVoice("next")).summary).toBe("handled:cycle_no");
      expect((await tryHandleSpatialHudVoice("yes")).summary).toBe("handled:confirm_yes");
      expect((await tryHandleSpatialHudVoice("minimize last app")).summary).toBe("handled:minimize_last");
      expect((await tryHandleSpatialHudVoice("four corners")).summary).toBe("handled:dashboard_4corners");
      expect((await tryHandleSpatialHudVoice("clear corners")).summary).toBe("handled:clear_corners");
      expect((await tryHandleSpatialHudVoice("cancel")).summary).toBe("handled:cancel_mode");
      // Punctuated STT transcripts ("Open chat.", "Open X.", "Pass.") must match cleanly!
      expect((await tryHandleSpatialHudVoice("Open chat.")).handled).toBe(true);
      expect(getSpatialHudUiState().activeSubmenuTileId).toBe("chat");
      expect((await tryHandleSpatialHudVoice("Pass.")).summary).toBe("handled:exit_submenu");
      expect((await tryHandleSpatialHudVoice("Open X.")).handled).toBe(true);
      expect(getSpatialHudUiState().activeSubmenuTileId).toBe("x");
      expect((await tryHandleSpatialHudVoice("Pass.")).summary).toBe("handled:exit_submenu");
      // Local STT frequently transcribes spoken "X" as "Ex."
      expect((await tryHandleSpatialHudVoice("Ex.")).handled).toBe(true);
      expect(getSpatialHudUiState().activeSubmenuTileId).toBe("x");
      expect((await tryHandleSpatialHudVoice("Stop.")).summary).toBe("handled:stop_speech");
      expect((await tryHandleSpatialHudVoice("Go back.")).summary).toBe("handled:go_back");
      expect((await tryHandleSpatialHudVoice("Close X.")).summary).toBe("handled:close_named_app");
      expect(received).toEqual([
        "close",
        "cycle_no",
        "cycle_no",
        "confirm_yes",
        "minimize_last",
        "dashboard_4corners",
        "clear_corners",
        "cancel_mode",
        "exit_submenu",
        "exit_submenu",
        "stop_speech",
        "go_back",
        "close_named_app",
      ]);
    } finally {
      unreg();
    }
  });

  it("opens native desktop app first when installed, and falls back to browser URL when not installed", async () => {
    const chatgptTile = BUILTIN_SPATIAL_TILES.find((t) => t.id === "chatgpt")!;
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];

    // Case 1: Desktop app installed -> launches native app via open_app({ name }) and never opens browser
    setSpatialIncuTestInvoker(async (tool, args) => {
      calls.push({ tool, args });
      return { ok: true };
    });
    const nativeRes = await executeSpatialTile(chatgptTile);
    expect(nativeRes.ok).toBe(true);
    expect(calls).toEqual([{ tool: "open_app", args: { name: "ChatGPT" } }]);

    // Case 2: Desktop app NOT installed (isError: true) -> automatically opens browser fallback URL
    calls.length = 0;
    setSpatialIncuTestInvoker(async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "open_app") return { ok: true, isError: true };
      return { ok: true };
    });
    const webRes = await executeSpatialTile(chatgptTile);
    expect(webRes.ok).toBe(true);
    expect(calls).toEqual([
      { tool: "open_app", args: { name: "ChatGPT" } },
      { tool: "open_url", args: { url: "https://chatgpt.com" } },
    ]);
  });

  it("turns hand gestures OFF and ON via natural voice phrases ('close gesture', 'voice only', 'turn off gestures', 'turn on gestures')", async () => {
    saveSpatialHudPrefs({ gestureWakeEnabled: true });
    for (const phrase of [
      "close gesture",
      "close gestures",
      "stop gesture",
      "turn off hand gestures",
      "gesture off",
      "disable gestures",
      "no gestures",
      "voice only",
      "switch to voice only mode",
      "Hey Uma, close gesture.",
    ]) {
      expect(matchGestureToggleVoicePhrase(phrase)).toBe("off");
      expect(isGestureToggleVoicePhrase(phrase)).toBe(true);
    }

    const offRes = await tryHandleSpatialHudVoice("Hey Uma, voice only mode.");
    expect(offRes.handled).toBe(true);
    expect(loadSpatialHudPrefs().gestureWakeEnabled).toBe(false);

    for (const phrase of [
      "turn on gestures",
      "gesture on",
      "enable hand gestures",
      "start gesture",
      "resume gestures",
    ]) {
      expect(matchGestureToggleVoicePhrase(phrase)).toBe("on");
    }

    const onRes = await tryHandleSpatialHudVoice("turn on gestures");
    expect(onRes.handled).toBe(true);
    expect(loadSpatialHudPrefs().gestureWakeEnabled).toBe(true);
  });

  it("Pinch-Drag-to-Center opens the app main page directly (native app first, browser fallback)", async () => {
    const xTile = BUILTIN_SPATIAL_TILES.find((t) => t.id === "x")!;
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    setSpatialIncuTestInvoker(async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "open_app") return { ok: true, isError: true };
      return { ok: true };
    });

    const res = await executeSpatialTileMainPage(xTile);
    expect(res.ok).toBe(true);
    expect(calls).toEqual([
      { tool: "open_app", args: { name: "X" } },
      { tool: "open_url", args: { url: "https://x.com/home" } },
    ]);
  });

  it("chains multi-task voice commands ('open menu open x open music', 'open x and open instagram')", async () => {
    expect(splitSpatialVoiceCommands("open menu open x open music")).toEqual([
      "open menu",
      "open x",
      "open music",
    ]);
    expect(isSpatialHudOpenVoicePhrase("open menu open x open music")).toBe(true);

    const chained = await tryHandleSpatialHudVoice("open menu open x open music");
    expect(chained.handled).toBe(true);
    expect(getSpatialHudUiState().open).toBe(true);
    // All steps executed sequentially: Air Menu opened -> X opened -> Spotify (music) opened!
    expect(chained.summary).toContain("Opened Spatial Air-Menu");
    expect(chained.summary).toContain("X (Twitter)");
    expect(chained.summary).toContain("Spotify");
    expect(getSpatialHudUiState().activeSubmenuTileId).toBe("spotify");
  });
});
