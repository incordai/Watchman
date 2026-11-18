// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AVATAR_SIZES, DEFAULT_AVATAR, saveAvatarPreferences, saveAvatarSize, scaleStage } from "../model/avatar";
import { panelStage, VoiceMode, windowRoom } from "./VoiceMode";
import { BAR_STAGE, BarVoiceBlob } from "../../minibar/ui/BarVoice";

// The owner, 2026-10-30: the figure stands head to feet with no frame behind
// it, on a see-through bar holding the microphone, minimise and close; the
// same for the blob; and on the floating bar it stands on the pill.

vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../../platform/web/mode", () => ({ isWebClient: () => false }));
vi.mock("../../../platform/tauri/fs", () => ({
  readBinaryFile: () => Promise.resolve(new Uint8Array(4)),
  listDir: () => Promise.resolve([]),
}));
vi.mock("three", () => {
  const point = () => ({ set: () => ({ normalize: () => undefined }) });
  class WebGLRenderer {
    outputColorSpace = "";
    dispose() {}
    forceContextLoss() {}
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    render() {}
  }
  class Scene {
    background: unknown = null;
    add() {}
    remove() {}
  }
  class PerspectiveCamera {
    aspect = 1;
    far = 20;
    position = point();
    lookAt() {}
    updateProjectionMatrix() {}
  }
  class DirectionalLight {
    position = point();
  }
  class AmbientLight {}
  class Clock {
    getDelta() {
      return 0.016;
    }
  }
  return { WebGLRenderer, Scene, PerspectiveCamera, DirectionalLight, AmbientLight, Clock, SRGBColorSpace: "srgb" };
});
vi.mock("three/examples/jsm/loaders/GLTFLoader.js", () => ({
  GLTFLoader: class {
    register() {}
    parseAsync() {
      return new Promise(() => undefined);
    }
  },
}));
vi.mock("@pixiv/three-vrm", () => ({ VRMLoaderPlugin: class {}, VRMUtils: {} }));
vi.mock("@pixiv/three-vrm-animation", () => ({
  VRMAnimationLoaderPlugin: class {},
  VRMLookAtQuaternionProxy: class {},
  createVRMAnimationClip: () => null,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
});

const AVATARS = {
  // The blob, chosen: with nothing saved it is the bundled character now (model/bundledVoice.ts).
  blob: { ...DEFAULT_AVATAR, kind: "blob" as const },
  vroid: { ...DEFAULT_AVATAR, kind: "vroid" as const, character: "/chars/ann.vrm" },
};

/** Lets React settle, and the lazy character's first import (slow once) arrive: until the figure is in. */
async function settle() {
  for (let i = 0; i < 200; i++) {
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 10)));
    const vroid = localStorage.getItem("watchman.voice.avatar")?.includes('"vroid"');
    if (document.querySelector(vroid ? "[data-vrm-avatar]" : "[data-voice-blob]")) return;
  }
}

async function voiceMode() {
  await act(async () =>
    root.render(
      createElement(VoiceMode, {
        dictation: "idle",
        muted: false,
        busy: false,
        error: null,
        micLevel: () => 0,
        onToggleMic: () => undefined,
        onEnd: () => undefined,
      }),
    ),
  );
  await settle();
  return document.querySelector<HTMLElement>('[role="region"][aria-label="Voice mode"]')!;
}

/** Anything that would draw a frame or a backdrop behind the figure. */
const FRAME = /(^|\s)(liquid-glass|popover-backdrop|border|shadow-\S+|rounded-2xl|bg-\S+|backdrop-blur\S*)(\s|$)/;
function framed(panel: HTMLElement): string[] {
  return [panel, ...panel.querySelectorAll<HTMLElement>("*")]
    .filter((el) => !el.closest("[data-voice-bar]") && FRAME.test(el.getAttribute("class") ?? ""))
    .map((el) => el.getAttribute("class") ?? "");
}

const label = (bar: Element) => [...bar.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));

