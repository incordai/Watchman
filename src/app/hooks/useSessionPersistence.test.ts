// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSessionWrites } from "../../features/sessions/data/sessionStore";
import { newSession, type Session } from "../../features/sessions/model/session";
import { newTab, type WorkspaceTab } from "../../features/workspace/model/layout";
import type { ProjectReturnMemory } from "../../features/projects/model/projectReturn";
import type { WindowTransferPayload } from "../model/windowTransfer";
import { useSessionPersistence } from "./useSessionPersistence";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === "session_upsert") {
      return { ...args.session, createdAt: 1, updatedAt: 2 };
    }
    return undefined;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root?.unmount());
  container.remove();
  await flushSessionWrites();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function chat(id: string): Session {
  return {
    ...newSession("claude", "/repo"),
    id,
    blocks: [{ id: `${id}-user`, role: "user", text: "Fix the failing build" }],
  };
}

/** The agent's reply: a change to the session, but not a new user turn. */
function replied(session: Session, text: string): Session {
  return {
    ...session,
    blocks: [...session.blocks, { id: `${session.id}-reply`, role: "assistant", text }],
  };
}

const saved = () =>
  mocks.invoke.mock.calls
    .filter(([command]) => command === "session_upsert")
    .map(([, args]) => (args as { session: Session }).session);

const snapshots = () =>
  mocks.invoke.mock.calls.filter(([command]) => command === "workspace_set_snapshot");

function mount(options: {
  sessions: Session[];
  tabs?: WorkspaceTab[];
  windowTransfer?: WindowTransferPayload | null;
}) {
  const tabs = options.tabs ?? options.sessions.map((session) => newTab(session.id));
  const removingSessionIds = { current: new Set<string>() };
  // Made once, as App's `useRef`s are: they must survive every render.
  const refs = {
    tabsRef: { current: tabs },
    projectReturnRef: { current: new Map() as ProjectReturnMemory },
    sidebarCwdRef: { current: "/repo" },
    removingSessionIds,
    switchingWorktrees: { current: new Map<string, string>() },
    observedSessions: { current: new Map<string, Session>() },
    pendingPersist: { current: new Map<string, Session>() },
    lastPersisted: { current: new Map<string, string>() },
    lastBoundProvider: { current: new Map<string, string>() },
    lastPersistedUserBlock: { current: new Map<string, string>() },
    sawInFlight: { current: false },
    inFlightSyncKey: { current: null as string | null },
    workspaceSyncKey: { current: null as string | null },
  };
  const keepWorkspaceTab = () => true;
  const setHistory = () => undefined;
  let setSessions!: (sessions: Session[]) => void;
  let persistSession!: (session: Session | undefined) => void;

  function Workspace() {
    const [sessions, set] = useState(options.sessions);
    setSessions = set;
    ({ persistSession } = useSessionPersistence({
      ...refs,
      sessions,
      tabs,
      activeTabId: tabs[0]?.id ?? "",
      projectCwd: "/repo",
      projectTerminals: [],
      lastDockSide: null,
      windowTransfer: options.windowTransfer ?? null,
      projectWorktree: undefined,
      workspaceNavigation: { revision: 0 },
      keepWorkspaceTab,
      setHistory,
    }));
    return null;
  }

  act(() => root!.render(createElement(Workspace)));
  return {
    removingSessionIds: removingSessionIds.current,
    update: (sessions: Session[]) => act(() => setSessions(sessions)),
    persist: (session: Session) => persistSession(session),
  };
}

async function advance(milliseconds: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
  await flushSessionWrites();
}

describe("saving sessions and the workspace", () => {
  it("saves a new user turn at once, and any other change once it settles", async () => {
    const a = chat("a");
    const workspace = mount({ sessions: [a] });
    await advance(0);
    expect(saved().map((session) => session.id)).toEqual(["a"]);
    // The settle timer finds it already saved: its fingerprint matches.
    await advance(650);
    expect(saved()).toHaveLength(1);

    // An unchanged session is not written again.
    workspace.persist(a);
    await advance(0);
    expect(saved()).toHaveLength(1);

    workspace.update([replied(a, "The build passes now.")]);
    await advance(649);
    expect(saved().map((session) => session.blocks.at(-1)?.text)).toEqual([
      "Fix the failing build",
    ]);
    await advance(1);
    expect(saved().map((session) => session.blocks.at(-1)?.text)).toEqual([
      "Fix the failing build",
      "The build passes now.",
    ]);
  });

  it("never saves a session that is being removed", async () => {
    const a = chat("a");
    const workspace = mount({ sessions: [a] });
    await advance(0);
    expect(saved()).toHaveLength(1);
    workspace.removingSessionIds.add("a");
    workspace.update([replied(a, "Changed while it is removed")]);
    await advance(650);
    expect(saved()).toHaveLength(1);
  });

  it("writes the workspace snapshot, but not in a window opened by a transfer", async () => {
    mount({ sessions: [chat("a")] });
    await advance(250);
    expect(snapshots()).toHaveLength(1);

    act(() => root!.unmount());
    root = createRoot(container);
    mocks.invoke.mockClear();
    mount({
      sessions: [chat("b")],
      windowTransfer: {} as WindowTransferPayload,
    });
    await advance(250);
    expect(snapshots()).toEqual([]);
  });
});
