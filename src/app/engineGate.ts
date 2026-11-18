// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { model_packs, speech_model, timeouts } from "../../src-tauri/memory-engine.json";
import type { EngineModel } from "../features/voice/model/modelDownloads";

/*
 * The app renders only once its memory answers (the owner, 2026-11-04: "it should
 * not open until all APIs are 200 from memory; until then just a loading screen",
 * and "show what it's doing, not only the logo moving"; 2026-11-05: the ring went
 * 0% to 100% in one go instead of following the progress, "if we have 20 you divide
 * every one in 5%", and the model downloads belong in it too).
 * `src-tauri/src/memory_engine/ready_window.rs` asks the engine's start-up APIs one
 * at a time, `host.rs` `ensure` says which step of starting the engine it is in
 * (`memory_engine_status`), the engine says which of its own steps it is in while it
 * cannot answer yet (`memory_engine_boot`, `memory_engine/boot_status.rs`, from the
 * file the engine writes), and where each model stands (`/v1/memory/models/status`);
 * this waits on all of it from `main.tsx` bootDesktop and draws the check on the
 * loading screen (`index.html` #boot-splash): a ring of lines filling as the REAL
 * steps finish, the step it is in now in words, a green wave at 100%, then the
 * Watchman logo while the app loads. An engine already up with every model in place
 * skips straight to the logo.
 *
 * EVERY STEP IS AN EQUAL SHARE OF THE RING: 100 divided by the number of steps,
 * counted from the lists: the start stages (`BOOT_STAGES`; the engine opening its
 * stores is as many steps as the engine says it has), each start-up API the engine
 * answers, and each model the engine keeps that is coming (`counted`). A step moves
 * the ring by its share when it has really finished; a model being downloaded moves
 * its share with the bytes really received, and an engine step with parts of its own
 * (the search model compiling its shapes) with the parts really done. THE RING NEVER
 * RUNS AHEAD OF WHAT HAS HAPPENED: no timer is behind the percent, it never goes down,
 * and it is not 100 until every API has answered and every model is in place. A step
 * whose length nobody knows holds the ring where it is and says which step it is in,
 * with the seconds really spent in it. Between two real values the number may ease up
 * one point at a time (`EASE_MS`), never past the real one.
 *
 * It never opens by itself while memory is down or a model is missing. While models
 * download or set up it waits to the end, 100 %, with no way to open early (the owner,
 * 2026-11-11: "remove open anyway: models are still installing, so it will not work and
 * the user gets errors; let the process finish 100 %"); a model that fails says why and
 * when it tries again. Only a memory engine that never answers at all (`state.overdue`,
 * `ready_window.rs`) offers to open anyway, so a broken engine cannot lock anyone out of
 * the app that repairs it.
 */

/** `ready_window.rs` ReadyStatus. */
export interface EngineReady {
  ready: boolean;
  waiting: string[];
  total: number;
  overdue: boolean;
}

/** `host.rs` Stage, as `memory_engine_status` sends it. */
export type EngineStage =
  | "idle"
  | "checking"
  | "external"
  | "replacing"
  | "preparing"
  | "starting"
  | "provisioning"
  | "ready"
  | "error";

/** The part of `host.rs` EngineStatus the loading screen uses. */
export interface EngineProgress {
  stage: EngineStage;
  message: string;
  /** The latest lines `install` printed, newest last. */
  output: string[];
}

/**
 * Which step the engine itself is in while it opens its stores and loads its models
 * and cannot answer anything yet, from the file it writes (engine `boot_progress.rs`).
 * `of` is how many steps the engine says it has.
 */
export interface EngineBoot {
  stage: "opening" | "serving";
  /** The step the engine is in, counting from 1; every step before it is done. */
  step: number;
  of: number;
  /** What the engine is doing, in its own words. */
  label: string;
  /** Part-way through this step, when the step has parts of its own (the search model's shapes compiling). */
  sub?: { done: number; of: number };
}

const LOOK_AGAIN_MS = 300;
/** Lines in the ring. */
const RING_LINES = 60;
/** The green wave's step per line, and how long "All good" stays. */
const WAVE_STEP_MS = 10;
const ALL_GOOD_MS = 350;
/** The number eases up one point per this long, so each real step is seen to move. */
export const EASE_MS = 18;
/** The seconds spent in a step are said once they are worth saying. */
const SHOW_SECONDS_AFTER_MS = 3_000;
/** The longest line of `install`'s output shown. */
const OUTPUT_LINE_CHARS = 90;
/** A model that is downloading, or a step with parts, is never counted whole before it is. */
const NEARLY_WHOLE = 0.99;

export type BootStageId = "engine" | "prepare" | "start";

/**
 * The start stages, in order. Each is one step, except `start` (the engine opening its
 * stores): that is as many steps as the engine says it has (`EngineBoot.of`), or one
 * when it says nothing. The APIs and the models are the rest.
 */
