// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block, Session } from "../../features/sessions/model/session";

type PendingRun = {
  prompt: string;
  signal: AbortSignal;
  resolve: (value: string) => void;
  reject: (err: unknown) => void;
};

const pendingRuns: PendingRun[] = [];
const abortedFlags: boolean[] = [];

vi.mock("../../integrations/harness", () => ({
  runHarnessTextPrompt: vi.fn((opts: { prompt: string; signal: AbortSignal }) => {
    return new Promise<string>((resolve, reject) => {
      const idx = abortedFlags.length;
      abortedFlags.push(false);
      opts.signal.addEventListener("abort", () => {
        abortedFlags[idx] = true;
        reject(new DOMException("Aborted", "AbortError"));
      });
      pendingRuns.push({ prompt: opts.prompt, signal: opts.signal, resolve, reject });
    });
  }),
}));

vi.mock("../../features/chat/model/research", () => ({
  canResearch: () => false,
}));

vi.mock("../../features/voice/model/turnSpeech", () => ({
  dropAside: vi.fn(),
  failAside: vi.fn(),
  finishAside: vi.fn(),
  observeAsideEvent: vi.fn(),
}));

const { useBtwThreads } = await import("./useBtwThreads");

let host: HTMLDivElement;
let root: Root;

function makeSession(): Session {
  return {
    id: "sess-1",
    title: "Test",
    harness: "claude",
    model: "claude-sonnet-4-6",
    modelSettings: {},
    runtimeMode: "auto",
    cwd: "D:/repo",
    busy: false,
    blocks: [
      { id: "u-1", role: "user", text: "Explain queue design", at: 1 },
      { id: "a-1", role: "assistant", text: "Here is the queue design.", at: 2 },
    ],
  } as unknown as Session;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  pendingRuns.length = 0;
  abortedFlags.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe("useBtwThreads FIFO queue (never aborts active aside on follow-up)", () => {
  it("queues follow-up aside messages instead of aborting the active turn and dispatches them in FIFO order", async () => {
    const sessionsRef = { current: [makeSession()] };
    const btwRequestsRef = { current: new Map<string, { sessionId: string; controller: AbortController }>() };
    const setSessions = vi.fn((next: Session[] | ((prev: Session[]) => Session[])) => {
      sessionsRef.current = typeof next === "function" ? next(sessionsRef.current) : next;
    });
    const persistSession = vi.fn();

    let api: ReturnType<typeof useBtwThreads> | null = null;
    function Driver() {
      api = useBtwThreads({
        sessionsRef,
        setSessions: setSessions as never,
        persistSession,
        btwRequestsRef,
      });
      return null;
    }

    await act(async () => {
      root.render(createElement(Driver));
    });

    const turn: Block[] = sessionsRef.current[0]!.blocks;
    await act(async () => {
      expect(api!.onBtwSubmit("sess-1", turn, "btw-1", "m-1", "First side question")).toBe(true);
      expect(api!.onBtwSubmit("sess-1", turn, "btw-1", "m-2", "Second side question")).toBe(true);
      expect(api!.onBtwSubmit("sess-1", turn, "btw-1", "m-3", "Third side question")).toBe(true);
    });

    // Only the first request is running; follow-ups #2 and #3 did NOT abort #1!
    expect(pendingRuns).toHaveLength(1);
    expect(abortedFlags).toEqual([false]);
    expect(pendingRuns[0]!.prompt).toContain("First side question");

    // Settle #1 -> #2 dispatches automatically!
    await act(async () => {
      pendingRuns[0]!.resolve("Answer to first");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(pendingRuns).toHaveLength(2);
    expect(abortedFlags).toEqual([false, false]);
    expect(pendingRuns[1]!.prompt).toContain("Second side question");

    // Settle #2 -> #3 dispatches automatically!
    await act(async () => {
      pendingRuns[1]!.resolve("Answer to second");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(pendingRuns).toHaveLength(3);
    expect(pendingRuns[2]!.prompt).toContain("Third side question");

    await act(async () => {
      pendingRuns[2]!.resolve("Answer to third");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(abortedFlags).toEqual([false, false, false]);
  });

  it("explicit onBtwStop aborts the active aside and clears queued follow-ups", async () => {
    const sessionsRef = { current: [makeSession()] };
    const btwRequestsRef = { current: new Map<string, { sessionId: string; controller: AbortController }>() };
    const setSessions = vi.fn((next: Session[] | ((prev: Session[]) => Session[])) => {
      sessionsRef.current = typeof next === "function" ? next(sessionsRef.current) : next;
    });

    let api: ReturnType<typeof useBtwThreads> | null = null;
    function Driver() {
      api = useBtwThreads({
        sessionsRef,
        setSessions: setSessions as never,
        persistSession: vi.fn(),
        btwRequestsRef,
      });
      return null;
    }

    await act(async () => {
      root.render(createElement(Driver));
    });

    const turn: Block[] = sessionsRef.current[0]!.blocks;
    await act(async () => {
      api!.onBtwSubmit("sess-1", turn, "btw-stop", "m-1", "First question");
      api!.onBtwSubmit("sess-1", turn, "btw-stop", "m-2", "Queued question that should clear");
    });
    expect(pendingRuns).toHaveLength(1);

    await act(async () => {
      api!.onBtwStop("sess-1", turn, "btw-stop");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(abortedFlags[0]).toBe(true);
    // Queued follow-up must NOT start after explicit Stop!
    expect(pendingRuns).toHaveLength(1);
  });
});
