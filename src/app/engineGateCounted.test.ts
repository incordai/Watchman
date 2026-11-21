// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// Which models the loading screen waits for, and the parts of an engine step (engineGate.ts).
import { beforeEach, describe, expect, it } from "vitest";
import type { DownloadState, EngineModel } from "../features/voice/model/modelDownloads";
import {
  allDone,
  bootSteps,
  counted,
  loadingText,
  modelsWaiting,
  parseEngineBoot,
  percentReady,
  startSteps,
  whenMemoryReady,
  type EngineBoot,
  type EngineProgress,
  type EngineReady,
} from "./engineGate";

const PATHS = ["/v1/memory/health", "/v1/memory/skills", "/v1/memory/rules"];
const apis = (answered: number): EngineReady => ({
  ready: answered >= PATHS.length,
  waiting: PATHS.slice(answered),
  total: PATHS.length,
  overdue: false,
});
const model = (id: string, state: DownloadState, label = `The ${id} model`): EngineModel => ({
  id,
  label,
  download: { state, receivedBytes: 0, totalBytes: 0, reason: "", retryInSecs: null },
});
/** The five models memory-engine.json lists, by the engine's ids. */
const LISTED = ["search", "text", "speech", "voice", "language"];
const listed = (state: DownloadState): EngineModel[] => LISTED.map((id) => model(id, state));

const flush = () => new Promise<void>((done) => setTimeout(done, 0));
const quiet = async () => undefined;

beforeEach(() => {
  document.body.innerHTML = `<div id="boot-splash"><div id="boot-ring"></div><div id="boot-ring-percent"></div><p id="boot-splash-status"></p><button id="boot-splash-open" hidden></button></div>`;
});

describe("a model in no state to come does not hold the screen", () => {
  it("a cloud box with no place for models has nothing to wait for", async () => {
    // The engine lists models it has no place for, none of them started and none the settings list.
    const cloud = [model("remote-a", "none"), model("remote-b", "none")];
    expect(counted(cloud)).toEqual([]);
    expect(modelsWaiting(cloud)).toBe(false);
    expect(allDone(apis(3), cloud)).toBe(true);
    expect(allDone(apis(3), [])).toBe(true);
    // They add no step to the ring either: only the stages and the APIs are counted.
    expect(bootSteps(apis(0), null, cloud).steps).toBe(2 + 1 + 3);
    // And the app opens at once, with no ring shown.
    await whenMemoryReady(async () => apis(3), quiet, { askModels: async () => cloud, askEngine: async () => null, askBoot: async () => null, easeMs: 0 });
    expect(document.getElementById("boot-splash")?.classList.contains("boot-checking")).toBe(false);
  });

  it("a model the settings list is coming even before the engine has started it: it counts and it waits", () => {
    const comingLater = [...listed("ready").slice(0, 4), model("language", "none", "The local language model")];
    expect(counted(comingLater)).toHaveLength(5);
    expect(modelsWaiting(comingLater)).toBe(true);
    expect(allDone(apis(3), comingLater)).toBe(false);
    expect(percentReady(apis(3), null, comingLater)).toBeLessThan(100);
    // SPEC CHANGED (the owner, 2026-11-21): "what… step/steps"; 2 stages + the engine + 3 APIs + 4 models = step 11 of 11
    // (this file's 3 APIs and 5 models: 2 + 1 + 3 + 5).
    expect(loadingText(apis(3), null, 0, comingLater, false)).toBe("the local language model is not installed yet… 11/11");
  });

  it("a machine under 10 GB, whose engine leaves out the Mini LLM, reaches 100 and opens with the rest in place", async () => {
    // The 8 GB Mac, 2026-11-11: the engine listed the language model as `none` and the screen
    // waited on it forever; now it is not listed at all (engine `models::plan`, `local_llm_fits`).
    const small = listed("ready").filter((m) => m.id !== "language");
    expect(modelsWaiting(small)).toBe(false);
    expect(allDone(apis(3), small)).toBe(true);
    expect(percentReady(apis(3), null, small)).toBe(100);
    await whenMemoryReady(async () => apis(3), quiet, { askModels: async () => small, askEngine: async () => null, askBoot: async () => null, easeMs: 0 });
    expect(document.getElementById("boot-splash-status")?.textContent ?? "").not.toMatch(/language model/i);
  });

  it("an engine's model that is not listed and not started is left out, and one that is started counts", () => {
    const mixed = [...listed("ready"), model("extra", "none"), model("another", "downloading")];
    expect(counted(mixed)?.map((m) => m.id)).toEqual([...LISTED, "another"]);
    // The extra one that is not coming changes no share; the one downloading is one more step.
    expect(bootSteps(apis(0), null, mixed).steps).toBe(2 + 1 + 3 + 6);
  });

  it("a speech model nobody chose is listed as none and is never waited for, whichever one it is", async () => {
    const chosen = (choice: string, fast: DownloadState, small: DownloadState): EngineModel[] => [
      ...listed("ready").filter((m) => m.id !== "speech"),
      { ...model("speech", fast), choice },
      { ...model("speech-small", small), choice },
    ];
    // Fast chosen (the shipped setting): Small is `none` and not counted.
    const fast = chosen("fast", "ready", "none");
    expect(counted(fast)?.map((m) => m.id)).not.toContain("speech-small");
    expect(modelsWaiting(fast)).toBe(false);
    expect(allDone(apis(3), fast)).toBe(true);
    // Small chosen over the shipped Fast: Fast is `none` and is not waited for either,
    // though memory-engine.json lists it; Small, being fetched, is.
    const small = chosen("small", "none", "downloading");
    expect(counted(small)?.map((m) => m.id)).toContain("speech-small");
    expect(counted(small)?.map((m) => m.id)).not.toContain("speech");
    expect(modelsWaiting(small)).toBe(true);
    const smallDone = chosen("small", "none", "ready");
    expect(modelsWaiting(smallDone)).toBe(false);
    expect(allDone(apis(3), smallDone)).toBe(true);
    // Both chosen, Small not yet started: it is coming.
    expect(modelsWaiting(chosen("both", "ready", "none"))).toBe(true);
    // The app opens at once on the unchosen one: no ring is shown.
    await whenMemoryReady(async () => apis(3), quiet, {
      askModels: async () => smallDone,
      askEngine: async () => null,
      askBoot: async () => null,
      easeMs: 0,
    });
    expect(document.getElementById("boot-splash")?.classList.contains("boot-checking")).toBe(false);
  });

  it("an engine that does not say the choice keeps the shipped speech setting", () => {
    const old = [...listed("ready").filter((m) => m.id !== "speech"), model("speech", "none"), model("speech-small", "none")];
    expect(counted(old)?.map((m) => m.id)).toContain("speech");
    expect(counted(old)?.map((m) => m.id)).not.toContain("speech-small");
  });

  it("a list that could not be read stays unread, and waits for nothing", () => {
    expect(counted(null)).toBeNull();
    expect(modelsWaiting(null)).toBe(false);
  });
});

