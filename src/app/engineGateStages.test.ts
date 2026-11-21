// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// The loading screen follows the real steps of starting: stages, APIs and models (engineGate.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { timeouts } from "../../src-tauri/memory-engine.json";
import type { DownloadState, EngineModel } from "../features/voice/model/modelDownloads";
import {
  BOOT_STAGES,
  allDone,
  bootSteps,
  currentStep,
  formatBytes,
  loadingText,
  MODELS_UNREAD_TEXT,
  percentReady,
  whenMemoryReady,
  type EngineProgress,
  type EngineReady,
  type EngineStage,
} from "./engineGate";

const PATHS = [
  "/v1/memory/health",
  "/v1/memory/skills",
  "/v1/memory/user/profile",
  "/v1/memory/rules",
  "/v1/memory/catalog",
  "/v1/owner/pending",
];
const MODEL_IDS = [
  ["search", "The search model"],
  ["text", "The text-recognition model"],
  ["speech", "The speech model"],
  ["voice", "The voice model"],
  ["language", "The local language model"],
] as const;

/** The start-up APIs with `answered` of them 200, in the order they are listed. */
const apis = (answered: number, over: Partial<EngineReady> = {}): EngineReady => ({
  ready: answered >= PATHS.length,
  waiting: PATHS.slice(answered),
  total: PATHS.length,
  overdue: false,
  ...over,
});
const engine = (stage: EngineStage, over: Partial<EngineProgress> = {}): EngineProgress => ({ stage, message: "", output: [], ...over });

function model(id: string, label: string, state: DownloadState, received = 0, total = 0, reason = "", retryInSecs: number | null = null): EngineModel {
  return { id, label, download: { state, receivedBytes: received, totalBytes: total, reason, retryInSecs } };
}
/** The five models, all in place except the ones named. */
const models = (except: Partial<Record<string, EngineModel["download"]>> = {}): EngineModel[] =>
  MODEL_IDS.map(([id, label]) => ({
    id,
    label,
    download: except[id] ?? { state: "ready", receivedBytes: 1, totalBytes: 1, reason: "", retryInSecs: null },
  }));
const downloading = (received: number, total: number): EngineModel["download"] => ({
  state: "downloading",
  receivedBytes: received,
  totalBytes: total,
  reason: "",
  retryInSecs: null,
});
const IN_PLACE: EngineModel[] = models();

const flush = () => new Promise<void>((done) => setTimeout(done, 0));
const percentShown = () => document.getElementById("boot-ring-percent")?.textContent;
const statusText = () => document.getElementById("boot-splash-status")?.textContent ?? "";
const openButton = () => document.getElementById("boot-splash-open") as HTMLButtonElement;
const checking = () => document.getElementById("boot-splash")?.classList.contains("boot-checking");

interface Look {
  ready: EngineReady;
  engine?: EngineProgress | null;
  models?: EngineModel[] | null;
  at?: number;
}

/**
 * A gate the test moves one look at a time. Each look has the APIs, the engine's step, the
 * models and the clock as they are then; `shown` records what was on screen at each look.
 */
function gate(looks: Look[], extra: { easeMs?: number } = {}) {
  let at = 0;
  let wake: (() => void) | null = null;
  let settled = false;
  const current = () => looks[Math.min(at, looks.length - 1)];
  const shown: { percent: number; text: string }[] = [];
  const askModels = vi.fn(async () => current().models ?? null);
  const hold = async (ms: number) => {
    if (extra.easeMs && ms === extra.easeMs) return;
    if (statusText() && statusText() !== "All good" && ms === 300) {
      shown.push({ percent: Number(percentShown()?.replace("%", "")), text: statusText() });
    }
    // An unread list is waited out like a model still to come: the gate asks again, it does not open.
    if (!current().ready.ready || current().models == null || current().models!.some((m) => m.download.state !== "ready")) {
      await new Promise<void>((go) => (wake = go));
    }
  };
  const done = whenMemoryReady(async () => current().ready, hold, {
    askEngine: async () => current().engine ?? null,
    askModels,
    now: () => current().at ?? 0,
    easeMs: extra.easeMs ?? 0,
  }).then(() => {
    settled = true;
  });
  return {
    done,
    shown,
    askModels,
    isSettled: () => settled,
    next: async () => {
      at += 1;
      wake?.();
      wake = null;
      await flush();
    },
  };
}