export const BOOT_STAGES: readonly BootStageId[] = ["engine", "prepare", "start"];

/**
 * Which speech pack ids the settings' `speech_model` fetches (`fast`, `small` or
 * `both`; the engine's `voice_models::speech_models`): Fast alone unless it says otherwise.
 */
function speechIds(setting: string): ReadonlySet<string> {
  const s = setting.trim().toLowerCase();
  if (s === "small") return new Set(["speech-small"]);
  if (s === "both") return new Set(["speech", "speech-small"]);
  return new Set(["speech"]);
}
const SPEECH_IDS = speechIds(speech_model);

/**
 * The models memory-engine.json lists, by the engine's ids (a model offered at two
 * precisions is one model; of the two speech models, the ones `speech_model` fetches):
 * these are coming on any engine that runs this settings file, and a count of them
 * stands in until the engine says which it keeps.
 */
const LISTED_MODELS: ReadonlySet<string> = new Set(
  model_packs
    .map((pack) => pack.id)
    .filter((id) => !id.startsWith("speech") || SPEECH_IDS.has(id)),
);
const EXPECTED_MODELS = LISTED_MODELS.size;

/** What an API is called on the screen: its last path word (`/v1/memory/skills` → skills). */
export function apiName(path: string): string {
  return path.split("?")[0].split("/").filter(Boolean).pop() ?? path;
}

const isHealth = (path: string) => apiName(path) === "health";

/** Where the engine's own start (`host.rs` ensure) has got to. */
const PAST_CHECK: readonly EngineStage[] = ["preparing", "starting", "provisioning", "ready", "external"];
const PAST_PREPARE: readonly EngineStage[] = ["starting", "provisioning", "ready", "external"];

/** Whether the engine is serving: its health check has answered. */
export function engineServing(state: EngineReady): boolean {
  return state.ready || state.total <= 0 || !state.waiting.some(isHealth);
}

/**
 * The start stages that have really finished. A serving engine has finished all
 * three, and an engine that has written its own step (`boot`) has finished the first two.
 */
export function stagesDone(
  state: EngineReady,
  engine: EngineProgress | null,
  boot: EngineBoot | null = null,
): Record<BootStageId, boolean> {
  const serving = engineServing(state);
  const stage = engine?.stage;
  return {
    engine: serving || boot !== null || (stage !== undefined && PAST_CHECK.includes(stage)),
    prepare: serving || boot !== null || (stage !== undefined && PAST_PREPARE.includes(stage)),
    start: serving,
  };
}

/** How many steps the engine opening its stores is, and how many of them are done. */
export function startSteps(state: EngineReady, boot: EngineBoot | null): { steps: number; done: number } {
  const steps = boot && boot.of > 0 ? Math.floor(boot.of) : 1;
  if (engineServing(state)) return { steps, done: steps };
  if (!boot) return { steps, done: 0 };
  if (boot.stage === "serving") return { steps, done: steps };
  // The steps before this one are done; a step with parts counts the parts that are, never the whole before it ends.
  const part = boot.sub && boot.sub.of > 0 ? Math.min(NEARLY_WHOLE, boot.sub.done / boot.sub.of) : 0;
  const done = Math.floor(boot.step) - 1 + part;
  return { steps, done: Math.max(0, Math.min(steps, done)) };
}

/**
 * The models that are coming: every one the engine lists, except one that is in no state
 * to come (`none`, nothing started, nothing waiting) and that memory-engine.json does not
 * list either. A listed model in that state is still coming, and counts. A cloud box with no
 * place for models lists none, or only these, and has nothing to wait for. `null` stays
 * `null`: a list that could not be read.
 *
 * A speech model the owner did not choose (Settings › Local models) is listed with `none` and
 * is never pending: when the engine says its `choice`, that decides which of the two speech
 * models is coming, instead of the shipped `speech_model`, so choosing Small never leaves the
 * screen waiting on Fast, nor Fast on Small.
 */
export function counted(models: EngineModel[] | null): EngineModel[] | null {
  return (
    models &&
    models.filter((model) => {
      if (model.download.state !== "none") return true;
      if (model.id.startsWith("speech") && model.choice) return speechIds(model.choice).has(model.id);
      return LISTED_MODELS.has(model.id);
    })
  );
}

/** A model that is in place. */
const inPlace = (model: EngineModel) => model.download.state === "ready";

/** How much of a model's share is really done: all when it is in place, the bytes received while downloading. */
function modelShare(model: EngineModel): number {
  const d = model.download;
  if (d.state === "ready") return 1;
  if (d.state === "installing") return NEARLY_WHOLE;
  if (d.state === "downloading" && d.totalBytes > 0) return Math.min(NEARLY_WHOLE, d.receivedBytes / d.totalBytes);
  return 0;
}

