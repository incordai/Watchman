// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { readBinaryFile } from "../../../../platform/tauri/fs";
import type { Bounds } from "../../model/avatar";
import { clipsByName } from "../../model/gestures";
import { logLoadFailed, logPropsFitted } from "./clipLog";

/*
 * The props the owner's pack clips hold (the owner, 2026-11-19: "I removed the table and chair, now
 * it uses hands only"): the laptop in her left hand or on her lap, and the phone in her right hand.
 * No furniture. Each prop is parented to a bone, so it follows her hands on any body: placed in the
 * bone's own normalized frame, as the pack's props.js places it (`MOUNTS`), and turned for a VRM
 * 0.x character, whose normalized bones face the other way. The laptop's lid is its `Lid` node,
 * hinged about x; it opens as she takes the laptop out and shuts as she puts it away
 * (`LAPTOP_TIMELINE`, the pack's own timing).
 *
 * Shipped in src-tauri/resources/voice/props (model/bundledVoice.ts `BUNDLED_PROPS`); loaded and
 * shown by VrmAvatar.tsx (`loadStage` loads them, the player's `onShow` shows a clip's props, the
 * frame loop moves the lid).
 */

/** Where a prop is held. */
export type MountName = "laptopHand" | "laptopLap" | "phoneHand";

/** What a clip uses, by prop, and where it is held. */
export type PropUse = { prop: "laptop"; mount: "laptopHand" | "laptopLap" } | { prop: "phone"; mount: "phoneHand" };

/** A bone, and the prop's place and turn in that bone's normalized frame (metres; quaternion x, y, z, w). */
export type Mount = { bone: VRMHumanBoneName; position: readonly [number, number, number]; quaternion: readonly [number, number, number, number] };

/**
 * The pack's mounts (props.js `MOUNTS`), in VRM 1.0 normalized bone space. The phone's turn is the
 * pack's Euler (-90°, 0, 90°) in XYZ order, written out (vrmProps.test.ts checks it), so nothing of
 * three.js is made when this file is imported.
 */
export const MOUNTS: Readonly<Record<MountName, Mount>> = {
  laptopHand: { bone: "leftHand", position: [0.05, -0.022, 0], quaternion: [-0.70711, 0, 0.70711, 0] },
  laptopLap: { bone: "hips", position: [0, -0.0154, 0.29], quaternion: [0, 0.99369, 0.11212, 0] },
  phoneHand: { bone: "rightHand", position: [-0.075, -0.03, 0], quaternion: [-0.5, 0.5, 0.5, 0.5] },
};

const LAPTOP_IN_HAND: readonly PropUse[] = [{ prop: "laptop", mount: "laptopHand" }];

/** Each pack clip's props, by clip name; a clip not here stands with none. */
export const PROPS_FOR: Readonly<Record<string, readonly PropUse[]>> = {
  laptop_take_out: LAPTOP_IN_HAND,
  laptop_type_stand: LAPTOP_IN_HAND,
  laptop_read_stand: LAPTOP_IN_HAND,
  laptop_think_stand: LAPTOP_IN_HAND,
  laptop_put_away: LAPTOP_IN_HAND,
  floor_laptop: [{ prop: "laptop", mount: "laptopLap" }],
  phone_scroll: [{ prop: "phone", mount: "phoneHand" }],
};

/** The clip's name from its path: the file's name, lower case, without .vrma. */
const nameOf = (path: string) => clipsByName([path]).keys().next().value ?? "";

/** The props clip `path` uses, by its file's name. */
export function propsForClip(path: string | null): readonly PropUse[] {
  if (!path) return [];
  return PROPS_FOR[nameOf(path)] ?? [];
}

/** Whether clip `name` holds the laptop in her hand (`laptop_*`): leaving or reaching one goes by the take-out and put-away. */
export function holdsLaptop(name: string): boolean {
  return PROPS_FOR[name]?.some((use) => use.mount === "laptopHand") ?? false;
}

/**
 * The one-shot to play first when the rotation moves from clip `from` to clip `to` (names): the
 * take-out into a laptop loop, the put-away out of one, so the laptop never pops into or out of her
 * hand. Null when neither holds it, or both do; the take-out and put-away themselves bridge nothing.
 * Called by the rotation in `mountStage` (VrmAvatar.tsx); calls `holdsLaptop`.
 */
