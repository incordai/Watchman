// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AVATAR, saveAvatarPreferences, type AvatarPreferences } from "../../model/avatar";
import { VoiceAvatar } from "./VoiceAvatar";

/** What the mocked three.js made, and whether this window is the web app. */
const made = vi.hoisted(() => ({
  renderers: [] as Array<{ dispose: ReturnType<typeof vi.fn>; forceContextLoss: ReturnType<typeof vi.fn> }>,
  web: false,
}));

vi.mock("../../../../platform/web/mode", () => ({ isWebClient: () => made.web }));
vi.mock("../../../../platform/tauri/fs", () => ({
  readBinaryFile: () => new Promise(() => undefined),
  listDir: () => Promise.resolve([]),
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
      return new Promise(() => undefined);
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
        framing: "body",
        blob: createElement("div", { "data-blob": "" }),
      }),
    );
  });
  for (let i = 0; i < 5; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

const blob = () => host.querySelector("[data-blob]");
const character = () => host.querySelector("[data-vrm-avatar]");

describe("the voice avatar setting", () => {
  it("shows the blob by default, and loads no 3D at all", async () => {
    await show();
    expect(blob()).not.toBeNull();
    expect(character()).toBeNull();
    expect(made.renderers).toHaveLength(0);
  });

  it("switches between the blob and the VRoid character as the setting changes", async () => {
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

  it("keeps the blob while VRoid is chosen but no character is", async () => {
    saveAvatarPreferences({ ...vroid, character: "" });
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
});