/** Whether a model is still to come: asked and not in place. A list that could not be read waits for nothing. */
export function modelsWaiting(models: EngineModel[] | null): boolean {
  const list = counted(models);
  return list !== null && list.some((model) => !inPlace(model));
}

/** Every step finished: every API answered and every model in place. */
export function allDone(state: EngineReady, models: EngineModel[] | null): boolean {
  return (state.ready || state.total <= 0) && !modelsWaiting(models);
}

/**
 * The search model's download during the first install, read from `install`'s own lines
 * (engine `cli/install.rs`: "downloading the search model (0.7 GB) from ...", then every
 * half second a change of "The search model is downloading (37%); it works when that
 * finishes.", then "... has downloaded and is being set up." and "model installed to ...").
 * The engine serves nothing while this runs, so these lines are the only progress there is.
 * `receivedBytes` is the share of the archive's size (memory-engine.json `model_packs`) that
 * the engine's whole percent says; the result is null when no download is running (none
 * begun, or finished).
 */
export interface InstallDownload {
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  /** The archive is whole and is being unpacked and checked. */
  settingUp: boolean;
}

const SEARCH_PACK = model_packs.find((pack) => pack.id === "search");
const DOWNLOAD_PERCENT = /is downloading \((\d{1,3})%\)/;
const DOWNLOAD_BEGUN = /^downloading the search model/i;
const DOWNLOAD_SETTING_UP = /has downloaded and is being set up/i;
const DOWNLOAD_ENDED = /^(model installed to|search model already present|search model not installed)/i;

/** The install's download as its newest lines say it stands, or null when none is running. */
export function installDownload(engine: EngineProgress | null): InstallDownload | null {
  if (!engine || engine.stage !== "preparing") return null;
  const total = SEARCH_PACK?.archive_bytes ?? 0;
  for (let i = engine.output.length - 1; i >= 0; i--) {
    const line = engine.output[i].trim();
    if (DOWNLOAD_ENDED.test(line)) return null;
    if (DOWNLOAD_SETTING_UP.test(line)) return { percent: 100, receivedBytes: total, totalBytes: total, settingUp: true };
    const percent = DOWNLOAD_PERCENT.exec(line);
    if (percent) {
      const whole = Math.min(100, Number(percent[1]));
      return { percent: whole, receivedBytes: Math.round((total * whole) / 100), totalBytes: total, settingUp: false };
    }
    if (DOWNLOAD_BEGUN.test(line)) return { percent: 0, receivedBytes: 0, totalBytes: total, settingUp: false };
  }
  return null;
}

/** How much of the download is done, 0 to 1, never whole before the engine has it all. */
function downloadShare(download: InstallDownload | null): number {
  if (!download) return 0;
  if (download.settingUp) return NEARLY_WHOLE;
  return Math.min(NEARLY_WHOLE, download.percent / 100);
}

/**
 * The install's download is worth the `prepare` step AND the search model's own share: the
 * engine is down while it runs, so its model list cannot count that model yet, and it is the
 * one thing that takes long. (The ring only goes forward, `best` in `whenMemoryReady`.)
 */
const DOWNLOAD_SHARES = SEARCH_PACK && LISTED_MODELS.has(SEARCH_PACK.id) ? 2 : 1;

/** What the screen says of the download: "Downloading the search model, 256 MB of 692 MB (37%)". */
export function downloadText(download: InstallDownload): string {
  if (download.settingUp) return "Setting up the search model";
  const sizes = download.totalBytes > 0 ? `, ${formatBytes(download.receivedBytes)} of ${formatBytes(download.totalBytes)}` : "";
  return `Downloading the search model${sizes} (${download.percent}%)`;
}

/** The steps: how many there are, and how much of them is done (a step in progress counts the part of it that is). */
export function bootSteps(
  state: EngineReady,
  engine: EngineProgress | null,
  models: EngineModel[] | null,
  boot: EngineBoot | null = null,
): { steps: number; done: number } {
  const stages = stagesDone(state, engine, boot);
  const start = startSteps(state, boot);
  const list = counted(models);
  const modelCount = list ? list.length : EXPECTED_MODELS;
  const apisDone = state.ready ? state.total : Math.max(0, state.total - state.waiting.length);
  const before = BOOT_STAGES.filter((id) => id !== "start");
  const stagesCount = before.filter((id) => stages[id]).length;
  const modelsDone = list ? list.reduce((sum, model) => sum + modelShare(model), 0) : 0;
  // While `install` downloads, the engine is down: the bytes received so far are the progress.
  const downloading = stages.prepare || list ? 0 : downloadShare(installDownload(engine)) * DOWNLOAD_SHARES;
  return {
    steps: before.length + start.steps + state.total + modelCount,
    done: stagesCount + start.done + apisDone + modelsDone + downloading,
  };
}

