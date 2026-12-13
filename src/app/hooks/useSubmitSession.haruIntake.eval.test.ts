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
import { INTAKE_JSON_MARKER } from "../../features/sessions/model/haruIntake";

const sentTurns = vi.hoisted(() => [] as Array<{ text: string; harness: string }>);
const intakeCalls = vi.hoisted(() => [] as Array<{ prompt: string; forceCoder?: boolean }>);
const mockIntakeResponse = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    sendHarnessTurn: async (input: {
      text: string;
      harness: string;
      onEvent: (ev: HarnessEvent) => void;
    }) => {
      sentTurns.push({ text: input.text, harness: input.harness });
      input.onEvent({ type: "message.delta", text: "Coder finished the edit." });
      input.onEvent({ type: "message.completed" });
    },
    isLiveHarness: () => true,
    canSteerHarness: () => true,
  };
});

vi.mock("../../features/sessions/model/haruIntake", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../features/sessions/model/haruIntake")>();
  return {
    ...real,
    requestHaruIntake: vi.fn(async (params: { prompt: string; forceCoder?: boolean }) => {
      intakeCalls.push({ prompt: params.prompt, forceCoder: params.forceCoder });
      return mockIntakeResponse.current as Awaited<ReturnType<typeof real.requestHaruIntake>>;
    }),
    updateHaruCompactState: vi.fn(async () => true),
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: () => Promise.resolve(),
  listen: () => Promise.resolve(() => undefined),
}));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => false }));

const { newSession } = await import("../../features/sessions/model/session");
const { applyHarnessEvents } = await import("../../integrations/harness");
const { useSubmitSession } = await import("./useSubmitSession");

const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;
let sessionsRef: MutableRefObject<Session[]>;
let submit: ReturnType<typeof useSubmitSession> | null;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sentTurns.length = 0;
  intakeCalls.length = 0;
  mockIntakeResponse.current = null;
  localStorage.clear();
  const idle = { ...newSession("claude", "~"), title: "Intake Eval", busy: false } as Session;
  sessionsRef = { current: [idle] };
  const queued = new Map<string, HarnessEvent[]>();
  const input = {
    sessionsRef,
    setSessions: (next: Session[] | ((prev: Session[]) => Session[])) => {
      sessionsRef.current = typeof next === "function" ? next(sessionsRef.current) : next;
    },
    activeSessionIdRef: { current: idle.id },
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

async function runTurn(text: string, options?: SubmitOptions) {
  const session = sessionsRef.current[0]!;
  await act(async () => {
    expect(submit!(session.id, text, [], options)).toBe(true);
  });
  for (let i = 0; i < 8; i += 1) {
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 5)));
  }
  return sessionsRef.current[0]!;
}

describe("useSubmitSession Haru intake end-to-end evals", () => {
  it("answers read-only lookup questions directly via Haru WITHOUT invoking the big coding model", async () => {
    mockIntakeResponse.current = {
      ok: true,
      route: "answer_directly",
      original_message: "where is FOLLOW_UP_BEHAVIOR_DEFAULT defined?",
      rewritten_request: "Where is FOLLOW_UP_BEHAVIOR_DEFAULT defined?",
      direct_answer: "FOLLOW_UP_BEHAVIOR_DEFAULT is in src/features/settings/model/settings.ts:1352.",
      can_escalate: true,
      model: "gemini-flash",
    };

    const settled = await runTurn("where is FOLLOW_UP_BEHAVIOR_DEFAULT defined?");
    // Big coding harness was NEVER called (0 big-model spend!)
    expect(sentTurns).toHaveLength(0);
    expect(intakeCalls).toHaveLength(1);
    const assistantText = settled.blocks
      .filter((b) => b.role === "assistant")
      .map((b) => b.text)
      .join("\n");
    expect(assistantText).toContain("src/features/settings/model/settings.ts:1352");
    expect(assistantText).toContain("saved 1 coding-model turn");
  });

  it("attaches compact <incord_intake_json> brief (with verbatim original_message) on coding turns and forceCoder escalation", async () => {
    mockIntakeResponse.current = {
      ok: true,
      route: "code_locate",
      original_message: "fix teh hover border inside NewsBox.tsx",
      rewritten_request: "Fix the hover border inside NewsBox.tsx.",
      packet: {
        route: "code_locate",
        original_message: "fix teh hover border inside NewsBox.tsx",
        rewritten_request: "Fix the hover border inside NewsBox.tsx.",
        topic: "chat-ui",
        compact_state: "NewsBox thumbnails rendered with ghost buttons.",
        topics: [],
        memory: [],
        files: [{ path: "src/features/chat/ui/NewsBox.tsx", lines: "68-115", source: "code_index" }],
        code: [{ symbol: "NewsBox", path: "src/features/chat/ui/NewsBox.tsx", line: 28 }],
        links: [],
        research: [],
      },
    };

    await runTurn("fix teh hover border inside NewsBox.tsx", { forceCoder: true });
    expect(intakeCalls[0]?.forceCoder).toBe(true);
    expect(sentTurns).toHaveLength(1);
    expect(sentTurns[0]!.text).toContain(INTAKE_JSON_MARKER);
    expect(sentTurns[0]!.text).toContain("fix teh hover border inside NewsBox.tsx");
    expect(sentTurns[0]!.text).toContain("src/features/chat/ui/NewsBox.tsx");
  });

  it("fails soft cleanly when Haru intake is offline and sends the prompt directly to the coding model", async () => {
    mockIntakeResponse.current = null;

    await runTurn("implement backoff retry logic in worker");
    expect(sentTurns).toHaveLength(1);
    expect(sentTurns[0]!.text).toContain("implement backoff retry logic in worker");
    expect(sentTurns[0]!.text).not.toContain(INTAKE_JSON_MARKER);
  });
});
