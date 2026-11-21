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
 * ORCHESTRATOR IS EVERY SESSION'S DEFAULT MODE (owner, 2026-11-20), through the real send path
 * (`useSubmitSession.ts`, `submitMode.ts`): a message the composer sent with no mode chosen
 * (`modeDefault`) is planned by the orchestrator, unless the session is in an orchestration run, or the
 * message answers something. Each submit writes one `session.submit` line. It stops at the agent's process
 * (`sendHarnessTurn`), the engine (`engineJson`) and the app log (`appLog`).
 */

const sent = vi.hoisted(() => [] as { text: string; intent?: string }[]);
const logged = vi.hoisted(() => [] as { event: string; detail: string }[]);

vi.mock("../../shared/appLog", () => ({
  appLog: (event: string, detail = "") => {
    logged.push({ event, detail });
  },
}));
vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    sendHarnessTurn: async (input: { text: string; intent?: string }) => {
      sent.push({ text: input.text, intent: input.intent });
    },
    isLiveHarness: () => true,
    generateHarnessTitle: () => Promise.resolve(""),
    generateHarnessBranchName: () => Promise.resolve(""),
  };
});
vi.mock("../../features/memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/memory/model/memoryEngine")>()),
  engineJson: async () => {
    throw new Error("no engine in a unit test");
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
const { orchestrator } = await import("../../features/orchestration/model/orchestrator");
const { useSubmitSession } = await import("./useSubmitSession");

const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent.length = 0;
  logged.length = 0;
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = async (ms = 20) => {
  for (let i = 0; i < 6; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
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

const fresh = () => ({ ...newSession("claude", "~"), title: "Work" }) as Session;
/** An old session: it has a history, as one opened from the sidebar after a restart does. */
const old = (): Session => {
  const session = fresh();
  return {
    ...session,
    blocks: [
      { id: "u1", role: "user", text: "fix the build" },
      { id: "a1", role: "assistant", text: "Done. The build passes." },
    ],
  } as Session;
};

const lastUserIntent = (sessions: { current: Session[] }) =>
  [...sessions.current[0]!.blocks].reverse().find((block) => block.role === "user")?.intent;
const submitLines = () => logged.filter((entry) => entry.event === "session.submit").map((entry) => entry.detail);

describe("a message sent with no mode chosen", () => {
  // Fails if a new session's plain message is not planned by the orchestrator, or the log line is missing.
  it.each([
    ["a new session", fresh],
    ["an old session", old],
  ])("goes as orchestrate in %s, and the log line says so", async (_name, make) => {
    const session = make();
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "add a dark mode", [], { origin: "owner", intent: "orchestrate", modeDefault: true });
    });
    await settle();
    expect(lastUserIntent(sessionsRef)).toBe("orchestrate");
    expect(submitLines()).toEqual([`session=${session.id} mode=orchestrate reason=default`]);
  });

  // Fails if choosing a plain agent, or plan, for one message still goes through the orchestrator.
  it("goes as the owner chose when the mode was chosen: a plain agent, or plan", async () => {
    const session = fresh();
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "rename the helper", [], { origin: "owner", intent: "default" });
    });
    await settle();
    expect(lastUserIntent(sessionsRef)).toBeUndefined();
    expect(sent.map((turn) => turn.text)).toContain("rename the helper");
    await act(async () => {
      submit(session.id, "sketch the refactor", [], { origin: "owner", intent: "plan" });
    });
    await settle();
    expect(lastUserIntent(sessionsRef)).toBe("plan");
    expect(submitLines()).toEqual([
      `session=${session.id} mode=default reason=chosen`,
      `session=${session.id} mode=plan reason=chosen`,
    ]);
  });
});

