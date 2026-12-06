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
 * A TURN THAT ENDS ON A QUESTION CARD, through the real send path (`useSubmitSession.ts`): Codex's
 * request_user_input_async asks and ends its turn, so the card outlives the turn (`answerAsMessage`).
 * The turn's end must not call the work done (`turnSpeech.ts` workDoneDue) nor send the agent on
 * (`roadmapFlow.ts` continueRoadmap), and the owner's next message is the answer. It stops at the
 * agent's process (`sendHarnessTurn`), the engine (`engineJson`) and the speaker. Each case names what breaks it.
 */

const REASON = "Roadmap not done: continue with milestone m4 (Pages): write the pages.";

const sent = vi.hoisted(() => [] as string[]);
const asked = vi.hoisted(() => [] as Record<string, unknown>[]);
const script = vi.hoisted(() => ({ events: [] as unknown[] }));
const said = vi.hoisted(() => [] as unknown[][]);

vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    // The agent: records what it was sent, sends the scripted events and ends the turn.
    sendHarnessTurn: async (input: { text: string; onEvent: (event: HarnessEvent) => void }) => {
      sent.push(input.text);
      await Promise.resolve();
      for (const event of script.events) input.onEvent(event as HarnessEvent);
    },
    isLiveHarness: () => true,
    generateHarnessTitle: () => Promise.resolve(""),
    generateHarnessBranchName: () => Promise.resolve(""),
  };
});
vi.mock("../../features/memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/memory/model/memoryEngine")>()),
  engineJson: async (path: string, init?: { json?: Record<string, unknown> }) => {
    if (!path.endsWith("/project/roadmap")) throw new Error("no engine in a unit test");
    const body = init?.json ?? {};
    asked.push(body);
    // The first turn end is sent on; later ones are let be, so a continue cannot loop.
    if (body.ask === "turn_end")
      return asked.filter((entry) => entry.ask === "turn_end").length === 1
        ? { action: "continue", reason: REASON, milestone: "m4" }
        : { action: "allow", reason: "done", milestone: null };
    return { registered: true, setup_done: true, milestones: [], next: null, finished: false, stopped: false };
  },
}));
vi.mock("../../features/voice/model/turnSpeech", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/voice/model/turnSpeech")>()),
  // Voice mode's own session, which said its reply as it was written.
  finishTurnSpeech: () => true,
  sayWorkDone: (...args: unknown[]) => {
    said.push(args);
  },
}));
vi.mock("../../features/voice/model/readAloud", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/voice/model/readAloud")>()),
  speaksSessionReply: () => true,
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

const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent.length = 0;
  asked.length = 0;
  said.length = 0;
  script.events = [];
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

// Cursor: Watchman, not the agent's own Stop hook, asks the engine about the roadmap at its turn end.
const agent = () => ({ ...newSession("cursor", "~"), title: "Pool" }) as Session;

const CARD = {
  type: "question.asked",
  requestId: 1,
  title: "What kind of pool game would you like?",
  questions: [
    {
      id: "q1",
      prompt: "What kind of pool game would you like?",
      multiSelect: false,
      allowCustom: true,
      options: [{ id: "Local two-player 8-ball", label: "Local two-player 8-ball" }],
    },
  ],
  answerAsMessage: true,
};

describe("a turn that ends on a question card", () => {
  // Fails if the card closes with the turn, if the closing line calls the work done, or if the roadmap
  // sends the agent on in the owner's place.
  it("keeps the card, is not called done, and is not sent on", async () => {
    script.events = [
      { type: "message.delta", text: "I wrote the design notes." },
      { type: "message.completed" },
      CARD,
    ];
    const session = agent();
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "Make a pool game", [], { origin: "owner" });
    });
    await settle();

    const after = sessionsRef.current[0]!;
    expect(after.busy).toBe(false);
    expect(after.pendingQuestion).toMatchObject({ requestId: 1, answerAsMessage: true });
    expect(said).toHaveLength(1);
    expect(said[0]![5]).toBe(true);
    expect(asked.filter((body) => body.ask === "turn_end")).toEqual([]);
    expect(sent).toEqual(["Make a pool game"]);
  });

  // Fails if a typed message leaves the card open, or is not sent as the next turn.
  it("closes when the owner types the answer instead", async () => {
    script.events = [CARD];
    const session = agent();
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "Make a pool game", [], { origin: "owner" });
    });
    await settle();
    expect(sessionsRef.current[0]!.pendingQuestion?.requestId).toBe(1);

    script.events = [];
    await act(async () => {
      submit(session.id, "Two players, green felt", [], { origin: "owner" });
    });
    await settle();
    expect(sessionsRef.current[0]!.pendingQuestion).toBeUndefined();
    // The answer's own turn ends with nothing open, so the roadmap may send it on after.
    expect(sent.slice(0, 2)).toEqual(["Make a pool game", "Two players, green felt"]);
  });
});

describe("a worker's turn that ends on a question card", () => {
  // Fails if the lead reads an empty result: the card replaces the agent's text, so the
  // result it is handed must carry the question for it to answer.
  it("hands the question to the orchestration in the turn's result", async () => {
    script.events = [CARD];
    const session = agent();
    const { submit } = await mountSend(session);
    const settled = vi.fn();
    await act(async () => {
      submit(session.id, "Make a pool game", [], { managed: true, onSettled: settled });
    });
    await settle();
    expect(settled).toHaveBeenCalledOnce();
    expect(settled.mock.calls[0]![0]).toMatchObject({
      status: "completed",
      text: "What kind of pool game would you like? (Local two-player 8-ball)",
    });
  });

  // Fails if `managed: true` rejects an idle session carrying `pendingSwitch` (e.g. after CLI
  // fallback or a model switch), which deadlocks orchestrator Resume with
  // "Session is unavailable or already running".
  it("accepts a managed orchestrator submit when the idle session has a pendingSwitch", async () => {
    script.events = [{ type: "message.delta", text: "Resumed on new provider." }, { type: "message.completed" }];
    const session: Session = {
      ...agent(),
      pendingSwitch: {
        from: "codex",
        fromModel: "codex:gpt-6.2-astra",
        skipOutgoingRecap: true,
      },
    };
    const { submit, sessionsRef } = await mountSend(session);
    const settled = vi.fn();
    await act(async () => {
      submit(session.id, "Resume orchestration turn", [], { managed: true, onSettled: settled });
    });
    await settle();
    expect(settled).toHaveBeenCalledOnce();
    expect(settled.mock.calls[0]![0]).toMatchObject({
      status: "completed",
      text: "Resumed on new provider.",
    });
    expect(sessionsRef.current[0]!.pendingSwitch).toBeUndefined();
  });
});

describe("a turn that ends with nothing asked", () => {
  // Fails if the guard above holds back an ordinary turn's closing line or its roadmap.
  it("may be called done and sent on as before", async () => {
    script.events = [{ type: "message.delta", text: "All of it is in place." }, { type: "message.completed" }];
    const session = agent();
    const { submit } = await mountSend(session);
    await act(async () => {
      submit(session.id, "Make a pool game", [], { origin: "owner" });
    });
    await settle();
    // Its own turn, then the roadmap's continue, each with a closing line that may be said.
    expect(said.map((args) => args[5])).toEqual([false, false]);
    expect(asked.filter((body) => body.ask === "turn_end")).toHaveLength(2);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain(REASON);
  });
});
