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
    expect(loadingText(apis(3), null, 0, comingLater, false)).toBe("The local language model is not installed yet");
  });

  it("an engine's model that is not listed and not started is left out, and one that is started counts", () => {
    const mixed = [...listed("ready"), model("extra", "none"), model("another", "downloading")];
    expect(counted(mixed)?.map((m) => m.id)).toEqual([...LISTED, "another"]);
    // The extra one that is not coming changes no share; the one downloading is one more step.
    expect(bootSteps(apis(0), null, mixed).steps).toBe(2 + 1 + 3 + 6);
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
      "Starting the memory engine: Loading the search model, step 3 of 7, 3 of 6 parts",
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
