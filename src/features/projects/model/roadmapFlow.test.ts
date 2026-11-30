// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { path: string; json: Record<string, unknown> }[]);
const answers = vi.hoisted(() => ({ next: [] as unknown[] }));
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: async (path: string, init?: { json?: Record<string, unknown> }) => {
    calls.push({ path, json: init?.json ?? {} });
    const answer = answers.next.shift();
    if (answer instanceof Error) throw answer;
    return answer ?? {};
  },
}));

const {
  continueRoadmap,
  engineContinues,
  isStopMessage,
  parseTurnEnd,
  parseView,
  roadmapOwnerMessage,
  roadmapStop,
  roadmapSummary,
} = await import("./roadmapFlow");
const { ENGINE_API } = await import("../../../config/engineApi");

beforeEach(() => {
  calls.length = 0;
  answers.next = [];
});

const REASON = "Roadmap not done: continue with milestone m4 (Pages): write the pages.";

/*
 * The roadmap flow (the owner, 2026-11-13): an agent goes on until the project's roadmap is done. The engine
 * decides; Watchman sends its reason on for the agents the engine's Stop hook does not reach, tells it when
 * the owner stops or speaks again, and shows where the roadmap is. Each case names what breaks it.
 */

describe("which agents Watchman sends on", () => {
  // Fails if Claude Code, Codex or Antigravity (continued by the engine's own hook) are sent a second continue, or
  // another agent is not. Antigravity joined 2026-11-17: agy 1.5.10's Stop hook takes {"decision":"continue"}, and
  // the engine sends it only on a normal stop, so Watchman sending one too would double it and would send on an
  // agy run that ended in an error, a limit or the owner's cancel.
  it("leaves the agents the engine's hook continues to it, and sends on every other", () => {
    for (const harness of ["claude", "codex", "antigravity"] as const) expect(engineContinues(harness), harness).toBe(true);
    for (const harness of ["cursor", "incode", "grok", "opencode", "pi", "omp", "fx", "hermes"] as const)
      expect(engineContinues(harness), harness).toBe(false);
  });

  // Fails if a hooked agent's turn end is even sent to the engine (a double send), or a continue is raised for it.
  it("asks nothing and sends nothing for a hooked agent", async () => {
    const raised: string[][] = [];
    for (const harness of ["claude", "codex", "antigravity"] as const) {
      answers.next = [{ action: "continue", reason: REASON, milestone: "m4" }];
      expect(await continueRoadmap({ id: "s1", harness }, "/work/shop", "done", (id, prompt) => raised.push([id, prompt]))).toBeNull();
    }
    expect(calls).toEqual([]);
    expect(raised).toEqual([]);
  });
});

describe("a turn that ended in a project", () => {
  // Fails if the engine is asked with the wrong route or body, or its reason is not sent into the same session.
  it("asks the engine and sends its reason on into the same session when it says continue", async () => {
    answers.next = [{ action: "continue", reason: REASON, milestone: "m4" }];
    const raised: string[][] = [];
    const answer = await continueRoadmap({ id: "s1", harness: "cursor" }, "/work/shop", "I built the home page.", (id, prompt) => raised.push([id, prompt]));
    expect(calls).toEqual([
      {
        path: ENGINE_API.memory.projectRoadmap,
        json: { cwd: "/work/shop", ask: "turn_end", session: "s1", last_words: "I built the home page." },
      },
    ]);
    expect(answer).toEqual({ action: "continue", reason: REASON, milestone: "m4" });
    expect(raised).toEqual([["s1", REASON]]);
  });

  // Fails if "allow" (done, stopped, a question waits) or "ask" (the engine raised the owner's card) sends anything.
  it("sends nothing for allow or ask", async () => {
    const raised: string[][] = [];
    for (const action of ["allow", "ask"]) {
      answers.next = [{ action, reason: "the roadmap is done", milestone: null }];
      await continueRoadmap({ id: "s1", harness: "cursor" }, "/work/shop", "all done", (id, prompt) => raised.push([id, prompt]));
    }
    expect(calls).toHaveLength(2);
    expect(raised).toEqual([]);
  });

  // Fails if an engine that is down, or a continue with no words, sends the agent on or throws into the turn end.
  it("sends nothing when the engine cannot be asked or gives no reason", async () => {
    const raised: string[][] = [];
    answers.next = [new Error("the memory engine didn't answer")];
    expect((await continueRoadmap({ id: "s1", harness: "cursor" }, "/work/shop", "x", (id, p) => raised.push([id, p])))?.action).toBe("allow");
    answers.next = [{ action: "continue", reason: "  ", milestone: "m1" }];
    await continueRoadmap({ id: "s1", harness: "cursor" }, "/work/shop", "x", (id, p) => raised.push([id, p]));
    expect(raised).toEqual([]);
  });

  // Fails if an unknown action is read as continue.
  it("reads an unknown action as allow", () => {
    expect(parseTurnEnd({ action: "go-wild", reason: "x" }).action).toBe("allow");
    expect(parseTurnEnd(null)).toEqual({ action: "allow", reason: "", milestone: null });
  });
});

