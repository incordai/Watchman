import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { VRM } from "@pixiv/three-vrm";
import { readBinaryFile } from "../../../../platform/tauri/fs";
import { clipsByName } from "../../model/gestures";
import { logLoadFailed } from "./clipLog";

/*
 * The props the owner's pack clips sit at or hold (the owner, 2026-11-11: "most of them have a
 * laptop and mobile"): the desk with its chair and laptop, a cushion, a laptop for the lap, and a
 * phone in the right hand. Places are the pack's own (its README), in metres, with the
 * character's root on the floor at the origin facing +Z, which is where the clip player keeps it
 * (VrmAvatar.tsx `createClipPlayer`: every clip but a walk puts it back at 0, 0, 0). The desk set
 * and cushion GLBs are already placed in that frame; the lap laptop and the phone are placed here.
 * The pack has no phone model, so the phone is drawn here: a dark slab with a lit screen.
 *
 * Shipped in src-tauri/resources/voice/props (model/bundledVoice.ts `BUNDLED_PROPS`); loaded and
 * shown by VrmAvatar.tsx (`loadStage` loads them, the player's `onShow` shows a clip's props).
 */

/** What a clip uses, by prop. `laptopZ`: where the desk's laptop sits (pushed back while she dozes). */
export type PropUse =
  | { prop: "desk"; laptopZ?: number }
  | { prop: "cushion" }
  | { prop: "lapLaptop" }
  | { prop: "phone" };

/** The desk's laptop, as the desk set places it (README: base centred at z 0.43). */
export const DESK_LAPTOP_Z = 0.43;

/** Each pack clip's props, by clip name; a clip not here stands with none. */
export const PROPS_FOR: Readonly<Record<string, readonly PropUse[]>> = {
  desk_typing: [{ prop: "desk" }],
  desk_thinking: [{ prop: "desk" }],
  // README: "for desk_sleepy, push it back to z ≈ 0.68", out from under her folded arms.
  desk_sleepy: [{ prop: "desk", laptopZ: 0.68 }],
  floor_crosslegged: [{ prop: "cushion" }],
  floor_laptop: [{ prop: "lapLaptop" }],
  phone_scroll: [{ prop: "phone" }],
};

/** The props clip `path` uses, by its file's name. */
export function propsForClip(path: string | null): readonly PropUse[] {
  if (!path) return [];
  const name = clipsByName([path]).keys().next().value ?? "";
  return PROPS_FOR[name] ?? [];
}

/** Which prop each shipped file is, by file name. */
const PROP_FILES: Readonly<Record<string, "desk" | "cushion" | "laptop">> = {
  "desk_chair_laptop.glb": "desk",
  "cushion.glb": "cushion",
  "laptop.glb": "laptop",
};

const DEG = Math.PI / 180;

/**
 * The README's lap laptop: about (0, 0.17, 0.27), screen towards her, tilted ~7° her way. Plain
 * numbers, not three.js objects, so nothing of three.js is made when this file is imported.
 */
const LAP = { at: [0, 0.17, 0.27] as const, turnY: Math.PI, tiltX: -7 * DEG };

/**
 * The phone in her right hand, in the hand bone's own frame: a guess at the palm, to be checked
 * on the character (the pack says only "parent it to the right hand bone").
 */
const PHONE = { size: [0.072, 0.15, 0.009] as const, offset: [0, -0.06, 0.03] as const, tiltX: -70 * DEG };

async function loadGlb(path: string): Promise<THREE.Object3D> {
  const bytes = await readBinaryFile(path);
  const buffer =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : (bytes.slice().buffer as ArrayBuffer);
  const gltf = await new GLTFLoader().parseAsync(buffer, "");
  gltf.scene.traverse((object) => {
    object.frustumCulled = false;
  });
  return gltf.scene;
}

/** The drawn phone: a dark body with its screen lit, facing +Z in its own frame. */
function makePhone(): THREE.Object3D {
  const [w, h, d] = PHONE.size;
  const phone = new THREE.Group();
  phone.add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: 0x1b1b1f, roughness: 0.4 })));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.9, h * 0.92), new THREE.MeshBasicMaterial({ color: 0x9fb8ff }));
  screen.position.z = d / 2 + 0.0005;
  phone.add(screen);
  phone.rotation.x = PHONE.tiltX;
  phone.position.set(...PHONE.offset);
  phone.visible = false;
  return phone;
}

export type PropStage = {
  /** The props that loaded and can be shown (a file that would not load, or no hand for the phone, leaves one out). */
  available: readonly PropUse["prop"][];
  /** Shows the props clip `path` uses and hides the rest; null stands with none. */
  show: (path: string | null) => void;
  /** Frees everything it made. */
  dispose: () => void;
};

/**
 * The props on `scene` for `vrm`, loaded from `paths` (the shipped .glb files). A file that
 * will not load leaves that prop out; the clips play all the same.
 * Called by `loadStage` (VrmAvatar.tsx); calls `loadGlb`, `makePhone`.
 */
export async function createPropStage(scene: THREE.Scene, vrm: VRM, paths: readonly string[]): Promise<PropStage> {
  const group = new THREE.Group();
  group.name = "voiceProps";
  scene.add(group);
  const loaded: Partial<Record<"desk" | "cushion" | "laptop", THREE.Object3D>> = {};
  await Promise.all(
    paths.map(async (path) => {
      const kind = PROP_FILES[path.split(/[\\/]/).pop()?.toLowerCase() ?? ""];
      if (!kind) return;
      try {
        loaded[kind] = await loadGlb(path);
      } catch (error) {
        console.warn("[voice] a prop did not load", path, error);
        logLoadFailed("prop", path, error);
      }
    }),
  );
  const desk = loaded.desk ?? null;
  const cushion = loaded.cushion ?? null;
  const lapLaptop = loaded.laptop ?? null;
  const deskLaptop = desk?.getObjectByName("Laptop") ?? null;
  for (const prop of [desk, cushion, lapLaptop]) {
    if (!prop) continue;
    prop.visible = false;
    group.add(prop);
  }
  if (lapLaptop) {
    lapLaptop.position.set(...LAP.at);
    lapLaptop.rotation.set(LAP.tiltX, LAP.turnY, 0, "YXZ");
  }
  const phone = makePhone();
  const hand = vrm.humanoid.getRawBoneNode("rightHand");
  hand?.add(phone);

  const available: PropUse["prop"][] = [];
  if (desk) available.push("desk");
  if (cushion) available.push("cushion");
  if (lapLaptop) available.push("lapLaptop");
  if (hand) available.push("phone");

  return {
    available,
    show: (path) => {
      const uses = propsForClip(path);
      const use = (prop: PropUse["prop"]) => uses.find((u) => u.prop === prop);
      const atDesk = use("desk");
      if (desk) desk.visible = atDesk !== undefined;
      if (deskLaptop && atDesk?.prop === "desk") deskLaptop.position.z = atDesk.laptopZ ?? DESK_LAPTOP_Z;
      if (cushion) cushion.visible = use("cushion") !== undefined;
      if (lapLaptop) lapLaptop.visible = use("lapLaptop") !== undefined;
      phone.visible = hand !== null && use("phone") !== undefined;
    },
    dispose: () => {
      phone.removeFromParent();
      scene.remove(group);
      for (const root of [group, phone]) {
        root.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return;
          object.geometry.dispose();
          for (const material of [object.material].flat()) {
            for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
            material.dispose();
          }
        });
      }
    },
  };
}
