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
import type { SubmitOptions } from "../workspaceSubmit";

/*
 * A message sent while the agent's turn runs, through the real send path
 * (useSubmitSession.ts): Settings says steer or queue, and the alternate send
 * (Ctrl/Cmd+Enter, `alternateFollowUp`) goes the other way for that one
 * message. Only the agent's process is a stand-in (steerHarnessTurn, which
 * records what reached the running turn).
 */

const steered = vi.hoisted(() => [] as string[]);
vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    steerHarnessTurn: async (input: { text: string }) => {
      steered.push(input.text);
    },
    isLiveHarness: () => true,
    canSteerHarness: () => true,
  };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => false }));

const { newSession } = await import("../../features/sessions/model/session");
const { applyHarnessEvents } = await import("../../integrations/harness");
const { saveFollowUpBehavior } = await import("../../features/settings/model/settings");
const { useSubmitSession } = await import("./useSubmitSession");

/** Anything with methods that answers "no" and does nothing: the memory priming, say. */
const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;
let sessionsRef: MutableRefObject<Session[]>;
let submit: ReturnType<typeof useSubmitSession> | null;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  steered.length = 0;
  localStorage.clear();
  // An agent in the middle of a turn.
  const running = { ...newSession("claude", "~"), title: "Login bug", busy: true } as Session;
  sessionsRef = { current: [running] };
  const queued = new Map<string, HarnessEvent[]>();
  const input = {
    sessionsRef,
    setSessions: (next: Session[] | ((prev: Session[]) => Session[])) => {
      sessionsRef.current = typeof next === "function" ? next(sessionsRef.current) : next;
    },
    activeSessionIdRef: { current: running.id },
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
  submit = null;
  function Driver() {
    submit = useSubmitSession(input as never);
    return null;
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Driver)));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function send(text: string, options?: SubmitOptions) {
  const session = sessionsRef.current[0]!;
  let accepted: unknown;
  await act(async () => {
    accepted = submit!(session.id, text, [], options);
  });
  for (let i = 0; i < 5; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 5)));
  expect(accepted).toBe(true);
  return sessionsRef.current[0]!;
}

const queuedTexts = (session: Session) => (session.queuedMessages ?? []).map((m) => m.text);
const userTexts = (session: Session) => session.blocks.filter((b) => b.role === "user").map((b) => b.text);

describe("a message sent while the turn runs", () => {
  it("Settings steer: Enter steers it into the running turn", async () => {
    saveFollowUpBehavior("steer");
    const after = await send("use the other API");
    expect(steered).toEqual(["use the other API"]);
    expect(userTexts(after)).toEqual(["use the other API"]);
    expect(queuedTexts(after)).toEqual([]);
  });

  it("Settings steer: the alternate send queues it for after the turn", async () => {
    saveFollowUpBehavior("steer");
    const after = await send("after this, write the docs", { alternateFollowUp: true });
    expect(steered).toEqual([]);
    expect(queuedTexts(after)).toEqual(["after this, write the docs"]);
  });

  it("Settings queue: Enter queues it, the alternate send steers it", async () => {
    saveFollowUpBehavior("queue");
    let after = await send("then run the tests");
    expect(queuedTexts(after)).toEqual(["then run the tests"]);
    expect(steered).toEqual([]);

    // The steer goes in at once, past the message already waiting in the queue.
    after = await send("change course: keep the old API", { alternateFollowUp: true });
    expect(steered).toEqual(["change course: keep the old API"]);
    expect(userTexts(after)).toEqual(["change course: keep the old API"]);
    expect(queuedTexts(after)).toEqual(["then run the tests"]);
  });

  it("a plan turn always waits, even with the alternate send", async () => {
    saveFollowUpBehavior("queue");
    const after = await send("sketch the migration", { intent: "plan", alternateFollowUp: true });
    expect(steered).toEqual([]);
    expect(queuedTexts(after)).toEqual(["sketch the migration"]);
  });

  it("a queued message's own Steer is not flipped by the alternate flag", async () => {
    saveFollowUpBehavior("queue");
    const after = await send("now", { followUpBehavior: "steer", alternateFollowUp: true });
    expect(steered).toEqual(["now"]);
    expect(queuedTexts(after)).toEqual([]);
  });

  it("Smart Auto via Haru: steers same-task constraints immediately, queues next-task messages, and lets Ctrl+M force steer", async () => {
    saveFollowUpBehavior("auto");
    // 1. Next-task message -> queues cleanly in FIFO
    let after = await send("after this, update the MSI icon");
    expect(steered).toEqual([]);
    expect(queuedTexts(after)).toEqual(["after this, update the MSI icon"]);

    // 2. Same-task constraint -> steers mid-turn immediately without disturbing the queued next task!
    after = await send("remember in chat ui use ghost buttons not glass");
    expect(steered).toEqual(["remember in chat ui use ghost buttons not glass"]);
    expect(queuedTexts(after)).toEqual(["after this, update the MSI icon"]);

    // 3. Explicit Ctrl+M / alternate send in Auto mode -> forces immediate Steer even on a next-task prompt
    after = await send("after this, also check ports", { alternateFollowUp: true });
    expect(steered).toEqual([
      "remember in chat ui use ghost buttons not glass",
      "after this, also check ports",
    ]);
    expect(queuedTexts(after)).toEqual(["after this, update the MSI icon"]);
  });
});
