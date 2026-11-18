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
 * THE ROADMAP FLOW THROUGH THE REAL SEND PATH (the owner, 2026-11-13: the agent goes on until the roadmap is
 * done). The real session send (`useSubmitSession.ts`) with an agent streaming its reply; the engine's answers
 * are scripted and the calls to it recorded. It stops only at the edges: the agent's process
 * (`sendHarnessTurn`) and the engine (`engineJson`). Each case names what breaks it.
 */

const REPLY = "I built the home page and its tests pass.";
const REASON = "Roadmap not done: continue with milestone m4 (Pages): write the pages.";

const sent = vi.hoisted(() => [] as { text: string; origins: string[] }[]);
const asked = vi.hoisted(() => [] as Record<string, unknown>[]);
const engine = vi.hoisted(() => ({ turnEnd: [] as unknown[], gate: null as Promise<void> | null }));

vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    // The agent: records what it was sent, streams its reply and ends the turn.
    sendHarnessTurn: async (input: {
      text: string;
      promptParts?: { origin: string }[];
      onEvent: (event: HarnessEvent) => void;
    }) => {
      sent.push({ text: input.text, origins: (input.promptParts ?? []).map((part) => part.origin) });
      await Promise.resolve();
      input.onEvent({ type: "message.delta", text: REPLY } as HarnessEvent);
      input.onEvent({ type: "message.completed" } as HarnessEvent);
    },
    isLiveHarness: () => true,
    generateHarnessTitle: () => Promise.resolve(""),
    generateHarnessBranchName: () => Promise.resolve(""),
  };
});
vi.mock("../../features/memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/memory/model/memoryEngine")>()),
  // The roadmap route answers as scripted; every other engine call fails, as it does in a unit test.
  engineJson: async (path: string, init?: { json?: Record<string, unknown> }) => {
    if (!path.endsWith("/project/roadmap")) throw new Error("no engine in a unit test");
    const body = init?.json ?? {};
    asked.push(body);
    if (body.ask === "turn_end") {
      // A case can hold the engine's answer back, to act while the engine is deciding.
      if (engine.gate) await engine.gate;
      return engine.turnEnd.shift() ?? { action: "allow", reason: "no roadmap", milestone: null };
    }
    return { registered: true, setup_done: true, milestones: [], next: null, finished: false, stopped: body.ask === "stop" };
  },
}));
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

/** Anything with methods that answers "no" and does nothing: the memory priming, say. */
const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent.length = 0;
  asked.length = 0;
  engine.turnEnd = [];
  engine.gate = null;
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

const settle = async (ms = 30) => {
  for (let i = 0; i < 10; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
};

/** The real session send for one session, left mounted so the continue listener is live. */
async function mountSend(session: Session) {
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
      if (queued.size === 0) return;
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
  return { submit: (...args: Parameters<NonNullable<typeof submit>>) => submit!(...args), sessionsRef };
}

const agent = (harness: Session["harness"]) => ({ ...newSession(harness, "~"), title: "Shop" }) as Session;
const turnEnds = () => asked.filter((body) => body.ask === "turn_end");

describe("an agent the engine's hook does not continue", () => {
  // Fails if the engine is not asked at the turn end, or its "continue" is not sent into the same session as an
  // automated prompt (the owner's words must never be claimed for it), or the continued turn is not asked about too.
  it("is asked about at each turn end and sent on with the engine's reason, as Watchman's words", async () => {
    engine.turnEnd = [
      { action: "continue", reason: REASON, milestone: "m4" },
      { action: "allow", reason: "the roadmap is done", milestone: null },
    ];
    const session = agent("cursor");
    const { submit } = await mountSend(session);
    await act(async () => {
      expect(submit(session.id, "Build the shop", [], { origin: "owner" })).toBe(true);
    });
    await settle();

    expect(sent).toHaveLength(2);
    expect(sent[0].text).toContain("Build the shop");
    expect(sent[1].text).toContain(REASON);
    expect(sent[1].origins.length).toBeGreaterThan(0);
    expect(sent[1].origins.every((origin) => origin === "automated:roadmap" || origin.startsWith("automated:"))).toBe(true);
    expect(sent[1].origins).toContain("automated:roadmap");
    expect(sent[1].origins).not.toContain("owner");
    expect(turnEnds()).toHaveLength(2);
    expect(turnEnds()[0]).toMatchObject({ ask: "turn_end", session: session.id, last_words: REPLY });
  });

  // Fails if "allow" or "ask" sends the agent on.
  it("is not sent on when the engine allows or asks", async () => {
    for (const action of ["allow", "ask"]) {
      sent.length = 0;
      asked.length = 0;
      engine.turnEnd = [{ action, reason: "x", milestone: null }];
      const session = agent("cursor");
      const { submit } = await mountSend(session);
      await act(async () => {
        submit(session.id, "Build the shop", [], { origin: "owner" });
      });
      await settle();
      expect(sent, action).toHaveLength(1);
      expect(turnEnds(), action).toHaveLength(1);
    }
  });

  // Fails if the owner typing while the engine decides is run over by the continue.
  it("is not sent on when the owner's own turn is already running", async () => {
    engine.turnEnd = [{ action: "continue", reason: REASON, milestone: "m4" }];
    let release!: () => void;
    engine.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = agent("cursor");
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "Build the shop", [], { origin: "owner" });
    });
    await settle();
    expect(turnEnds()).toHaveLength(1);
    // The owner is already on the next turn when the engine answers.
    sessionsRef.current = sessionsRef.current.map((entry) => ({ ...entry, busy: true }));
    release();
    await settle();
    expect(sent.filter((turn) => turn.text.includes(REASON))).toHaveLength(0);
  });
});

describe("an agent the engine's Stop hook continues", () => {
  // Fails if Claude Code or Codex are sent a second continue (the engine's hook already sends one).
  it("is not asked about by Watchman and not sent on", async () => {
    for (const harness of ["claude", "codex"] as const) {
      sent.length = 0;
      asked.length = 0;
      engine.turnEnd = [{ action: "continue", reason: REASON, milestone: "m4" }];
      const session = agent(harness);
      const { submit } = await mountSend(session);
      await act(async () => {
        submit(session.id, "Build the shop", [], { origin: "owner" });
      });
      await settle();
      expect(turnEnds(), harness).toHaveLength(0);
      expect(sent, harness).toHaveLength(1);
    }
  });
});

describe("the owner's messages", () => {
  // Fails if a message that says stop does not hold the roadmap, or the next message does not let it go on.
  it("a stop message holds the roadmap and the next message resumes it", async () => {
    const session = agent("claude");
    const { submit } = await mountSend(session);
    await act(async () => {
      submit(session.id, "stop", [], { origin: "owner" });
    });
    await settle();
    await act(async () => {
      submit(session.id, "now add a footer", [], { origin: "owner" });
    });
    await settle();
    expect(asked.filter((body) => body.ask !== "turn_end").map((body) => body.ask)).toEqual(["stop", "resume"]);
  });

  // Fails if Watchman's own continue is taken for the owner speaking (it would resume a roadmap the owner stopped).
  it("what Watchman sends on its own never resumes or stops the roadmap", async () => {
    engine.turnEnd = [{ action: "continue", reason: REASON, milestone: "m4" }];
    const session = agent("cursor");
    const { submit } = await mountSend(session);
    await act(async () => {
      submit(session.id, "Build the shop", [], { origin: "automated:resume" });
    });
    await settle();
    expect(asked.filter((body) => body.ask === "stop" || body.ask === "resume")).toEqual([]);
  });
});
