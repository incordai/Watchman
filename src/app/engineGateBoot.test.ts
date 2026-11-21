// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// The engine's own steps of starting (engine `boot_progress.rs`) as steps of the loading screen (engineGate.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineModel } from "../features/voice/model/modelDownloads";
import {
  bootSteps,
  currentStep,
  loadingText,
  parseEngineBoot,
  percentReady,
  startSteps,
  whenMemoryReady,
  type EngineBoot,
  type EngineProgress,
  type EngineReady,
} from "./engineGate";

const PATHS = [
  "/v1/memory/health",
  "/v1/memory/skills",
  "/v1/memory/user/profile",
  "/v1/memory/rules",
  "/v1/memory/catalog",
  "/v1/owner/pending",
];
const MODEL_IDS = ["search", "text", "speech", "voice", "language"];

const apis = (answered: number): EngineReady => ({
  ready: answered >= PATHS.length,
  waiting: PATHS.slice(answered),
  total: PATHS.length,
  overdue: false,
});
const starting: EngineProgress = { stage: "starting", message: "", output: [] };
const boot = (step: number, of = 7, label = `Step ${step}`): EngineBoot => ({ stage: "opening", step, of, label });
const inPlace: EngineModel[] = MODEL_IDS.map((id) => ({
  id,
  label: `The ${id} model`,
  download: { state: "ready", receivedBytes: 1, totalBytes: 1, reason: "", retryInSecs: null },
}));

const flush = () => new Promise<void>((done) => setTimeout(done, 0));
const percentShown = () => Number(document.getElementById("boot-ring-percent")?.textContent?.replace("%", ""));
const statusText = () => document.getElementById("boot-splash-status")?.textContent ?? "";

beforeEach(() => {
  document.body.innerHTML = `<div id="boot-splash"><div id="boot-ring"></div><div id="boot-ring-percent"></div><p id="boot-splash-status"></p><button id="boot-splash-open" hidden></button></div>`;
});

describe("the engine's own steps are steps of the ring", () => {
  it("counts them from what the engine says it has, one share each", () => {
    // 2 stages before + the engine's 7 + 6 APIs + 5 models = 20 steps: 5% each.
    expect(bootSteps(apis(0), starting, inPlace, boot(1)).steps).toBe(20);
    expect(startSteps(apis(0), boot(3))).toEqual({ steps: 7, done: 2 });
    for (let step = 1; step <= 7; step += 1) {
      expect(percentReady(apis(0), starting, null, boot(step)), `engine step ${step}`).toBe(Math.floor(((2 + step - 1) / 20) * 100));
    }
    // A longer list makes every share smaller.
    expect(bootSteps(apis(0), starting, inPlace, boot(1, 10)).steps).toBe(23);
  });

  it("counts the engine as one step when it says nothing (an older engine, or no file yet)", () => {
    expect(startSteps(apis(0), null)).toEqual({ steps: 1, done: 0 });
    expect(bootSteps(apis(0), starting, inPlace, null).steps).toBe(14);
  });

  it("has every step done once the engine serves, whatever its file last said", () => {
    expect(startSteps(apis(1), boot(2))).toEqual({ steps: 7, done: 7 });
    // The engine's file is no longer read: it counts as one step, done, with its 2 stages and 1 API of 6, over
    // 2 + 1 + 6 + 5 models counted while unknown = 14 steps.
    expect(percentReady(apis(1), null, null, null)).toBe(Math.floor(((2 + 1 + 1) / 14) * 100));
    expect(startSteps(apis(0), { stage: "serving", step: 7, of: 7, label: "" })).toEqual({ steps: 7, done: 7 });
  });

  it("names the engine's step in the engine's words, with the seconds really spent in it", () => {
    // SPEC CHANGED (the owner, 2026-11-21): one line, "what… step/steps"; 2 stages + 2 engine steps done = step 5 of 20.
    expect(loadingText(apis(0), starting, 0, null, false, boot(3, 7, "Loading the search model"))).toBe(
      "starting the memory engine: loading the search model… 5/20",
    );
    expect(loadingText(apis(0), starting, 12, null, false, boot(3, 7, "Loading the search model"))).toBe(
      "starting the memory engine: loading the search model… 5/20 (12 s)",
    );
    expect(currentStep(apis(0), starting, null, boot(3))).toBe("start");
    // Without the engine's words it says what it always said: 2 stages done of 14 steps.
    expect(loadingText(apis(0), starting, 0, null, false, null)).toBe("starting the memory engine and opening its stores… 3/14");
  });

  it("reads the engine's file, and nothing it can't use", () => {
    expect(parseEngineBoot({ stage: "opening", step: 3, of: 7, label: "Loading the search model", pid: 9, at_ms: 1 })).toEqual({
      stage: "opening",
      step: 3,
      of: 7,
      label: "Loading the search model",
    });
    expect(parseEngineBoot({ stage: "serving", step: 7, of: 7 })).toEqual({ stage: "serving", step: 7, of: 7, label: "" });
    expect(parseEngineBoot({ stage: "opening", step: 9, of: 7 })?.step, "never past the last").toBe(7);
    for (const bad of [null, undefined, "x", {}, { stage: "opening" }, { stage: "opening", step: 0, of: 7 }, { stage: "opening", step: 1, of: 0 }, { stage: "other", step: 1, of: 7 }]) {
      expect(parseEngineBoot(bad)).toBeNull();
    }
  });
});

