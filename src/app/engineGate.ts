import { invoke } from "@tauri-apps/api/core";

/*
 * The app renders only once its memory answers (the owner, 2026-11-04: "it should
 * not open until all APIs are 200 from memory; until then just a loading screen",
 * and "show what it's doing, not only the logo moving").
 * `src-tauri/src/memory_engine/ready_window.rs` asks the engine's start-up APIs;
 * this waits on it from `main.tsx` bootDesktop and draws the check on the loading
 * screen (`index.html` #boot-splash): a ring of lines filling with the REAL share of
 * APIs that have answered, the one being checked, a green wave at 100%, then the
 * Watchman logo while the app loads. An engine already up skips straight to the logo.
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

const LOOK_AGAIN_MS = 300;
/** Lines in the ring. */
const RING_LINES = 60;
/** The green wave's step per line, and how long "All good" stays. */
const WAVE_STEP_MS = 10;
const ALL_GOOD_MS = 350;

/** What an API is called on the screen: its last path word (`/v1/memory/skills` → skills). */
export function apiName(path: string): string {
  return path.split("?")[0].split("/").filter(Boolean).pop() ?? path;
}

/** How far along the check is, 0 to 100, from what has really answered. */
export function percentReady(state: EngineReady): number {
  if (state.ready || state.total <= 0) return 100;
  return Math.floor(((state.total - state.waiting.length) / state.total) * 100);
}

/** What the loading screen says for `state`. */
export function loadingText(state: EngineReady): string {
  if (state.ready) return "All good";
  if (state.overdue) {
    return `Memory isn't answering: ${state.waiting.map(apiName).join(", ")}. Still trying.`;
  }
  const done = state.total - state.waiting.length;
  return `Checking ${apiName(state.waiting[0] ?? "memory")}, ${done} of ${state.total} ready`;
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

/** Draw the check in `state`: the ring in place of the logo, the percent, the words. */
function showCheck(state: EngineReady, onOpen: () => void) {
  byId("boot-splash")?.classList.add("boot-checking");
  const percent = percentReady(state);
  const lit = Math.floor((percent / 100) * RING_LINES);
  ringLines().forEach((line, index) => line.classList.toggle("boot-ring-active", index < lit));
  const number = byId("boot-ring-percent");
  if (number) number.textContent = `${percent}%`;
  const status = byId("boot-splash-status");
  if (status) status.textContent = loadingText(state);
  const open = byId("boot-splash-open") as HTMLButtonElement | null;
  if (open) {
    open.hidden = !state.overdue;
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
async function finishCheck(state: EngineReady, sleep: (ms: number) => Promise<void>) {
  showCheck(state, () => undefined);
  byId("boot-splash")?.classList.add("boot-check-done");
  for (const line of ringLines()) {
    line.classList.remove("boot-ring-active");
    line.classList.add("boot-ring-done");
    await sleep(WAVE_STEP_MS);
  }
  await sleep(ALL_GOOD_MS);
}

/**
 * Settles when every start-up API has answered 200, or the owner chose to open
 * anyway. A command that cannot be asked (never in a build that has this file)
 * opens the app rather than holding it shut behind a spinner.
 */
export function whenMemoryReady(
  ask: () => Promise<EngineReady> = () => invoke<EngineReady>("memory_engine_ready"),
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => window.setTimeout(done, ms)),
): Promise<void> {
  return new Promise((done) => {
    let opened = false;
    let checking = false;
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
          if (checking) await finishCheck(state, sleep);
          open();
          return;
        }
        checking = true;
        showCheck(state, open);
        await sleep(LOOK_AGAIN_MS);
      }
    })();
  });
}

/** Bring the main window up now its loading screen is drawn (`memory_engine::show_main_window`). */
export function showMainWindow(): void {
  void invoke("memory_engine_show_window").catch(() => undefined);
}