/** How far along the start is, 0 to 100: each step an equal share. 100 only when every step is finished. */
export function percentReady(
  state: EngineReady,
  engine: EngineProgress | null = null,
  models: EngineModel[] | null = null,
  boot: EngineBoot | null = null,
): number {
  if (allDone(state, models)) return 100;
  const { steps, done } = bootSteps(state, engine, models, boot);
  return Math.min(99, Math.floor((done / steps) * 100));
}

/** What the screen is on: a start stage, the APIs, or the models. */
export type BootStep = BootStageId | "apis" | "models";

/** The step the start is in now: the first not finished. */
export function currentStep(
  state: EngineReady,
  engine: EngineProgress | null,
  models: EngineModel[] | null = null,
  boot: EngineBoot | null = null,
): BootStep {
  const done = stagesDone(state, engine, boot);
  const stage = BOOT_STAGES.find((id) => !done[id]);
  if (stage) return stage;
  if (!state.ready && state.waiting.length > 0) return "apis";
  return modelsWaiting(models) ? "models" : "apis";
}

/** The last line `install` printed, cut to fit the screen; "" when there is none. */
function lastOutput(engine: EngineProgress | null): string {
  const line = engine?.output.filter((l) => l.trim()).pop()?.trim() ?? "";
  return line.length > OUTPUT_LINE_CHARS ? `${line.slice(0, OUTPUT_LINE_CHARS - 1)}…` : line;
}

/** Bytes as a person reads them: 600 MB, 1.2 GB. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}

/** The model the screen names: one the engine is working on, else the first that is not in place. */
function modelInFocus(models: EngineModel[]): EngineModel | undefined {
  const waiting = models.filter((model) => !inPlace(model));
  return (
    waiting.find((m) => m.download.state === "downloading") ??
    waiting.find((m) => m.download.state === "installing") ??
    waiting[0]
  );
}

/** "The local language model" read in a sentence: "the local language model". */
const inSentence = (label: string) => label.replace(/^The /, "the ");

/** What the screen says for a model that is not in place; it never offers to open early. */
function modelText(model: EngineModel): string {
  const d = model.download;
  const name = inSentence(model.label);
  switch (d.state) {
    case "downloading":
      return d.totalBytes > 0
        ? `Downloading ${name}, ${formatBytes(d.receivedBytes)} of ${formatBytes(d.totalBytes)}`
        : `Downloading ${name}`;
    case "queued":
      return `Waiting to download ${name}`;
    case "installing":
      return `Setting up ${name}`;
    case "failed":
    case "low_disk":
    case "blocked": {
      const why = (d.reason || "it could not be downloaded").trim().replace(/[.!]+$/, "");
      const again = d.retryInSecs === null ? "" : `, trying again in ${Math.max(1, Math.round(d.retryInSecs))} s`;
      return `${model.label} is not here yet: ${why}${again}.`;
    }
    default:
      return `${model.label} is not installed yet`;
  }
}

/**
 * What the loading screen says: the step the start is in now. `seconds` is how
 * long it has really been in it. A failed start says what failed. `overdue`: the
 * wait has run past the limit and the screen offers to open anyway. `boot`: the
 * engine's own step, in its own words, while it opens its stores.
 */
export function loadingText(
  state: EngineReady,
  engine: EngineProgress | null = null,
  seconds = 0,
  models: EngineModel[] | null = null,
  overdue = state.overdue,
  boot: EngineBoot | null = null,
): string {
  if (allDone(state, models)) return "All good";
  if (overdue && !state.ready) {
    return `Memory isn't answering: ${state.waiting.map(apiName).join(", ")}. Still trying.`;
  }
  if (engine?.stage === "error" && engine.message) return engine.message;
  const step = currentStep(state, engine, models, boot);
  const spent = seconds * 1000 >= SHOW_SECONDS_AFTER_MS ? ` (${Math.floor(seconds)} s)` : "";
  switch (step) {
    case "engine":
      return engine?.stage === "replacing"
        ? "Another memory engine is running. Asking it to stop so Watchman's can run"
        : "Checking the memory engine";
    case "prepare": {
      const download = installDownload(engine);
      const latest = download ? downloadText(download) : lastOutput(engine);
      return `Setting up the memory engine on this computer. The first start also downloads its search model, so it takes longer${spent}${latest ? `: ${latest}` : ""}`;
    }
    case "start":
      return boot && boot.stage === "opening" && boot.label
        ? `Starting the memory engine: ${boot.label}, step ${boot.step} of ${boot.of}${boot.sub ? `, ${boot.sub.done} of ${boot.sub.of} parts` : ""}${spent}`
        : `Starting the memory engine and opening its stores${spent}`;
    case "apis": {
      const done = state.total - state.waiting.length;
      return `Checking ${apiName(state.waiting[0] ?? "memory")}, ${done} of ${state.total} ready`;
    }
    case "models": {
      const list = counted(models);
      const model = list ? modelInFocus(list) : undefined;
      return model ? modelText(model) : "Checking the models";
    }
  }
}

