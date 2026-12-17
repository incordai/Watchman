// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { registerWatchmanOperatorUI } from "../../agent-app/model/watchmanOperatorBridge";
import { closeSpatialHud, getSpatialHudUiState } from "./spatialHudCatalog";
import {
  configureSpatialTourDeps,
  getSpatialTourState,
  isSpatialTourStartPhrase,
  resetSpatialTourForTest,
  tryHandleSpatialTourVoice,
} from "./spatialVoiceTour";

afterEach(() => {
  resetSpatialTourForTest();
  closeSpatialHud();
  registerWatchmanOperatorUI(null);
});

describe("Module 2 — Guided Spatial Voice Briefing ('Move With Sound' Tour)", () => {
  it("moves icon-to-icon with 'pass', reads real projects, emails, and live BTC/X pulse, and executes voice actions", async () => {
    const spoken: string[] = [];
    const chimes = vi.fn();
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
        { cwd: "/Users/test/watchman", name: "watchman" },
        { cwd: "/Users/test/inveda", name: "inveda" },
      ],
    });

    configureSpatialTourDeps({
      speakText: (t) => spoken.push(t),
      stopSpeech: vi.fn(),
      playStepChime: chimes,
      listEmails: async () => [
        {
          provider: "email",
          kind: "email",
          id: "address|conn1|msg1",
          identifier: "me@example.com",
          number: 0,
          title: "Launch checklist",
          url: "",
          state: "open",
          updatedAt: new Date().toISOString(),
          labels: [],
          assignees: [{ login: "Alex" }],
          draft: false,
          repo: "me@example.com",
          teamName: "gmail",
          projectPath: "",
        },
      ],
      openEmail: async () => ({
        from: "Alex",
        subject: "Launch checklist",
        text: "Everything looks ready for tomorrow morning.",
      }),
      fetchBtcPulse: async () => ({ usd: 84200, change24h: -2.4 }),
    });

    expect(isSpatialTourStartPhrase("brief me")).toBe(true);
    expect(isSpatialTourStartPhrase("read me all")).toBe(true);

    // 1. Start tour → Projects (icon 0)
    const startRes = await tryHandleSpatialTourVoice("brief me");
    expect(startRes.handled).toBe(true);
    expect(getSpatialHudUiState().open).toBe(true);
    expect(getSpatialTourState().tileId).toBe("projects");
    expect(spoken[0]).toContain("watchman");
    expect(spoken[0]).toContain("inveda");
    expect(chimes).toHaveBeenCalledTimes(1);

    // 2. Say "pass" → Email (icon 1), then say "read" → reads email aloud!
    await tryHandleSpatialTourVoice("pass");
    expect(getSpatialTourState().tileId).toBe("gmail");
    expect(spoken[1]).toContain("Alex");
    expect(spoken[1]).toContain("Launch checklist");

    const readRes = await tryHandleSpatialTourVoice("read");
    expect(readRes.handled).toBe(true);
    expect(spoken[2]).toContain("Everything looks ready");

    // 3. Say "pass" → X (icon 2) with live Bitcoin down 2.4% pulse!
    await tryHandleSpatialTourVoice("pass");
    expect(getSpatialTourState().tileId).toBe("x");
    expect(spoken[3]).toContain("Bitcoin is down 2.4 percent");
    expect(spoken[3]).toContain("draft");

    // 4. Say "previous" twice → back to Projects, then say "open inveda" → switches project!
    await tryHandleSpatialTourVoice("previous");
    await tryHandleSpatialTourVoice("previous");
    expect(getSpatialTourState().tileId).toBe("projects");

    const openProj = await tryHandleSpatialTourVoice("open inveda");
    expect(openProj.handled).toBe(true);
    expect(selectProject).toHaveBeenCalledWith("/Users/test/inveda");
    expect(openWorkspace).toHaveBeenCalled();
    expect(getSpatialTourState().active).toBe(false);
    expect(getSpatialHudUiState().open).toBe(false);
  });
});
