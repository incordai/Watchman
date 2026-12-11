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
 * steps finish, ONE line under it saying the step it is in now, like code running in a
 * terminal ("› warming the search model… 3/22", the count the ring's own steps; each
 * new line replaces the last), a green wave at 100%, then the Watchman logo while the
 * app loads. An engine already up with every model in place AND answering skips
 * straight to the logo.
 *
 * A MODEL IS IN PLACE WHEN IT IS DOWNLOADED AND WARM (the owner, 2026-11-21: "it should not
 * open until every model is checked and warmed up, answering, not just downloaded"): the
 * engine loads each one and puts one real call through it (`models/warm.rs`, `warm` in
 * `/v1/memory/models/status`). Text recognition is exempt: it loads only on demand
 * (`WARM_EXEMPT`). A model that cannot warm is named with the reason, retried, and the
 * owner may "Open without" it, so one model never locks the app (`warmFailures`).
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

/**
 * The models that are never warmed at start: text recognition loads only on demand and unloads after a short idle (the
 * owner, 2026-11-20), so the start waits for its download and no more. The engine says `exempt` for it too
 * (`models/warm.rs`); this keeps an engine that does not say so from holding the screen on it.
 */
const WARM_EXEMPT: ReadonlySet<string> = new Set(["text"]);

/**
 * Whether a model has answered a real call (the owner, 2026-11-21: the app does not open until every model is checked AND
 * warmed up, not only downloaded). An exempt model never has to; an engine that does not report it (older than
 * `models/warm.rs`) cannot be asked, so it is not waited on.
 */
export function warmedUp(model: EngineModel): boolean {
  return WARM_EXEMPT.has(model.id) || !model.warm || model.warm.state === "warm" || model.warm.state === "exempt";
}

/** A model that is downloaded. */
const downloaded = (model: EngineModel) => model.download.state === "ready";

/** A model that is in place: downloaded, and warm unless it is exempt. */
const inPlace = (model: EngineModel) => downloaded(model) && warmedUp(model);

/** A model whose files are here but that could not warm: the screen says why and offers to open without it. */
export function warmFailures(models: EngineModel[] | null): EngineModel[] {
  return (counted(models) ?? []).filter((model) => downloaded(model) && !WARM_EXEMPT.has(model.id) && model.warm?.state === "failed");
}

/**
 * A model held back externally (e.g. owner's custom linked folder): Restart cannot replace it,
 * so the screen offers "Open without" just like a model that could not warm.
 * Topic: engine boot gate
 */
export function blockedModels(models: EngineModel[] | null): EngineModel[] {
  return (counted(models) ?? []).filter((model) => model.download.state === "blocked");
}

/** How much of a model's share is really done: all when it is in place, the bytes received while downloading. */
function modelShare(model: EngineModel): number {
  const d = model.download;
  if (d.state === "ready") return warmedUp(model) ? 1 : NEARLY_WHOLE;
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
  // Post-model API health checks stay gated until every required model finishes downloading and warming.
  if (modelsWaiting(models)) return "models";
  return !state.ready && state.waiting.length > 0 ? "apis" : "apis";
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

/**
 * The model the screen names: one the engine is working on (downloading, setting up, warming), then one that could not
 * warm, else the first that is not in place.
 */
function modelInFocus(models: EngineModel[]): EngineModel | undefined {
  const waiting = models.filter((model) => !inPlace(model));
  return (
    waiting.find((m) => m.download.state === "downloading") ??
    waiting.find((m) => m.download.state === "installing") ??
    waiting.find((m) => downloaded(m) && m.warm?.state === "warming") ??
    waiting.find((m) => downloaded(m) && m.warm?.state === "failed") ??
    waiting[0]
  );
}

/** "The local language model" read in a sentence: "the local language model". */
const inSentence = (label: string) => label.replace(/^The /, "the ");

/**
 * What a model that is not in place is doing, in plain words. `problem`: it is stuck (a download that failed, a model that
 * could not warm), so the line is a whole sentence the owner can act on, with no step count. It never offers to open
 * early here: the one thing that does is `warmFailures`, for a model that cannot warm.
 */
function modelStep(model: EngineModel): { what: string; problem: boolean } {
  const d = model.download;
  const name = inSentence(model.label);
  switch (d.state) {
    case "downloading":
      return {
        what: d.totalBytes > 0 ? `downloading ${name}, ${formatBytes(d.receivedBytes)} of ${formatBytes(d.totalBytes)}` : `downloading ${name}`,
        problem: false,
      };
    case "queued":
      return { what: `waiting to download ${name}`, problem: false };
    case "installing":
      return { what: `setting up ${name}`, problem: false };
    case "failed":
    case "low_disk":
    case "blocked": {
      const why = (d.reason || "it could not be downloaded").trim().replace(/[.!]+$/, "");
      const again = d.retryInSecs === null ? "" : `, trying again in ${Math.max(1, Math.round(d.retryInSecs))} s`;
      return { what: `${model.label} is not here yet: ${why}${again}.`, problem: true };
    }
    case "ready": {
      // Here, and not yet answering: it is being warmed, waits its turn, or could not.
      if (model.warm?.state === "failed") {
        const why = (model.warm.reason || "it did not answer").trim().replace(/[.!]+$/, "");
        return { what: `${model.label} could not start: ${why}. Trying again.`, problem: true };
      }
      return { what: model.warm?.state === "warming" ? `warming ${name}` : `waiting to warm ${name}`, problem: false };
    }
    default:
      return { what: `${name} is not installed yet`, problem: false };
  }
}

function prepareStepText(engine: EngineProgress | null): string {
  const download = installDownload(engine);
  const latest = download
    ? downloadText(download).replace(/^./, (c) => c.toLowerCase())
    : lastOutput(engine);
  return `setting up the memory engine on this computer, its first start also downloads the search model${latest ? `: ${latest}` : ""}`;
}

function startStepText(boot: EngineBoot | null): string {
  if (boot && boot.stage === "opening" && boot.label) {
    const sub = boot.sub ? `, ${boot.sub.done} of ${boot.sub.of} parts` : "";
    return `starting the memory engine: ${boot.label.toLowerCase()}${sub}`;
  }
  return "starting the memory engine and opening its stores";
}

function formatStepLine(
  what: string,
  steps: number,
  done: number,
  tail = "",
): string {
  return `${what}… ${Math.min(steps, Math.floor(done) + 1)}/${steps}${tail}`;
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
  const { steps, done } = bootSteps(state, engine, models, boot);
  switch (step) {
    case "engine":
      return formatStepLine(
        engine?.stage === "replacing"
          ? "asking another memory engine to stop so Watchman's can run"
          : "checking the memory engine",
        steps,
        done,
      );
    case "prepare":
      return formatStepLine(prepareStepText(engine), steps, done, spent);
    case "start":
      return formatStepLine(startStepText(boot), steps, done, spent);
    case "apis":
      return formatStepLine(`checking ${apiName(state.waiting[0] ?? "memory")}`, steps, done);
    case "models": {
      const model = counted(models) ? modelInFocus(counted(models)!) : undefined;
      if (!model) return formatStepLine("checking the models", steps, done);
      const { what, problem } = modelStep(model);
      // A model that is stuck says so in a whole sentence, with no count: that line is for acting on.
      return problem ? what : formatStepLine(what, steps, done);
    }
  }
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
  /** A download failed part-way: "Restart installation" shows. */
  stopped?: boolean;
  /** A model that cannot warm: "Open without <it>" shows, so the owner is never locked out by one model. */
  skip?: { id: string; name: string };
}

/** Shows "Open without <model>" for a model that cannot warm, or hides it. */
function showSkip(skip: CheckView["skip"], onSkip?: (id: string) => void) {
  const button = byId("boot-splash-skip") as HTMLButtonElement | null;
  if (!button) return;
  button.hidden = !skip;
  if (!skip) return;
  button.textContent = `Open without ${skip.name}`;
  button.onclick = () => onSkip?.(skip.id);
}

/** Shows or hides "Restart installation". */
function showRestart(show: boolean, onRestart?: () => void) {
  const button = byId("boot-splash-restart") as HTMLButtonElement | null;
  if (!button) return;
  button.hidden = !show;
  if (onRestart) button.onclick = onRestart;
}

/** Draw the check: the ring in place of the logo, the percent, and the one line of words under it. */
function showCheck(view: CheckView, onOpen: () => void, onRestart?: () => void, onSkip?: (id: string) => void) {
  byId("boot-splash")?.classList.add("boot-checking");
  showRestart(view.stopped === true, onRestart);
  showSkip(view.skip, onSkip);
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
  showRestart(false);
  showSkip(undefined);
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

interface ResolvedGateDeps {
  askEngine: () => Promise<EngineProgress | null>;
  askModels: () => Promise<EngineModel[] | null>;
  askBoot: () => Promise<EngineBoot | null>;
  now: () => number;
  easeMs: number;
  online: () => boolean;
  restart: () => Promise<unknown>;
  repair: () => Promise<unknown>;
}

function resolveGateDeps(deps: GateDeps): ResolvedGateDeps {
  return {
    askEngine: deps.askEngine ?? askEngineProgress,
    askModels: deps.askModels ?? askModelProgress,
    askBoot: deps.askBoot ?? askEngineBoot,
    now: deps.now ?? (() => Date.now()),
    easeMs: deps.easeMs ?? EASE_MS,
    online: deps.online ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine)),
    restart: deps.restart ?? restartDownloads,
    repair: deps.repair ?? (() => invoke("memory_engine_repair")),
  };
}

interface GateRunState {
  opened: boolean;
  checking: boolean;
  /** The highest real percent: the ring only ever moves forward. */
  best: number;
  /** The number on screen: eases up to `best`, never past it. */
  shown: number;
  /** Whether the last look found no network while the installation still needed it. */
  wasOffline: boolean;
  /** When a serving engine was first seen failing to say where its models stand; null while it says. */
  unreadSince: number | null;
  /** Whether the last look found the engine's own setup failed (`host.rs` Stage::Error). */
  setupFailed: boolean;
  /** When each step was first seen to be the current one (the engine's own steps each count). */
  since: Map<string, number>;
  /** Models the owner chose to open without, because they could not warm: no longer waited on, this start only. */
  skipped: Set<string>;
}

function updateNetworkAndStoppedState(
  run: GateRunState,
  deps: ResolvedGateDeps,
  engine: EngineProgress | null,
  models: EngineModel[] | null,
): { isOffline: boolean; stopped: boolean } {
  // THE NETWORK (the owner, 2026-11-11): the models download from the internet, so while
  // some are still to come and there is none, the screen says so and waits; when it comes
  // back the downloads restart at once instead of on the engine's retry timer.
  run.setupFailed = engine?.stage === "error";
  // Only a model still to download needs the network; one that is here and warming does not.
  const installing = (counted(models) ?? []).some((model) => !downloaded(model)) || run.setupFailed;
  const isOffline = installing && !deps.online();
  if (run.wasOffline && !isOffline && installing) {
    void (run.setupFailed ? deps.repair() : deps.restart()).catch(() => undefined);
  }
  run.wasOffline = isOffline;
  return {
    isOffline,
    stopped: !isOffline && (run.setupFailed || installStopped(models)),
  };
}

function evaluateGateTick(
  run: GateRunState,
  deps: ResolvedGateDeps,
  state: EngineReady,
  engine: EngineProgress | null,
  models: EngineModel[] | null,
  boot: EngineBoot | null,
  modelsUnread: boolean,
): Omit<CheckView, "percent"> {
  const step = currentStep(state, engine, models, boot);
  const key = step === "start" ? `start:${boot?.step ?? 0}` : step;
  const nowMs = deps.now();
  if (!run.since.has(key)) run.since.set(key, nowMs);
  // Unread models are not done: the ring stays short of 100 until they are read and in place.
  const percent = percentReady(state, engine, models, boot);
  run.best = Math.max(run.best, modelsUnread ? Math.min(99, percent) : percent);
  // Only an engine that does not answer offers to open anyway: its APIs never answering
  // (Rust's own limit), or its model list unread past `MODELS_UNREAD_LIMIT_MS`.
  // While active models are still downloading or warming, never show "Memory isn't answering".
  const listStuck = run.unreadSince !== null && nowMs - run.unreadSince >= MODELS_UNREAD_LIMIT_MS;
  const activeModelsWait = modelsWaiting(models) && !modelsUnread;
  const overdue = (!activeModelsWait && state.overdue && !state.ready) || listStuck;
  const elapsedSecs = (deps.now() - (run.since.get(key) ?? nowMs)) / 1000;
  const text =
    modelsUnread && state.ready
      ? MODELS_UNREAD_TEXT
      : loadingText(state, engine, elapsedSecs, models, overdue, boot);
  const { isOffline, stopped } = updateNetworkAndStoppedState(run, deps, engine, models);
  const failed = warmFailures(models)[0] ?? blockedModels(models)[0];
  return {
    text: isOffline ? OFFLINE_TEXT : text,
    overdue,
    stopped,
    skip: failed ? { id: failed.id, name: inSentence(failed.label) } : undefined,
  };
}

async function runMemoryGateLoop(params: {
  ask: () => Promise<EngineReady>;
  sleep: (ms: number) => Promise<void>;
  deps: ResolvedGateDeps;
  run: GateRunState;
  open: () => void;
  onRestart: () => void;
  onSkip: (id: string) => void;
  easeTo: (to: number, view: (percent: number) => CheckView) => Promise<void>;
}): Promise<void> {
  const { ask, sleep, deps, run, open, onRestart, onSkip, easeTo } = params;
  while (!run.opened) {
    let state: EngineReady;
    try {
      state = await ask();
    } catch (reason) {
      console.error("[watchman] could not ask whether memory is ready", reason);
      open();
      return;
    }
    if (run.opened) return;
    // The models can be asked once the engine is serving; before that there is no one to ask.
    const serving = engineServing(state);
    const listed = serving ? await deps.askModels().catch(() => null) : null;
    // A model the owner chose to open without is no longer one of the start's steps.
    const models = listed && listed.filter((model) => !run.skipped.has(model.id));
    if (run.opened) return;
    // A MODEL LIST THAT COULD NOT BE READ IS ASKED AGAIN, never taken as "nothing to wait
    // for" (the owner, 2026-11-10: no API is called until every model is downloaded and
    // set up).
    const modelsUnread = serving && models === null;
    run.unreadSince = modelsUnread ? (run.unreadSince ?? deps.now()) : null;
    if (!modelsUnread && allDone(state, models)) {
      // Already up on the first look, every model answering: no check to show, straight to the logo.
      if (run.checking) {
        await easeTo(100, (percent) => ({ percent, text: "All good", overdue: false }));
        await finishCheck(sleep);
      }
      open();
      return;
    }
    const engine = state.ready ? null : await deps.askEngine().catch(() => null);
    // While the engine opens its stores it answers nothing: its own file says where it is.
    const boot = serving ? null : await deps.askBoot().catch(() => null);
    if (run.opened) return;
    run.checking = true;
    const viewBase = evaluateGateTick(run, deps, state, engine, models, boot, modelsUnread);
    await easeTo(run.best, (percent) => ({ percent, ...viewBase }));
    showCheck({ percent: run.shown, ...viewBase }, open, onRestart, onSkip);
    await sleep(LOOK_AGAIN_MS);
  }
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
  const resolved = resolveGateDeps(deps);
  return new Promise((done) => {
    const run: GateRunState = {
      opened: false,
      checking: false,
      best: 0,
      shown: 0,
      wasOffline: false,
      unreadSince: null,
      setupFailed: false,
      since: new Map(),
      skipped: new Set(),
    };
    const open = () => {
      run.opened = true;
      endCheck();
      done();
    };
    const onRestart = () => {
      showRestart(false);
      const action = run.setupFailed ? resolved.repair() : resolved.restart();
      void action.catch((reason) => console.error("[watchman] could not restart the installation", reason));
    };
    const onSkip = (id: string) => {
      console.warn(`[watchman] opening without the model ${id}: it could not warm up`);
      run.skipped.add(id);
      void invoke("memory_engine_skip_model", { id }).catch(() => undefined);
      showSkip(undefined);
    };
    const easeTo = async (to: number, view: (percent: number) => CheckView) => {
      while (run.shown < to && !run.opened) {
        run.shown = resolved.easeMs > 0 ? run.shown + 1 : to;
        showCheck(view(run.shown), open, onRestart, onSkip);
        if (run.shown < to) await sleep(resolved.easeMs);
      }
    };
    void runMemoryGateLoop({ ask, sleep, deps: resolved, run, open, onRestart, onSkip, easeTo });
  });
}

/** Bring the main window up now its loading screen is drawn (`memory_engine::show_main_window`). */
export function showMainWindow(): void {
  void invoke("memory_engine_show_window").catch(() => undefined);
}