/** One line of the start screen's terminal: a mark, what it is about, and where it stands. */
export interface TerminalLine {
  mark: "ok" | "run" | "wait" | "fail";
  name: string;
  detail: string;
}

/** What the terminal calls each model, by the engine's id; any other keeps the engine's label. */
const MODULE_NAMES: Record<string, string> = {
  search: "rag module",
  speech: "speech module",
  "speech-small": "speech module (small)",
  voice: "voice module",
  text: "text module",
  language: "llm module",
};

/** A model's line: "downloading" only while it really downloads (a first install); "ready" on every later start. */
function moduleLine(model: EngineModel): TerminalLine {
  const name = MODULE_NAMES[model.id] ?? model.label.replace(/^The /, "").toLowerCase();
  const d = model.download;
  switch (d.state) {
    case "ready":
      return { mark: "ok", name, detail: "ready" };
    case "downloading":
      return {
        mark: "run",
        name,
        detail: d.totalBytes > 0 ? `downloading ${formatBytes(d.receivedBytes)} / ${formatBytes(d.totalBytes)}` : "downloading",
      };
    case "queued":
      return { mark: "wait", name, detail: "queued" };
    case "installing":
      return { mark: "run", name, detail: "preparing" };
    case "failed":
    case "low_disk":
    case "blocked": {
      const why = (d.reason || "could not be downloaded").trim().replace(/[.!]+$/, "");
      const again = d.retryInSecs === null ? "" : `, retry in ${Math.max(1, Math.round(d.retryInSecs))} s`;
      return { mark: "fail", name, detail: `${why}${again}` };
    }
    default:
      return { mark: "wait", name, detail: "waiting" };
  }
}

/**
 * The start screen's terminal (the owner, 2026-11-11: "like a computer terminal, not simple
 * text"): the memory engine, each module (rag, speech, voice, text, llm), then the memory APIs,
 * each one shown answering 200 before the app opens, on every start. `apis`: every API path seen
 * waiting so far, in the order first seen; one no longer waiting has answered 200. Drawn by
 * `showCheck`; the line under it (`boot-splash-status`) is `loadingText`.
 */
export function terminalLines(
  state: EngineReady,
  engine: EngineProgress | null,
  models: EngineModel[] | null,
  boot: EngineBoot | null,
  apis: readonly string[] = [],
  network: "online" | "offline" | null = null,
): TerminalLine[] {
  const serving = engineServing(state);
  const done = stagesDone(state, engine, boot);
  const lines: TerminalLine[] = [];
  // Only while models are still to come (`network` null otherwise): they download from the internet.
  if (network === "online") lines.push({ mark: "ok", name: "network", detail: "connected" });
  if (network === "offline") lines.push({ mark: "fail", name: "network", detail: "no internet · waiting for a connection" });
  if (serving) lines.push({ mark: "ok", name: "memory engine", detail: "running" });
  else if (boot && boot.stage === "opening")
    lines.push({ mark: "run", name: "memory engine", detail: `opening ${boot.step}/${boot.of}${boot.label ? ` · ${boot.label.toLowerCase()}` : ""}` });
  else if (done.engine) {
    const download = installDownload(engine);
    const detail = download
      ? download.settingUp
        ? "setting up the search model"
        : `downloading ${formatBytes(download.receivedBytes)} / ${formatBytes(download.totalBytes)} · ${download.percent}%`
      : "preparing";
    lines.push({ mark: "run", name: "memory engine", detail });
  }
  else lines.push({ mark: "run", name: "memory engine", detail: engine?.stage === "replacing" ? "stopping another engine" : "checking" });

  const list = counted(models);
  if (list) lines.push(...list.map(moduleLine));
  else for (const id of LISTED_MODELS) lines.push({ mark: "wait", name: MODULE_NAMES[id] ?? id, detail: serving ? "asking" : "waiting" });

  if (!serving) {
    lines.push({ mark: "wait", name: "memory APIs", detail: "waiting for the engine" });
    return lines;
  }
  const answered = state.ready ? state.total : state.total - state.waiting.length;
  lines.push(
    state.ready
      ? { mark: "ok", name: "memory APIs", detail: `${state.total}/${state.total} answered 200` }
      : { mark: "run", name: "memory APIs", detail: `${answered}/${state.total} · testing ${apiName(state.waiting[0] ?? "")}` },
  );
  const waiting = new Set(state.ready ? [] : state.waiting);
  for (const path of apis) {
    lines.push(waiting.has(path) ? { mark: "run", name: `  ${apiName(path)}`, detail: "testing" } : { mark: "ok", name: `  ${apiName(path)}`, detail: "200" });
  }
  return lines;
}

const MARKS: Record<TerminalLine["mark"], string> = { ok: "[ ok ]", run: "[ .. ]", wait: "[    ]", fail: "[fail]" };