describe("a message the default steps aside for", () => {
  // Fails if a lead already in a run starts a second proposal for every message the owner types.
  it("stays a plain turn in a session that leads an orchestration run", async () => {
    const session = old();
    vi.spyOn(orchestrator, "forSession").mockReturnValue({ leadId: session.id, status: "active", tasks: [] } as never);
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "how is it going", [], { origin: "owner", intent: "orchestrate", modeDefault: true });
    });
    await settle();
    expect(lastUserIntent(sessionsRef)).toBeUndefined();
    expect(submitLines()).toEqual([`session=${session.id} mode=default reason=in-run`]);
  });

  // Fails if a message that goes through the project-location check (it re-enters `submit` with `projectLocationReady`)
  // writes its `session.submit` line a second time: the owner's Mac log had every line twice in one millisecond.
  it("writes one session.submit line when the message re-enters after the project check", async () => {
    const session = old();
    const { submit } = await mountSend(session);
    await act(async () => {
      submit(session.id, "add a dark mode", [], { origin: "owner", intent: "orchestrate", modeDefault: true });
    });
    await settle();
    await act(async () => {
      submit(session.id, "add a dark mode", [], { origin: "owner", intent: "orchestrate", modeDefault: true, projectLocationReady: true });
    });
    await settle();
    expect(submitLines()).toEqual([`session=${session.id} mode=orchestrate reason=default`]);
  });

  // Fails if a worker session starts its own orchestration.
  it("stays a plain turn in a worker session", async () => {
    const session = { ...old(), orchestrationLeadId: "lead-1" } as Session;
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "use the other module", [], { origin: "owner", intent: "orchestrate", modeDefault: true });
    });
    await settle();
    expect(lastUserIntent(sessionsRef)).toBeUndefined();
    expect(submitLines()).toEqual([`session=${session.id} mode=default reason=in-run`]);
  });

  // Fails if "yes, do it" to an agent's question card starts a new orchestration.
  it("stays a plain turn when it answers a pending question", async () => {
    const session = {
      ...old(),
      pendingQuestion: { requestId: 1, questions: [], answerAsMessage: true },
    } as unknown as Session;
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "yes, do it", [], { origin: "owner", intent: "orchestrate", modeDefault: true });
    });
    await settle();
    expect(lastUserIntent(sessionsRef)).toBeUndefined();
    expect(submitLines()).toEqual([`session=${session.id} mode=default reason=answer`]);
  });

  // Fails if a reply typed to a proposal still waiting for approval plans another proposal.
  it("stays a plain turn when it replies to a proposal waiting for approval", async () => {
    const base = old();
    const session = {
      ...base,
      blocks: [
        ...base.blocks,
        { id: "p1", role: "assistant", text: "plan", orchestration: { status: "ready" } },
      ],
    } as unknown as Session;
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "ok", [], { origin: "owner", intent: "orchestrate", modeDefault: true });
    });
    await settle();
    expect(lastUserIntent(sessionsRef)).toBeUndefined();
    expect(submitLines()).toEqual([`session=${session.id} mode=default reason=answer`]);
  });

  // Fails if an explicit /orchestrator in a run is let through: the refusal that was there stays.
  it("still refuses a typed /orchestrator while a run is active", async () => {
    const session = old();
    vi.spyOn(orchestrator, "forSession").mockReturnValue({ leadId: session.id, status: "active", tasks: [] } as never);
    const { submit } = await mountSend(session);
    let accepted: unknown;
    await act(async () => {
      accepted = submit(session.id, "again", [], { origin: "owner", intent: "orchestrate" });
    });
    expect(accepted).toBe(false);
    expect(submitLines()).toEqual([`session=${session.id} mode=orchestrate reason=in-run`]);
  });

  // Fails if Watchman's own turns are logged as the owner's choice.
  it("logs a turn Watchman sent on its own as auto", async () => {
    const session = old();
    const { submit } = await mountSend(session);
    await act(async () => {
      submit(session.id, "continue", [], { origin: "automated:continue" as never });
    });
    await settle();
    expect(submitLines()).toEqual([`session=${session.id} mode=default reason=auto`]);
  });
});
