// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { VRM } from "@pixiv/three-vrm";
import { readBinaryFile } from "../../../../platform/tauri/fs";
import type { Bounds } from "../../model/avatar";
import { clipsByName } from "../../model/gestures";
import { logLoadFailed, logPropsFitted } from "./clipLog";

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

/**
 * How far the desk laptop's lid leans back from upright while she types, in degrees. The pack
 * draws it 16° back, and its top then stands at 0.99 m: from the straight-on camera that hides her
 * from the belly to the base of the neck (owner, 2026-11-13: she is never hidden). At 75° (the
 * screen open to 165°, still facing her) the top edge is at 0.83 m, under her upper chest bone
 * (0.859 m seated, `SEATED_UPPER_CHEST`), by 0.054 of the picture's half height. Her hands, on
 * the base's front edge, are not moved by it.
 */
export const LID_OPEN_BACK = 75;

/** The lid lying shut on the base, toward her: the laptop pushed back while she dozes. */
export const LID_SHUT = -90;

/**
 * Where her upper chest bone is while she sits at the desk, in the pack's own measures (the
 * desk_typing and desk_thinking clips' rest pose: y 0.859, z -0.022 from the floor and the origin),
 * scaled by `PropScale.size` for another character.
 */
export const SEATED_UPPER_CHEST = { y: 0.859, z: -0.022 } as const;

