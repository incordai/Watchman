// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { registerWatchmanOperatorUI } from "../../agent-app/model/watchmanOperatorBridge";
import {
  BUILTIN_SPATIAL_TILES,
  closeSpatialHud,
  getSpatialHudUiState,
  isSpatialHudOpenVoicePhrase,
  openSpatialHud,
  resolveSubActionsForTile,
  tryHandleSpatialHudVoice,
} from "./spatialHudCatalog";

afterEach(() => {
  closeSpatialHud();
  registerWatchmanOperatorUI(null);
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
});
