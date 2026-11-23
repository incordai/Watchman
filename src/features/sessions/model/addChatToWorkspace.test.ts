// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { leafIds, newFileTab, newTab, type WorkspaceTab } from "../../workspace/model/layout";
import type { Session } from "./session";
import { applyAddToChatRequest, openSessionForBrowserItem } from "./addChatToWorkspace";

function session(id: string, cwd: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    cwd,
    harness: "cursor",
    title: "",
    blocks: [],
    busy: false,
    model: "",
    ...overrides,
  };
}

function fileOnlyTab(id: string, cwd: string): WorkspaceTab {
  const file = newFileTab(`${cwd}/readme.md`, cwd);
  return {
    ...newTab("unused"),
    id,
    editorPanes: [{ id: "pane", files: [file], activeFileId: file.id }],
  };
}

function newChat(result: NonNullable<ReturnType<typeof applyAddToChatRequest>>): Session {
  return result.sessions.find((s) => s.id === result.sessionId)!;
}

// THE OWNER, 2026-11-22: an element picked or a page snapped in a Browser tab of its own opened a new session window; it
// belongs in the session already open. Fails if a Browser-only tab gets a new session while a worked-in session is open, if
// a tab showing a session is taken over (its pane owns the request), or a closed or unknown session is chosen.
describe("openSessionForBrowserItem", () => {
  const work = session("s-work", "/p");
  const workTab = { ...newTab("s-work"), id: "work-tab" };
  const browserTab = fileOnlyTab("browser-tab", "/p");

  it("sends a pick or snap from a Browser-only tab to the session the owner last worked in", () => {
    expect(
      openSessionForBrowserItem({ targetTab: browserTab, tabs: [workTab, browserTab], sessions: [work], lastWorkedSessionId: "s-work" }),
    ).toBe("s-work");
  });

  it("leaves a tab that shows a session to that session's own pane", () => {
    expect(
      openSessionForBrowserItem({ targetTab: workTab, tabs: [workTab, browserTab], sessions: [work], lastWorkedSessionId: "s-work" }),
    ).toBeNull();
  });

  it("never picks a session that is no longer open, unknown, or none worked in yet", () => {
    const base = { targetTab: browserTab, sessions: [work] };
    expect(openSessionForBrowserItem({ ...base, tabs: [browserTab], lastWorkedSessionId: "s-work" })).toBeNull();
    expect(openSessionForBrowserItem({ ...base, tabs: [workTab, browserTab], lastWorkedSessionId: "s-gone" })).toBeNull();
    expect(openSessionForBrowserItem({ ...base, tabs: [workTab, browserTab], lastWorkedSessionId: undefined })).toBeNull();
  });
});

