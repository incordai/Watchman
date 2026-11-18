// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../features/sessions/model/session";
import { newTab, type WorkspaceTab } from "../../features/workspace/model/layout";
import { loadRecents, type RecentProject } from "../../features/projects/model/recents";
import { useSessionWorkingCopy } from "./useSessionWorkingCopy";

/*
 * A new project's folder is made (the owner, 2026-11-12): the chat that asked
 * for it carries on in that folder, with what was said so far, and joins the
 * rail. And no session moves into the Desktop, Downloads or a drive's top.
 */

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** A conversation with no project: it has said something already. */
function startedAtHome(): Session {
  return {
    ...newSession("claude", "~"),
    id: "idea",
    blocks: [
      { id: "u1", role: "user", text: "I want to build a recipe app" },
      { id: "a1", role: "assistant", text: "Who is it for?" },
    ],
  };
}

function mount(initial: Session) {
  const seen: { sessions: Session[]; projectCwd: string; recents: RecentProject[]; move?: (id: string, cwd: string) => void } = {
    sessions: [initial],
    projectCwd: "~",
    recents: [],
  };
  function Probe() {
    const [sessions, setSessions] = useState<Session[]>([initial]);
    const [projectCwd, setProjectCwd] = useState("~");
    const [recents, setRecents] = useState<RecentProject[]>([]);
    const [, setTabs] = useState<WorkspaceTab[]>([newTab(initial.id)]);
    const sessionsRef = useRef(sessions);
    sessionsRef.current = sessions;
    const { onCwdChange } = useSessionWorkingCopy({
      sessionsRef,
      setSessions,
      persistSession: vi.fn(),
      invalidateLoadedSession: vi.fn(),
      setProjectCwd,
      setRecents,
      refreshHistory: async () => {},
      setTabs,
      appendTab: vi.fn(),
      setActiveTabId: vi.fn(),
      setComposerFocused: vi.fn(),
      projectOfTab: () => "",
      currentCheckoutChosen: { current: new Set() },
      removingSessionIds: { current: new Set() },
      removingWorktreePaths: { current: new Set() },
      switchingWorktrees: { current: new Map() },
      pendingPersist: { current: new Map() },
      workspacePins: { current: new Map() },
    });
    seen.sessions = sessions;
    seen.projectCwd = projectCwd;
    seen.recents = recents;
    seen.move = onCwdChange;
    return null;
  }
  act(() => root?.render(createElement(Probe)));
  return seen;
}

describe("the chat moves into the new project's folder", () => {
  // Fails if the folder's session keeps its old place, loses what was said, or the project does not reach the rail.
  it("keeps the conversation and puts it in the folder, on the rail", () => {
    const seen = mount(startedAtHome());
    act(() => seen.move?.("idea", "/home/me/Projects/recipe-box"));
    const moved = seen.sessions[0];
    expect(moved.cwd).toBe("/home/me/Projects/recipe-box");
    expect(moved.blocks.map((block) => block.id)).toEqual(["u1", "a1"]);
    expect(seen.projectCwd).toBe("/home/me/Projects/recipe-box");
    expect(seen.recents.map((item) => item.path)).toEqual(["/home/me/Projects/recipe-box"]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/home/me/Projects/recipe-box"]);
  });

  it("moves it from a drive-letter home on Windows paths too", () => {
    const seen = mount(startedAtHome());
    act(() => seen.move?.("idea", "C:\\Users\\ravik\\Projects\\recipe-box"));
    expect(seen.sessions[0].cwd).toBe("C:/Users/ravik/Projects/recipe-box");
    expect(seen.projectCwd).toBe("C:/Users/ravik/Projects/recipe-box");
  });

  // The owner, 2026-11-12: a session may start in the Desktop, Downloads or a drive's top
  // (it is a new project's start there), but those are never ADDED as a project.
  // Fails if a session is refused there, or if such a place reaches the rail.
  it("lets a session start in the Desktop, Downloads or a drive's top, and never puts them on the rail", () => {
    const places = [
      "/Users/ravikash/Desktop",
      "/Users/ravikash/Downloads",
      "C:\\Users\\ravik\\Documents",
      "C:\\",
      "/home/ravi/Desktop",
    ];
    for (const place of places) {
      const seen = mount(startedAtHome());
      act(() => seen.move?.("idea", place));
      expect(seen.sessions[0].cwd, place).not.toBe("~");
      expect(seen.recents, place).toEqual([]);
    }
    expect(loadRecents()).toEqual([]);
  });

  // Fails if a session that started in the Desktop cannot move into the project the agent
  // confirmed in a subfolder, or that subfolder does not reach the rail.
  it("moves a session started in the Desktop into the project in its subfolder", () => {
    const seen = mount({ ...startedAtHome(), cwd: "/Users/ravikash/Desktop" });
    act(() => seen.move?.("idea", "/Users/ravikash/Desktop/shop"));
    expect(seen.sessions[0].cwd).toBe("/Users/ravikash/Desktop/shop");
    expect(seen.projectCwd).toBe("/Users/ravikash/Desktop/shop");
    expect(seen.recents.map((item) => item.path)).toEqual(["/Users/ravikash/Desktop/shop"]);
  });
});