describe("the owner stopping and speaking again", () => {
  // Fails if the Stop button's call is not `stop` for the project's folder.
  it("tells the engine to hold when the owner stops", async () => {
    await roadmapStop("/work/shop");
    expect(calls).toEqual([{ path: ENGINE_API.memory.projectRoadmap, json: { cwd: "/work/shop", ask: "stop" } }]);
  });

  // Fails if a message that says stop does not hold the roadmap, or any other owner message does not resume it.
  it("stops on a message that says stop and resumes on any other", async () => {
    await roadmapOwnerMessage("/work/shop", "please stop");
    await roadmapOwnerMessage("/work/shop", "add a footer to the pricing page");
    expect(calls.map((call) => call.json.ask)).toEqual(["stop", "resume"]);
  });

  // Fails if a longer sentence that merely contains the word stop holds the roadmap, or a plain stop does not.
  it("reads only a short message that is a stop as one", () => {
    for (const text of [
      "stop",
      "Stop.",
      "please stop",
      "stop it now",
      "halt",
      "STOP!!",
      "enough",
      "pause",
      "wait",
      "wait keep it local for now",
      "keep it local for now",
      "don't commit yet",
    ]) {
      expect(isStopMessage(text), text).toBe(true);
    }
    for (const text of ["", "don't stop until it's done", "stop the music and add a footer", "stop using tabs", "continue", "keep going, do not stop"]) expect(isStopMessage(text), text).toBe(false);
  });
});

describe("where the roadmap is", () => {
  const view = (patch: Record<string, unknown> = {}) =>
    parseView({
      registered: true,
      setup_done: true,
      milestones: [
        { id: "m1", title: "Scaffold", status: "committed", body: "" },
        { id: "m2", title: "Home", status: "done", body: "" },
        { id: "m3", title: "Pages", status: "in progress", body: "" },
        { id: "m4", title: "Deploy", status: "pending", body: "" },
      ],
      next: "m3",
      finished: false,
      stopped: false,
      ...patch,
    });

  // Fails if the line miscounts, loses the next milestone, or the hover omits a milestone's state.
  it("says how many milestones are done and which is next", () => {
    const summary = roadmapSummary(view())!;
    expect(summary).toMatchObject({ done: 2, total: 4, held: false });
    expect(summary.line).toBe("Roadmap: 2 of 4 done, next m3 Pages");
    expect(summary.detail).toContain("m3 Pages: in progress");
    expect(summary.detail).toContain("m4 Deploy: to do");
  });

  // Fails if a stopped roadmap looks like it is running, or a finished one does not say so.
  it("says when it is held because the owner stopped, and when it is done", () => {
    expect(roadmapSummary(view({ stopped: true }))).toMatchObject({ held: true });
    expect(roadmapSummary(view({ stopped: true }))!.line).toContain("you stopped it");
    const done = roadmapSummary(view({ finished: true, stopped: true, next: null }))!;
    expect(done.line).toBe("Roadmap done: 4 of 4 milestones");
    expect(done.held).toBe(false);
  });

  // Fails if a folder with no roadmap, or a project whose setup is not done, shows a line.
  it("shows nothing without a roadmap to show", () => {
    expect(roadmapSummary(null)).toBeNull();
    expect(roadmapSummary(view({ registered: false }))).toBeNull();
    expect(roadmapSummary(view({ setup_done: false }))).toBeNull();
    expect(roadmapSummary(view({ milestones: [] }))).toBeNull();
  });
});
