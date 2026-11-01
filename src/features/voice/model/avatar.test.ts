// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  armMotion,
  AVATAR_SIZES,
  avatarFiles,
  loadAvatarSize,
  saveAvatarSize,
  scaleStage,
  stageFits,
  type StageSize,
  clipFor,
  clipPool,
  clipRole,
  clipRotation,
  DEFAULT_AVATAR,
  fullBodyView,
  keepsPlaying,
  mouthOpen,
  parseAvatarPreferences,
  pickClip,
  rotationDelay,
  scanAvatarFolder,
  UNHEARD_MS,
  type Bounds,
  type RotationTrack,
  type ScoredClip,
} from "./avatar";
import { voiceModeView, type VoiceModeInputs } from "./voiceMode";
import type { FsEntry } from "../../../platform/tauri/fs";

const base: VoiceModeInputs = {
  muted: false,
  dictation: "idle" as VoiceModeInputs["dictation"],
  busy: false,
  preparing: false,
  speaking: false,
  interrupted: false,
  error: null,
};
/** The pose for a conversation, through the same view the blob reads. */
const pose = (change: Partial<VoiceModeInputs>) => {
  const input = { ...base, ...change };
  return clipRole(voiceModeView(input).state, input.muted);
};

describe("the pose for each voice state", () => {
  it("listens while it listens, and stands idle when muted", () => {
    expect(pose({})).toBe("listening");
    expect(pose({ muted: true })).toBe("idle");
  });

  it("thinks while it works, gets an answer ready, or writes down what was said", () => {
    expect(pose({ busy: true })).toBe("thinking");
    expect(pose({ preparing: true })).toBe("thinking");
    expect(pose({ dictation: "transcribing" as VoiceModeInputs["dictation"] })).toBe("thinking");
  });

  it("talks while a reply is spoken, even mid-turn", () => {
    expect(pose({ speaking: true })).toBe("talking");
    expect(pose({ speaking: true, busy: true })).toBe("talking");
  });

  it("stands idle when listening failed or the reply was cut off", () => {
    expect(pose({ error: "no microphone" })).toBe("idle");
    expect(pose({ interrupted: true, speaking: true })).toBe("idle");
    expect(clipRole("done", false)).toBe("idle");
  });
});

describe("the clip for a pose", () => {
  const clips = { idle: "/a/idle.vrma", listening: "", thinking: "/a/think.vrma", talking: "" };
  it("plays the pose's own clip", () => {
    expect(clipFor("thinking", clips)).toBe("/a/think.vrma");
  });
  it("falls back to the idle clip, then to none", () => {
    expect(clipFor("talking", clips)).toBe("/a/idle.vrma");
    expect(clipFor("talking", { ...clips, idle: "" })).toBe("");
  });
});

describe("the mouth", () => {
  it("is shut unless a reply is spoken", () => {
    expect(mouthOpen({ speaking: false, level: 0.9, unheardMs: 0, seconds: 1 })).toBe(0);
  });

  it("opens with the voice's level, never all the way", () => {
    const soft = mouthOpen({ speaking: true, level: 0.2, unheardMs: 0, seconds: 1 });
    const loud = mouthOpen({ speaking: true, level: 1, unheardMs: 0, seconds: 1 });
    expect(soft).toBeGreaterThan(0);
    expect(loud).toBeGreaterThan(soft);
    expect(loud).toBeLessThan(1);
  });

  it("closes in a pause between words", () => {
    expect(mouthOpen({ speaking: true, level: 0, unheardMs: 200, seconds: 1 })).toBe(0);
  });

  it("moves on its own when the voice can't be heard (the system's voice)", () => {
    const at = (seconds: number) => mouthOpen({ speaking: true, level: 0, unheardMs: UNHEARD_MS + 1, seconds });
    const shapes = [0.1, 0.25, 0.4, 0.55].map(at);
    expect(Math.max(...shapes)).toBeGreaterThan(0.1);
    expect(new Set(shapes).size).toBeGreaterThan(1);
  });
});

