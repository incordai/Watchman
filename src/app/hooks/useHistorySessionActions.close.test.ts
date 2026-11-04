// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemorySaved } from "../../features/sessions/model/closeSession";
import { newSession, type Session } from "../../features/sessions/model/session";
import type { MergeReview, Worktree } from "../../features/source-control/model/worktrees";
import { useHistorySessionActions, type HistorySessionActionsInput } from "./useHistorySessionActions";

const mocks = vi.hoisted(() => ({
  message: vi.fn(async () => undefined),
  remove: vi.fn(async () => true),
  listWorktrees: vi.fn(),
  reviewWorktreeMerge: vi.fn(),
  mergeWorktree: vi.fn(async () => "main"),
  saved: vi.fn(async (): Promise<MemorySaved> => ({ saved: true })),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ message: mocks.message }));
vi.mock("../../features/sessions/model/sessionSaver", () => ({ saveSessionToMemory: mocks.saved }));
vi.mock("../../features/sessions/model/sessionRemoval", () => ({
  createSessionRemover: () => ({ remove: mocks.remove }),
}));
vi.mock("../../features/source-control/model/worktrees", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/source-control/model/worktrees")>()),
  listWorktrees: mocks.listWorktrees,
  reviewWorktreeMerge: mocks.reviewWorktreeMerge,
  mergeWorktree: mocks.mergeWorktree,
}));

// The X's wiring in the real hook: its popup, its worktree steps and the one removal Delete also uses.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let actions: ReturnType<typeof useHistorySessionActions>;

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
  for (const mock of Object.values(mocks)) mock.mockClear();
  mocks.remove.mockResolvedValue(true);
  mocks.saved.mockResolvedValue({ saved: true });
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const PROJECT = "/work/app";
const TREE = "/work/app-trees/feature";

