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
 * EACH ORCHESTRATOR STAGE DOES EXACTLY ITS JOB AND STOPS (the owner, 2026-11-21), through the real send path
 * (`useSubmitSession.ts`): a selected stage never starts the full loop, and Full still runs the whole flow. It stops
 * at the engine's proposal call (`orchEngine.propose`), the proxy (`postToProxy`, `researchWithProof`) and the
 * agent's process (`sendHarnessTurn`). Each case names what breaks it.
 */
const calls = vi.hoisted(() => ({
  propose: [] as Record<string, unknown>[],
  respond: [] as unknown[],
  post: [] as unknown[][],
  research: [] as unknown[][],
  turns: [] as string[],
  ensureRepo: [] as Array<{ cwd: string; baseline: boolean }>,
  ensureRepoResult: { state: "ready" } as import("../../features/projects/model/projectRepository").RepositoryOutcome,
}));

vi.mock("../../shared/appLog", () => ({ appLog: () => undefined }));
vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    sendHarnessTurn: async (input: { text: string }) => {
      calls.turns.push(input.text);
    },
    isLiveHarness: () => true,
    generateHarnessTitle: () => Promise.resolve(""),
    generateHarnessBranchName: () => Promise.resolve(""),
  };
});
vi.mock("../../features/orchestration/engine/orchEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../features/orchestration/engine/orchEngine")>();
  return {
    ...real,
    orchEngine: {
      ...real.orchEngine,
      planContext: async () => ({ project: "p", text: "", problems: [] }),
      propose: async (body: Record<string, unknown>) => {
        calls.propose.push(body);
        return { proposal_id: "p1", prompt: "PLAN PROMPT", problems: [] };
      },
      respond: async (id: string, body: unknown) => {
        calls.respond.push(body);
        return { proposal: { proposal_id: id, status: "invalid", error: "not a unit test's plan" } };
      },
    },
  };
});
// The worker models the planner may use (the installed CLIs' catalog): none in a unit test, so one is given.
vi.mock("../../features/orchestration/model/orchestrationCatalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/orchestration/model/orchestrationCatalog")>()),
  discoverOrchestrationSettings: async () => ({
    choices: [{ harness: "claude", model: "claude:test", name: "Test" }],
    maxWorkers: 2,
  }),
}));
vi.mock("../../features/projects/model/engineProjects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/projects/model/engineProjects")>()),
  engineKnowsFolder: async () => true,
}));
vi.mock("../../features/projects/model/projectRepository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/projects/model/projectRepository")>()),
  ensureOnce: async (cwd: string, _deps?: unknown, baseline = false) => {
    calls.ensureRepo.push({ cwd, baseline });
    return calls.ensureRepoResult;
  },
}));
vi.mock("../../features/memory/model/ownerConsole", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/memory/model/ownerConsole")>()),
  postToProxy: async (...args: unknown[]) => {
    calls.post.push(args);
  },
}));
vi.mock("../../features/memory/model/proxyResearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/memory/model/proxyResearch")>()),
  researchWithProof: async (...args: unknown[]) => {
    calls.research.push(args);
    return {
      markdown: "## Research: q\n- [official] T (docs.example.com, 2026-05) https://docs.example.com/a\n  > \"The library streams.\"\n",
      report: {
        question: "q",
        findings: [{ claim: "c", sources: [{ url: "https://docs.example.com/a", host: "docs.example.com", title: "T", tier: "official", published: "2026-05", quote: "The library streams." }], corroborated: false, conflict: "", score: 70 }],
        gaps: [],
        dropped_sources: 0,
        generated_at: 1,
      },
      filed: 1,
    };
  },
}));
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
// A project folder is where it was (the desktop app checks it on disk before a send).
vi.mock("../../features/projects/model/projectLocation", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  synchronizeProjectLocation: async (path: string) => ({ path, identity: "test", moved: false }),
}));

const { newSession } = await import("../../features/sessions/model/session");
const { applyHarnessEvents } = await import("../../integrations/harness");
const { useSubmitSession } = await import("./useSubmitSession");
const { draftingRequest } = await import("../../features/orchestration/model/orchestrationStage");

const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.propose.length = 0;
  calls.respond.length = 0;
  calls.post.length = 0;
  calls.research.length = 0;
  calls.turns.length = 0;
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

const settle = async (ms = 20) => {
  for (let i = 0; i < 8; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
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
    submitAfterProjectSyncRef: { current: (() => false) as unknown },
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
    // As App.tsx wires it: a turn in a project folder is sent again by the same submit once the folder is checked.
    input.submitAfterProjectSyncRef.current = submit as never;
    return null;
  }
  await act(async () => root.render(createElement(Driver)));
  return { submit: (...args: Parameters<NonNullable<typeof submit>>) => submit!(...args), sessionsRef };
}

// "~" is the folder the other send-path tests use: a real folder would be synced with the app first.
const fresh = () => ({ ...newSession("claude", "~"), title: "Work" }) as Session;
// A card is planned only in a project folder: with none ("~", no project yet) the turn is a chat that makes the project.
// It works in the folder itself, as a worktree would be made through the desktop app first.
const inProject = () => ({ ...newSession("claude", "/work/app"), title: "Work", workspaceMode: "local" }) as Session;
const owner = { origin: "owner" as const, intent: "orchestrate" as const };

