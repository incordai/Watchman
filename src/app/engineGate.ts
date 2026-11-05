import { invoke } from "@tauri-apps/api/core";

/*
 * The app renders only once its memory answers (the owner, 2026-11-04: "it should
 * not open until all APIs are 200 from memory; until then just a loading screen",
 * and "show what it's doing, not only the logo moving"; 2026-11-05: the ring went
 * 0% to 100% in one go instead of following the progress).
 * `src-tauri/src/memory_engine/ready_window.rs` asks the engine's start-up APIs,
 * and `host.rs` `ensure` says which step of starting the engine it is in
 * (`memory_engine_status`); this waits on both from `main.tsx` bootDesktop and
 * draws the check on the loading screen (`index.html` #boot-splash): a ring of
 * lines filling as the REAL stages of the start finish, the stage it is in now
 * in words, a green wave at 100%, then the Watchman logo while the app loads.
 * An engine already up skips straight to the logo.
 *
 * THE RING NEVER RUNS AHEAD OF WHAT HAS HAPPENED. The start has four stages
 * (`BOOT_STAGES`): the engine file checked, the engine set up (the first start
 * also downloads its search model), the engine started and answering its health
 * check, and then every start-up API answering. A stage's share of the ring is
 * added when the stage really finishes, and the last one fills with the APIs
 * that have really answered. A stage whose length nobody knows (the engine
 * opening its stores answers nothing until it is done) holds the ring where it
 * is and says which stage it is in, with the seconds really spent in it. There
 * is no timer behind the percent, and it never goes down, nor reaches 100 until
 * every API has answered.
 *
 * It never opens by itself while memory is down: past the limit the screen names
 * what is not answering and offers to open anyway, so a broken engine cannot lock
 * anyone out of the app that repairs it.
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

const LOOK_AGAIN_MS = 300;
/** Lines in the ring. */
const RING_LINES = 60;
/** The green wave's step per line, and how long "All good" stays. */
const WAVE_STEP_MS = 10;
const ALL_GOOD_MS = 350;
/** The seconds spent in a stage are said once they are worth saying. */
const SHOW_SECONDS_AFTER_MS = 3_000;
/** The longest line of `install`'s output shown. */
const OUTPUT_LINE_CHARS = 90;

export type BootStageId = "engine" | "prepare" | "start" | "apis";

/**
 * The real stages of starting, in order, and each one's share of the ring. A share
 * is how much of the ring the stage fills once it has really finished (the last
 * one fills as its APIs answer); it is not a time.
 */
export const BOOT_STAGES: readonly { id: BootStageId; weight: number }[] = [
  { id: "engine", weight: 10 },
  { id: "prepare", weight: 30 },
  { id: "start", weight: 20 },
  { id: "apis", weight: 40 },
];

/** What an API is called on the screen: its last path word (`/v1/memory/skills` → skills). */
export function apiName(path: string): string {
  return path.split("?")[0].split("/").filter(Boolean).pop() ?? path;
}

/** Where the engine's own start (`host.rs` ensure) has got to; null when it can't be told. */
const PAST_CHECK: readonly EngineStage[] = ["preparing", "starting", "provisioning", "ready", "external"];
const PAST_PREPARE: readonly EngineStage[] = ["starting", "provisioning", "ready", "external"];

/** The stages that have really finished. A running engine that answers its health check has finished all three before the APIs. */
export function stagesDone(state: EngineReady, engine: EngineProgress | null): Record<BootStageId, boolean> {
  const healthAnswered = state.ready || state.total <= 0 || !state.waiting.some((path) => apiName(path) === "health");
  const stage = engine?.stage;
  return {
    engine: healthAnswered || (stage !== undefined && PAST_CHECK.includes(stage)),
    prepare: healthAnswered || (stage !== undefined && PAST_PREPARE.includes(stage)),
    start: healthAnswered,
    apis: state.ready || state.total <= 0,
  };
}