/** How far the lid leans back, in degrees, with the laptop at `z`: shut once it is pushed back from where the desk places it. */
export function lidBackAt(z: number): number {
  return z > DESK_LAPTOP_Z + 1e-6 ? LID_SHUT : LID_OPEN_BACK;
}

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
 * The size the props were authored for (owner, 2026-11-13: the desk was far too long and hid the
 * character; props are always sized to her, never bigger than she is). The pack's clips are made
 * on a character whose hips stand 0.951 m high (every .vrma's rest pose), and the desk set, the
 * cushion and the laptop are drawn for that body: seat at 0.47 m, desk top at 0.75 m, the laptop
 * 0.43 m out. A clip played on another character is retargeted by the ratio of the two hips
 * heights (three-vrm-animation `createVRMAnimationClip`: hips movement scaled by it), so the props
 * are scaled by that same ratio and her seat, hands and desk stay where the clip puts them.
 */
export const REF_HIPS_HEIGHT = 0.951;

/** The desk top as authored: 1.1 m across (desk_chair_laptop.glb). */
export const DESK_WIDTH = 1.1;

/**
 * How much wider than the character's own body (arms down) the desk may be, as a share of that
 * width: it is a table she sits at, not a counter she disappears behind.
 */
export const DESK_WIDTH_MARGIN = 0.3;

/** Scales outside these are a measuring mistake, not a character. */
const SCALE_LIMITS = { min: 0.3, max: 2 } as const;

/** What the character measures, in metres, standing at rest (restBounds' pose: arms down). */
export type CharacterSize = {
  /** The hips bone's height above the floor. */
  hips: number;
  /** The width of the body, hair and clothes included. */
  width: number;
};

/** How each prop is sized for a character: `size` for height, depth and everything held; `desk` across the desk. */
export type PropScale = { size: number; desk: number };

/**
 * The scale of the props for a character of `size`: the hips-height ratio, and across the desk
 * never more than the body's width plus `DESK_WIDTH_MARGIN`. Linear in the hips height, so a tall
 * character and a short one get proportionally sized props.
 * Called by `createPropStage`; calls nothing.
 */
export function propScale(size: CharacterSize): PropScale {
  const ratio = size.hips / REF_HIPS_HEIGHT;
  const uniform = Math.min(SCALE_LIMITS.max, Math.max(SCALE_LIMITS.min, Number.isFinite(ratio) ? ratio : 1));
  const reach = (Math.max(0, size.width) * (1 + DESK_WIDTH_MARGIN)) / DESK_WIDTH;
  return { size: uniform, desk: Math.min(uniform, reach) };
}

/** How wide the desk top is for `scale`, in metres. */
export function deskWidthFor(scale: PropScale): number {
  return DESK_WIDTH * scale.desk;
}

/** A character with no hips bone is taken to have hips this share of her height up. */
const HIPS_SHARE = 0.57;

/**
 * The character's own size, after `restBounds` posed and measured her: the hips bone's height and
 * the body's width. Read once, before any clip moves her.
 * Called by `placeModel` (VrmAvatar.tsx); calls nothing.
 */
export function measureCharacter(vrm: Pick<VRM, "humanoid" | "scene">, bounds: Bounds): CharacterSize {
  const hips = vrm.humanoid.getRawBoneNode("hips");
  // Her root is the floor (the clip player keeps it at 0, 0, 0), so the hips' height is above that.
  const floor = vrm.scene.getWorldPosition(new THREE.Vector3()).y;
  const height = Math.max(0.01, bounds.max.y - bounds.min.y);
  return {
    hips: hips ? hips.getWorldPosition(new THREE.Vector3()).y - floor : height * HIPS_SHARE,
    width: bounds.max.x - bounds.min.x,
  };
}

/**
 * Puts the desk's laptop at `z` on the desk and leans its lid by `lidBackAt(z)`. The lid is the
 * hinged part that carries the logo (desk_chair_laptop.glb: its node has no name).
 * Called by `createPropStage`'s show; calls `lidBackAt`.
 */
export function placeDeskLaptop(laptop: THREE.Object3D, z: number) {
  laptop.position.z = z;
  const lid = laptop.getObjectByName("LaptopLogo")?.parent;
  // The glb hinges the lid about x, and a lean back is a turn the negative way.
  if (lid && lid !== laptop) lid.rotation.x = -lidBackAt(z) * DEG;
}

/**
 * Sizes the props to `scale`. The desk set is scaled across by `desk` and in height and depth by
 * `size`, and its laptop is given back the width it loses so the laptop is only ever scaled by
 * `size`; the cushion, the lap laptop (and where it sits) and the phone by `size`.
 * Called by `createPropStage`; calls nothing.
 */
export function fitProps(
  parts: {
    desk: THREE.Object3D | null;
    deskLaptop: THREE.Object3D | null;
    cushion: THREE.Object3D | null;
    lapLaptop: THREE.Object3D | null;
    phone: THREE.Object3D;
  },
  scale: PropScale,
) {
  parts.desk?.scale.set(scale.desk, scale.size, scale.size);
  parts.deskLaptop?.scale.set(scale.size / scale.desk, 1, 1);
  parts.cushion?.scale.setScalar(scale.size);
  if (parts.lapLaptop) {
    parts.lapLaptop.scale.setScalar(scale.size);
    parts.lapLaptop.position.set(LAP.at[0] * scale.size, LAP.at[1] * scale.size, LAP.at[2] * scale.size);
  }
  parts.phone.scale.setScalar(scale.size);
  parts.phone.position.set(PHONE.offset[0] * scale.size, PHONE.offset[1] * scale.size, PHONE.offset[2] * scale.size);
}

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
export async function createPropStage(
  scene: THREE.Scene,
  vrm: VRM,
  paths: readonly string[],
  size: CharacterSize,
): Promise<PropStage> {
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
  if (lapLaptop) lapLaptop.rotation.set(LAP.tiltX, LAP.turnY, 0, "YXZ");
  const phone = makePhone();
  const hand = vrm.humanoid.getRawBoneNode("rightHand");
  hand?.add(phone);
  // Every prop at the character's own size, never the size it was drawn at.
  const scale = propScale(size);
  fitProps({ desk, deskLaptop, cushion, lapLaptop, phone }, scale);
  logPropsFitted(size, scale, deskWidthFor(scale));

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
      if (deskLaptop && atDesk?.prop === "desk") placeDeskLaptop(deskLaptop, atDesk.laptopZ ?? DESK_LAPTOP_Z);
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
