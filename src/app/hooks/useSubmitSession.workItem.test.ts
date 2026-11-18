// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkedWorkItem, Session } from "../../features/sessions/model/session";
import type { HarnessEvent } from "../../integrations/harness";

/*
 * A first message's GitHub issue or PR links the session (the PR / Issue
 * chip in the sidebar and the inbox's related sessions), through the real
 * send path (useSubmitSession.ts) and the real resolver (sessionWorkItem.ts):
 * also when the owner named the session themselves, whose title is kept, and
 * never over a link the session already has. Only the agent is a stand-in.
 */

const titled = vi.hoisted(() => [] as string[]);
vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    sendHarnessTurn: async (input: { onEvent: (event: HarnessEvent) => void }) => {
      await Promise.resolve();
      input.onEvent({ type: "message.delta", text: "Looking at it." } as HarnessEvent);
      input.onEvent({ type: "message.completed" } as HarnessEvent);
    },
    isLiveHarness: () => true,
    generateHarnessTitle: (_harness: string, input: { message: string }) => {
      titled.push(input.message);
      return Promise.resolve({ title: "Review the native PR" });
    },
    generateHarnessBranchName: () => Promise.resolve(""),
  };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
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
const { applyHarnessEvents } = await import("../../integrations/harness");
const { useSubmitSession } = await import("./useSubmitSession");

const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

const PROMPT = "hey lets review this pr\n\nhttps://github.com/acme/app/pull/1142 its for the native one";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  titled.length = 0;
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

/** Sends `text` as the session's first message through the real send path; the session after the turn. */
async function firstMessage(session: Session, text: string): Promise<Session> {
  const sessionsRef: MutableRefObject<Session[]> = { current: [session] };
  const queued = new Map<string, HarnessEvent[]>();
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
    enqueueHarnessEvent: (id: string, event: HarnessEvent) => {
      const list = queued.get(id) ?? [];
      list.push(event);
      queued.set(id, list);
    },
    flushHarnessEvents: () => {
      const batches = new Map(queued);
      queued.clear();
      sessionsRef.current = sessionsRef.current.map((s) => {
        const events = batches.get(s.id);
        return events ? applyHarnessEvents(s, events) : s;
      });
    },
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
    expect(submit!(session.id, text)).toBe(true);
  });
  for (let i = 0; i < 10; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));
  return sessionsRef.current[0]!;
}

describe("a first message's GitHub issue or PR", () => {
  it("links a fresh session and titles it", async () => {
    const after = await firstMessage(newSession("claude", "~") as Session, PROMPT);
    expect(after.linkedWorkItem).toMatchObject({ kind: "pr", repo: "acme/app", number: 1142 });
    expect(after.title).toContain("Review the native PR");
  });

  it("links a session the owner named, keeping their title and asking for none", async () => {
    const named = { ...newSession("claude", "~"), title: "Native port review" } as Session;
    const after = await firstMessage(named, PROMPT);
    expect(after.linkedWorkItem).toMatchObject({
      kind: "pr",
      number: 1142,
      url: "https://github.com/acme/app/pull/1142",
    });
    expect(after.title).toBe("Native port review");
    expect(titled).toEqual([]);
  });

  it("never replaces a link the session already has", async () => {
    const manual: LinkedWorkItem = { kind: "issue", repo: "a/b", number: 7, url: "https://github.com/a/b/issues/7" };
    const linked = { ...newSession("claude", "~"), title: "Native port review", linkedWorkItem: manual } as Session;
    const after = await firstMessage(linked, PROMPT);
    expect(after.linkedWorkItem).toEqual(manual);
  });
});