/** How far along the start is, 0 to 100, from what has really happened. 100 only when every API has answered. */
export function percentReady(state: EngineReady, engine: EngineProgress | null = null): number {
  if (state.ready || state.total <= 0) return 100;
  const done = stagesDone(state, engine);
  const all = BOOT_STAGES.reduce((sum, stage) => sum + stage.weight, 0);
  let earned = 0;
  for (const stage of BOOT_STAGES) {
    if (stage.id === "apis") {
      earned += stage.weight * Math.max(0, Math.min(1, (state.total - state.waiting.length) / state.total));
    } else if (done[stage.id]) {
      earned += stage.weight;
    }
  }
  return Math.min(99, Math.floor((earned / all) * 100));
}

/** The first stage not finished: the one the engine is in. */
export function currentStage(state: EngineReady, engine: EngineProgress | null): BootStageId {
  const done = stagesDone(state, engine);
  return BOOT_STAGES.find((stage) => !done[stage.id])?.id ?? "apis";
}

/** The last line `install` printed, cut to fit the screen; "" when there is none. */
function lastOutput(engine: EngineProgress | null): string {
  const line = engine?.output.filter((l) => l.trim()).pop()?.trim() ?? "";
  return line.length > OUTPUT_LINE_CHARS ? `${line.slice(0, OUTPUT_LINE_CHARS - 1)}…` : line;
}

/**
 * What the loading screen says: the stage the start is in now. `seconds` is how
 * long it has really been in it. A failed start says what failed.
 */
export function loadingText(state: EngineReady, engine: EngineProgress | null = null, seconds = 0): string {
  if (state.ready) return "All good";
  if (state.overdue) {
    return `Memory isn't answering: ${state.waiting.map(apiName).join(", ")}. Still trying.`;
  }
  if (engine?.stage === "error" && engine.message) return engine.message;
  const stage = currentStage(state, engine);
  const spent = seconds * 1000 >= SHOW_SECONDS_AFTER_MS ? ` (${Math.floor(seconds)} s)` : "";
  switch (stage) {
    case "engine":
      return engine?.stage === "replacing"
        ? "Another memory engine is running. Asking it to stop so Watchman's can run"
        : "Checking the memory engine";
    case "prepare": {
      const latest = lastOutput(engine);
      return `Setting up the memory engine on this computer. The first start also downloads its search model, so it takes longer${spent}${latest ? `: ${latest}` : ""}`;
    }
    case "start":
      return `Starting the memory engine and opening its stores${spent}`;
    case "apis": {
      const done = state.total - state.waiting.length;
      return `Checking ${apiName(state.waiting[0] ?? "memory")}, ${done} of ${state.total} ready`;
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

/** Every API answered: the green wave round the ring, then "All good". */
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

/**
 * Settles when every start-up API has answered 200, or the owner chose to open
 * anyway. A command that cannot be asked (never in a build that has this file)
 * opens the app rather than holding it shut behind a spinner.
 */
export function whenMemoryReady(
  ask: () => Promise<EngineReady> = () => invoke<EngineReady>("memory_engine_ready"),
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => window.setTimeout(done, ms)),
  askEngine: () => Promise<EngineProgress | null> = askEngineProgress,
  now: () => number = () => Date.now(),
): Promise<void> {
  return new Promise((done) => {
    let opened = false;
    let checking = false;
    /** The highest percent shown: the ring only ever moves forward. */
    let best = 0;
    /** When each stage was first seen to be the current one. */
    const since = new Map<BootStageId, number>();
    const open = () => {
      opened = true;
      endCheck();
      done();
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
        if (state.ready) {
          // Already up on the first look: no check to show, straight to the logo.
          if (checking) await finishCheck(sleep);
          open();
          return;
        }
        const engine = await askEngine().catch(() => null);
        if (opened) return;
        checking = true;
        const stage = currentStage(state, engine);
        if (!since.has(stage)) since.set(stage, now());
        best = Math.max(best, percentReady(state, engine));
        showCheck(
          { percent: best, text: loadingText(state, engine, (now() - (since.get(stage) ?? now())) / 1000), overdue: state.overdue },
          open,
        );
        await sleep(LOOK_AGAIN_MS);
      }
    })();
  });
}

/** Bring the main window up now its loading screen is drawn (`memory_engine::show_main_window`). */
export function showMainWindow(): void {
  void invoke("memory_engine_show_window").catch(() => undefined);
}
