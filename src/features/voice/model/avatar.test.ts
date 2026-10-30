import { describe, expect, it } from "vitest";
import {
  avatarFiles,
  clipFor,
  clipRole,
  DEFAULT_AVATAR,
  mouthOpen,
  parseAvatarPreferences,
  scanAvatarFolder,
  UNHEARD_MS,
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

describe("the saved choice", () => {
  it("is the blob until the owner picks otherwise, and survives junk", () => {
    expect(parseAvatarPreferences(null)).toEqual(DEFAULT_AVATAR);
    expect(parseAvatarPreferences("{oops")).toEqual(DEFAULT_AVATAR);
    expect(parseAvatarPreferences('"vroid"')).toEqual(DEFAULT_AVATAR);
    expect(parseAvatarPreferences('{"kind":"dragon"}').kind).toBe("blob");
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
      clips: { idle: "", listening: "", thinking: "", talking: "/t.vrma" },
    });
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
