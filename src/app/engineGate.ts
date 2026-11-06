import { invoke } from "@tauri-apps/api/core";
import { model_packs, models as engineModels, timeouts } from "../../src-tauri/memory-engine.json";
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
 * It never opens by itself while memory is down or a model is missing: past the
 * limit the screen names what is not answering, or why a model is not here, and
 * offers to open anyway, so a broken engine, or no network, cannot lock anyone out
 * of the app that repairs it. A download goes on in the background after that.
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

/** The engine's name for a model memory-engine.json calls something else. */
const ENGINE_ID_OF_BUNDLED: Record<string, string> = { embedder: "search" };

/**
 * The models memory-engine.json lists, by the engine's ids: these are coming on any
 * engine that runs this settings file, and a count of them stands in until the engine
 * says which it keeps.
 */
const LISTED_MODELS: ReadonlySet<string> = new Set([
  ...engineModels.map((model) => ENGINE_ID_OF_BUNDLED[model.name] ?? model.name),
  ...model_packs.map((pack) => pack.id),
]);
const EXPECTED_MODELS = LISTED_MODELS.size;
/** How long a start may take before the screen offers to open anyway: the settings' own limit. */
const OVERDUE_MS = timeouts.ready_overdue_secs * 1000;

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
 */
export function counted(models: EngineModel[] | null): EngineModel[] | null {
  return models && models.filter((model) => model.download.state !== "none" || LISTED_MODELS.has(model.id));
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
  return {
    steps: before.length + start.steps + state.total + modelCount,
    done: stagesCount + start.done + apisDone + modelsDone,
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

/** What the screen says for a model that is not in place. */
function modelText(model: EngineModel, overdue: boolean): string {
  const d = model.download;
  const name = inSentence(model.label);
  const background = overdue ? " Open anyway to start now; it keeps downloading in the background." : "";
  switch (d.state) {
    case "downloading":
      return d.totalBytes > 0
        ? `Downloading ${name}, ${formatBytes(d.receivedBytes)} of ${formatBytes(d.totalBytes)}${background}`
        : `Downloading ${name}${background}`;
    case "queued":
      return `Waiting to download ${name}${background}`;
    case "installing":
      return `Setting up ${name}${background}`;
    case "failed":
    case "low_disk":
    case "blocked": {
      const why = (d.reason || "it could not be downloaded").trim().replace(/[.!]+$/, "");
      const again = d.retryInSecs === null ? "" : `, trying again in ${Math.max(1, Math.round(d.retryInSecs))} s`;
      return `${model.label} is not here yet: ${why}${again}.${overdue ? " Open anyway to start now; it keeps trying in the background." : ""}`;
    }
    default:
      return `${model.label} is not installed yet${background}`;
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
      const latest = lastOutput(engine);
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
      return model ? modelText(model, overdue) : "Checking the models";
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
}

/** Draw the check: the ring in place of the logo, the percent, the words. */
function showCheck(view: CheckView, onOpen: () => void) {
  byId("boot-splash")?.classList.add("boot-checking");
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

/** What the gate asks and how it waits; every part can be replaced by a test. */
export interface GateDeps {
  askEngine?: () => Promise<EngineProgress | null>;
  askModels?: () => Promise<EngineModel[] | null>;
  askBoot?: () => Promise<EngineBoot | null>;
  now?: () => number;
  /** Milliseconds between points while the number eases up; 0 shows each real value at once. */
  easeMs?: number;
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
    const startedAt = now();
    /** The highest real percent: the ring only ever moves forward. */
    let best = 0;
    /** The number on screen: eases up to `best`, never past it. */
    let shown = 0;
    /** When each step was first seen to be the current one (the engine's own steps each count). */
    const since = new Map<string, number>();
    const open = () => {
      opened = true;
      endCheck();
      done();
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
        if (allDone(state, models)) {
          // Already up on the first look: no check to show, straight to the logo.
          if (checking) {
            await easeTo(100, (percent) => ({ percent, text: "All good", overdue: false }));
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
        best = Math.max(best, percentReady(state, engine, models, boot));
        // The limit the screen offers to open anyway at: the APIs' own (Rust), or, once they have all
        // answered, the same wait on the models.
        const overdue = state.overdue || (state.ready && now() - startedAt >= OVERDUE_MS);
        const text = loadingText(state, engine, (now() - (since.get(key) ?? now())) / 1000, models, overdue, boot);
        await easeTo(best, (percent) => ({ percent, text, overdue }));
        showCheck({ percent: shown, text, overdue }, open);
        await sleep(LOOK_AGAIN_MS);
      }
    })();
  });
}

/** Bring the main window up now its loading screen is drawn (`memory_engine::show_main_window`). */
export function showMainWindow(): void {
  void invoke("memory_engine_show_window").catch(() => undefined);
}
