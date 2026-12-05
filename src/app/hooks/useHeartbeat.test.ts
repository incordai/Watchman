// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../features/sessions/model/session";

const notices = vi.hoisted(() => [] as string[][]);
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../features/notifications/model/errorNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/notifications/model/errorNotices")>()),
  reportInfo: (key: string, title: string, detail = "") => notices.push([key, title, detail]),
}));

const { carryOut, liveBeatFacts } = await import("./useHeartbeat");
const { orchestrator } = await import("../../features/orchestration/model/orchestrator");
const { roadmapContinuedAt } = await import("../../features/projects/model/roadmapFlow");
const { newSession } = await import("../../features/sessions/model/session");
const { stallCard } = await import("../../features/sessions/model/heartbeat");

/*
 * The heartbeat's hand (`useHeartbeat.ts` carryOut): what one beat decided, carried out. Each case names
 * what breaks it.
 */

const idle = (extra: Partial<Session> = {}): Session => ({ ...newSession("cursor", "/work/shop"), providerSessionId: "agent-1", ...extra });

describe("carrying out a beat", () => {
  // Fails if the nudge is sent as the owner's words, sent into a session the owner just started a turn in,
  // or a roadmap nudge is not noted (the next turn end or beat would send a second continue right behind it).
  it("sends each nudge as Watchman's, only into a session still idle, and notes a roadmap continue", async () => {
    const free = idle();
    const typing = idle({ busy: true });
    const send = vi.fn();
    await carryOut(
      [
        { kind: "nudge", sessionId: free.id, prompt: "Roadmap not done: continue with milestone m3.", reasons: [{ kind: "roadmap", key: "roadmap:m3:x", prompt: "p", milestone: "m3" }] },
        { kind: "nudge", sessionId: typing.id, prompt: "job", reasons: [{ kind: "job-finished", key: "job:1:done", title: "t", failed: false }] },
        { kind: "nudge", sessionId: "gone", prompt: "x", reasons: [] },
      ],
      () => [free, typing],
      send,
    );
    expect(send.mock.calls).toEqual([[free.id, "Roadmap not done: continue with milestone m3.", [], { origin: "automated:heartbeat" }]]);
    expect(roadmapContinuedAt(free.id)).toBeTypeOf("number");
    expect(roadmapContinuedAt(typing.id)).toBeUndefined();
  });

  // Fails if a card the engine declines is lost: the owner must still be told on this desktop.
  it("raises each card on the engine, and says it here when the engine declines it", async () => {
    const stuck = idle({ title: "Shop" });
    const card = stallCard(stuck, [], 10, "m");
    const raise = vi.fn(async () => ({ token: "tok" }));
    await carryOut([{ kind: "card", sessionId: stuck.id, card }], () => [stuck], vi.fn(), raise);
    expect(raise).toHaveBeenCalledWith(card);
    expect(notices).toEqual([]);
    await carryOut([{ kind: "card", sessionId: stuck.id, card }], () => [stuck], vi.fn(), async () => ({ declined: "nobody watching" }));
    await carryOut([{ kind: "card", sessionId: stuck.id, card }], () => [stuck], vi.fn(), async () => {
      throw new Error("engine down");
    });
    expect(notices).toEqual([
      [`heartbeat:${stuck.id}`, card.title, card.detail],
      [`heartbeat:${stuck.id}`, card.title, card.detail],
    ]);
  });

  it("respects the sub-agent concurrency cap when multiple idle sessions are due a nudge", async () => {
    const { setCachedSubagentLimitForTest } = await import("../../features/settings/model/subagentLimit");
    setCachedSubagentLimitForTest(2);
    const busy = idle({ busy: true });
    const a = idle();
    const b = idle();
    const send = vi.fn();
    await carryOut(
      [
        { kind: "nudge", sessionId: a.id, prompt: "nudge A", reasons: [] },
        { kind: "nudge", sessionId: b.id, prompt: "nudge B", reasons: [] },
      ],
      () => [busy, a, b],
      send,
    );
    // 1 already busy + limit 2 => at most 1 nudge dispatched.
    expect(send.mock.calls).toHaveLength(1);
    expect(send.mock.calls[0]?.[0]).toBe(a.id);
  });

  it("asks owner Commit/No on sufficient uncommitted code changes, ignores 1-line tweaks, and stops after commit", async () => {
    const {
      heartbeatBeat,
      newBeatMemory,
      summarizeUncommittedCode,
      hasSufficientUncommittedCode,
      HEARTBEAT_COMMIT_CARD_SOURCE,
    } = await import("../../features/sessions/model/heartbeat");

    // 1-line trivial edit or non-code file is NOT sufficient.
    const trivial = summarizeUncommittedCode({
      files: [
        { path: "src/app.ts", relative: "src/app.ts", additions: 1, deletions: 0 },
        { path: "README.md", relative: "README.md", additions: 40, deletions: 0 },
        { path: "package-lock.json", relative: "package-lock.json", additions: 200, deletions: 50 },
      ],
    });
    expect(trivial.codeFiles).toBe(1);
    expect(trivial.codeLines).toBe(1);
    expect(hasSufficientUncommittedCode(trivial)).toBe(false);

    // >= 5 changed lines across code files IS sufficient.
    const substantial = summarizeUncommittedCode({
      files: [{ path: "src/app.ts", relative: "src/app.ts", additions: 8, deletions: 2 }],
    });
    expect(hasSufficientUncommittedCode(substantial)).toBe(true);

    const now = Date.now();
    const working = idle({
      blocks: [{ id: "u1", role: "user", text: "implement feature", startedAt: now }],
    });

    // Clean / committed checkout: heartbeat stops (no roadmap nudge, no commit card).
    const cleanActions = await heartbeatBeat(newBeatMemory(), [working], {
      now,
      minutes: 10,
      openedAt: now - 1_000,
      cards: [],
      continuation: true,
      roadmap: async () => ({ action: "continue", reason: "Roadmap not done", milestone: "m1" }),
      continuedAt: () => undefined,
      awaitingLead: async () => null,
      uncommitted: async () => ({ codeFiles: 0, codeLines: 0, sampleFiles: [] }),
    });
    expect(cleanActions).toEqual([]);

    // Sufficient uncommitted code changes: raises ONE Commit/No owner card.
    const mem = newBeatMemory();
    const dirtyActions = await heartbeatBeat(mem, [working], {
      now,
      minutes: 10,
      openedAt: now - 1_000,
      cards: [],
      continuation: false,
      roadmap: async () => null,
      continuedAt: () => undefined,
      awaitingLead: async () => null,
      uncommitted: async () => substantial,
    });
    expect(dirtyActions).toHaveLength(1);
    expect(dirtyActions[0]?.kind).toBe("card");
    if (dirtyActions[0]?.kind === "card") {
      expect(dirtyActions[0].card.source).toBe(HEARTBEAT_COMMIT_CARD_SOURCE);
      expect(dirtyActions[0].card.detail).toContain("Approve (Commit)");
      expect(dirtyActions[0].card.detail).toContain("Reject (No)");
    }

    // Repeating beat with identical uncommitted diff does not spam a second card.
    const secondDirty = await heartbeatBeat(mem, [working], {
      now: now + 600_000,
      minutes: 10,
      openedAt: now - 1_000,
      cards: [],
      continuation: false,
      roadmap: async () => null,
      continuedAt: () => undefined,
      awaitingLead: async () => null,
      uncommitted: async () => substantial,
    });
    expect(secondDirty).toEqual([]);
  });

  it("suppresses heartbeat awaitingLead, roadmap, and uncommitted checks while orchestration workers are running", async () => {
    const lead = idle({ id: "lead-active-workers" });
    const worker = idle({ id: "worker-2", orchestrationLeadId: lead.id, busy: true });
    const activeRunSpy = vi.spyOn(orchestrator, "activeRun").mockReturnValue({
      leadId: lead.id,
      status: "active",
      tasks: [
        { id: "t1", sessionId: "worker-1", status: "completed" },
        { id: "t2", sessionId: "worker-2", status: "running" },
      ],
    } as never);
    const awaitingSpy = vi.spyOn(orchestrator, "awaitingLead").mockResolvedValue({
      key: "t1:d1:completed:",
      prompt: "WORK WAITS ON YOU",
      tasks: [{ taskId: "t1", title: "Task 1", status: "completed" }],
    });
    try {
      const f = liveBeatFacts(10, Date.now() - 60_000, [], [lead, worker]);
      expect(await f.awaitingLead(lead)).toBeNull();
      expect(await f.roadmap(lead)).toBeNull();
      expect(await f.uncommitted?.(lead)).toBeNull();
      expect(awaitingSpy).not.toHaveBeenCalled();

      // If a running worker is blocked on a pending question/approval, awaitingLead is allowed through so the lead can answer it.
      const blockedWorker = {
        ...worker,
        pendingQuestion: { requestId: 1, title: "Confirm?", questions: [] },
      } as Session;
      const fBlocked = liveBeatFacts(10, Date.now() - 60_000, [], [lead, blockedWorker]);
      expect(await fBlocked.awaitingLead(lead)).not.toBeNull();
      expect(awaitingSpy).toHaveBeenCalledTimes(1);
    } finally {
      activeRunSpy.mockRestore();
      awaitingSpy.mockRestore();
    }
  });
});