describe("the camera on the whole character", () => {
  const person: Bounds = { min: { x: -0.25, y: 0, z: -0.15 }, max: { x: 0.25, y: 1.6, z: 0.15 } };

  it("shows head to feet, the feet on the bottom edge, room over the head", () => {
    for (const aspect of [210 / 300, 96 / 148, 72 / 104]) {
      const view = fullBodyView(person, aspect, 22);
      expect(view.bottom).toBeLessThanOrEqual(0);
      expect(view.bottom).toBeGreaterThan(-0.05);
      expect(view.top).toBeGreaterThanOrEqual(1.6 * 1.09);
      expect(view.position.z).toBeGreaterThan(person.max.z);
    }
  });

  it("keeps the width in view too, in a narrow space", () => {
    const view = fullBodyView(person, 0.2, 22);
    const halfWidth = (view.position.z - 0) * Math.tan((22 * Math.PI) / 360) * 0.2;
    expect(halfWidth).toBeGreaterThanOrEqual((1.6 * 0.62) / 2 - 1e-9);
    expect(view.bottom).toBeGreaterThan(-0.05);
  });

  it("fits a small or a tall character alike, from its own bounds", () => {
    const small: Bounds = { min: { x: -0.1, y: 0.2, z: -0.1 }, max: { x: 0.1, y: 0.9, z: 0.1 } };
    const view = fullBodyView(small, 0.7, 22);
    expect(view.bottom).toBeLessThanOrEqual(0.2);
    expect(view.bottom).toBeGreaterThan(0.18);
    expect(view.top).toBeGreaterThanOrEqual(0.9);
    expect(fullBodyView(person, 0.7, 22).position.z).toBeGreaterThan(view.position.z);
  });
});

describe("the figure's size", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it("is Small until chosen, and saves and loads", () => {
    expect(loadAvatarSize().id).toBe("small");
    for (const size of AVATAR_SIZES) {
      saveAvatarSize(size.id);
      expect(loadAvatarSize()).toBe(size);
    }
  });

  it("falls back to Small from a broken saved value, and refuses to save one", () => {
    localStorage.setItem("watchman.voice.avatarSize", "gigantic");
    expect(loadAvatarSize().id).toBe("small");
    saveAvatarSize("large");
    saveAvatarSize("gigantic");
    expect(loadAvatarSize().id).toBe("large");
  });

  it("grows from Small to Extra large", () => {
    const scales = AVATAR_SIZES.map((size) => size.scale);
    expect(scales[0]).toBe(1);
    expect(scales).toEqual([...scales].sort((a, b) => a - b));
  });

  const base: StageSize = { width: 210, height: 300, blob: 168 };

  it("scales a place's Small space by the table, evenly", () => {
    for (const size of AVATAR_SIZES) {
      const stage = scaleStage(base, size.scale);
      expect(stage).toEqual({
        width: Math.round(210 * size.scale),
        height: Math.round(300 * size.scale),
        blob: Math.round(168 * size.scale),
      });
    }
  });

  it("shrinks to the room there is, Small too, down to half; with less room than that it doesn't fit", () => {
    expect(scaleStage(base, 2, 450)).toEqual({ width: 315, height: 450, blob: 252 });
    // A short window: Small shrinks so its head stays below the title bar.
    expect(scaleStage(base, 1, 240)).toEqual({ width: 168, height: 240, blob: 134 });
    expect(stageFits(base, 240)).toBe(true);
    expect(scaleStage(base, 1, 150).height).toBe(150);
    expect(stageFits(base, 150)).toBe(true);
    // Less than half: no figure on the box (VoiceMode.tsx shows the bar alone).
    expect(stageFits(base, 149)).toBe(false);
    expect(scaleStage(base, 2, 100)).toEqual({ width: 105, height: 150, blob: 84 });
  });

  it("keeps the character's feet on the bar at every size, in the panel and on the floating bar", () => {
    const person: Bounds = { min: { x: -0.25, y: 0, z: -0.15 }, max: { x: 0.25, y: 1.6, z: 0.15 } };
    for (const place of [base, { width: 96, height: 148, blob: 88 }]) {
      for (const size of AVATAR_SIZES) {
        for (const room of [Infinity, 500]) {
          const stage = scaleStage(place, size.scale, room);
          const view = fullBodyView(person, stage.width / stage.height, 22);
          // The canvas's bottom edge is the bar: the soles sit within 2% of it, the head inside.
          expect(view.bottom).toBeLessThanOrEqual(0);
          expect(view.bottom).toBeGreaterThan(-0.032);
          expect(view.top).toBeGreaterThan(1.6);
        }
      }
    }
  });
});

