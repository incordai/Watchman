// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { COLD_SESSION_MS, type CloseConfirmation } from "../../features/sessions/model/closeSession";
import { newSession, type Block, type HarnessId, type Session } from "../../features/sessions/model/session";
import type { MergeReview, Worktree } from "../../features/source-control/model/worktrees";
import { useHistorySessionActions, type HistorySessionActionsInput } from "./useHistorySessionActions";

const mocks = vi.hoisted(() => ({
  remove: vi.fn(async () => true),
  listWorktrees: vi.fn(),
  reviewWorktreeMerge: vi.fn(),
  mergeWorktree: vi.fn(async () => "main"),
  readOlderBlocks: vi.fn(),
  reportError: vi.fn(),
  clearError: vi.fn(),
  web: { value: false },
}));

vi.mock("../../features/sessions/model/sessionRemoval", () => ({
  createSessionRemover: () => ({ remove: mocks.remove }),
}));
vi.mock("../../features/sessions/data/sessionStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/sessions/data/sessionStore")>()),
  readOlderBlocks: mocks.readOlderBlocks,
}));
vi.mock("../../features/source-control/model/worktrees", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/source-control/model/worktrees")>()),
  listWorktrees: mocks.listWorktrees,
  reviewWorktreeMerge: mocks.reviewWorktreeMerge,
  mergeWorktree: mocks.mergeWorktree,
}));
vi.mock("../../features/notifications/model/errorNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/notifications/model/errorNotices")>()),
  reportError: mocks.reportError,
  clearError: mocks.clearError,
}));
vi.mock("../../platform/web/mode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/web/mode")>()),
  isWebClient: () => mocks.web.value,
}));

// The X in the real hook, with the real saver and a fake engine: what it checks, asks, and removes.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let actions: ReturnType<typeof useHistorySessionActions>;

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
  for (const mock of Object.values(mocks)) if (typeof mock === "function") mock.mockClear();
  mocks.remove.mockResolvedValue(true);
  mocks.web.value = false;
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const PROJECT = "/work/app";
const TREE = "/work/app-trees/feature";

const tree = (over: Partial<Worktree> = {}): Worktree => ({
  path: TREE,
  branch: "mc/feature",
  head: "abc",
  isMain: false,
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  sessionIds: [],
  ...over,
});
const review = (over: Partial<MergeReview> = {}): MergeReview => ({
  branch: "mc/feature",
  target: "main",
  head: "abc",
  conflicts: [],
  changed: ["a.ts"],
  overlaps: [],
  stat: "",
  diff: "",
  diffTruncated: false,
  ...over,
});

type Engine = { saved: boolean; reason?: string; status?: number };
/** A fake engine: batch saves are accepted; the saved-state route answers `state`. Returns what was asked. */
function engine(state: Engine = { saved: true }) {
  const asked: { method?: string; path: string; body: Record<string, unknown> }[] = [];
  const control = { state };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      asked.push({ method: init?.method, path, body });
      if (path === "/v1/memory/messages/batch") return new Response(JSON.stringify({ ingested: 1 }));
      if (control.state.status) return new Response("{}", { status: control.state.status });
      const id = (body.sessions as { id: string }[])[0].id;
      return new Response(
        JSON.stringify({
          sessions: [{ id, saved: control.state.saved, reason: control.state.reason ?? "", messages: 24, tool_records: 310, claude_file: "present" }],
        }),
      );
    }),
  );
  return { asked, control };
}

const blocks = (): Block[] => [
  { id: "u1", role: "user", text: "Fix the login" },
  { id: "a1", role: "assistant", text: "Fixed it." },
  { id: "t1", role: "tool", text: "ls" },
  { id: "t2", role: "tool", text: "cat" },
];

let counter = 0;
function mount(session: Session, updatedAt = Date.now() - 2 * COLD_SESSION_MS) {
  const flag = { current: false };
  const row: SessionSummary = {
    id: session.id,
    cwd: session.cwd,
    harness: session.harness,
    model: session.model,
    runtimeMode: session.runtimeMode,
    title: session.title,
    createdAt: 1,
    updatedAt,
    worktreeCwd: session.worktreeCwd,
  };
  const input: HistorySessionActionsInput = {
    sessionsRef: { current: [session] },
    setSessions: vi.fn(),
    history: [row],
    setHistory: vi.fn(),
    setStoredLinkedSessions: vi.fn(),
    tabsRef: { current: [] },
    setTabs: vi.fn(),
    activeTabIdRef: { current: "tab" },
    activateTab: vi.fn(),
    setComposerFocused: vi.fn(),
    dirtyFilesRef: { current: new Set() },
    setDirtyFiles: vi.fn(),
    removingSessionIds: { current: new Set() },
    switchingWorktrees: { current: new Map() },
    deleteConfirmationPending: { current: false },
    setSessionDeleteDialog: vi.fn(),
    pendingPersist: { current: new Map() },
    lastPersisted: { current: new Map() },
    loadedSessionCache: { current: new Map() },
    sessionLoads: { current: new Map() },
    invalidateLoadedSession: vi.fn(),
    stopSessionForRemoval: vi.fn(async () => undefined),
    onRemoveWorktree: vi.fn(async () => undefined),
    onCheckWorktreeRemoval: vi.fn(async () => undefined),
    refreshHistory: vi.fn(async () => undefined),
    tabCloseScope: "workspace",
    sidebarCwd: PROJECT,
    setLinkedWorkItemPanels: vi.fn(),
    projectTerminalFocusedRef: flag,
    searchViewOpenRef: flag,
    inboxViewOpenRef: flag,
    notesViewOpenRef: flag,
    automationsViewOpenRef: flag,
    memoryViewOpenRef: flag,
    networkViewOpenRef: flag,
    chatViewOpenRef: flag,
    spaceViewOpenRef: flag,
    settingsOpenRef: flag,
    filePickerOpenRef: flag,
    whatsNewVersionRef: { current: null },
  };
  function Probe() {
    actions = useHistorySessionActions(input);
    return null;
  }
  act(() => root.render(createElement(Probe)));
  return input;
}

