// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markTurnInterrupted } from "../../features/sessions/model/inFlight";
import { newSession, type Session } from "../../features/sessions/model/session";
import { setCachedSubagentLimitForTest } from "../../features/settings/model/subagentLimit";

const askMock = vi.hoisted(() => vi.fn<(msg: string, opts?: unknown) => Promise<boolean>>());
const replaceInFlightMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: askMock }));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => false }));
vi.mock("../../integrations/harness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../integrations/harness")>()),
  isLiveHarness: () => true,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({
  emit: () => Promise.resolve(),
  listen: () => Promise.resolve(() => undefined),
}));
vi.mock("../../features/sessions/data/sessionStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/sessions/data/sessionStore")>()),
  replaceInFlightSessions: replaceInFlightMock,
}));
vi.mock("../../features/settings/model/subagentLimit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../features/settings/model/subagentLimit")>();
  return {
    ...actual,
    fetchSubagentLimit: vi.fn(async () => ({
      value: actual.cachedSubagentLimit(),
      min: 1,
      max: 3,
      fallback: 2,
    })),
  };
});

const { buildResumeInterruptedPrompt, useHandoffAndCompact } = await import("./useHandoffAndCompact");

function interruptedSession(cwd: string, id: string): Session {
  return markTurnInterrupted({
    ...newSession("claude", cwd),
    id,
    providerSessionId: `ps-${id}`,
    blocks: [{ id: `u-${id}`, role: "user", text: "build feature" }],
  });
}

describe("useHandoffAndCompact interrupted session confirmation and concurrency cap", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    askMock.mockReset();
    replaceInFlightMock.mockClear();
    setCachedSubagentLimitForTest(2);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("asks before resuming interrupted sessions and launches nothing when declined", async () => {
    askMock.mockResolvedValueOnce(false);
    const submitted: string[] = [];
    const initial = [
      interruptedSession("/work/trendkia", "s1"),
      interruptedSession("/work/inveda", "s2"),
    ];

    function Harness() {
      const [sessions, setSessions] = useState(initial);
      const sessionsRef = useRef(sessions);
      sessionsRef.current = sessions;
      useHandoffAndCompact({
        sessions,
        sessionsRef,
        setSessions,
        turnGen: useRef(new Map()),
        handoffWrites: useRef(new Map()),
        enqueueHarnessEvent: () => {},
        flushHarnessEvents: () => {},
        openSessionBeside: () => {},
        onSubmit: (id) => {
          submitted.push(id);
        },
      });
      return null;
    }

    act(() => {
      root.render(createElement(Harness));
    });
    await vi.waitFor(() => expect(askMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(replaceInFlightMock).toHaveBeenCalledWith([]));
    expect(askMock.mock.calls[0]?.[0]).toContain("2 interrupted sessions");
    expect(askMock.mock.calls[0]?.[0]).toContain("trendkia");
    expect(askMock.mock.calls[0]?.[0]).toContain("inveda");
    expect(askMock.mock.calls[0]?.[0]).toContain("At most 2 will run at once");
    expect(submitted).toEqual([]);
  });

  it("launches at most subagentLimit (2) approved sessions at once and queues the rest until slots free", async () => {
    askMock.mockResolvedValueOnce(true);
    const submitted: string[] = [];
    const initial = [
      interruptedSession("/work/trendkia", "s1"),
      interruptedSession("/work/trendkia", "s2"),
      interruptedSession("/work/inveda", "s3"),
      interruptedSession("/work/watchman", "s4"),
    ];
    let updateSessions!: (fn: (all: Session[]) => Session[]) => void;

    function Harness() {
      const [sessions, setSessions] = useState(initial);
      const sessionsRef = useRef(sessions);
      sessionsRef.current = sessions;
      updateSessions = (fn) => {
        setSessions((prev) => {
          const next = fn(prev);
          sessionsRef.current = next;
          return next;
        });
      };
      useHandoffAndCompact({
        sessions,
        sessionsRef,
        setSessions,
        turnGen: useRef(new Map()),
        handoffWrites: useRef(new Map()),
        enqueueHarnessEvent: () => {},
        flushHarnessEvents: () => {},
        openSessionBeside: () => {},
        onSubmit: (id) => {
          submitted.push(id);
          // Mark submitted session busy like the real submit path does.
          updateSessions((all) =>
            all.map((entry) =>
              entry.id === id
                ? {
                    ...entry,
                    busy: true,
                    blocks: [...entry.blocks, { id: `c-${id}`, role: "user", text: "Continue" }],
                  }
                : entry,
            ),
          );
        },
      });
      return null;
    }

    act(() => {
      root.render(createElement(Harness));
    });

    // Only 2 of 4 launched immediately!
    await vi.waitFor(() => expect(submitted).toEqual(["s1", "s2"]));

    // When s1 finishes (busy -> false), s3 starts automatically; s4 still waits.
    act(() => {
      updateSessions((all) =>
        all.map((entry) => (entry.id === "s1" ? { ...entry, busy: false } : entry)),
      );
    });
    await vi.waitFor(() => expect(submitted).toEqual(["s1", "s2", "s3"]));

    // When s2 finishes, s4 starts.
    act(() => {
      updateSessions((all) =>
        all.map((entry) => (entry.id === "s2" ? { ...entry, busy: false } : entry)),
      );
    });
    await vi.waitFor(() => expect(submitted).toEqual(["s1", "s2", "s3", "s4"]));
  });

  it("formats single and multi-project prompts clearly", () => {
    const prompt = buildResumeInterruptedPrompt(
      [interruptedSession("/work/trendkia", "s1")],
      2,
    );
    expect(prompt).toContain("1 interrupted session");
    expect(prompt).toContain("trendkia");
    expect(prompt).toContain("At most 2 will run at once");
  });
});
