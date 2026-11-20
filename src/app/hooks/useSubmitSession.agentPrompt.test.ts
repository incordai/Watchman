// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../features/sessions/model/session";
import type { HarnessEvent } from "../../integrations/harness";

/*
 * A turn sent with `agentPrompt`, through the real send path (useSubmitSession.ts):
 * the transcript shows the short line, the agent receives the longer prompt.
 * Only the agent's process is a stand-in (sendHarnessTurn, which records what
 * it was sent). Topic: tests
 */

const sent = vi.hoisted(() => [] as string[]);
vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    sendHarnessTurn: async (input: { text: string; onEvent: (event: HarnessEvent) => void }) => {
      sent.push(input.text);
      await Promise.resolve();
      input.onEvent({ type: "message.delta", text: "Committed abc1234." } as HarnessEvent);
      input.onEvent({ type: "message.completed" } as HarnessEvent);
    },
    isLiveHarness: () => true,
    generateHarnessTitle: () => Promise.resolve(""),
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

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent.length = 0;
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

describe("a turn with a separate agent prompt", () => {
  it("shows the short message and sends the agent the full prompt", async () => {
    const session = { ...newSession("claude", "~"), title: "Login bug" } as Session;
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
    const prompt = "Commit the changes you made in this session: /repo/src/auth.ts";
    await act(async () => {
      expect(submit!(session.id, "Commit your changes", [], { agentPrompt: prompt })).toBe(true);
    });
    for (let i = 0; i < 10; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));

    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Commit the changes you made in this session");
    expect(sent[0]).toContain("/repo/src/auth.ts");
    const users = sessionsRef.current[0]!.blocks.filter((b) => b.role === "user").map((b) => b.text);
    expect(users).toEqual(["Commit your changes"]);
  });
});