/** Draws the terminal's lines (`terminalLines`) into `#boot-terminal-lines`; a page without it draws nothing. */
function drawTerminal(lines: readonly TerminalLine[]) {
  const box = byId("boot-terminal-lines");
  if (!box) return;
  const rows = lines.map((line) => {
    const row = document.createElement("div");
    row.className = `boot-term-row boot-term-${line.mark}`;
    for (const [cls, text] of [
      ["boot-term-mark", MARKS[line.mark]],
      ["boot-term-name", line.name],
      ["boot-term-detail", line.detail],
    ] as const) {
      const cell = document.createElement("span");
      cell.className = cls;
      cell.textContent = text;
      row.appendChild(cell);
    }
    return row;
  });
  box.replaceChildren(...rows);
}

const byId = (id: string) => document.getElementById(id);

/** The ring's lines, made once. */
function ringLines(): HTMLElement[] {
  const ring = byId("boot-ring");
  if (!ring) return [];
  if (ring.children.length === 0) {
    for (let i = 0; i < RING_LINES; i += 1) {
      const line = document.createElement("div");
      line.className = "boot-ring-line";
      line.style.setProperty("--boot-ring-angle", `${(i * 360) / RING_LINES}deg`);
      ring.appendChild(line);
    }
  }
  return Array.from(ring.children) as HTMLElement[];
}

/** What one look at the start shows. */
interface CheckView {
  percent: number;
  text: string;
  overdue: boolean;
  /** The terminal's lines (`terminalLines`); left as they are when not given. */
  lines?: readonly TerminalLine[];
  /** A download failed part-way: "Restart installation" shows. */
  stopped?: boolean;
}

/** Shows or hides "Restart installation". */
function showRestart(show: boolean, onRestart?: () => void) {
  const button = byId("boot-splash-restart") as HTMLButtonElement | null;
  if (!button) return;
  button.hidden = !show;
  if (onRestart) button.onclick = onRestart;
}

/** Draw the check: the ring in place of the logo, the percent, the terminal, the words. */
function showCheck(view: CheckView, onOpen: () => void, onRestart?: () => void) {
  byId("boot-splash")?.classList.add("boot-checking");
  if (view.lines) drawTerminal(view.lines);
  showRestart(view.stopped === true, onRestart);
  const lit = Math.floor((view.percent / 100) * RING_LINES);
  ringLines().forEach((line, index) => line.classList.toggle("boot-ring-active", index < lit));
  const number = byId("boot-ring-percent");
  if (number) number.textContent = `${view.percent}%`;
  const status = byId("boot-splash-status");
  if (status) status.textContent = view.text;
  const open = byId("boot-splash-open") as HTMLButtonElement | null;
  if (open) {
    open.hidden = !view.overdue;
    open.onclick = onOpen;
  }
}

/** Back to the logo, with nothing of the check left on screen. */
function endCheck() {
  byId("boot-splash")?.classList.remove("boot-checking");
  const status = byId("boot-splash-status");
  if (status) status.textContent = "";
  byId("boot-terminal-lines")?.replaceChildren();
  showRestart(false);
  const open = byId("boot-splash-open") as HTMLButtonElement | null;
  if (open) open.hidden = true;
}

/** Every step finished: the green wave round the ring, then "All good". */
async function finishCheck(sleep: (ms: number) => Promise<void>) {
  showCheck({ percent: 100, text: "All good", overdue: false }, () => undefined);
  byId("boot-splash")?.classList.add("boot-check-done");
  for (const line of ringLines()) {
    line.classList.remove("boot-ring-active");
    line.classList.add("boot-ring-done");
    await sleep(WAVE_STEP_MS);
  }
  await sleep(ALL_GOOD_MS);
}

/** The engine's own step of starting, or null when it can't be asked (the screen then follows the APIs alone). */
async function askEngineProgress(): Promise<EngineProgress | null> {
  try {
    const status = await invoke<Partial<EngineProgress>>("memory_engine_status");
    return {
      stage: (status.stage ?? "idle") as EngineStage,
      message: typeof status.message === "string" ? status.message : "",
      output: Array.isArray(status.output) ? status.output.filter((l): l is string => typeof l === "string") : [],
    };
  } catch {
    return null;
  }
}

/** The engine's file of its own steps as one `EngineBoot`, or null when it holds nothing usable. */
export function parseEngineBoot(raw: unknown): EngineBoot | null {
  if (typeof raw !== "object" || raw === null) return null;
  const file = raw as Record<string, unknown>;
  const stage = file.stage === "serving" ? "serving" : file.stage === "opening" ? "opening" : null;
  const step = file.step;
  const of = file.of;
  if (!stage || typeof step !== "number" || typeof of !== "number" || !Number.isFinite(step) || !Number.isFinite(of)) return null;
  if (of < 1 || step < 1) return null;
  const boot: EngineBoot = { stage, step: Math.min(step, of), of, label: typeof file.label === "string" ? file.label : "" };
  const sub = file.sub;
  if (typeof sub === "object" && sub !== null) {
    const { done, of: total } = sub as Record<string, unknown>;
    if (typeof done === "number" && typeof total === "number" && Number.isFinite(done) && total >= 1 && done >= 0) {
      boot.sub = { done: Math.min(done, total), of: total };
    }
  }
  return boot;
}

