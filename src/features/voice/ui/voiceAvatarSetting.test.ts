// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AVATAR_SIZES, DEFAULT_AVATAR, saveAvatarPreferences, saveAvatarSize, type AvatarPreferences } from "../model/avatar";
import { VoiceAvatarSetting } from "./VoiceAvatarSetting";

vi.mock("../../../platform/web/mode", () => ({ isWebClient: () => false }));
vi.mock("../../../platform/tauri/fs", () => ({
  listDir: (path: string) =>
    Promise.resolve(
      path === "/mine"
        ? [
            { name: "ann.vrm", path: "/mine/ann.vrm", isDir: false, ignored: false },
            { name: "wave.vrma", path: "/mine/wave.vrma", isDir: false, ignored: false },
          ]
        : [],
    ),
  pickFolders: () => Promise.resolve([]),
  pickFiles: () => Promise.resolve(null),
}));
vi.mock("@tauri-apps/api/path", () => ({ resolveResource: (name: string) => Promise.resolve(`/app/resources/${name}`) }));

/** The Rust side of the downloads (voice_characters.rs), as the window sees it. */
const rust = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args?: unknown }>,
  installed: new Set<string>(),
  /** What a download answers: by default it fails as a corrupted file does (`refuse`). */
  install: (_id: string): Promise<string> => Promise.reject(new Error("unset")),
  notices: [] as Array<{ key: string; title: string; detail: string }>,
}));
/** voice_characters.rs's answer to a file whose hash doesn't match the gallery. */
const refuse = (id: string): Promise<string> =>
  Promise.reject(`${id.charAt(0).toUpperCase()}${id.slice(1)}'s download does not match the gallery's hash; the file was deleted`);
vi.mock("@tauri-apps/api/core", () => {
  /** The gallery's catalog as scripts/voice-characters.mjs builds it from the owner's folder (2026-10-31). */
  const vroid = (credit: "necessary" | "unnecessary") =>
    `https://hub.vroid.com/license?corporate_commercial_use=allow&credit=${credit}&redistribution=allow`;
  const plain = "Commercial use, redistribution and modification allowed; credit not required.";
  const catalog = [
    ["anubis", "AnubisTheAnimeBat", "anubis", 18549192],
    ["aoi", "School Uniform Girls - Summer", "なおしま（7a04m）", 15643284],
    ["hana", "知らん女2024", "奈落ゆい", 18138780],
    ["himari", "Girl D", "なおしま（7a04m）", 17144584],
    ["mei", "ペパーミントドレス", "mochi", 17577028],
    ["sora-red", "LadyDeigo220218", "Atsukommx", 15110368],
    ["yui", "Girl C", "なおしま（7a04m）", 16847180],
  ].map(([id, name, author, bytes]) => ({
    id: id as string,
    label: `${(id as string).charAt(0).toUpperCase()}${(id as string).slice(1).replace(/-/g, " ")}`,
    name,
    file: `${id}.vrm`,
    author,
    licence: id === "hana" ? "Commercial use, redistribution and modification allowed; credit required." : plain,
    licenceUrl: vroid(id === "hana" ? "necessary" : "unnecessary"),
    credit: id === "hana" ? "「知らん女2024」 by 奈落ゆい (VRoid Hub)" : null,
    sha256: "0".repeat(64),
    bytes,
  }));
  return {
    invoke: (cmd: string, args?: { id: string }) => {
      rust.calls.push({ cmd, args });
      if (cmd === "voice_characters") {
        return Promise.resolve({
          characters: catalog.map((c) => ({ ...c, path: rust.installed.has(c.id) ? `/data/voice-characters/${c.file}` : null })),
          problems: [],
          galleryError: null,
        });
      }
      if (cmd === "voice_character_install") return rust.install(args!.id);
      return Promise.reject(new Error(`unexpected ${cmd}`));
    },
  };
});
vi.mock("../../notifications/model/errorNotices", () => ({
  reportError: (key: string, title: string, text: string | { say: string; details?: string }) =>
    rust.notices.push({ key, title, detail: typeof text === "string" ? text : `${text.say}\n${text.details ?? ""}` }),
  clearError: () => undefined,
  reasonText: (reason: unknown) => String(reason),
}));