const tree = (over: Partial<Worktree> = {}): Worktree => ({
  path: TREE,
  branch: "feature",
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
  branch: "feature",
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

function mount(session: Session) {
  const flag = { current: false };
  const input: HistorySessionActionsInput = {
    sessionsRef: { current: [session] },
    setSessions: vi.fn(),
    history: [],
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

/** A codex chat: no file of its own for memory to read, so Watchman saves it and the X waits on that. */
const idle = (): Session => ({ ...newSession("codex", PROJECT), id: "s1", title: "Fix it", busy: false });
const working = (): Session => ({ ...idle(), busy: true });
const inTree = (session: Session): Session => ({ ...session, worktreeCwd: TREE });

/** The popup the hook asked for, answered with `confirmed`. */
function answerPopup(input: HistorySessionActionsInput, confirmed: boolean) {
  const [state] = vi.mocked(input.setSessionDeleteDialog).mock.calls[0] as [
    { close?: unknown; resolve: (choice: { confirmed: boolean; deleteWorktree: boolean }) => void },
  ];
  act(() => state.resolve({ confirmed, deleteWorktree: false }));
  return state;
}

describe("the X, wired in the real hook", () => {
  it("closes an idle chat at once: no popup, the one removal runs, nothing is sent to the engine", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    const input = mount(idle());
    let closed = false;
    await act(async () => {
      closed = await actions.onCloseHistorySession("s1");
    });
    expect(closed).toBe(true);
    expect(input.setSessionDeleteDialog).not.toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("s1");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("opens the popup for a working agent and deletes nothing until the owner answers", async () => {
    const input = mount(working());
    let pending: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      pending = actions.onCloseHistorySession("s1");
      await Promise.resolve();
    });
    expect(input.setSessionDeleteDialog).toHaveBeenCalledOnce();
    expect(mocks.remove).not.toHaveBeenCalled();
    const state = answerPopup(input, true);
    expect(state.close).toMatchObject({ agentWorking: true, title: "Fix it" });
    await act(async () => {
      expect(await pending).toBe(true);
    });
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("Keep changes nothing: the agent is not stopped and the chat is not removed", async () => {
    const input = mount(working());
    let pending: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      pending = actions.onCloseHistorySession("s1");
      await Promise.resolve();
    });
    answerPopup(input, false);
    await act(async () => {
      expect(await pending).toBe(false);
    });
    expect(input.stopSessionForRemoval).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(input.deleteConfirmationPending.current).toBe(false);
  });

  it("merges and clears the chat's worktree, then removes the chat", async () => {
    mocks.listWorktrees.mockResolvedValue({ worktrees: [tree({ path: PROJECT, isMain: true, branch: "main" }), tree({ sessionIds: ["s1"] })] });
    mocks.reviewWorktreeMerge.mockResolvedValue(review());
    const input = mount(inTree(idle()));
    await act(async () => {
      expect(await actions.onCloseHistorySession("s1")).toBe(true);
    });
    expect(mocks.mergeWorktree).toHaveBeenCalledWith(PROJECT, TREE, "abc");
    expect(input.onCheckWorktreeRemoval).toHaveBeenCalledWith(PROJECT, TREE, false);
    expect(input.onRemoveWorktree).toHaveBeenCalledWith(PROJECT, TREE, false, true);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("on conflicts keeps the chat and the worktree and tells the owner why", async () => {
    mocks.listWorktrees.mockResolvedValue({ worktrees: [tree({ path: PROJECT, isMain: true, branch: "main" }), tree({ sessionIds: ["s1"] })] });
    mocks.reviewWorktreeMerge.mockResolvedValue(review({ conflicts: ["a.ts"] }));
    const input = mount(inTree(idle()));
    await act(async () => {
      expect(await actions.onCloseHistorySession("s1")).toBe(false);
    });
    expect(mocks.mergeWorktree).not.toHaveBeenCalled();
    expect(input.onRemoveWorktree).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.message).toHaveBeenCalledOnce();
    expect(String(mocks.message.mock.calls[0]?.[0])).toContain("a.ts");
  });

  it("a Claude chat on its default account has no memory gate: it closes without asking memory anything", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    mocks.saved.mockResolvedValue({ saved: false, reason: "must not be asked" });
    mount({ ...idle(), harness: "claude", providerAccountId: undefined });
    await act(async () => {
      expect(await actions.onCloseHistorySession("s1")).toBe(true);
    });
    expect(mocks.saved).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("when memory says not saved, removes nothing, never touches the worktree, shows why, and the card returns to normal", async () => {
    mocks.saved.mockResolvedValue({ saved: false, reason: "Memory is still saving this chat." });
    const input = mount(inTree(idle()));
    await act(async () => {
      expect(await actions.onCloseHistorySession("s1")).toBe(false);
    });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.listWorktrees).not.toHaveBeenCalled();
    expect(mocks.mergeWorktree).not.toHaveBeenCalled();
    expect(input.onRemoveWorktree).not.toHaveBeenCalled();
    expect(String(mocks.message.mock.calls[0]?.[0])).toContain("Memory is still saving this chat.");
    expect(actions.closeStages.size).toBe(0);
  });

  it("while memory is asked the card says so; a second press on it starts nothing; the app is not blocked", async () => {
    let answer: (saved: MemorySaved) => void = () => undefined;
    mocks.saved.mockImplementation(() => new Promise<MemorySaved>((resolve) => (answer = resolve)));
    const input = mount(idle());
    let first: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      first = actions.onCloseHistorySession("s1");
      await Promise.resolve();
    });
    expect(actions.closeStages.get("s1")).toBe("saving");
    let second = true;
    await act(async () => {
      second = await actions.onCloseHistorySession("s1");
    });
    expect(second).toBe(false);
    expect(mocks.saved).toHaveBeenCalledOnce();
    // Other work is not held: no dialog is pending and no removal lock is taken yet.
    expect(input.deleteConfirmationPending.current).toBe(false);
    await act(async () => {
      answer({ saved: true });
      expect(await first).toBe(true);
    });
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("s1");
    expect(actions.closeStages.size).toBe(0);
  });
});