/** Which of its own steps the engine says it is in; null when it says nothing (an older engine, or none starting). */
async function askEngineBoot(): Promise<EngineBoot | null> {
  try {
    return parseEngineBoot(await invoke<unknown>("memory_engine_boot"));
  } catch {
    return null;
  }
}

/** Where each model stands, from the engine; null when it can't be asked. An engine without the route has none (`fetchModels`). */
async function askModelProgress(): Promise<EngineModel[] | null> {
  try {
    return await (await import("../features/voice/model/modelDownloads")).fetchModels();
  } catch {
    return null;
  }
}

/** What the screen says while the engine serves but its model list could not be read yet. */
export const MODELS_UNREAD_TEXT = "Asking the memory engine where its models stand";

/** What the gate asks and how it waits; every part can be replaced by a test. */
export interface GateDeps {
  askEngine?: () => Promise<EngineProgress | null>;
  askModels?: () => Promise<EngineModel[] | null>;
  askBoot?: () => Promise<EngineBoot | null>;
  now?: () => number;
  /** Milliseconds between points while the number eases up; 0 shows each real value at once. */
  easeMs?: number;
  /** Whether this computer is on a network: the browser's own `navigator.onLine`. */
  online?: () => boolean;
  /** Restarts the engine's downloads (`replanModels`, `POST /v1/memory/models/replan`). */
  restart?: () => Promise<unknown>;
  /** Runs the engine's own setup again (`memory_engine_repair`, `memory_engine/mod.rs`): its first step downloads the search model. */
  repair?: () => Promise<unknown>;
}

/** The models come from the internet: what the screen says while there is none. */
export const OFFLINE_TEXT = "No internet connection. The models download from the internet: connect, and the installation goes on by itself.";

/**
 * A model that stopped part-way: its download failed, or the engine holds it back (no room on
 * the disk, blocked). The screen offers to restart the installation, so a clean install on a
 * nearly full disk, once room is made, is never stuck short of 100 % (the review, 2026-11-11).
 */
export function installStopped(models: EngineModel[] | null): boolean {
  return (counted(models) ?? []).some((model) => ["failed", "low_disk", "blocked"].includes(model.download.state));
}

/**
 * How long a serving engine may fail to say where its models stand before the screen offers to
 * open anyway: that is the engine not answering, not an installation going on (the review,
 * 2026-11-11: a status route that keeps failing held the screen at 99 % with no way out).
 */
export const MODELS_UNREAD_LIMIT_MS = timeouts.ready_overdue_secs * 1000;

/** Restarts the engine's downloads; an engine that cannot be asked is left to retry by itself. */
async function restartDownloads(): Promise<unknown> {
  return (await import("../features/settings/model/localModelsApi")).replanModels();
}

/**
 * Settles when every start-up API has answered 200 and every model is in place,
 * or the owner chose to open anyway. A command that cannot be asked (never in a
 * build that has this file) opens the app rather than holding it shut behind a
 * spinner.
 */
