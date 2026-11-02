// @vitest-environment happy-dom
import { act, createElement, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../features/sessions/model/session";
import type { HarnessEvent } from "../../integrations/harness";

/*
 * A session's first send into a new worktree, through the real send path
 * (useSubmitSession.ts): the worktree is made on a temporary branch, and the
 * name drawn from the first message replaces that branch, and only that one.
 * The agent's process and the Tauri commands are stand-ins that record what
 * they were asked.
 */

const calls = vi.hoisted(() => [] as { cmd: string; args: Record<string, unknown> }[]);
const naming = vi.hoisted(() => ({ name: "fix-login-redirect" as string | null, renameFails: false }));
vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    sendHarnessTurn: async (input: { onEvent: (event: HarnessEvent) => void }) => {
      await Promise.resolve();
      input.onEvent({ type: "message.completed" } as HarnessEvent);
    },
    isLiveHarness: () => true,
    generateHarnessTitle: () => Promise.resolve(""),
    generateHarnessBranchName: (_harness: string, _cwd: string, message: string) =>
      Promise.resolve(message.includes("login") ? naming.name : null),
  };
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    if (cmd === "git_worktree_create")
      return Promise.resolve({ path: "/repo-worktrees/new", branch: args.branch, isMain: false });
    if (cmd === "git_worktree_rename_branch")
      return naming.renameFails
        ? Promise.reject(new Error("The worktree no longer uses its temporary branch"))
        : Promise.resolve({ path: "/repo-worktrees/new", branch: args.branch, isMain: false });
    return Promise.resolve(null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../features/notifications/model/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/notifications/model/notifications")>()),
  announceSessionFinished: () => Promise.resolve(),
}));
vi.mock("../../features/sessions/model/sessionMemory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/sessions/model/sessionMemory")>()),
  saveSessionTurn: () => Promise.resolve(true),
}));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => false }));

const { newSession } = await import("../../features/sessions/model/session");
const { useSubmitSession } = await import("./useSubmitSession");

const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.length = 0;
  naming.name = "fix-login-redirect";
  naming.renameFails = false;
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** Sends `text` as a new worktree session's first message; resolves to the sessions after it settles. */
async function firstSend(text: string): Promise<Session> {
  const session = { ...newSession("claude", "/repo"), workspaceMode: "worktree" } as Session;
  const sessionsRef: MutableRefObject<Session[]> = { current: [session] };
  const input = {
    sessionsRef,
    setSessions: (next: Session[] | ((prev: Session[]) => Session[])) => {
      sessionsRef.current = typeof next === "function" ? next(sessionsRef.current) : next;
    },
    activeSessionIdRef: { current: session.id },
    agentResumes: { current: inert() },
    deadAgentResume: { current: () => undefined },
    turnGen: { current: new Map<string, number>() },
    memoryPrimed: { current: inert() },
    toolsPrimed: { current: inert() },
    handoffWrites: { current: new Map() },
    editedResends: { isActive: () => false, start: () => undefined, finish: () => undefined },
    projectLocationSyncs: { current: new Map() },
    removingSessionIds: { current: new Set<string>() },
    removingWorktreePaths: { current: new Set<string>() },
    switchingWorktrees: { current: new Map() },
    workspacePins: { current: new Map() },
    submitAfterProjectSyncRef: { current: () => false },
    workspaceNavigation: { isSwitching: () => false },
    enqueueHarnessEvent: () => undefined,
    flushHarnessEvents: () => undefined,
    dismissNoticesForContinuedSession: () => undefined,
    applyProjectLocationChange: () => Promise.resolve(),
  };
  let submit: ReturnType<typeof useSubmitSession> | null = null;
  function Driver() {
    submit = useSubmitSession(input as never);
    return null;
  }
  await act(async () => root.render(createElement(Driver)));
  await act(async () => {
    // The project folder's location is already checked (the App re-sends
    // with this once `synchronizeProjectLocation` settles).
    expect(submit!(session.id, text, [], { projectLocationReady: true })).toBe(true);
  });
  for (let i = 0; i < 10; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));
  return sessionsRef.current[0]!;
}

const created = () => calls.find((call) => call.cmd === "git_worktree_create")!;
const renames = () => calls.filter((call) => call.cmd === "git_worktree_rename_branch");

describe("a new worktree's branch name", () => {
  it("is drawn from the first message and replaces only the temporary branch", async () => {
    const session = await firstSend("Fix the login redirect loop");
    const temporary = created().args.branch as string;
    expect(temporary).toMatch(/^mc\/[a-z0-9]{8}$/);
    expect(renames()).toHaveLength(1);
    expect(renames()[0]!.args).toMatchObject({
      cwd: "/repo",
      path: "/repo-worktrees/new",
      expected: temporary,
      branch: "mc/fix-login-redirect",
    });
    expect(session.worktreeCwd).toBe("/repo-worktrees/new");
    expect(session.branch).toBe("mc/fix-login-redirect");
  });

  it("keeps the branch the worktree has when the late name is refused", async () => {
    naming.renameFails = true;
    const session = await firstSend("Fix the login redirect loop");
    expect(renames()).toHaveLength(1);
    expect(session.branch).toBe(created().args.branch);
  });

  it("keeps the temporary branch when no name could be drawn up", async () => {
    naming.name = null;
    const session = await firstSend("Fix the login redirect loop");
    expect(renames()).toHaveLength(0);
    expect(session.branch).toBe(created().args.branch);
  });
});
