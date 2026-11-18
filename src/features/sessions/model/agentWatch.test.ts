// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Session } from "./session";
import {
  isAgentDeath,
  MAX_RESUMES,
  newlySilent,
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