describe("applyAddToChatRequest: zero-tab fallback", () => {
  // A Browser-only workspace opens a composer for a picture with no caption.
  it("opens an empty composer beside a file pane for an attachment-only request", () => {
    const tab = fileOnlyTab("browser-workspace", "/current/project");
    const result = applyAddToChatRequest({
      sessions: [],
      tabs: [tab],
      activeTabId: tab.id,
      projectCwd: "/current/project",
      text: "",
      mode: "plain",
      hasAttachment: true,
    });
    expect(result?.activeTabId).toBe(tab.id);
    expect(result?.tabs[0]?.editorPanes).toEqual(tab.editorPanes);
    expect(newChat(result!).composerSeed).toBe("");
  });

  it("creates exactly one seeded session hosted by exactly one pane", () => {
    const donor = session("s1", "/other/project", {
      harness: "claude",
      model: "claude:opus-5",
      runtimeMode: "auto",
    });
    const result = applyAddToChatRequest({
      sessions: [donor],
      tabs: [],
      projectCwd: "/current/project",
      text: "selected code",
    });

    expect(result).not.toBeNull();
    expect(result!.sessions).toHaveLength(2);
    expect(result!.sessionId).toBe(newChat(result!).id);
    // No duplicate split: the fallback tab hosts the new session exactly once.
    expect(leafIds(result!.tabs[0].layout)).toEqual([result!.sessionId]);
    expect(result!.tabs[0].focusedId).toBe(result!.sessionId);
    expect(result!.activeTabId).toBe(result!.tabs[0].id);
  });

  it("seeds the composer with the quoted text", () => {
    const result = applyAddToChatRequest({
      sessions: [],
      tabs: [],
      projectCwd: "/current/project",
      text: "selected code",
    });

    expect(newChat(result!).composerSeed).toContain("selected code");
    expect(newChat(result!).composerSeed).toMatch(/^>/);
  });

  it("keeps the donor session's harness, model and runtime mode", () => {
    const donor = session("s1", "/other/project", {
      harness: "claude",
      model: "claude:opus-5",
      runtimeMode: "auto",
    });
    const result = applyAddToChatRequest({
      sessions: [donor],
      tabs: [],
      projectCwd: "/current/project",
      text: "selected code",
    });

    expect(newChat(result!).harness).toBe("claude");
    expect(newChat(result!).model).toBe("claude:opus-5");
    expect(newChat(result!).runtimeMode).toBe("auto");
  });

  it("uses the project cwd, never another project's session cwd", () => {
    const donor = session("s1", "/other/project");
    const result = applyAddToChatRequest({
      sessions: [donor],
      tabs: [],
      projectCwd: "/current/project",
      text: "selected code",
    });

    expect(newChat(result!).cwd).toBe("/current/project");
  });

  it("donates settings from the last known session, not the first", () => {
    const first = session("s1", "/other/project", {
      harness: "codex",
      model: "codex:gpt-5",
      runtimeMode: "full-access",
    });
    const last = session("s2", "/other/project", {
      harness: "claude",
      model: "claude:opus-5",
      runtimeMode: "auto",
    });
    const result = applyAddToChatRequest({
      sessions: [first, last],
      tabs: [],
      projectCwd: "/current/project",
      text: "selected code",
    });

    expect(newChat(result!).harness).toBe("claude");
    expect(newChat(result!).model).toBe("claude:opus-5");
    expect(newChat(result!).runtimeMode).toBe("auto");
  });

  it("falls back to Claude defaults with an empty workspace", () => {
    const result = applyAddToChatRequest({
      sessions: [],
      tabs: [],
      projectCwd: "/current/project",
      text: "selected code",
    });

    expect(newChat(result!).harness).toBe("claude");
    expect(newChat(result!).cwd).toBe("/current/project");
  });

  it("returns null for whitespace-only text", () => {
    expect(
      applyAddToChatRequest({
        sessions: [],
        tabs: [],
        projectCwd: "/current/project",
        text: "   \n  ",
      }),
    ).toBeNull();
  });
});

describe("applyAddToChatRequest: file-only tab", () => {
  it("splits the new chat beside the file pane", () => {
    const tab = fileOnlyTab("tab1", "/current/project");
    const result = applyAddToChatRequest({
      sessions: [],
      tabs: [tab],
      activeTabId: "tab1",
      projectCwd: "/current/project",
      text: "selected code",
    });

    expect(result).not.toBeNull();
    expect(leafIds(result!.tabs[0].layout)).toEqual([
      "unused",
      result!.sessionId,
    ]);
    expect(result!.tabs[0].focusedId).toBe(result!.sessionId);
    expect(result!.sessions).toHaveLength(1);
  });

  it("bails when the target tab already shows a mounted session", () => {
    const mounted = session("s1", "/current/project");
    const tab = newTab("s1");
    const result = applyAddToChatRequest({
      sessions: [mounted],
      tabs: [tab],
      activeTabId: tab.id,
      projectCwd: "/current/project",
      text: "selected code",
    });

    expect(result).toBeNull();
  });
});
