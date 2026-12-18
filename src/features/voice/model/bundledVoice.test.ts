// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { FsEntry } from "../../../platform/tauri/fs";
import { parseAvatarPreferences, voiceSources, withBundledClips, MAX_OWN_CLIPS } from "./avatar";
import { BUNDLED_CHARACTER, BUNDLED_CLIPS, findBundledVoice } from "./bundledVoice";
import { clipsByName, DANCE_CLIPS, GESTURE_CLIPS, LISTEN_CLIP, SCENE_CLIPS, SILENT_GESTURES, TALK_LOOP } from "./gestures";
import { WORK_CLIPS } from "./workGestures";

/**
 * Every clip something plays: a moment or idle stage, the pack's laptop, phone and floor loops, the
 * listening and talking loops, the silent gestures (talking, the laptop's one-shots), a work gesture,
 * or dance choreography.
 */
const PLAYED_BY_NAME = new Set([
  ...GESTURE_CLIPS,
  ...SCENE_CLIPS,
  ...DANCE_CLIPS,
  LISTEN_CLIP,
  TALK_LOOP,
  ...SILENT_GESTURES,
  ...Object.values(WORK_CLIPS).flat(),
]);

vi.mock("@tauri-apps/api/path", () => ({ resolveResource: () => Promise.reject(new Error("not in a test")) }));

/*
 * The character and clips Watchman ships (src-tauri/resources/voice/, mapped
 * to `voice/` in the installer by tauri.conf.json): read here from the repo's
 * own folder, as Tauri's resource path finds them in an installed app.
 */
const RESOURCES = join(process.cwd(), "src-tauri", "resources");

/** Tauri's `resolveResource`, for the repo's resources folder. */
const resolve = (resource: string) => Promise.resolve(join(RESOURCES, ...resource.split("/")));
/** `listDir`, on this disk. */
const list = (dir: string): Promise<FsEntry[]> =>
  Promise.resolve(
    readdirSync(dir).map((name) => ({ name, path: join(dir, name), isDir: statSync(join(dir, name)).isDirectory(), ignored: false })),
  );

const name = (path: string) => clipsByName([path]).keys().next().value!;