describe("voice mode's figure on its bar", () => {
  for (const [name, avatar] of Object.entries(AVATARS)) {
    it(`${name}: stands on a bar holding the microphone, minimise and close, with no frame`, async () => {
      saveAvatarPreferences(avatar);
      const panel = await voiceMode();
      expect(panel.querySelector(name === "vroid" ? "[data-vrm-avatar]" : "[data-voice-blob]")).not.toBeNull();
      const bar = panel.querySelector("[data-voice-bar]")!;
      expect(bar.className).toContain("voice-stage-bar");
      expect(label(bar)).toEqual(["Mute the microphone", "Minimise the voice panel", "End voice mode"]);
      // The bar comes after the figure, under its feet.
      const stage = panel.querySelector("[data-voice-stage]")!;
      expect(stage.lastElementChild).toBe(bar);
      expect(framed(panel)).toEqual([]);
      expect(panel.textContent).not.toContain("Voice");
    });

    it(`${name}: minimised, the same bar with open in place of minimise`, async () => {
      saveAvatarPreferences(avatar);
      const panel = await voiceMode();
      await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="Minimise the voice panel"]')!.click());
      const bar = panel.querySelector("[data-voice-bar]")!;
      expect(label(bar)).toEqual(["Mute the microphone", "Open the voice panel", "End voice mode"]);
      expect(framed(panel)).toEqual([]);
    });
  }

  for (const size of AVATAR_SIZES) {
    for (const [name, avatar] of Object.entries(AVATARS)) {
      it(`${size.label}, ${name}: the panel's figure takes its size from the one table`, async () => {
        saveAvatarPreferences(avatar);
        saveAvatarSize(size.id);
        const panel = await voiceMode();
        const space = panel.querySelector<HTMLElement>("[data-voice-stage] > [role='button']")!;
        const want = panelStage(size.scale, windowRoom(window.innerHeight));
        expect(space.style.width).toBe(`${want.width}px`);
        expect(space.style.height).toBe(`${want.height}px`);
        if (name === "blob") expect(panel.querySelector<HTMLElement>("[data-voice-blob]")!.style.width).toBe(`${want.blob}px`);
        // The bar stays under the figure's feet at every size.
        expect(panel.querySelector("[data-voice-stage]")!.lastElementChild!.hasAttribute("data-voice-bar")).toBe(true);
      });
    }

    it(`${size.label}: the figure on the floating bar takes its size from the same table`, async () => {
      saveAvatarPreferences(AVATARS.vroid);
      saveAvatarSize(size.id);
      await act(async () =>
        root.render(createElement(BarVoiceBlob, { voice: { state: "idle", status: "Listening", muted: false, speaking: false } })),
      );
      await settle();
      const space = host.querySelector<HTMLElement>("[data-voice-stage] > [role='button']")!;
      const want = scaleStage(BAR_STAGE, size.scale);
      expect(space.style.width).toBe(`${want.width}px`);
      expect(space.style.height).toBe(`${want.height}px`);
    });
  }

  it("the blob is as big as the space the character stands in, and stands at its bottom", async () => {
    saveAvatarPreferences(AVATARS.blob);
    const panel = await voiceMode();
    const blob = panel.querySelector<HTMLElement>("[data-voice-blob]")!;
    const space = panel.querySelector<HTMLElement>("[data-voice-stage] > [role='button']")!;
    expect(parseInt(blob.style.width)).toBeGreaterThanOrEqual(parseInt(space.style.width) * 0.75);
    expect(blob.parentElement!.className).toContain("bottom-0");
  });
});

describe("the figure on the floating bar", () => {
  const voice = { state: "idle" as const, status: "Listening", muted: false, speaking: false };
  const waves = () => host.querySelectorAll("span.w-\\[3px\\]");

  for (const [name, avatar] of Object.entries(AVATARS)) {
    it(`${name}: stands on the pill with no bar of its own, no box behind`, async () => {
      saveAvatarPreferences(avatar);
      await act(async () => root.render(createElement(BarVoiceBlob, { voice })));
      await settle();
      const stage = host.querySelector<HTMLElement>("[data-voice-stage]")!;
      expect(stage).not.toBeNull();
      expect(stage.querySelector("[data-voice-bar]")).toBeNull();
      expect(framed(host)).toEqual([]);
      // Full height for a character head to feet.
      expect(parseInt(stage.querySelector<HTMLElement>("[role='button']")!.style.height)).toBeGreaterThan(120);
    });
  }

  it("shows no wave beside the character, whose mouth shows the voice; the blob keeps its, unseen at silence", async () => {
    saveAvatarPreferences(AVATARS.vroid);
    await act(async () => root.render(createElement(BarVoiceBlob, { voice })));
    await settle();
    expect(waves()).toHaveLength(0);

    act(() => root.unmount());
    root = createRoot(host);
    saveAvatarPreferences(AVATARS.blob);
    await act(async () => root.render(createElement(BarVoiceBlob, { voice })));
    await settle();
    expect(waves().length).toBeGreaterThan(0);
    for (const bar of waves()) expect((bar as HTMLElement).style.opacity).toBe("0");
  });
});