describe("an engine step with parts of its own moves the ring with the parts done", () => {
  const starting: EngineProgress = { stage: "starting", message: "", output: [] };
  const search = (done: number, of = 6): EngineBoot => ({ stage: "opening", step: 3, of: 7, label: "Loading the search model", sub: { done, of } });

  it("counts the parts done of the step the engine is in, never the whole step before it ends", () => {
    expect(startSteps(apis(0), search(0))).toEqual({ steps: 7, done: 2 });
    expect(startSteps(apis(0), search(3))).toEqual({ steps: 7, done: 2.5 });
    expect(startSteps(apis(0), search(6)).done).toBeLessThan(3);
    // 2 stages + 7 engine steps + 3 APIs + 5 models counted while unknown = 17 steps.
    expect(percentReady(apis(0), starting, null, search(0))).toBe(Math.floor((4 / 17) * 100));
    expect(percentReady(apis(0), starting, null, search(3))).toBe(Math.floor((4.5 / 17) * 100));
    expect(percentReady(apis(0), starting, null, search(0))).toBeLessThan(percentReady(apis(0), starting, null, search(3)));
  });

  it("says how many parts are done in the engine's own words", () => {
    expect(loadingText(apis(0), starting, 0, null, false, search(3))).toBe(
      "starting the memory engine: loading the search model, 3 of 6 parts… 5/17",
    );
  });

  it("reads the parts from the engine's file, and ignores parts that make no sense", () => {
    const file = { stage: "opening", step: 3, of: 7, label: "Loading the search model", sub: { done: 3, of: 6 } };
    expect(parseEngineBoot(file)?.sub).toEqual({ done: 3, of: 6 });
    expect(parseEngineBoot({ ...file, sub: { done: 9, of: 6 } })?.sub, "never more than the whole").toEqual({ done: 6, of: 6 });
    for (const bad of [{ done: 1, of: 0 }, { done: -1, of: 6 }, { done: "x", of: 6 }, null, 5]) {
      expect(parseEngineBoot({ ...file, sub: bad })?.sub).toBeUndefined();
    }
    expect(parseEngineBoot({ ...file, sub: undefined })?.sub).toBeUndefined();
  });
});