beforeEach(() => {
  document.body.innerHTML = `<div id="boot-splash"><div id="boot-ring"></div><div id="boot-ring-percent"></div><p id="boot-splash-status"></p><button id="boot-splash-open" hidden></button></div>`;
});

describe("every step is an equal share, counted from the lists", () => {
  it("is 100 divided by the stages, the APIs and the models: 3 + 6 + 5 = 14 steps", () => {
    expect(BOOT_STAGES.length).toBe(3);
    expect(bootSteps(apis(0), engine("checking"), IN_PLACE).steps).toBe(14);
    const share = 100 / 14;
    // The engine's start, one stage at a time.
    expect(percentReady(apis(0), engine("checking"), null)).toBe(0);
    expect(percentReady(apis(0), engine("preparing"), null)).toBe(Math.floor(share));
    expect(percentReady(apis(0), engine("starting"), null)).toBe(Math.floor(2 * share));
    // Serving: the three stages are behind it; each API then adds one share.
    for (let answered = 1; answered < PATHS.length; answered += 1) {
      expect(percentReady(apis(answered), engine("provisioning"), models({ language: downloading(0, 1) })), `${answered} APIs`).toBe(
        Math.floor(((3 + answered + 4) / 14) * 100),
      );
    }
  });

  it("takes the count from the lists: a sixth model, a seventh API, makes every share smaller", () => {
    const six = [...IN_PLACE, model("extra", "An extra model", "queued")];
    expect(bootSteps(apis(0), engine("checking"), six).steps).toBe(15);
    const seven = { ...apis(0), waiting: [...PATHS, "/v1/owner/extra"], total: 7 };
    expect(bootSteps(seven, engine("checking"), IN_PLACE).steps).toBe(15);
    // Until the engine says, the models are counted as the settings list them.
    expect(bootSteps(apis(0), engine("checking"), null).steps).toBe(14);
  });

  it("moves up by one share as each step really finishes, never down, and is 100 only when all are", () => {
    const states: { ready: EngineReady; engine: EngineProgress | null; models: EngineModel[] | null }[] = [
      { ready: apis(0), engine: engine("checking"), models: null },
      { ready: apis(0), engine: engine("preparing"), models: null },
      { ready: apis(0), engine: engine("starting"), models: null },
      ...Array.from({ length: PATHS.length }, (_, i) => ({
        ready: apis(i + 1),
        engine: engine("provisioning") as EngineProgress | null,
        models: models({ language: model("language", "x", "queued").download }) as EngineModel[] | null,
      })),
      { ready: apis(PATHS.length), engine: engine("ready"), models: models({ language: downloading(500, 1000) }) },
      { ready: apis(PATHS.length), engine: engine("ready"), models: models() },
    ];
    const seen = states.map((s) => percentReady(s.ready, s.engine, s.models));
    for (let i = 1; i < seen.length; i += 1) expect(seen[i], `step ${i}`).toBeGreaterThan(seen[i - 1]);
    expect(seen[seen.length - 1]).toBe(100);
    expect(Math.max(...seen.slice(0, -1))).toBeLessThan(100);
  });
});

describe("a model mid-download", () => {
  it("moves its share with the bytes really received, and the words name it and its size", () => {
    const at = (received: number) => models({ language: downloading(received, 1_200_000_000) });
    const none = percentReady(apis(6), engine("ready"), at(0));
    const half = percentReady(apis(6), engine("ready"), at(600_000_000));
    const most = percentReady(apis(6), engine("ready"), at(1_100_000_000));
    // 3 stages + 6 APIs + 4 models in place = 13 of 14 steps, and the language model's share by its bytes.
    expect(none).toBe(Math.floor((13 / 14) * 100));
    expect(half).toBe(Math.floor(((13 + 0.5) / 14) * 100));
    expect(none).toBeLessThan(half);
    expect(half).toBeLessThan(most);
    expect(most).toBeLessThan(100);
    expect(loadingText(apis(6), engine("ready"), 0, at(600_000_000), false)).toBe(
      // SPEC CHANGED (the owner, 2026-11-21): "what… step/steps", the ring's own steps: 13.5 done of 14 is step 14.
      "downloading the local language model, 600 MB of 1.2 GB… 14/14",
    );
    expect(currentStep(apis(6), engine("ready"), at(600_000_000))).toBe("models");
    expect(allDone(apis(6), at(600_000_000))).toBe(false);
    expect(formatBytes(1_221_627_492)).toBe("1.2 GB");
  });

  it("holds the app on the start screen until the model is in place, then settles", async () => {
    const looks: Look[] = [
      { ready: apis(6), models: models({ language: downloading(0, 1_200_000_000) }) },
      { ready: apis(6), models: models({ language: downloading(300_000_000, 1_200_000_000) }) },
      { ready: apis(6), models: models({ language: downloading(900_000_000, 1_200_000_000) }) },
      { ready: apis(6), models: models() },
    ];
    const g = gate(looks);
    await flush();
    expect(statusText()).toBe("downloading the local language model, 0 B of 1.2 GB… 14/14");
    expect(g.isSettled(), "the model is not here").toBe(false);
    await g.next();
    expect(statusText()).toBe("downloading the local language model, 300 MB of 1.2 GB… 14/14");
    await g.next();
    expect(statusText()).toBe("downloading the local language model, 900 MB of 1.2 GB… 14/14");
    expect(g.isSettled()).toBe(false);
    await g.next();
    await g.done;
    expect(g.isSettled(), "in place: the app opens").toBe(true);
    const seen = g.shown.map((s) => s.percent);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(Math.max(...seen)).toBeLessThan(100);
  });
});

