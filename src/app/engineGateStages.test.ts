// @vitest-environment happy-dom
// The loading screen follows the real stages of starting the engine (engineGate.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOOT_STAGES,
  currentStage,
  loadingText,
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

/** The start-up APIs with `answered` of them 200, in the order they are listed. */
const apis = (answered: number, over: Partial<EngineReady> = {}): EngineReady => ({
  ready: answered >= PATHS.length,
  waiting: PATHS.slice(answered),
  total: PATHS.length,
  overdue: false,
  ...over,
});
const engine = (stage: EngineStage, over: Partial<EngineProgress> = {}): EngineProgress => ({ stage, message: "", output: [], ...over });

const flush = () => new Promise<void>((done) => setTimeout(done, 0));
const percentShown = () => document.getElementById("boot-ring-percent")?.textContent;
const statusText = () => document.getElementById("boot-splash-status")?.textContent ?? "";

/** A gate the test moves one look at a time, with each look's answer from the engine and from the APIs. */
function gate(looks: { ready: EngineReady; engine: EngineProgress | null; at?: number }[]) {
  let at = 0;
  let wake: (() => void) | null = null;
  let clock = 0;
  const shown: { percent: number; text: string }[] = [];
  const hold = () => (looks[Math.min(at, looks.length - 1)].ready.ready ? Promise.resolve() : new Promise<void>((go) => (wake = go)));
  const done = whenMemoryReady(
    async () => looks[Math.min(at, looks.length - 1)].ready,
    async () => {
      const percent = Number(percentShown()?.replace("%", ""));
      if (statusText() && statusText() !== "All good") shown.push({ percent, text: statusText() });
      await hold();
    },
    async () => looks[Math.min(at, looks.length - 1)].engine,
    () => {
      clock = looks[Math.min(at, looks.length - 1)].at ?? clock;
      return clock;
    },
  );
  return {
    done,
    shown,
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

describe("the ring follows the real stages of starting", () => {
  it("moves up in steps as the stages finish, never down, and is not 100 until every API has answered", async () => {
    const looks = [
      { ready: apis(0), engine: engine("checking") },
      { ready: apis(0), engine: engine("preparing") },
      { ready: apis(0), engine: engine("starting") },
      { ready: apis(1), engine: engine("provisioning") },
      { ready: apis(3), engine: engine("provisioning") },
      { ready: apis(5), engine: engine("provisioning") },
      { ready: apis(6), engine: engine("ready") },
    ];
    const g = gate(looks);
    await flush();
    for (let i = 1; i < looks.length; i += 1) await g.next();
    await g.done;
    const seen = g.shown.map((s) => s.percent);
    expect(seen.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < seen.length; i += 1) expect(seen[i], `look ${i}`).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(new Set(seen).size, "many distinct steps, not one jump").toBeGreaterThanOrEqual(5);
    // Every look before the last API answered shows less than 100 (the wave at the end is not a look).
    expect(Math.max(...seen)).toBeLessThan(100);
  });

  it("names the stage it is in, in the engine's own words, on every look", async () => {
    const g = gate([
      { ready: apis(0), engine: engine("checking") },
      { ready: apis(0), engine: engine("replacing") },
      { ready: apis(0), engine: engine("preparing", { output: ["model: 40%", "model: 55% of incord-rag-v2.tar.gz"] }) },
      { ready: apis(0), engine: engine("starting") },
      { ready: apis(2), engine: engine("provisioning") },
      { ready: apis(6), engine: engine("ready") },
    ]);
    await flush();
    for (let i = 0; i < 5; i += 1) await g.next();
    await g.done;
    const texts = g.shown.map((s) => s.text);
    expect(texts[0]).toBe("Checking the memory engine");
    expect(texts[1]).toMatch(/^Another memory engine is running/);
    expect(texts[2]).toMatch(/^Setting up the memory engine on this computer\. The first start also downloads its search model/);
    expect(texts[2]).toContain("model: 55% of incord-rag-v2.tar.gz");
    expect(texts[3]).toBe("Starting the memory engine and opening its stores");
    expect(texts[4]).toBe("Checking profile, 2 of 6 ready");
  });

  it("sits at the stage the engine is really in, however long it takes, and says how long", async () => {
    const starting = engine("starting");
    const g = gate([
      { ready: apis(0), engine: starting, at: 1_000 },
      { ready: apis(0), engine: starting, at: 6_000 },
      { ready: apis(0), engine: starting, at: 14_000 },
      { ready: apis(6), engine: engine("ready"), at: 15_000 },
    ]);
    await flush();
    await g.next();
    await g.next();
    await g.next();
    await g.done;
    const waiting = g.shown.slice(0, 3);
    expect(new Set(waiting.map((s) => s.percent)).size, "a slow stage holds the ring still").toBe(1);
    expect(waiting[0].percent, "the engine file and its set-up are behind it, nothing more").toBe(40);
    expect(waiting[0].text).toBe("Starting the memory engine and opening its stores");
    expect(waiting[1].text).toBe("Starting the memory engine and opening its stores (5 s)");
    expect(waiting[2].text).toBe("Starting the memory engine and opening its stores (13 s)");
  });

  it("never goes back when the engine's step goes back (a repair pass starts again)", async () => {
    const g = gate([
      { ready: apis(0), engine: engine("starting") },
      { ready: apis(0), engine: engine("checking") },
      { ready: apis(0), engine: engine("idle") },
      { ready: apis(6), engine: engine("ready") },
    ]);
    await flush();
    await g.next();
    await g.next();
    await g.next();
    await g.done;
    const seen = g.shown.map((s) => s.percent);
    expect(seen).toEqual([40, 40, 40]);
  });

  it("says plainly what failed when the engine could not start", async () => {
    const g = gate([
      { ready: apis(0), engine: engine("error", { message: "The memory engine could not be prepared: no disk space" }) },
      { ready: apis(6), engine: engine("ready") },
    ]);
    await flush();
    expect(statusText()).toBe("The memory engine could not be prepared: no disk space");
    await g.next();
    await g.done;
  });

  it("follows the APIs alone when the engine's own step can't be read", async () => {
    const g = gate([
      { ready: apis(0), engine: null },
      { ready: apis(1), engine: null },
      { ready: apis(6), engine: null },
    ]);
    await flush();
    expect(percentShown(), "nothing known has happened yet").toBe("0%");
    await g.next();
    expect(Number(percentShown()?.replace("%", ""))).toBeGreaterThan(50);
    await g.next();
    await g.done;
  });
});

describe("what the percent is", () => {
  it("is never 100 while any API is still waiting, whatever stage the engine reports", () => {
    const stages: (EngineProgress | null)[] = [null, ...(["idle", "checking", "external", "replacing", "preparing", "starting", "provisioning", "ready", "error"] as const).map((s) => engine(s))];
    for (const e of stages) {
      for (let answered = 0; answered < PATHS.length; answered += 1) {
        expect(percentReady(apis(answered), e), `${e?.stage} ${answered}`).toBeLessThan(100);
      }
    }
    expect(percentReady(apis(PATHS.length), engine("ready"))).toBe(100);
  });

  it("adds a stage's share only when it has finished, and the stages' shares make the whole ring", () => {
    expect(BOOT_STAGES.reduce((sum, s) => sum + s.weight, 0)).toBe(100);
    expect(percentReady(apis(0), engine("checking"))).toBe(0);
    expect(percentReady(apis(0), engine("preparing"))).toBe(10);
    expect(percentReady(apis(0), engine("starting"))).toBe(40);
    // Health answered: the engine, its set-up and its start are behind us, 60 of 100, and one API of six.
    expect(percentReady(apis(1), engine("provisioning"))).toBe(66);
    expect(percentReady(apis(5), engine("provisioning"))).toBe(93);
  });

  it("a fresh install says so: the set-up stage is named, and what is left is the engine starting", () => {
    expect(currentStage(apis(0), engine("preparing"))).toBe("prepare");
    expect(loadingText(apis(0), engine("preparing"))).toContain("first start also downloads its search model");
    expect(currentStage(apis(0), engine("starting"))).toBe("start");
    expect(currentStage(apis(2), null)).toBe("apis");
  });

  it("keeps the old way out: overdue still names what is not answering", () => {
    expect(loadingText(apis(2, { overdue: true }), engine("starting"))).toBe(
      "Memory isn't answering: profile, rules, catalog, pending. Still trying.",
    );
  });
});

describe("an engine already up", () => {
  it("skips the check and shows the logo at once", async () => {
    const quiet = vi.fn(async () => undefined);
    await whenMemoryReady(async () => apis(PATHS.length), quiet, async () => engine("ready"));
    expect(document.getElementById("boot-splash")?.classList.contains("boot-checking")).toBe(false);
    expect(percentShown()).toBe("");
  });
});