describe("the bundled voice", () => {
  // SPEC CHANGED 2026-11-11 by the owner: his pack added 11 clips (all but its wave), 24 → 35; the
  // pack's sitting and listening loops play by name too, not only the gesture table's clips.
  // SPEC CHANGED 2026-11-19 by the owner: Kira is the built-in character (Rin a gallery download), his
  // new pack has 50 clips, and the props are held, no furniture: the laptop and the phone.
  it("with no saved preferences, defaults to the 3D blob; when VRoid is selected, shows bundled Kira and all bundled clips", async () => {
    const bundled = await findBundledVoice(resolve, list);
    expect(voiceSources(parseAvatarPreferences(null), bundled)).toBeNull();
    const sources = voiceSources(parseAvatarPreferences(JSON.stringify({ kind: "vroid" })), bundled);
    expect(sources).not.toBeNull();
    expect(sources!.character).toBe(join(RESOURCES, "voice", "kira.vrm"));
    expect(statSync(sources!.character).size).toBeGreaterThan(1_000_000);
    expect(sources!.folders).toEqual([]);
    expect(sources!.files).toEqual([]);

    const played = withBundledClips([], sources!.bundledClips);
    expect(played).toHaveLength(84);
    expect(played.map(name)).toEqual(expect.arrayContaining(["laugh_big", "laugh_small", "talk_base", "talk_explain"]));
    // Exactly the clips something plays by name: every moment, idle stage and kind of work has its clip.
    expect(new Set(played.map(name))).toEqual(PLAYED_BY_NAME);
    // And the props the laptop and phone clips hold, shipped beside them (ui/avatar/vrmProps.ts).
    expect(bundled.props.map((p) => p.split(/[\\/]/).pop()).sort()).toEqual(["laptop.glb", "phone.glb"]);
  });

  it("the owner's folders add their clips to the bundled ones, and their own of a name plays for it", async () => {
    const bundled = await findBundledVoice(resolve, list);
    const prefs = parseAvatarPreferences(JSON.stringify({ kind: "vroid", folders: ["/mine"], files: ["/one/spin.vrma"] }));
    const sources = voiceSources(prefs, bundled)!;
    expect(sources.character).toBe(bundled.character);
    expect(sources.folders).toEqual(["/mine"]);
    expect(sources.files).toEqual(["/one/spin.vrma"]);

    // What the owner's folder holds (VrmAvatar.tsx scans it), with their files.
    const own = ["/mine/jump.vrma", "/mine/Wave_Hello.vrma", "/mine/ann.vrm", ...sources.files];
    const played = withBundledClips(own, sources.bundledClips);
    expect(played.slice(0, 3)).toEqual(["/mine/Wave_Hello.vrma", "/mine/jump.vrma", "/one/spin.vrma"]);
    expect(played).toHaveLength(3 + 83);
    // The owner's wave_hello plays, not the bundled one.
    expect(clipsByName(played).get("wave_hello")).toBe("/mine/Wave_Hello.vrma");
    expect(played.filter((path) => name(path) === "wave_hello")).toHaveLength(1);
    expect(clipsByName(played).get("bow")).toBe(join(RESOURCES, "voice", "clips", "bow.vrma"));
  });

  it("the owner's own character stands instead of Kira, and the blob only when chosen", async () => {
    const bundled = await findBundledVoice(resolve, list);
    const mine = voiceSources(parseAvatarPreferences(JSON.stringify({ kind: "vroid", character: "/mine/ann.vrm" })), bundled)!;
    expect(mine.character).toBe("/mine/ann.vrm");
    expect(mine.bundledClips).toHaveLength(84);
    expect(voiceSources(parseAvatarPreferences(JSON.stringify({ kind: "blob" })), bundled)).toBeNull();
    // Not found yet (or the phone): no character to show, so the blob stands meanwhile.
    expect(voiceSources(parseAvatarPreferences(null), null)).toBeNull();
  });

  it("caps the owner's clips, never the bundled ones", () => {
    const own = Array.from({ length: MAX_OWN_CLIPS + 5 }, (_, i) => `/mine/c${String(i).padStart(2, "0")}.vrma`);
    const played = withBundledClips(own, ["/b/bow.vrma", "/b/clap.vrma"]);
    expect(played).toHaveLength(MAX_OWN_CLIPS + 2);
    expect(played.slice(-2)).toEqual(["/b/bow.vrma", "/b/clap.vrma"]);
  });

  it("a clips folder that can't be read leaves the character standing", async () => {
    const bundled = await findBundledVoice(resolve, () => Promise.reject(new Error("denied")));
    expect(bundled).toEqual({ character: join(RESOURCES, "voice", "kira.vrm"), clips: [], sounds: [], props: [] });
  });

  it("is in every platform's installer, with its licences", () => {
    const conf = (file: string) => JSON.parse(readFileSync(join(process.cwd(), "src-tauri", file), "utf8")) as {
      bundle: { resources: Record<string, string | null> | null };
    };
    const resources = conf("tauri.conf.json").bundle.resources!;
    expect(resources["resources/voice/kira.vrm"]).toBe(BUNDLED_CHARACTER);
    expect(resources["resources/voice/clips/*.vrma"]).toBe(`${BUNDLED_CLIPS}/`);
    expect(resources["resources/voice/LICENSES.md"]).toBe("voice/LICENSES.md");
    // Windows and Linux drop only the macOS asset catalog (a merge patch), keeping the voice files.
    for (const file of ["tauri.windows.conf.json", "tauri.linux.conf.json"]) {
      expect(conf(file).bundle.resources).toEqual({ "macos/Assets.car": null });
    }
    const licences = readFileSync(join(RESOURCES, "voice", "LICENSES.md"), "utf8");
    // Kira, by her own VRM meta (the VRM Public License 1.0, crediting pixiv's base model).
    expect(licences).toContain("`kira.vrm` | Kira | Ravikash / Incord");
    expect(licences).toContain("https://vrm.dev/licenses/1.0/");
    expect(licences).toContain("pixiv Inc.");
    expect(licences).toContain("© Ravi, made for Watchman");
    for (const clip of [...GESTURE_CLIPS, ...SILENT_GESTURES, TALK_LOOP, ...SCENE_CLIPS]) expect(licences).toContain(clip);
  });
});