describe("a model that fails, or has no network", () => {
  const failed = (reason: string, retryInSecs: number | null = 30) =>
    models({ language: { state: "failed", receivedBytes: 0, totalBytes: 0, reason, retryInSecs } });

  it("is not counted as ready, and the words say why", () => {
    const withFailure = failed("There is no network.");
    expect(allDone(apis(6), withFailure)).toBe(false);
    expect(percentReady(apis(6), engine("ready"), withFailure)).toBe(Math.floor((13 / 14) * 100));
    expect(loadingText(apis(6), engine("ready"), 0, withFailure, false)).toBe(
      "The local language model is not here yet: There is no network, trying again in 30 s.",
    );
  });

  // SPEC CHANGED 2026-11-11 by the owner ("remove open anyway: models are still installing, so it
  // will not work and the user gets errors; let the process finish 100 %"). Before, past the
  // limit a model wait offered to open anyway; now only an engine that never answers does.
  it("never offers to open early while a model is missing, however long it takes", async () => {
    const limit = timeouts.ready_overdue_secs * 1000;
    const looks: Look[] = [
      { ready: apis(6), models: failed("no network"), at: 0 },
      { ready: apis(6), models: failed("no network"), at: limit + 1_000 },
      { ready: apis(6), models: failed("no network"), at: 10 * limit },
    ];
    const g = gate(looks);
    await flush();
    expect(openButton().hidden, "at the start").toBe(true);
    await g.next();
    expect(openButton().hidden, "past the limit").toBe(true);
    await g.next();
    expect(openButton().hidden, "long past the limit").toBe(true);
    expect(statusText()).toBe("The local language model is not here yet: no network, trying again in 30 s.");
    expect(statusText()).not.toContain("Open anyway");
    expect(g.isSettled(), "it waits for the model").toBe(false);
  });

  it("also says which model it is when it has no room or is blocked", () => {
    const noRoom = models({ speech: { state: "low_disk", receivedBytes: 0, totalBytes: 0, reason: "Not enough free space.", retryInSecs: null } });
    expect(loadingText(apis(6), engine("ready"), 0, noRoom, false)).toBe("The speech model is not here yet: Not enough free space.");
  });
});

describe("every model in place, or none to ask about", () => {
  it("is not waited on: an engine already up goes straight to the logo", async () => {
    const g = gate([{ ready: apis(6), models: models() }]);
    await g.done;
    expect(g.isSettled()).toBe(true);
    expect(checking(), "no check was shown").toBe(false);
    expect(percentShown()).toBe("");
    expect(allDone(apis(6), models())).toBe(true);
  });

  // A LIST THAT CANNOT BE READ IS ASKED AGAIN, never taken as "nothing to wait for" (the owner,
  // 2026-11-10: no API is called until every model is downloaded and set up). Only when it stays
  // unread past the limit does the screen offer to open, as for an engine that does not answer.
  it("is asked again when the list can't be read, and offers to open only past the limit", async () => {
    const limit = timeouts.ready_overdue_secs * 1000;
    const g = gate([
      { ready: apis(6), models: null, at: 0 },
      { ready: apis(6), models: null, at: limit + 1_000 },
      { ready: apis(6), models: models(), at: limit + 2_000 },
    ]);
    await flush();
    expect(g.isSettled(), "not opened on an unread list").toBe(false);
    expect(statusText()).toBe(MODELS_UNREAD_TEXT);
    expect(openButton().hidden, "no offer before the limit").toBe(true);
    await g.next();
    expect(g.isSettled(), "still asking past the limit").toBe(false);
    expect(openButton().hidden, "past the limit it offers to open").toBe(false);
    expect(g.askModels.mock.calls.length, "asked again at each look").toBeGreaterThanOrEqual(2);
    await g.next();
    await g.done;
    expect(g.isSettled(), "opens once the list is read and every model is in place").toBe(true);
  });

  it("asks for the models only once the engine serves", async () => {
    const g = gate([
      { ready: apis(0), engine: engine("starting"), models: null },
      { ready: apis(1), engine: engine("provisioning"), models: null },
      { ready: apis(6), models: models() },
    ]);
    await flush();
    expect(g.askModels, "the health check has not answered").not.toHaveBeenCalled();
    await g.next();
    expect(g.askModels).toHaveBeenCalled();
    await g.next();
    await g.done;
  });
});