describe("a selected stage never starts the full loop", () => {
  // Fails if Planning opens an orchestration card, plans anything or sends the agent a turn.
  it("Planning goes to the proxy only", async () => {
    const session = fresh();
    const { submit, sessionsRef } = await mountSend(session);
    let accepted: unknown;
    await act(async () => {
      accepted = submit(session.id, "an invoicing app", [], { ...owner, orchestrationStage: "planning" });
    });
    await settle();
    expect(accepted).toBe(true);
    expect(calls.post).toHaveLength(1);
    expect(String(calls.post[0]![0]).toLowerCase()).toContain("research first");
    expect(calls.post[0]![1]).toBe("~");
    expect(calls.post[0]![2]).toBe("prd");
    expect(calls.propose, "no orchestration card is opened").toEqual([]);
    expect(calls.turns, "no agent turn is sent").toEqual([]);
    expect(calls.research).toEqual([]);
    expect(sessionsRef.current[0]!.blocks.some((b) => b.orchestration)).toBe(false);
  });

  // Fails if Research opens a card, sends an agent turn, or reaches the PRD conversation.
  it("Research goes to the proxy's research only, and its answer carries the proof", async () => {
    const session = fresh();
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "does the library stream?", [], { ...owner, orchestrationStage: "research" });
    });
    await settle();
    expect(calls.research).toEqual([["~", "does the library stream?"]]);
    expect(calls.post).toEqual([]);
    expect(calls.propose).toEqual([]);
    expect(calls.turns).toEqual([]);
    const answer = sessionsRef.current[0]!.blocks.filter((b) => b.role === "assistant").map((b) => b.text).join("\n");
    expect(answer).toContain("https://docs.example.com/a");
    expect(answer).toContain("The library streams.");
  });

  // Fails if a stage is stepped aside as the default is (busy, a pending answer): it is the owner's own explicit job.
  it("is not stepped aside for a session with an open question", async () => {
    const session = { ...fresh(), pendingQuestion: { requestId: 1, questions: [], answerAsMessage: true } } as unknown as Session;
    const { submit } = await mountSend(session);
    await act(async () => {
      submit(session.id, "research it", [], { ...owner, orchestrationStage: "research" });
    });
    await settle();
    expect(calls.research).toHaveLength(1);
  });
});

describe("Drafting is the orchestrator's own documents-only card", () => {
  // Fails if Drafting plans without the documents-only flag, or its request is not the documents-only one.
  it("opens a card with docs_only, planned from the documents-only request", async () => {
    const session = inProject();
    const { submit } = await mountSend(session);
    await act(async () => {
      submit(session.id, "the PRD and architecture", [], { ...owner, orchestrationStage: "drafting", agentPrompt: draftingRequest("the PRD and architecture") });
    });
    await settle();
    expect(calls.propose).toHaveLength(1);
    expect(calls.propose[0]!.docs_only).toBe(true);
    expect(String(calls.propose[0]!.request)).toContain("DOCUMENTS ONLY");
    expect(String(calls.propose[0]!.request)).toContain("No task writes code");
    // The planner is asked once; nothing was posted to the proxy or researched.
    expect(calls.post).toEqual([]);
    expect(calls.research).toEqual([]);
  });
});

// The owner's Mac, 2026-11-27: an orchestrator chat with no project sent cwd "" and the engine answered 400. With no
// folder there is nothing for memory: the turn is a chat that may make the project, and nothing goes to the engine.
describe("the orchestrator with no project folder", () => {
  it("sends the agent a chat turn, with no card and no call to the engine", async () => {
    const session = fresh();
    const { submit, sessionsRef } = await mountSend(session);
    await act(async () => {
      submit(session.id, "build me an invoicing app", [], { ...owner, modeDefault: true });
    });
    await settle();
    expect(calls.propose, "no card is planned").toEqual([]);
    expect(calls.turns, "the agent gets the turn").toHaveLength(1);
    expect(sessionsRef.current[0]!.blocks.some((b) => b.orchestration)).toBe(false);
  });
});

describe("Full still runs the whole flow", () => {
  // Fails if Full lost its card or gained the documents-only flag.
  it("opens an ordinary card, with no documents-only flag, and no stage job runs", async () => {
    const session = inProject();
    const { submit } = await mountSend(session);
    await act(async () => {
      await submit(session.id, "add a dark mode", [], { ...owner, modeDefault: true });
    });
    await settle();
    expect(calls.propose).toHaveLength(1);
    expect(calls.propose[0]!.docs_only).toBeUndefined();
    expect(String(calls.propose[0]!.request)).toBe("add a dark mode");
    expect(calls.post).toEqual([]);
    expect(calls.research).toEqual([]);
    // Repository baseline check runs BEFORE opening the engine proposal / adding any orchestrator agent.
    expect(calls.ensureRepo).toContainEqual({ cwd: "/work/app", baseline: true });
  });

  it("checks the project baseline commit BEFORE adding workers and guides a writable agent to resolve any issue instead of hard-blocking", async () => {
    calls.propose.length = 0;
    calls.ensureRepo.length = 0;
    calls.turns.length = 0;
    calls.ensureRepoResult = {
      state: "failed",
      message: "The commit of repo was not made: .DS_Store is outside the project layout.",
    };
    try {
      const session = inProject();
      const { submit, sessionsRef } = await mountSend(session);
      await act(async () => {
        await submit(session.id, "add a dark mode", [], { ...owner, modeDefault: true });
      });
      await settle();
      expect(calls.ensureRepo).toEqual([{ cwd: "/work/app", baseline: true }]);
      expect(calls.propose).toEqual([]);
      expect(calls.turns).toHaveLength(1);
      expect(calls.turns[0]).toContain("Repository Setup Guidance");
      expect(calls.turns[0]).toContain(".DS_Store is outside the project layout");
      expect(calls.turns[0]).toContain("add a dark mode");
      const invalidCard = sessionsRef.current[0]!.blocks.find((b) => b.orchestration?.status === "invalid");
      expect(invalidCard).toBeUndefined();
    } finally {
      calls.ensureRepoResult = { state: "ready" };
    }
  });
});
