// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "./session";
import {
  isAgentDeath,
  LEAD_IDLE_MS,
  leadOwedFor,
  leadsToWake,
  MAX_RESUMES,
  newlySilent,
  noteLeadWoken,
  RESUME_WINDOW_MS,
  resumeVerdict,
  SILENT_MS,
  SILENT_WAITING_MS,
  turnCompleted,
  type Progress,
  type ResumeLog,
} from "./agentWatch";
import { watchesAgent } from "../../memory/model/proxy";

const session = (id: string, busy: boolean, texts: string[], backgroundTasks?: string[]) =>
  ({
    id,
    busy,
    blocks: texts.map((text, i) => ({ id: `${id}-${i}`, role: "assistant", text })),
    ...(backgroundTasks ? { backgroundTasks } : {}),
  }) as unknown as Session;

describe("the idle watch resumes an agent that died mid-turn", () => {
  it("knows an agent's death from the adapters' own words, and nothing else", () => {
    expect(isAgentDeath("Claude Code exited")).toBe(true);
    expect(isAgentDeath("Harness process exited")).toBe(true);
    expect(isAgentDeath("Harness process is not running")).toBe(true);
    expect(isAgentDeath("Rate limit reached")).toBe(false);
    expect(isAgentDeath("Not signed in")).toBe(false);
  });

  it("resumes a bounded number of times in the window, then stops", () => {
    const log: ResumeLog = new Map();
    const t = 1_000_000;
    expect(resumeVerdict(log, "s", t)).toEqual({ resume: true, attempt: 1 });
    expect(resumeVerdict(log, "s", t + 1000)).toEqual({ resume: true, attempt: 2 });
    expect(resumeVerdict(log, "s", t + 2000)).toEqual({ resume: false, attempts: MAX_RESUMES });
    expect(resumeVerdict(log, "other", t + 2000)).toEqual({ resume: true, attempt: 1 });
    // The first resume has left the window; the second has not.
    expect(resumeVerdict(log, "s", t + RESUME_WINDOW_MS + 500)).toEqual({ resume: true, attempt: 2 });
  });

  it("a turn that finishes as it should starts the count again", () => {
    const log: ResumeLog = new Map();
    resumeVerdict(log, "s", 0);
    resumeVerdict(log, "s", 1);
    turnCompleted(log, "s");
    expect(resumeVerdict(log, "s", 2)).toEqual({ resume: true, attempt: 1 });
  });

  it("acts only in a project whose brief has it on, named by id or folder", () => {
    const brief = (project: string, watchAgent: boolean) => ({ project, watchAgent }) as never;
    const config = { briefs: [brief("proj-a", true), brief("C:\\work\\b", false)] };
    expect(watchesAgent(config, ["proj-a", "D:/x"])).toBe(true);
    expect(watchesAgent(config, [undefined, "c:/work/b"])).toBe(false);
    expect(watchesAgent(config, [undefined, "D:/elsewhere"])).toBe(false);
  });
});