describe("asking for the clip already playing", () => {
  it("leaves a loop that is looping alone, but starts again one that last played once (no frozen figure)", () => {
    expect(keepsPlaying(true, false, true)).toBe(true);
    // "waiting" played once as an idle stage, then the calm loop asks for it: start it again, looping.
    expect(keepsPlaying(true, false, false)).toBe(false);
    // A gesture always plays from its start.
    expect(keepsPlaying(true, true, true)).toBe(false);
    expect(keepsPlaying(false, false, true)).toBe(false);
  });

  it("is what VrmAvatar.tsx asks before keeping the action, and it records whether the action loops", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(`${process.cwd()}/src/features/voice/ui/avatar/VrmAvatar.tsx`, "utf8");
    expect(source).toContain("if (keepsPlaying(next === current, once, currentLoops)) return true;");
    expect(source).toContain("currentLoops = !once;");
  });
});

describe("the saved choice", () => {
  it("is the bundled character until the owner picks otherwise, and survives junk", () => {
    expect(DEFAULT_AVATAR).toMatchObject({ kind: "vroid", character: "", folders: [], files: [] });
    expect(parseAvatarPreferences(null)).toEqual(DEFAULT_AVATAR);
    expect(parseAvatarPreferences("{oops")).toEqual(DEFAULT_AVATAR);
    expect(parseAvatarPreferences('"vroid"')).toEqual(DEFAULT_AVATAR);
    expect(parseAvatarPreferences('{"kind":"dragon"}').kind).toBe("vroid");
    expect(parseAvatarPreferences('{"kind":"blob"}').kind).toBe("blob");
  });

  it("keeps the character, folders and clips", () => {
    const saved = parseAvatarPreferences(
      JSON.stringify({ kind: "vroid", folders: ["/f", 3], files: ["/x.vrm"], character: "/x.vrm", clips: { talking: "/t.vrma", idle: 5 } }),
    );
    expect(saved).toEqual({
      kind: "vroid",
      folders: ["/f"],
      files: ["/x.vrm"],
      character: "/x.vrm",
      customClips: false,
      clips: { idle: "", listening: "", thinking: "", talking: "/t.vrma" },
    });
  });

  it("loads one saved before the clips chose themselves: its picks kept, the automatic choice on", () => {
    // The shape da69bec7 saved: a clip chosen for each pose, and no `customClips`.
    const old = parseAvatarPreferences(
      JSON.stringify({
        kind: "vroid",
        folders: ["D:/AI/public/carector", "D:/AI/public/vrma"],
        files: [],
        character: "D:/AI/public/carector/nova/nova_cool.vrm",
        clips: { idle: "D:/AI/public/vrma/VRMA_06.vrma", listening: "", thinking: "D:/AI/public/vrma/VRMA_03.vrma", talking: "D:/AI/public/vrma/VRMA_02.vrma" },
      }),
    );
    expect(old.kind).toBe("vroid");
    expect(old.character).toBe("D:/AI/public/carector/nova/nova_cool.vrm");
    expect(old.folders).toHaveLength(2);
    expect(old.customClips).toBe(false);
    expect(old.clips.talking).toBe("D:/AI/public/vrma/VRMA_02.vrma");
  });

  it("keeps the advanced per-pose choice once it is turned on", () => {
    expect(parseAvatarPreferences('{"kind":"vroid","customClips":true}').customClips).toBe(true);
  });
});