export function whenMemoryReady(
  ask: () => Promise<EngineReady> = () => invoke<EngineReady>("memory_engine_ready"),
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => window.setTimeout(done, ms)),
  deps: GateDeps = {},
): Promise<void> {
  const askEngine = deps.askEngine ?? askEngineProgress;
  const askModels = deps.askModels ?? askModelProgress;
  const askBoot = deps.askBoot ?? askEngineBoot;
  const now = deps.now ?? (() => Date.now());
  const easeMs = deps.easeMs ?? EASE_MS;
  return new Promise((done) => {
    let opened = false;
    let checking = false;
    /** The highest real percent: the ring only ever moves forward. */
    let best = 0;
    /** The number on screen: eases up to `best`, never past it. */
    let shown = 0;
    /** When each step was first seen to be the current one (the engine's own steps each count). */
    const since = new Map<string, number>();
    /** Every API path seen waiting, in the order first seen: the terminal shows each answer 200. */
    const apis: string[] = [];
    const open = () => {
      opened = true;
      endCheck();
      done();
    };
    const online = deps.online ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine));
    const restart = deps.restart ?? restartDownloads;
    const repair = deps.repair ?? (() => invoke("memory_engine_repair"));
    /** Whether the last look found no network while the installation still needed it. */
    let wasOffline = false;
    /** When a serving engine was first seen failing to say where its models stand; null while it says. */
    let unreadSince: number | null = null;
    /** Whether the last look found the engine's own setup failed (`host.rs` Stage::Error). */
    let setupFailed = false;
    /** Starts the installation again where it stopped: the engine's setup, else its downloads. */
    const again = () => (setupFailed ? repair() : restart());
    /** The owner pressed "Restart installation": it starts again, the button goes until the next failure. */
    const onRestart = () => {
      showRestart(false);
      void again().catch((reason) => console.error("[watchman] could not restart the installation", reason));
    };
    /** Raise the number to `to` one point at a time. */
    const easeTo = async (to: number, view: (percent: number) => CheckView) => {
      while (shown < to && !opened) {
        shown = easeMs > 0 ? shown + 1 : to;
        showCheck(view(shown), open);
        if (shown < to) await sleep(easeMs);
      }
    };
    void (async () => {
      while (!opened) {
        let state: EngineReady;
        try {
          state = await ask();
        } catch (reason) {
          console.error("[watchman] could not ask whether memory is ready", reason);
          open();
          return;
        }
        if (opened) return;
        // The models can be asked once the engine is serving; before that there is no one to ask.
        const serving = engineServing(state);
        const models = serving ? await askModels().catch(() => null) : null;
        if (opened) return;
        // A MODEL LIST THAT COULD NOT BE READ IS ASKED AGAIN, never taken as "nothing to wait
        // for" (the owner, 2026-11-10: no API is called until every model is downloaded and
        // set up). On the Mac's clean install one status request ran out while the new engine
        // was busy loading its first model, the app opened with speech, voice and the language
        // model still downloading, and the voice fell back to the computer's. An engine with
        // no model list at all answers `[]` (`fetchModels`), which still waits for nothing.
        const modelsUnread = serving && models === null;
        unreadSince = modelsUnread ? (unreadSince ?? now()) : null;
        for (const path of state.waiting) if (!apis.includes(path)) apis.push(path);
        if (!modelsUnread && allDone(state, models)) {
          // Already up on the first look: no check to show, straight to the logo.
          if (checking) {
            // The closing look: every line ok, each API at 200.
            const lines = terminalLines(state, null, models, null, apis);
            await easeTo(100, (percent) => ({ percent, text: "All good", overdue: false, lines }));
            await finishCheck(sleep);
          }
          open();
          return;
        }
        const engine = state.ready ? null : await askEngine().catch(() => null);
        // While the engine opens its stores it answers nothing: its own file says where it is.
        const boot = serving ? null : await askBoot().catch(() => null);
        if (opened) return;
        checking = true;
        const step = currentStep(state, engine, models, boot);
        const key = step === "start" ? `start:${boot?.step ?? 0}` : step;
        if (!since.has(key)) since.set(key, now());
        // Unread models are not done: the ring stays short of 100 until they are read and in place.
        const percent = percentReady(state, engine, models, boot);
        best = Math.max(best, modelsUnread ? Math.min(99, percent) : percent);
        // Only an engine that does not answer offers to open anyway: its APIs never answering
        // (Rust's own limit), or its model list unread past `MODELS_UNREAD_LIMIT_MS`. Models
        // that are downloading or setting up are waited out to 100 % (the owner, 2026-11-11).
        const listStuck = unreadSince !== null && now() - unreadSince >= MODELS_UNREAD_LIMIT_MS;
        const overdue = (state.overdue && !state.ready) || listStuck;
        const text =
          modelsUnread && state.ready
            ? MODELS_UNREAD_TEXT
            : loadingText(state, engine, (now() - (since.get(key) ?? now())) / 1000, models, overdue, boot);
        // THE NETWORK (the owner, 2026-11-11): the models download from the internet, so while
        // some are still to come and there is none, the screen says so and waits; when it comes
        // back the downloads restart at once instead of on the engine's retry timer. A model that
        // failed part-way offers "Restart installation". The engine's own setup (its first run
        // downloads the search model) counts too: when it fails, the button runs it again.
        setupFailed = engine?.stage === "error";
        const installing = modelsWaiting(models) || setupFailed;
        const isOffline = installing && !online();
        if (wasOffline && !isOffline && installing) void again().catch(() => undefined);
        wasOffline = isOffline;
        const lines = terminalLines(state, engine, models, boot, apis, installing ? (isOffline ? "offline" : "online") : null);
        const shownText = isOffline ? OFFLINE_TEXT : text;
        const stopped = !isOffline && (setupFailed || installStopped(models));
        await easeTo(best, (percent) => ({ percent, text: shownText, overdue, lines, stopped }));
        showCheck({ percent: shown, text: shownText, overdue, lines, stopped }, open, onRestart);
        await sleep(LOOK_AGAIN_MS);
      }
    })();
  });
}

/** Bring the main window up now its loading screen is drawn (`memory_engine::show_main_window`). */
export function showMainWindow(): void {
  void invoke("memory_engine_show_window").catch(() => undefined);
}