export function laptopBridge(from: string, to: string): "laptop_take_out" | "laptop_put_away" | null {
  const ends = new Set(["laptop_take_out", "laptop_put_away"]);
  if (ends.has(to)) return null;
  const had = holdsLaptop(from) && from !== "laptop_put_away";
  const wants = holdsLaptop(to);
  if (wants && !had) return "laptop_take_out";
  if (had && !wants) return "laptop_put_away";
  return null;
}

/** Which prop each shipped file is, by file name. */
const PROP_FILES: Readonly<Record<string, "laptop" | "phone">> = {
  "laptop.glb": "laptop",
  "phone.glb": "phone",
};

/** The lid's hinge angle, radians, when open (the pack's `LID_OPEN`); 0 is shut. */
export const LID_OPEN = 1.85;

/** Seconds into a one-shot, and the lid's hinge angle there. */
type LidKey = readonly [number, number];

/**
 * When the laptop shows and where its lid is during the take-out and put-away, in seconds into the
 * clip (the pack's `TIMELINE`, which mirrors its animation data): it comes from behind her back at
 * 0.55 s and opens; it shuts and goes behind her back by 1.5 s.
 */
export const LAPTOP_TIMELINE: Readonly<Record<string, { visibleFrom?: number; visibleUntil?: number; lid: readonly LidKey[] }>> = {
  laptop_take_out: { visibleFrom: 0.55, lid: [[0, 0], [1.4, 0], [1.85, LID_OPEN]] },
  laptop_put_away: { visibleUntil: 1.5, lid: [[0, LID_OPEN], [0.25, LID_OPEN], [0.8, 0]] },
};

const smooth = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

/** The lid's hinge angle at `time` along `keys`, eased between them (the pack's `keyed`). */
export function lidAt(time: number, keys: readonly LidKey[]): number {
  const first = keys[0]!;
  if (time <= first[0]) return first[1];
  for (let i = 0; i < keys.length - 1; i += 1) {
    const [t0, v0] = keys[i]!;
    const [t1, v1] = keys[i + 1]!;
    if (time <= t1) {
      const u = smooth(t1 > t0 ? (time - t0) / (t1 - t0) : 1);
      return v0 * (1 - u) + v1 * u;
    }
  }
  return keys[keys.length - 1]![1];
}

/** The laptop at `time` into clip `name`: whether it shows, and its lid. Open and shown in every clip but the two one-shots. */
export function laptopAt(name: string, time: number): { visible: boolean; lid: number } {
  const timeline = LAPTOP_TIMELINE[name];
  if (!timeline) return { visible: true, lid: LID_OPEN };
  const visible = time >= (timeline.visibleFrom ?? -Infinity) && time <= (timeline.visibleUntil ?? Infinity);
  return { visible, lid: lidAt(time, timeline.lid) };
}

/** Turns the lid to hinge angle `angle` (0 shut, `LID_OPEN` open): the glb's lid stands upright at a quarter turn. */
function setLid(laptop: THREE.Object3D, angle: number) {
  const lid = laptop.getObjectByName("Lid");
  if (lid) lid.rotation.x = -(angle - Math.PI / 2);
}

/**
 * The size the clips were made for: the pack's character's hips stand 0.951 m high (every .vrma's
 * rest pose). A clip on another character is retargeted by the ratio of the two hips heights
 * (three-vrm-animation `createVRMAnimationClip`), so the props are scaled by that same ratio (the
 * owner, 2026-11-13: props are always sized to her, never bigger than she is).
 */
export const REF_HIPS_HEIGHT = 0.951;

/** Scales outside these are a measuring mistake, not a character. */
const SCALE_LIMITS = { min: 0.3, max: 2 } as const;

/** What the character measures, in metres, standing at rest (restBounds' pose: arms down). */
export type CharacterSize = {
  /** The hips bone's height above the floor. */
  hips: number;
  /** The width of the body, hair and clothes included. */
  width: number;
};

/**
 * The props' scale for a character of `size`: the hips-height ratio, kept within `SCALE_LIMITS`.
 * Called by `createPropStage`; calls nothing.
 */