describe("the ring moves with the engine's steps while nothing else answers", () => {
  /** A gate the test moves one look at a time, the engine's file as it is at each. */
  function gate(looks: { ready: EngineReady; boot: EngineBoot | null; models?: EngineModel[] | null; at?: number }[]) {
    let at = 0;
    let wake: (() => void) | null = null;
    const current = () => looks[Math.min(at, looks.length - 1)];
    const shown: { percent: number; text: string }[] = [];
    const askBoot = vi.fn(async () => current().boot);
    const hold = async (ms: number) => {
      if (ms === 300 && statusText() && statusText() !== "All good") shown.push({ percent: percentShown(), text: statusText() });
      if (!current().ready.ready) await new Promise<void>((go) => (wake = go));
    };
    const done = whenMemoryReady(async () => current().ready, hold, {
      askEngine: async () => starting,
      askModels: async () => current().models ?? null,
      askBoot,
      now: () => current().at ?? 0,
      easeMs: 0,
    });
    return {
      done,
      shown,
      askBoot,
      next: async () => {
        at += 1;
        wake?.();
        wake = null;
        await flush();
      },
    };
  }

  it("goes up one share per step the engine finishes, never down, and says each step", async () => {
    const g = gate([
      { ready: apis(0), boot: boot(1, 7, "Claiming the engine's port"), at: 0 },
      { ready: apis(0), boot: boot(2, 7, "Opening the global stores"), at: 1_000 },
      { ready: apis(0), boot: boot(3, 7, "Loading the search model"), at: 2_000 },
      { ready: apis(0), boot: boot(3, 7, "Loading the search model"), at: 9_000 },
      { ready: apis(0), boot: boot(4, 7, "Setting up the speech, voice, text and language services"), at: 10_000 },
      { ready: apis(6), boot: null, models: inPlace, at: 11_000 },
    ]);
    await flush();
    for (let i = 0; i < 5; i += 1) await g.next();
    await g.done;
    const percents = g.shown.map((s) => s.percent);
    // 20 steps (2 + 7 + 6 + 5 models counted while unknown): step n of the engine is (2 + n - 1) shares.
    expect(percents).toEqual([10, 15, 20, 20, 25]);
    expect(g.shown.map((s) => s.text)).toEqual([
      // SPEC CHANGED (the owner, 2026-11-21): one line "what… step/steps"; engine step n is step n + 2 of 20.
      "starting the memory engine: claiming the engine's port… 3/20",
      "starting the memory engine: opening the global stores… 4/20",
      "starting the memory engine: loading the search model… 5/20",
      "starting the memory engine: loading the search model… 5/20 (7 s)",
      "starting the memory engine: setting up the speech, voice, text and language services… 6/20",
    ]);
  });

  it("does not ask for the engine's file once the engine serves", async () => {
    const g = gate([
      { ready: apis(0), boot: boot(2) },
      { ready: apis(1), boot: boot(7), models: inPlace },
      { ready: apis(6), boot: null, models: inPlace },
    ]);
    await flush();
    expect(g.askBoot).toHaveBeenCalledTimes(1);
    await g.next();
    expect(g.askBoot, "serving: the file is no longer needed").toHaveBeenCalledTimes(1);
    await g.next();
    await g.done;
  });

  it("follows the old single step when the engine has no file", async () => {
    const g = gate([
      { ready: apis(0), boot: null },
      { ready: apis(6), boot: null, models: inPlace },
    ]);
    await flush();
    expect(statusText()).toBe("starting the memory engine and opening its stores… 3/14");
    expect(percentShown()).toBe(Math.floor((2 / 14) * 100));
    await g.next();
    await g.done;
  });
});