/** A rotation track turning `step` radians about one axis at each of `keys` keys. */
function turning(step: number, keys: number): RotationTrack {
  const values: number[] = [];
  const times: number[] = [];
  for (let k = 0; k < keys; k++) {
    const half = (step * k) / 2;
    values.push(0, 0, Math.sin(half), Math.cos(half));
    times.push(k / 10);
  }
  return { times, values };
}

describe("how much a clip moves", () => {
  it("adds up the arms' and hands' turning, per second of clip", () => {
    const motion = armMotion(new Map([["leftUpperArm", turning(0.1, 11)]]), 1);
    expect(motion).toBeCloseTo(1, 5);
    const both = armMotion(new Map([["leftUpperArm", turning(0.1, 11)], ["rightHand", turning(0.1, 11)]]), 1);
    expect(both).toBeCloseTo(2, 5);
    expect(armMotion(new Map([["leftUpperArm", turning(0.1, 11)]]), 2)).toBeCloseTo(0.5, 5);
  });

  it("ignores the rest of the body, a still arm, and an empty clip", () => {
    expect(armMotion(new Map([["hips", turning(0.5, 11)], ["head", turning(0.5, 11)]]), 1)).toBe(0);
    expect(armMotion(new Map([["leftHand", turning(0, 11)]]), 1)).toBe(0);
    expect(armMotion(new Map(), 0)).toBe(0);
  });

  it("counts q and -q as the same orientation", () => {
    const flipped: RotationTrack = { times: [0, 1], values: [0, 0, 0, 1, -0, -0, -0, -1] };
    expect(armMotion(new Map([["leftHand", flipped]]), 1)).toBeCloseTo(0, 6);
  });
});

const clipSet: ScoredClip[] = [
  { path: "/v/c.vrma", motion: 9 },
  { path: "/v/a.vrma", motion: 0.5 },
  { path: "/v/d.vrma", motion: 4 },
  { path: "/v/b.vrma", motion: 1 },
];

describe("which clips each pose plays", () => {
  it("talks with the livelier half and thinks with the calmer half", () => {
    expect(clipPool("talking", clipSet).map((c) => c.path).sort()).toEqual(["/v/c.vrma", "/v/d.vrma"]);
    expect(clipPool("thinking", clipSet).map((c) => c.path).sort()).toEqual(["/v/a.vrma", "/v/b.vrma"]);
    expect(clipPool("idle", clipSet)).toHaveLength(4);
    expect(clipPool("listening", clipSet)).toHaveLength(4);
  });

  it("does not play the same clip twice in a row when there is another", () => {
    for (let r = 0; r < 1; r += 0.1) expect(pickClip("talking", clipSet, "/v/c.vrma", () => r)).toBe("/v/d.vrma");
  });

  it("loops the one clip there is, and stands with none", () => {
    const one = [{ path: "/v/only.vrma", motion: 2 }];
    for (const role of ["idle", "listening", "thinking", "talking"] as const) {
      expect(pickClip(role, one, "/v/only.vrma")).toBe("/v/only.vrma");
      expect(pickClip(role, [], "")).toBe("");
    }
  });
});

