// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AVATAR, saveAvatarPreferences, type AvatarPreferences } from "../../model/avatar";
import { avatarFailure, VoiceAvatar } from "./VoiceAvatar";

/** What the mocked three.js made, and whether this window is the web app. */
const made = vi.hoisted(() => ({
  renderers: [] as Array<{ dispose: ReturnType<typeof vi.fn>; forceContextLoss: ReturnType<typeof vi.fn> }>,
  web: false,
  /** What GLTFLoader's parse gives: by default it never finishes. */
  parse: (): Promise<unknown> => new Promise(() => undefined),
  notices: [] as Array<{ title: string; detail: string }>,
  /** The files read, by path. */
  read: [] as string[],
}));

vi.mock("../../../../platform/web/mode", () => ({ isWebClient: () => made.web }));
vi.mock("../../../../platform/tauri/fs", () => ({
  readBinaryFile: (path: string) => {
    made.read.push(path);
    return Promise.resolve(new Uint8Array(4));
  },
  listDir: (path: string) =>
    Promise.resolve(
      path === "/app/resources/voice/clips"
        ? ["bow", "wave_hello"].map((name) => ({ name: `${name}.vrma`, path: `${path}/${name}.vrma`, isDir: false, ignored: false }))
        : [],
    ),
}));
// Tauri's resource path, as an installed app answers it.
vi.mock("@tauri-apps/api/path", () => ({ resolveResource: (name: string) => Promise.resolve(`/app/resources/${name}`) }));
vi.mock("../../../notifications/model/errorNotices", () => ({
  reportError: (_key: string, title: string, text: string | { say: string; details?: string }) =>
    made.notices.push({ title, detail: typeof text === "string" ? text : `${text.say}\n${text.details ?? ""}` }),
}));

