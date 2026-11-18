// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountBoardCharacter, spokenLevel, type BoardCharacterFiles } from "./boardCharacter";

/*
 * The voice character on the whiteboard (the owner, 2026-11-17: the board shows the SAME 3-D character as Watchman
 * while hands-free speaks in Whiteboard mode). three.js, the renderer and the file parsing are stand-ins here; what is
 * checked is the stage the board page runs: the character and clips come from the board's files, its mouth moves while
 * the voice speaks and shuts when it stops, it plays Watchman's talking clips (never a desk or floor scene, whose props
 * the board does not have), it draws nothing while hidden, and it frees everything when it goes.
 */

const made = vi.hoisted(() => ({
  renderers: [] as Array<{ dispose: ReturnType<typeof vi.fn>; forceContextLoss: ReturnType<typeof vi.fn>; render: ReturnType<typeof vi.fn> }>,
  played: [] as string[],
  aa: [] as number[],
  frames: new Map<number, FrameRequestCallback>(),
  nextFrame: 1,
  parseCharacter: (_bytes: ArrayBuffer): Promise<unknown> => Promise.resolve(null),
  disposed: 0,
  /** Each clip played whole and once (a gesture), by name. */
  once: [] as string[],
  /** The mixer's "finished" listener: a gesture ran to its end. */
  finished: null as ((event: { action: unknown }) => void) | null,
  actions: new Map<string, unknown>(),
}));

vi.mock("three", () => {
  class AnimationMixer {
    clipAction(clip: { name: string }) {
      if (!made.actions.has(clip.name)) {
        made.actions.set(clip.name, {
          clip,
          time: 0,
          loop: 0,
          clampWhenFinished: false,
          setLoop(loop: number) {
            this.loop = loop;
          },
          reset() {
            return this;
          },
          play() {
            made.played.push(clip.name);
            if (this.loop === 2200) made.once.push(clip.name);
            return this;
          },
          crossFadeTo() {},
        });
      }
      return made.actions.get(clip.name);
    }
    update() {}
    stopAllAction() {}
    uncacheRoot() {}
    addEventListener(_type: string, listener: (event: { action: unknown }) => void) {
      made.finished = listener;
    }
  }
  class Clock {
    getDelta() {
      return 0.016;
    }
  }
  return { AnimationMixer, Clock, LoopRepeat: 2201, LoopOnce: 2200 };
});

/** The gesture `name` ran to its end. */
const finish = (name: string) => made.finished?.({ action: made.actions.get(name) });
vi.mock("@pixiv/three-vrm", () => ({
  VRMUtils: {
    deepDispose: () => {
      made.disposed += 1;
    },
  },
}));
vi.mock("../../voice/ui/avatar/vrmParse", () => ({
  parseCharacter: (bytes: ArrayBuffer) => made.parseCharacter(bytes),
  parseClip: (bytes: ArrayBuffer) => {
    const name = new TextDecoder().decode(bytes);
    return Promise.resolve(name === "broken" ? null : { clip: { name }, motion: name.length });
  },
}));
vi.mock("../../voice/ui/avatar/vrmView", () => ({
  PLACEHOLDER: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
  createStageView: () => {
    const renderer = { dispose: vi.fn(), forceContextLoss: vi.fn(), render: vi.fn() };
    made.renderers.push(renderer);
    return { renderer, scene: { add() {}, remove() {} }, camera: {}, observer: null };
  },
  frame: () => undefined,
  restBounds: () => ({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1.6, z: 1 } }),
  restPose: () => undefined,
  reveal: (model: { scene: { visible: boolean } }) => {
    model.scene.visible = true;
  },
}));

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

function fakeModel() {
  return {
    scene: { visible: true, position: { set() {} }, rotation: { y: 0 } },
    expressionManager: {
      setValue: (name: string, value: number) => {
        if (name === "aa") made.aa.push(value);
      },
    },
    update() {},
  };
}

/** Runs the frames asked for so far, `count` times, at 60 frames a second. */
function runFrames(count: number) {
  for (let i = 0; i < count; i++) {
    const due = [...made.frames.values()];
    made.frames.clear();
    vi.advanceTimersByTime(16);
    for (const callback of due) callback(performance.now());
  }
}