describe("the stages before the APIs", () => {
  it("names the stage, holds the ring on a slow one and says the seconds really spent", async () => {
    const starting = engine("starting");
    const g = gate([
      { ready: apis(0), engine: starting, at: 1_000 },
      { ready: apis(0), engine: starting, at: 6_000 },
      { ready: apis(0), engine: starting, at: 14_000 },
      { ready: apis(6), models: models(), at: 15_000 },
    ]);
    await flush();
    await g.next();
    await g.next();
    await g.next();
    await g.done;
    const waiting = g.shown.slice(0, 3);
    expect(new Set(waiting.map((s) => s.percent)).size, "a slow stage holds the ring still").toBe(1);
    expect(waiting[0].percent, "the engine file and its set-up are behind it").toBe(Math.floor((2 / 14) * 100));
    // SPEC CHANGED (the owner, 2026-11-21): one line, "what… step/steps (seconds)"; 2 stages done of 14 steps = step 3.
    expect(waiting.map((s) => s.text)).toEqual([
      "starting the memory engine and opening its stores… 3/14",
      "starting the memory engine and opening its stores… 3/14 (5 s)",
      "starting the memory engine and opening its stores… 3/14 (13 s)",
    ]);
  });

  it("says plainly what failed when the engine could not start, and what a fresh install does", () => {
    expect(loadingText(apis(0), engine("error", { message: "The memory engine could not be prepared: no disk space" }))).toBe(
      "The memory engine could not be prepared: no disk space",
    );
    expect(loadingText(apis(0), engine("preparing", { output: ["model: 55%"] }))).toMatch(
      /^setting up the memory engine on this computer, its first start also downloads the search model.*model: 55%… \d+\/\d+$/,
    );
  });

  it("never goes back when the engine's step goes back", async () => {
    const g = gate([
      { ready: apis(0), engine: engine("starting") },
      { ready: apis(0), engine: engine("checking") },
      { ready: apis(0), engine: engine("idle") },
      { ready: apis(6), models: models() },
    ]);
    await flush();
    await g.next();
    await g.next();
    await g.next();
    await g.done;
    expect(g.shown.map((s) => s.percent)).toEqual([14, 14, 14]);
  });
});

describe("the number eases up between two real values, never past one", () => {
  it("rises a point at a time to the real percent, and no further", async () => {
    const points: number[] = [];
    const atLook: number[] = [];
    let at = 0;
    const looks = [apis(2), apis(2), apis(6)];
    await whenMemoryReady(
      async () => looks[Math.min(at++, looks.length - 1)],
      async (ms) => {
        const percent = Number(percentShown()?.replace("%", ""));
        if (ms === 7) points.push(percent);
        // The number at the end of each look: the real percent, not one point past it.
        if (ms === 300) atLook.push(percent);
      },
      { askEngine: async () => engine("provisioning"), askModels: async () => models(), easeMs: 7, now: () => 0 },
    );
    const real = percentReady(apis(2), engine("provisioning"), models());
    const climb = points.filter((p) => p <= real).slice(0, real);
    expect(climb[0]).toBe(1);
    for (let i = 1; i < climb.length; i += 1) expect(climb[i] - climb[i - 1], `point ${i}`).toBe(1);
    expect(Math.max(...points.slice(0, real - 1))).toBeLessThan(real);
    expect(atLook.slice(0, 2), "it stops at the real value").toEqual([real, real]);
  });
});