/** VoicePage.tsx's row, cut down: its label and its control. */
function Row({ label, children }: { label: string; description: string; children?: ReactNode }) {
  return createElement("div", { "data-row": label }, children);
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  rust.calls.length = 0;
  rust.notices.length = 0;
  rust.installed.clear();
  rust.install = refuse;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function show(prefs: AvatarPreferences) {
  saveAvatarPreferences(prefs);
  await act(async () => root.render(createElement(VoiceAvatarSetting, { Row })));
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

const rows = () => [...host.querySelectorAll("[data-row]")].map((row) => row.getAttribute("data-row"));
/** Every row the VRoid character's settings show: no clip per pose, no Advanced. */
const VROID_ROWS = ["Voice avatar", "Size", "Your files", "Character", "More characters", "Sounds with animations"];

const vroidDefault: AvatarPreferences = { ...DEFAULT_AVATAR, kind: "vroid" };
const vroid: AvatarPreferences = { ...DEFAULT_AVATAR, kind: "vroid", folders: ["/mine"], character: "/mine/ann.vrm" };

describe("Settings › Voice › Voice mode", () => {
  it("shows only the blob choice and its size while the blob is chosen", async () => {
    await show({ ...DEFAULT_AVATAR, kind: "blob" });
    expect(rows()).toEqual(["Voice avatar", "Size"]);
  });

  it("with nothing saved, the living 3D blob is chosen by default; choosing VRoid selects built-in Kira", async () => {
    await show(DEFAULT_AVATAR);
    expect(rows()).toEqual(["Voice avatar", "Size"]);
    expect(host.querySelector('[data-row="Voice avatar"] button')!.getAttribute("aria-label")).toBe(
      "Voice avatar: 3D Expressive Uma (Blob ↔ Human)",
    );
    await show(vroidDefault);
    expect(rows()).toEqual(VROID_ROWS);
    expect(host.querySelector('[data-row="Voice avatar"] button')!.getAttribute("aria-label")).toBe("Voice avatar: VRoid character");
    expect(host.querySelector('[data-row="Character"] button')!.getAttribute("aria-label")).toBe("Character: Kira (built in)");
  });

  // SPEC CHANGED 2026-11-11 by the owner ("by default extra large"): it starts at Extra large.
  it("offers the four sizes from the one table, Small first, Extra large until chosen", async () => {
    await show(DEFAULT_AVATAR);
    const size = host.querySelector('[data-row="Size"] button')!;
    expect(size.getAttribute("aria-label")).toBe("Size: Extra large");
    expect(AVATAR_SIZES.map((s) => s.label)).toEqual(["Small", "Medium", "Large", "Extra large"]);
    await act(async () => saveAvatarSize("small"));
    expect(host.querySelector('[data-row="Size"] button')!.getAttribute("aria-label")).toBe("Size: Small");
  });

  it("asks only for the character and the files: the clips are chosen in code, never per pose", async () => {
    await show(vroid);
    expect(rows()).toEqual(VROID_ROWS);
    expect(host.textContent).not.toContain("clip per pose");
    expect(host.textContent).not.toContain("Advanced");
  });

  it("has Sounds with animations on by default, and the switch turns them off", async () => {
    await show(vroidDefault);
    const sounds = () => host.querySelector<HTMLButtonElement>('[data-row="Sounds with animations"] [role="switch"]')!;
    expect(sounds().getAttribute("aria-checked")).toBe("true");
    await act(async () => sounds().click());
    expect(localStorage.getItem("watchman.voice.clipSounds")).toBe("false");
    expect(sounds().getAttribute("aria-checked")).toBe("false");
  });

  it("offers the seven characters to download, each with its author and licence, and hana with its credit", async () => {
    await show(vroidDefault);
    const offered = [...host.querySelectorAll("[data-character]")];
    expect(offered.map((li) => li.getAttribute("data-character"))).toEqual(["anubis", "aoi", "hana", "himari", "mei", "sora-red", "yui"]);
    const hana = host.querySelector('[data-character="hana"]')!;
    expect(hana.textContent).toContain("“知らん女2024” by 奈落ゆい");
    expect(hana.textContent).toContain("credit required");
    expect(hana.querySelector("[data-credit]")!.textContent).toBe("Credit: 「知らん女2024」 by 奈落ゆい (VRoid Hub)");
    expect(host.querySelectorAll("[data-credit]")).toHaveLength(1);
    expect(host.querySelector('[data-character="aoi"]')!.textContent).toContain("“School Uniform Girls - Summer” by なおしま（7a04m）");
    for (const li of offered) expect(li.textContent).toContain("Licence");
  });

  it("a download that doesn't match is reported, and nothing is chosen", async () => {
    await show(vroidDefault);
    const button = host.querySelector<HTMLButtonElement>('[data-character="aoi"] > button')!;
    expect(button.textContent).toBe("Download · 14.9 MB");
    await act(async () => button.click());
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    expect(rust.calls.filter((c) => c.cmd === "voice_character_install")).toEqual([{ cmd: "voice_character_install", args: { id: "aoi" } }]);
    expect(rust.notices).toEqual([
      expect.objectContaining({ title: "Couldn't download Aoi", detail: expect.stringContaining("does not match") }),
    ]);
    expect(rust.notices[0]!.detail).toContain("deleted");
    expect(JSON.parse(localStorage.getItem("watchman.voice.avatar")!).character).toBe("");
  });

  it("a download that matches is chosen, and offered among the characters", async () => {
    rust.install = (id) => {
      rust.installed.add(id);
      return Promise.resolve(`/data/voice-characters/${id}.vrm`);
    };
    await show(vroidDefault);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-character="hana"] > button')!.click());
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    expect(rust.notices).toEqual([]);
    expect(JSON.parse(localStorage.getItem("watchman.voice.avatar")!).character).toBe("/data/voice-characters/hana.vrm");
    expect(host.querySelector('[data-row="Character"] button')!.getAttribute("aria-label")).toBe("Character: Hana");
    expect(host.querySelector('[data-character="hana"]')!.textContent).toContain("In use");
  });

  it("shows no clip per pose for a setting saved with one turned on", async () => {
    localStorage.setItem(
      "watchman.voice.avatar",
      JSON.stringify({ ...vroid, customClips: true, clips: { idle: "", listening: "", thinking: "", talking: "/mine/laugh_big.vrma" } }),
    );
    await act(async () => root.render(createElement(VoiceAvatarSetting, { Row })));
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    expect(rows()).toEqual(VROID_ROWS);
  });
});