/** Lets the loading promises settle. */
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function files(clips: string[], asked: string[] = []): BoardCharacterFiles {
  return {
    character: () => {
      asked.push("character");
      return Promise.resolve(bytes("vrm"));
    },
    clips,
    clip: (key: string) => {
      asked.push(key);
      if (key.endsWith("missing.vrma")) return Promise.reject(new Error("HTTP 404"));
      return Promise.resolve(bytes(key.split("/")[1]!.replace(/\.vrma$/, "")));
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  made.renderers.length = 0;
  made.played.length = 0;
  made.aa.length = 0;
  made.frames.clear();
  made.disposed = 0;
  made.once.length = 0;
  made.actions.clear();
  made.finished = null;
  made.parseCharacter = () => Promise.resolve(fakeModel());
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = made.nextFrame++;
    made.frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => made.frames.delete(id));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("spokenLevel", () => {
  it("opens and shuts like syllables, never past the voice's range", () => {
    const levels = Array.from({ length: 120 }, (_, i) => spokenLevel(i / 60));
    expect(Math.min(...levels)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...levels)).toBeLessThanOrEqual(1);
    expect(levels.filter((level) => level >= 0.2).length).toBeGreaterThan(10);
    expect(levels.filter((level) => level < 0.04).length).toBeGreaterThan(2);
  });
});

describe("mountBoardCharacter", () => {
  it("loads the character and every clip from the board's files, skipping one that fails, and says when it shows", async () => {
    const asked: string[] = [];
    const onReady = vi.fn();
    const onError = vi.fn();
    const stage = mountBoardCharacter(document.createElement("canvas"), files(["0/idle_relaxed.vrma", "1/missing.vrma", "2/posing.vrma"], asked), { onReady, onError });
    await settle();
    expect(asked).toEqual(["character", "0/idle_relaxed.vrma", "1/missing.vrma", "2/posing.vrma"]);
    runFrames(1);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    stage.dispose();
  });

  it("moves the mouth while the voice speaks and shuts it when it stops", async () => {
    const stage = mountBoardCharacter(document.createElement("canvas"), files([]));
    await settle();
    stage.speaking(true);
    runFrames(60);
    expect(Math.max(...made.aa)).toBeGreaterThan(0.1);
    stage.speaking(false);
    made.aa.length = 0;
    runFrames(30);
    expect(made.aa.at(-1)).toBe(0);
    stage.dispose();
  });

  it("plays Watchman's talking clips while it speaks, never a scene whose props the board does not have", async () => {
    const stage = mountBoardCharacter(document.createElement("canvas"), files(["0/desk_typing.vrma", "1/floor_laptop.vrma", "2/idle_relaxed.vrma"]));
    await settle();
    stage.speaking(true);
    await settle();
    expect(made.played.length).toBeGreaterThan(0);
    expect(made.played.every((name) => name === "idle_relaxed")).toBe(true);
    stage.dispose();
  });

  // The owner, 2026-11-17: on the board the character walks in and greets exactly as in voice mode (VrmAvatar.tsx
  // walkIn: the arrive clip from the side it stands on, then the greeting, each whole and once), then talks.
  it("walks in from the right and waves, each whole and once, before its talking clips, as voice mode does", async () => {
    const clips = ["0/idle_relaxed.vrma", "1/walk_in_from_left.vrma", "2/walk_in_from_right.vrma", "3/wave_hello.vrma"];
    const asked: string[] = [];
    const onReady = vi.fn();
    const stage = mountBoardCharacter(document.createElement("canvas"), files(clips, asked), { onReady });
    stage.speaking(true);
    await settle();
    // The walk is fetched first, and the character shows only once it walks: no T-pose before it.
    expect(asked.slice(0, 2)).toEqual(["character", "2/walk_in_from_right.vrma"]);
    expect(made.played[0]).toBe("walk_in_from_right");
    runFrames(1);
    expect(onReady).toHaveBeenCalledTimes(1);
    // Every clip loaded meanwhile; still walking, nothing else plays over it.
    expect(made.played).toEqual(["walk_in_from_right"]);
    finish("walk_in_from_right");
    await settle();
    expect(made.played).toEqual(["walk_in_from_right", "wave_hello"]);
    finish("wave_hello");
    await settle();
    expect(made.once).toEqual(["walk_in_from_right", "wave_hello"]);
    expect(made.played.at(-1)).toBe("idle_relaxed");
    stage.dispose();
  });

  it("walks in once: hidden and shown again between sentences, it is already there", async () => {
    const stage = mountBoardCharacter(document.createElement("canvas"), files(["0/walk_in_from_right.vrma", "1/wave_hello.vrma", "2/idle_relaxed.vrma"]));
    stage.speaking(true);
    await settle();
    finish("walk_in_from_right");
    await settle();
    finish("wave_hello");
    await settle();
    stage.speaking(false);
    stage.show(false);
    stage.show(true);
    stage.speaking(true);
    await settle();
    expect(made.once).toEqual(["walk_in_from_right", "wave_hello"]);
    stage.dispose();
  });

  it("stands and talks at once when the character has no walk-in or greeting clip", async () => {
    const onReady = vi.fn();
    const stage = mountBoardCharacter(document.createElement("canvas"), files(["0/idle_relaxed.vrma"]), { onReady });
    stage.speaking(true);
    await settle();
    runFrames(1);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(made.once).toEqual([]);
    expect(made.played).toEqual(["idle_relaxed"]);
    stage.dispose();
  });

  it("draws nothing while hidden and starts again when shown", async () => {
    const stage = mountBoardCharacter(document.createElement("canvas"), files([]));
    await settle();
    stage.show(false);
    expect(made.frames.size).toBe(0);
    const renders = made.renderers[0]!.render.mock.calls.length;
    runFrames(5);
    expect(made.renderers[0]!.render.mock.calls.length).toBe(renders);
    stage.show(true);
    runFrames(2);
    expect(made.renderers[0]!.render.mock.calls.length).toBeGreaterThan(renders);
    stage.dispose();
  });

  it("frees the character and the WebGL context when it goes, and loads nothing after", async () => {
    const asked: string[] = [];
    const stage = mountBoardCharacter(document.createElement("canvas"), files(["0/posing.vrma"], asked));
    stage.dispose();
    await settle();
    expect(made.renderers[0]!.dispose).toHaveBeenCalled();
    expect(made.renderers[0]!.forceContextLoss).toHaveBeenCalled();
    expect(asked).toEqual(["character"]);
    expect(made.disposed).toBe(1);
    expect(made.frames.size).toBe(0);
  });

  it("says why when the character will not load, and throws nothing", async () => {
    made.parseCharacter = () => Promise.reject(new Error("That file is not a VRM character."));
    const onError = vi.fn();
    const stage = mountBoardCharacter(document.createElement("canvas"), files([]), { onError });
    await settle();
    expect(onError).toHaveBeenCalledWith("That file is not a VRM character.");
    stage.dispose();
  });
});