describe("the clips taking turns", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const rotate = (clips: ScoredClip[], random = () => 0.5) => {
    const played: string[] = [];
    const rotation = clipRotation({ clips: () => clips, play: (path) => played.push(path), random });
    return { rotation, played };
  };

  it("changes clip every 5 to 14 seconds while listening, with no change before", () => {
    const { rotation, played } = rotate(clipSet, () => 0);
    rotation.setRole("listening");
    expect(played).toHaveLength(1);
    vi.advanceTimersByTime(4999);
    expect(played).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(played).toHaveLength(2);
    expect(played[1]).not.toBe(played[0]);
    rotation.stop();
  });

  it("waits the longest, 14 seconds, at the far end of the range", () => {
    const { rotation, played } = rotate(clipSet, () => 0.999999);
    rotation.setRole("idle");
    vi.advanceTimersByTime(13990);
    expect(played).toHaveLength(1);
    vi.advanceTimersByTime(20);
    expect(played).toHaveLength(2);
    rotation.stop();
  });

  it("turns slower while thinking", () => {
    expect(rotationDelay("thinking", () => 0)).toBe(12000);
    expect(rotationDelay("thinking", () => 0.5)).toBeGreaterThan(rotationDelay("listening", () => 0.5));
    expect(rotationDelay("talking", () => 1)).toBe(9000);
  });

  it("switches at once to the new pose's clips, and only once for the same pose", () => {
    const { rotation, played } = rotate(clipSet, () => 0);
    rotation.setRole("listening");
    rotation.setRole("talking");
    expect(played).toHaveLength(2);
    expect(["/v/c.vrma", "/v/d.vrma"]).toContain(played[1]);
    rotation.setRole("talking");
    expect(played).toHaveLength(2);
    rotation.stop();
  });

  it("loops one clip without restarting it, and stands with none", () => {
    const one = rotate([{ path: "/v/only.vrma", motion: 1 }]);
    one.rotation.setRole("idle");
    vi.advanceTimersByTime(60000);
    one.rotation.setRole("talking");
    expect(one.played).toEqual(["/v/only.vrma"]);

    const none = rotate([]);
    none.rotation.setRole("listening");
    vi.advanceTimersByTime(60000);
    expect(none.played).toEqual([""]);
  });

  it("stops turning when stopped", () => {
    const { rotation, played } = rotate(clipSet, () => 0);
    rotation.setRole("idle");
    rotation.stop();
    vi.advanceTimersByTime(60000);
    expect(played).toHaveLength(1);
  });
});

describe("the owner's files", () => {
  it("splits characters from clips, once each, by name, on any system's paths", () => {
    const found = avatarFiles(["D:\\c\\b\\bea.VRM", "/c/a/ann.vrm", "/v/2.vrma", "/v/1.vrma", "/c/a/ann.vrm", "/c/a/ann.png"]);
    expect(found.characters).toEqual([
      { path: "/c/a/ann.vrm", label: "ann" },
      { path: "D:\\c\\b\\bea.VRM", label: "bea" },
    ]);
    expect(found.clips.map((clip) => clip.label)).toEqual(["1", "2"]);
  });

  it("are found in a folder and its subfolders, two deep, skipping what can't be read", async () => {
    const tree: Record<string, FsEntry[]> = {
      "/root": [dir("/root/ann"), dir("/root/broken"), file("/root/wave.vrma"), file("/root/notes.txt")],
      "/root/ann": [file("/root/ann/ann.vrm"), dir("/root/ann/old")],
      "/root/ann/old": [file("/root/ann/old/ann0.vrm"), dir("/root/ann/old/deeper")],
      "/root/ann/old/deeper": [file("/root/ann/old/deeper/lost.vrm")],
    };
    const list = (path: string) => (tree[path] ? Promise.resolve(tree[path]!) : Promise.reject(new Error("denied")));
    const found = await scanAvatarFolder("/root", list);
    expect(found.sort()).toEqual(["/root/ann/ann.vrm", "/root/ann/old/ann0.vrm", "/root/wave.vrma"]);
  });
});

function dir(path: string): FsEntry {
  return { name: path.split("/").pop()!, path, isDir: true, ignored: false };
}
function file(path: string): FsEntry {
  return { name: path.split("/").pop()!, path, isDir: false, ignored: false };
}