/** A codex chat: no file of its own for memory to read, so Watchman saves it itself. */
function chat(over: Partial<Session> = {}): Session {
  counter += 1;
  return { ...newSession("codex", PROJECT), id: `hook-${counter}`, title: "Fix it", busy: false, blocks: blocks(), ...over };
}

/** Starts a close and waits until the popup is up; returns the popup's content and a way to answer it. */
async function pressX(input: HistorySessionActionsInput, id: string) {
  let pending: Promise<boolean> = Promise.resolve(false);
  await act(async () => {
    pending = actions.onCloseHistorySession(id);
    for (let tick = 0; tick < 20 && !vi.mocked(input.setSessionDeleteDialog).mock.calls.length; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
  const [state] = vi.mocked(input.setSessionDeleteDialog).mock.calls[0] ?? [];
  const popup = state as { close?: CloseConfirmation; resolve: (choice: { confirmed: boolean; deleteWorktree: boolean }) => void } | undefined;
  const answer = async (confirmed: boolean) => {
    let result = false;
    await act(async () => {
      popup?.resolve({ confirmed, deleteWorktree: false });
      result = await pending;
    });
    return result;
  };
  return { popup, answer, pending: () => pending };
}

describe("when the X may show (canCloseHistorySession)", () => {
  it("is yes for a cold chat that memory has saved", async () => {
    engine();
    const session = chat();
    mount(session);
    expect(await actions.canCloseHistorySession(session.id)).toBe(true);
  });

  it("is no while the chat is working, has a message queued, or waits on a question", async () => {
    const { asked } = engine();
    for (const over of [{ busy: true }, { queuedMessages: [{ id: "q", text: "x" }] as never }]) {
      const session = chat(over);
      mount(session);
      expect(await actions.canCloseHistorySession(session.id)).toBe(false);
    }
    expect(asked).toHaveLength(0);
  });

  it("is no for a chat active within the last hour, and asks the engine nothing", async () => {
    const { asked } = engine();
    const session = chat();
    mount(session, Date.now() - COLD_SESSION_MS + 60_000);
    expect(await actions.canCloseHistorySession(session.id)).toBe(false);
    expect(asked).toHaveLength(0);
  });

  it("is no when memory says not saved, errors, or has no such route yet", async () => {
    for (const state of [{ saved: false, reason: "Still reading." }, { saved: true, status: 404 }, { saved: true, status: 500 }]) {
      engine(state);
      const session = chat();
      mount(session);
      expect(await actions.canCloseHistorySession(session.id)).toBe(false);
    }
  });

  it("is no for a chat with a worktree in the phone or browser app, where the removal check has no route", async () => {
    engine();
    mocks.web.value = true;
    const session = chat({ worktreeCwd: TREE });
    mount(session);
    expect(await actions.canCloseHistorySession(session.id)).toBe(false);
    mocks.web.value = false;
    expect(await actions.canCloseHistorySession(session.id)).toBe(true);
  });

  it("loads a chat held in part before saving and counting it", async () => {
    const { asked } = engine();
    mocks.readOlderBlocks.mockResolvedValue({
      blocks: [
        { id: "u0", role: "user", text: "first ask" },
        { id: "a0", role: "assistant", text: "first reply" },
      ],
      olderBlocks: 0,
    });
    // An agent not in the full log: its chat is still saved by the old route, which this checks.
    const unlisted = "unlisted-agent" as string as HarnessId;
    const session = chat({ harness: unlisted, blocks: [{ id: "u9", role: "user", text: "newest" }], olderBlocks: 2 });
    const input = mount(session);
    const press = await pressX(input, session.id);
    expect(press.popup?.close?.removal.messages).toBe(3);
    const batch = asked.find((request) => request.path === "/v1/memory/messages/batch");
    expect((batch?.body.messages as unknown[]).length).toBe(3);
    await press.answer(false);
  });

  it("is no when the rest of a chat held in part cannot be loaded", async () => {
    engine();
    mocks.readOlderBlocks.mockRejectedValue(new Error("gone"));
    const session = chat({ blocks: [{ id: "u9", role: "user", text: "newest" }], olderBlocks: 2 });
    mount(session);
    expect(await actions.canCloseHistorySession(session.id)).toBe(false);
  });
});

describe("pressing the X", () => {
  it("opens the popup with real numbers, and removes nothing until the owner answers", async () => {
    engine();
    const session = chat();
    const input = mount(session);
    const press = await pressX(input, session.id);
    expect(press.popup?.close).toMatchObject({
      title: "Fix it",
      removal: { messages: 2, toolResults: 2, pastedFiles: 0, generatedImages: 0 },
      stays: { messages: 24, toolRecords: 310, claudeFile: "present" },
      worktree: { kind: "none" },
    });
    expect(mocks.remove).not.toHaveBeenCalled();
    await press.answer(false);
  });

  it("Remove from Watchman removes the chat through the one removal, after looking again", async () => {
    const { asked } = engine();
    const session = chat();
    const input = mount(session);
    const press = await pressX(input, session.id);
    expect(await press.answer(true)).toBe(true);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(session.id);
    // The chat is looked at before the popup, after it, and just before the removal.
    expect(asked.filter((request) => request.path === "/v1/memory/session/saved-state")).toHaveLength(3);
    // Nothing is deleted from memory: only the save and the read-only state route are ever called.
    expect(asked.every((request) => request.method === "POST" && /messages\/batch$|saved-state$/.test(request.path))).toBe(true);
    expect(input.stopSessionForRemoval).not.toHaveBeenCalled();
  });

  it("Keep changes nothing: no second look, no removal, nothing reported", async () => {
    const { asked } = engine();
    const session = chat();
    const input = mount(session);
    const press = await pressX(input, session.id);
    expect(await press.answer(false)).toBe(false);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(asked.filter((request) => request.path === "/v1/memory/session/saved-state")).toHaveLength(1);
    expect(mocks.reportError).not.toHaveBeenCalled();
    expect(input.deleteConfirmationPending.current).toBe(false);
  });

  it("removes nothing, and explains in the app's own notice, when memory stops saying saved between the popup and the click", async () => {
    const { control } = engine();
    const session = chat();
    const input = mount(session);
    const press = await pressX(input, session.id);
    control.state = { saved: false, reason: "Tool records are being read again." };
    expect(await press.answer(true)).toBe(false);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.reportError).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.reportError.mock.calls[0]?.[2])).toContain("Tool records are being read again.");
    expect(input.onRemoveWorktree).not.toHaveBeenCalled();
  });

  it("removes nothing when the chat wakes between the popup and the click", async () => {
    engine();
    const session = chat();
    const input = mount(session);
    const press = await pressX(input, session.id);
    input.sessionsRef.current = [{ ...session, busy: true }];
    expect(await press.answer(true)).toBe(false);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.reportError.mock.calls[0]?.[2])).toContain("not cold");
  });

  it("merges and clears an agent's worktree, naming the real target, then removes the chat", async () => {
    engine();
    mocks.listWorktrees.mockResolvedValue({
      worktrees: [tree({ path: PROJECT, isMain: true, branch: "release" }), tree({ sessionIds: [] })],
    });
    mocks.reviewWorktreeMerge.mockResolvedValue(review({ target: "release" }));
    const session = chat({ worktreeCwd: TREE });
    const input = mount(session);
    const press = await pressX(input, session.id);
    expect(press.popup?.close?.worktree).toMatchObject({ kind: "clear", branch: "mc/feature", target: "release" });
    expect(await press.answer(true)).toBe(true);
    expect(mocks.mergeWorktree).toHaveBeenCalledWith(PROJECT, TREE, "abc");
    expect(input.onRemoveWorktree).toHaveBeenCalledWith(PROJECT, TREE, false, true);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(session.id);
  });

  it("with conflicts the popup shows why, and the chat and worktree stay", async () => {
    engine();
    mocks.listWorktrees.mockResolvedValue({ worktrees: [tree({ path: PROJECT, isMain: true, branch: "main" }), tree()] });
    mocks.reviewWorktreeMerge.mockResolvedValue(review({ conflicts: ["a.ts"] }));
    const session = chat({ worktreeCwd: TREE });
    const input = mount(session);
    const press = await pressX(input, session.id);
    expect(press.popup?.close?.worktree).toMatchObject({ kind: "blocked" });
    await press.answer(true);
    expect(mocks.mergeWorktree).not.toHaveBeenCalled();
    expect(input.onRemoveWorktree).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("a second press on a chat being closed does nothing", async () => {
    engine();
    const session = chat();
    const input = mount(session);
    const press = await pressX(input, session.id);
    let second = true;
    await act(async () => {
      second = await actions.onCloseHistorySession(session.id);
    });
    expect(second).toBe(false);
    expect(vi.mocked(input.setSessionDeleteDialog)).toHaveBeenCalledOnce();
    await press.answer(false);
  });
});
