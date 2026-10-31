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

/** VoicePage.tsx's row, cut down: its label and its control. */
function Row({ label, children }: { label: string; description: string; children?: ReactNode }) {
  return createElement("div", { "data-row": label }, children);
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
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
const POSE_ROWS = ["Idle clip", "Listening clip", "Thinking clip", "Talking clip"];
const advanced = () => host.querySelector<HTMLButtonElement>('[data-row="Advanced"] button')!;

const vroid: AvatarPreferences = { ...DEFAULT_AVATAR, kind: "vroid", folders: ["/mine"], character: "/mine/ann.vrm" };

describe("Settings › Voice › Voice mode", () => {
  it("shows only the blob choice and its size while the blob is chosen", async () => {
    await show({ ...DEFAULT_AVATAR, kind: "blob" });
    expect(rows()).toEqual(["Voice avatar", "Size"]);
  });

  it("with nothing saved, the built-in character is the one chosen", async () => {
    await show(DEFAULT_AVATAR);
    expect(rows()).toEqual(["Voice avatar", "Size", "Your files", "Character", "Advanced"]);
    expect(host.querySelector('[data-row="Voice avatar"] button')!.getAttribute("aria-label")).toBe("Voice avatar: VRoid character");
    expect(host.querySelector('[data-row="Character"] button')!.getAttribute("aria-label")).toBe("Character: Rin (built in)");
  });

  it("offers the four sizes from the one table, Small first", async () => {
    await show(DEFAULT_AVATAR);
    const size = host.querySelector('[data-row="Size"] button')!;
    expect(size.getAttribute("aria-label")).toBe("Size: Small");
    expect(AVATAR_SIZES.map((s) => s.label)).toEqual(["Small", "Medium", "Large", "Extra large"]);
    await act(async () => saveAvatarSize("extra-large"));
    expect(host.querySelector('[data-row="Size"] button')!.getAttribute("aria-label")).toBe("Size: Extra large");
  });

  it("asks only for the character and the files: no clip per pose", async () => {
    await show(vroid);
    expect(rows()).toEqual(["Voice avatar", "Size", "Your files", "Character", "Advanced"]);
    expect(advanced().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a setting saved with a clip per pose to the character and files too", async () => {
    await show({ ...vroid, clips: { idle: "/mine/wave.vrma", listening: "", thinking: "", talking: "/mine/wave.vrma" } });
    for (const pose of POSE_ROWS) expect(rows()).not.toContain(pose);
  });

  it("offers a clip per pose only behind Advanced, and only once turned on", async () => {
    await show(vroid);
    await act(async () => advanced().click());
    expect(advanced().getAttribute("aria-expanded")).toBe("true");
    expect(rows()).toContain("Choose a clip per pose");
    for (const pose of POSE_ROWS) expect(rows()).not.toContain(pose);

    await act(async () => saveAvatarPreferences({ ...vroid, customClips: true }));
    expect(rows()).toEqual(expect.arrayContaining(POSE_ROWS));
  });
});