describe("the idle watch wakes an idle orchestration lead whose run waits on it", () => {
  // The owner's Mac, 2026-11-23, run 01M84VSKTN6R1WG1X1TPNQ4KZ5: two results completed, the lead's turn ended without
  // reviewing them, and nothing woke it, so the run waited forever.
  const owed = (key: string) => ({
    key,
    prompt: "WORK WAITS ON YOU in this orchestration run.\n- Organization audit (taskId t1) completed and waits for your review.",
    tasks: [{ taskId: "t1", title: "Organization audit", status: "completed" as const }],
  });
  const lead = (id: string, extra: Partial<Session> = {}): Session => ({
    ...newSession("claude", "/work/org"),
    id,
    providerSessionId: `cli-${id}`,
    ...extra,
  });

  // Fails if a lead is woken while the engine's own reminder may still be on its way, or twice for one state.
  it("wakes it once per state, only after it has sat idle with that state for LEAD_IDLE_MS", async () => {
    const idle = lead("watch-lead-1");
    const first = owed("k1");
    const awaiting = async () => first;
    expect(await leadsToWake([idle], awaiting, 0)).toEqual([]);
    expect(await leadsToWake([idle], awaiting, LEAD_IDLE_MS - 1)).toEqual([]);
    expect(await leadsToWake([idle], awaiting, LEAD_IDLE_MS)).toEqual([{ session: idle, owed: first }]);
    noteLeadWoken(idle.id, "k1");
    expect(await leadsToWake([idle], awaiting, LEAD_IDLE_MS * 3)).toEqual([]);
    // Woken, it works a turn and ends it with the same state: no second wake for that state.
    expect(await leadsToWake([{ ...idle, busy: true }], awaiting, LEAD_IDLE_MS * 3 + 1)).toEqual([]);
    expect(await leadsToWake([idle], awaiting, LEAD_IDLE_MS * 9)).toEqual([]);
    expect(await leadsToWake([idle], awaiting, LEAD_IDLE_MS * 20)).toEqual([]);
    // A new state is woken once more, counted from when it was first seen.
    const next = owed("k2");
    expect(await leadsToWake([idle], async () => next, LEAD_IDLE_MS * 21)).toEqual([]);
    expect(await leadsToWake([idle], async () => next, LEAD_IDLE_MS * 22)).toEqual([{ session: idle, owed: next }]);
  });

  // Fails if a lead at work, one that cannot take a prompt now, a worker, or a lead with nothing waiting is woken, or if
  // the idle count of a lead that worked in between is not started again.
  it("leaves alone a lead at work or unable to take a prompt, a worker, and a run with nothing waiting", async () => {
    const awaiting = vi.fn(async () => owed("k1"));
    const working = lead("watch-lead-2");
    expect(await leadsToWake([working], awaiting, 0)).toEqual([]);
    expect(await leadsToWake([{ ...working, busy: true }], awaiting, LEAD_IDLE_MS)).toEqual([]);
    expect(await leadsToWake([working], awaiting, LEAD_IDLE_MS + 1)).toEqual([]);
    expect(await leadsToWake([working], awaiting, LEAD_IDLE_MS * 2 + 1)).toEqual([{ session: working, owed: owed("k1") }]);
    awaiting.mockClear();
    const worker = lead("watch-worker", { orchestrationLeadId: "watch-lead-2" });
    const asking = lead("watch-lead-3", { pendingQuestion: { requestId: 1 } as never });
    const compacting = lead("watch-lead-compacting", { compacting: true });
    expect(await leadsToWake([worker, asking, compacting], awaiting, 0)).toEqual([]);
    expect(await leadsToWake([worker, asking, compacting], awaiting, LEAD_IDLE_MS * 9)).toEqual([]);
    expect(awaiting).not.toHaveBeenCalled();
    const done = lead("watch-lead-4");
    expect(await leadsToWake([done], async () => null, 0)).toEqual([]);
    expect(await leadsToWake([done], async () => null, LEAD_IDLE_MS * 9)).toEqual([]);
    // The engine that cannot be asked wakes nobody.
    expect(await leadsToWake([done], async () => Promise.reject(new Error("engine down")), LEAD_IDLE_MS * 10)).toEqual([]);
  });

  // Fails if the heartbeat's wake and the idle watch's are two prompts for one state.
  it("shares one wake per state with the heartbeat", async () => {
    const idle = lead("watch-lead-5");
    const first = owed("k9");
    await leadsToWake([idle], async () => first, 0);
    expect(leadOwedFor(idle.id, first, LEAD_IDLE_MS)).toEqual({ owed: first, woken: false });
    noteLeadWoken(idle.id, "k9");
    expect(leadOwedFor(idle.id, first, LEAD_IDLE_MS * 2)).toEqual({ owed: first, woken: true });
    expect(await leadsToWake([idle], async () => first, LEAD_IDLE_MS * 2)).toEqual([]);
  });
});

describe("the idle watch says when a running turn goes quiet", () => {
  it("says it once per silence, and again only after it moved", () => {
    const progress: Progress = new Map();
    const quiet = session("s", true, ["working"]);
    expect(newlySilent(progress, [quiet], 0).silent).toEqual([]);
    expect(newlySilent(progress, [quiet], SILENT_MS - 1).silent).toEqual([]);
    expect(newlySilent(progress, [quiet], SILENT_MS).silent).toEqual([quiet]);
    expect(newlySilent(progress, [quiet], SILENT_MS * 2).silent).toEqual([]);
    const moved = session("s", true, ["working", "more"]);
    expect(newlySilent(progress, [moved], SILENT_MS * 2 + 1)).toEqual({ silent: [], recovered: ["s"] });
  });

  it("waits longer for a turn waiting on work it started", () => {
    const progress: Progress = new Map();
    const waiting = session("s", true, ["started the build"], ["cargo build"]);
    newlySilent(progress, [waiting], 0);
    expect(newlySilent(progress, [waiting], SILENT_MS).silent).toEqual([]);
    expect(newlySilent(progress, [waiting], SILENT_WAITING_MS).silent).toEqual([waiting]);
  });

  it("a turn that ended is forgotten, and its notice goes", () => {
    const progress: Progress = new Map();
    newlySilent(progress, [session("s", true, ["x"])], 0);
    newlySilent(progress, [session("s", true, ["x"])], SILENT_MS);
    expect(newlySilent(progress, [session("s", false, ["x"])], SILENT_MS + 1)).toEqual({ silent: [], recovered: ["s"] });
    expect(progress.size).toBe(0);
  });
});