vi.mock("three", () => {
  const point = () => ({ set: () => ({ normalize: () => undefined }) });
  class WebGLRenderer {
    dispose = vi.fn();
    forceContextLoss = vi.fn();
    outputColorSpace = "";
    constructor() {
      made.renderers.push(this);
    }
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    render() {}
  }
  class Scene {
    add() {}
    remove() {}
  }
  class PerspectiveCamera {
    aspect = 1;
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
  class Vector3 {
    constructor(
      public x = 0,
      public y = 0,
      public z = 0,
    ) {}
  }
  class AnimationMixer {
    update() {}
    stopAllAction() {}
    uncacheRoot() {}
  }
  return {
    WebGLRenderer,
    Scene,
    PerspectiveCamera,
    DirectionalLight,
    AmbientLight,
    Clock,
    Vector3,
    AnimationMixer,
    MathUtils: { degToRad: (d: number) => (d * Math.PI) / 180 },
    SRGBColorSpace: "srgb",
    LoopRepeat: 2201,
  };
});
vi.mock("three/examples/jsm/loaders/GLTFLoader.js", () => ({
  GLTFLoader: class {
    register() {}
    parseAsync() {
      return made.parse();
    }
  },
}));
vi.mock("@pixiv/three-vrm", () => ({ VRMLoaderPlugin: class {}, VRMUtils: { deepDispose: vi.fn() } }));
vi.mock("@pixiv/three-vrm-animation", () => ({
  VRMAnimationLoaderPlugin: class {},
  VRMLookAtQuaternionProxy: class {},
  createVRMAnimationClip: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  localStorage.clear();
  made.renderers.length = 0;
  made.web = false;
  made.parse = () => new Promise(() => undefined);
  made.notices.length = 0;
  made.read.length = 0;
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

const vroid: AvatarPreferences = { ...DEFAULT_AVATAR, kind: "vroid", character: "/chars/ann.vrm" };

/** Renders the avatar, and lets the lazy character's import settle. */
async function show() {
  await act(async () => {
    root.render(
      createElement(VoiceAvatar, {
        state: "idle",
        muted: false,
        speaking: false,
        level: () => 0,
        blob: createElement("div", { "data-blob": "" }),
      }),
    );
  });
  // The character's first import is slow once (VrmAvatar.tsx and what it pulls in): wait for it, a while at most.
  // Nothing saved is the bundled character, a VRoid one too.
  const vroidChosen = () => !made.web && !(localStorage.getItem("watchman.voice.avatar")?.includes('"blob"') ?? false);
  for (let i = 0; i < 200; i++) {
    await act(async () => await new Promise((resolve) => setTimeout(resolve, i < 5 ? 0 : 10)));
    if (i >= 4 && (!vroidChosen() || host.querySelector("[data-vrm-avatar]") || made.notices.length)) return;
  }
}

const blob = () => host.querySelector("[data-blob]");
const character = () => host.querySelector("[data-vrm-avatar]");

describe("the voice avatar setting", () => {
  it("shows the 3D blob with nothing saved, and shows the bundled VRoid character when VRoid is chosen", async () => {
    await show();
    expect(blob()).not.toBeNull();
    expect(character()).toBeNull();
    expect(made.renderers).toHaveLength(0);

    saveAvatarPreferences({ ...DEFAULT_AVATAR, kind: "vroid" });
    await show();
    expect(character()).not.toBeNull();
    expect(blob()).toBeNull();
    expect(made.renderers).toHaveLength(1);
    expect(made.read[0]).toBe("/app/resources/voice/kira.vrm");
  });

  it("loads no 3D at all while the blob is chosen", async () => {
    saveAvatarPreferences({ ...DEFAULT_AVATAR, kind: "blob" });
    await show();
    expect(blob()).not.toBeNull();
    expect(character()).toBeNull();
    expect(made.renderers).toHaveLength(0);
  });

  it("switches between the blob and the VRoid character as the setting changes", async () => {
    saveAvatarPreferences({ ...vroid, kind: "blob" });
    await show();
    expect(blob()).not.toBeNull();

    await act(async () => saveAvatarPreferences(vroid));
    await show();
    expect(character()).not.toBeNull();
    expect(blob()).toBeNull();
    expect(made.renderers).toHaveLength(1);

    await act(async () => saveAvatarPreferences({ ...vroid, kind: "blob" }));
    expect(blob()).not.toBeNull();
    expect(character()).toBeNull();
    expect(made.renderers[0]!.dispose).toHaveBeenCalledTimes(1);
  });

  it("shows the bundled character while VRoid is chosen but no character is", async () => {
    saveAvatarPreferences({ ...vroid, character: "" });
    await show();
    expect(character()).not.toBeNull();
    expect(made.read[0]).toBe("/app/resources/voice/kira.vrm");
  });

  it("keeps the blob in the phone and browser app with nothing saved", async () => {
    made.web = true;
    await show();
    expect(blob()).not.toBeNull();
    expect(made.renderers).toHaveLength(0);
  });

  it("keeps the blob in the phone and browser app", async () => {
    made.web = true;
    saveAvatarPreferences(vroid);
    await show();
    expect(blob()).not.toBeNull();
    expect(made.renderers).toHaveLength(0);
  });

  it("frees its renderer and WebGL context when it goes", async () => {
    saveAvatarPreferences(vroid);
    await show();
    const [renderer] = made.renderers;
    expect(renderer).toBeDefined();
    expect(renderer!.dispose).not.toHaveBeenCalled();

    act(() => root.unmount());
    expect(renderer!.dispose).toHaveBeenCalledTimes(1);
    expect(renderer!.forceContextLoss).toHaveBeenCalledTimes(1);
    root = createRoot(host);
  });

  it("falls back to the blob when the character won't load, naming the file and the cause", async () => {
    // What localtest81 showed when the CSP refused the textures' blob: fetches.
    made.parse = () => Promise.reject(new TypeError("Cannot set properties of undefined (setting 'colorSpace')"));
    saveAvatarPreferences(vroid);
    await show();
    expect(blob()).not.toBeNull();
    expect(character()).toBeNull();
    expect(made.renderers[0]!.forceContextLoss).toHaveBeenCalledTimes(1);
    expect(made.notices).toHaveLength(1);
    expect(made.notices[0]!.title).toBe("Couldn't show the VRoid character");
    expect(made.notices[0]!.detail).toContain("/chars/ann.vrm");
    expect(made.notices[0]!.detail).toContain("textures could not be read");
    expect(made.notices[0]!.detail).toContain("colorSpace");
  });

  it("says a plain cause as it is", () => {
    expect(avatarFailure("/c/big.vrm", "File is too large to preview (maximum 50 MB).")).toBe(
      "/c/big.vrm: File is too large to preview (maximum 50 MB). Voice mode shows the blob instead.",
    );
  });
});

describe("while the character is on its way", () => {
  const circle = () => host.querySelector("[data-voice-loading]");

  it("shows a loading circle and no blob from the first moment when VRoid is chosen, before the shipped character is even found", async () => {
    saveAvatarPreferences({ ...DEFAULT_AVATAR, kind: "vroid" });
    // Rendered and not yet settled: the lookup's answer hasn't arrived.
    act(() => {
      root.render(
        createElement(VoiceAvatar, {
          state: "idle",
          muted: false,
          speaking: false,
          level: () => 0,
          blob: createElement("div", { "data-blob": "" }),
        }),
      );
    });
    expect(circle()).not.toBeNull();
    expect(blob()).toBeNull();
    await show();
  });

  it("keeps the circle, and no blob, while the character's file loads", async () => {
    saveAvatarPreferences(vroid);
    await show();
    expect(character()).not.toBeNull();
    expect(circle()).not.toBeNull();
    expect(blob()).toBeNull();
  });

  it("shows only the blob, no circle, when the blob is chosen", async () => {
    saveAvatarPreferences({ ...vroid, kind: "blob" });
    await show();
    expect(blob()).not.toBeNull();
    expect(circle()).toBeNull();
  });

  it("shows only the blob, no circle, in the phone and browser app", async () => {
    made.web = true;
    await show();
    expect(blob()).not.toBeNull();
    expect(circle()).toBeNull();
  });

  it("swaps the circle for the blob when the character fails to load", async () => {
    made.parse = () => Promise.reject(new Error("broken file"));
    saveAvatarPreferences(vroid);
    await show();
    expect(blob()).not.toBeNull();
    expect(circle()).toBeNull();
  });

  it("says the character is ready once, on the first frame it is visible", async () => {
    const { startFrameLoop } = await import("./VrmAvatar");
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => frames.push(next));
    const render = vi.fn();
    const onReady = vi.fn();
    const model = { scene: { visible: false }, update: vi.fn() };
    const state = { vrm: null as unknown, mixer: null };
    const live = { current: { speaking: false, level: () => 0, onReady, folders: [], files: [], bundledClips: [] } };
    const step = () => frames.pop()!(0);

    startFrameLoop({ renderer: { render }, scene: {}, camera: {} } as never, state as never, live);
    step();
    expect(onReady).not.toHaveBeenCalled(); // No character yet.

    state.vrm = model;
    step();
    expect(onReady).not.toHaveBeenCalled(); // On the stage, but hidden until its first pose.

    model.scene.visible = true;
    step();
    step();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(4);
  });
});