export function propScale(size: CharacterSize): number {
  const ratio = size.hips / REF_HIPS_HEIGHT;
  return Math.min(SCALE_LIMITS.max, Math.max(SCALE_LIMITS.min, Number.isFinite(ratio) ? ratio : 1));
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

/**
 * Holds `prop` at `mount` on `vrm`, scaled by `scale`: a holder on the bone, turned for a VRM 0.x
 * character, and inside it the prop at the mount's place and turn (the pack's `attachProp`).
 * Returns the holder, or null when the character has no such bone.
 * Called by `createPropStage`; calls nothing.
 */
export function holdProp(vrm: Pick<VRM, "humanoid" | "meta">, prop: THREE.Object3D, mount: Mount, scale: number): THREE.Object3D | null {
  const bone = vrm.humanoid.getNormalizedBoneNode(mount.bone);
  if (!bone) return null;
  const holder = new THREE.Group();
  holder.name = `prop_${mount.bone}`;
  // VRM 0.x normalized bones face the other way (three-vrm `VRMUtils.rotateVRM0`).
  if (vrm.meta?.metaVersion === "0") holder.rotation.y = Math.PI;
  const inner = new THREE.Group();
  inner.position.fromArray(mount.position);
  inner.quaternion.fromArray(mount.quaternion);
  inner.scale.setScalar(scale);
  holder.add(inner);
  inner.add(prop);
  bone.add(holder);
  return holder;
}

export type PropStage = {
  /** The props that loaded and can be shown (a file that would not load, or no bone to hold it, leaves one out). */
  available: readonly PropUse["prop"][];
  /** Shows the props clip `path` uses, where it holds them, and hides the rest; null stands with none. */
  show: (path: string | null) => void;
  /** Each frame, `time` seconds into the clip shown: the laptop comes out and goes away, its lid opens and shuts. */
  update: (time: number) => void;
  /** Frees everything it made. */
  dispose: () => void;
};

/**
 * The props for `vrm`, loaded from `paths` (the shipped .glb files). A file that will not load
 * leaves that prop out; the clips play all the same.
 * Called by `loadStage` (VrmAvatar.tsx); calls `loadGlb`, `holdProp`, `laptopAt`.
 */
export async function createPropStage(vrm: VRM, paths: readonly string[], size: CharacterSize): Promise<PropStage> {
  const loaded: Partial<Record<"laptop" | "phone", THREE.Object3D>> = {};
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
  const scale = propScale(size);
  logPropsFitted(size, scale);
  // One holder per prop and mount, made once; only the one in use shows.
  const holders = new Map<MountName, { prop: "laptop" | "phone"; holder: THREE.Object3D; object: THREE.Object3D }>();
  const mountsOf: Record<"laptop" | "phone", MountName[]> = { laptop: ["laptopHand", "laptopLap"], phone: ["phoneHand"] };
  for (const prop of ["laptop", "phone"] as const) {
    const source = loaded[prop];
    if (!source) continue;
    mountsOf[prop].forEach((mount, index) => {
      // The first mount takes the loaded prop; another gets its own copy (a node has one parent).
      const object = index === 0 ? source : source.clone(true);
      const holder = holdProp(vrm, object, MOUNTS[mount], scale);
      if (!holder) return;
      holder.visible = false;
      holders.set(mount, { prop, holder, object });
    });
  }
  const available = [...new Set([...holders.values()].map((h) => h.prop))];
  let shownName = "";

  return {
    available,
    show: (path) => {
      shownName = path ? nameOf(path) : "";
      const uses = propsForClip(path);
      for (const [mount, held] of holders) {
        const used = uses.some((use) => use.mount === mount);
        // The take-out starts with the laptop still behind her back: hidden from its first frame, not one frame late.
        const start = laptopAt(shownName, 0);
        held.holder.visible = used && (held.prop !== "laptop" || start.visible);
        if (used && held.prop === "laptop") setLid(held.object, start.lid);
      }
    },
    update: (time) => {
      if (!LAPTOP_TIMELINE[shownName]) return;
      const held = holders.get("laptopHand");
      if (!held) return;
      const now = laptopAt(shownName, time);
      held.holder.visible = now.visible;
      setLid(held.object, now.lid);
    },
    dispose: () => {
      const disposed = new Set<THREE.Material | THREE.BufferGeometry | THREE.Texture>();
      for (const { holder } of holders.values()) {
        holder.removeFromParent();
        holder.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return;
          disposed.add(object.geometry);
          for (const material of [object.material].flat()) {
            for (const value of Object.values(material)) if (value instanceof THREE.Texture) disposed.add(value);
            disposed.add(material);
          }
        });
      }
      for (const thing of disposed) thing.dispose();
      holders.clear();
    },
  };
}
