// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The props the owner's pack clips hold (vrmProps.ts), as the pack's props.js places them.
// SPEC CHANGED 2026-11-19 by the owner ("I removed the table and chair, now it uses hands only"):
// no desk, chair or cushion; the laptop in her left hand or on her lap, the phone in her right hand.
import { describe, expect, it } from "vitest";
import { SCENE_CLIPS } from "../../model/gestures";
import { WORK_LOOPS } from "../../model/workGestures";
import * as THREE from "three";
import {
  LAPTOP_TIMELINE,
  LID_OPEN,
  MOUNTS,
  PROPS_FOR,
  REF_HIPS_HEIGHT,
  holdProp,
  holdsLaptop,
  laptopAt,
  laptopBridge,
  lidAt,
  measureCharacter,
  propScale,
  propsForClip,
} from "./vrmProps";

describe("the pack's props", () => {
  it("puts the laptop in her left hand for the standing laptop clips, on her lap on the floor, and the phone in her right hand", () => {
    for (const clip of ["laptop_take_out", "laptop_type_stand", "laptop_read_stand", "laptop_think_stand", "laptop_put_away"]) {
      expect(propsForClip(`/r/voice/clips/${clip}.vrma`), clip).toEqual([{ prop: "laptop", mount: "laptopHand" }]);
    }
    expect(propsForClip("C:\\r\\voice\\clips\\Floor_Laptop.vrma")).toEqual([{ prop: "laptop", mount: "laptopLap" }]);
    expect(propsForClip("/r/phone_scroll.vrma")).toEqual([{ prop: "phone", mount: "phoneHand" }]);
  });

  it("shows nothing for a standing clip, a floor clip without the laptop, or with none playing", () => {
    for (const clip of ["wave_hello", "talk_explain", "floor_hug_knees", "floor_crosslegged"]) expect(propsForClip(`/r/${clip}.vrma`)).toEqual([]);
    expect(propsForClip(null)).toEqual([]);
  });

  it("names only the pack's own clips, and every work loop that holds something has its prop", () => {
    for (const clip of Object.keys(PROPS_FOR)) expect(SCENE_CLIPS.has(clip), clip).toBe(true);
    for (const clip of ["laptop_type_stand", "laptop_read_stand", "laptop_think_stand", "floor_laptop", "phone_scroll"]) {
      expect(Object.values(WORK_LOOPS)).toContain(clip);
      expect(PROPS_FOR[clip]?.length, clip).toBeGreaterThan(0);
    }
  });

  it("holds the props on the pack's bones, the phone turned by its Euler (-90°, 0, 90°)", () => {
    expect(MOUNTS.laptopHand.bone).toBe("leftHand");
    expect(MOUNTS.laptopLap.bone).toBe("hips");
    expect(MOUNTS.phoneHand.bone).toBe("rightHand");
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, Math.PI / 2));
    MOUNTS.phoneHand.quaternion.forEach((value, i) => expect(value).toBeCloseTo(turn.toArray()[i]!, 5));
  });
});

describe("the laptop coming out and going away", () => {
  it("takes it out before a laptop loop and puts it away after one, never between two of them", () => {
    expect(laptopBridge("idle_breathe", "laptop_type_stand")).toBe("laptop_take_out");
    expect(laptopBridge("", "laptop_read_stand")).toBe("laptop_take_out");
    expect(laptopBridge("laptop_type_stand", "idle_breathe")).toBe("laptop_put_away");
    expect(laptopBridge("laptop_think_stand", "phone_scroll")).toBe("laptop_put_away");
    expect(laptopBridge("laptop_type_stand", "laptop_read_stand")).toBeNull();
    expect(laptopBridge("thinking", "waiting")).toBeNull();
  });

  it("goes straight on after the take-out, and needs nothing more after the put-away", () => {
    expect(laptopBridge("laptop_take_out", "laptop_type_stand")).toBeNull();
    expect(laptopBridge("laptop_put_away", "idle_breathe")).toBeNull();
    expect(laptopBridge("laptop_put_away", "laptop_type_stand")).toBe("laptop_take_out");
    // The one-shots themselves are never bridged to.
    expect(laptopBridge("idle_breathe", "laptop_take_out")).toBeNull();
    expect(laptopBridge("laptop_type_stand", "laptop_put_away")).toBeNull();
  });

  it("counts the floor laptop as on her lap, not in her hand", () => {
    expect(holdsLaptop("floor_laptop")).toBe(false);
    expect(holdsLaptop("laptop_type_stand")).toBe(true);
    expect(laptopBridge("floor_laptop", "laptop_type_stand")).toBe("laptop_take_out");
  });

  it("shows the laptop only once it is out of her back, opening the lid, and hides it once it is behind her again", () => {
    expect(laptopAt("laptop_take_out", 0)).toEqual({ visible: false, lid: 0 });
    expect(laptopAt("laptop_take_out", 0.6).visible).toBe(true);
    expect(laptopAt("laptop_take_out", 1.4).lid).toBe(0);
    expect(laptopAt("laptop_take_out", 1.85).lid).toBeCloseTo(LID_OPEN, 9);
    expect(laptopAt("laptop_put_away", 0)).toEqual({ visible: true, lid: LID_OPEN });
    expect(laptopAt("laptop_put_away", 0.8).lid).toBeCloseTo(0, 9);
    expect(laptopAt("laptop_put_away", 1.6).visible).toBe(false);
    // Any other clip: shown, open.
    expect(laptopAt("laptop_type_stand", 3)).toEqual({ visible: true, lid: LID_OPEN });
  });

  it("eases the lid between its keys, never past them", () => {
    const keys = LAPTOP_TIMELINE.laptop_take_out!.lid;
    let previous = -Infinity;
    for (let t = 0; t <= 2.5; t += 0.05) {
      const angle = lidAt(t, keys);
      expect(angle).toBeGreaterThanOrEqual(0);
      expect(angle).toBeLessThanOrEqual(LID_OPEN + 1e-9);
      expect(angle).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = angle;
    }
    expect(lidAt(1.625, keys)).toBeCloseTo(LID_OPEN / 2, 9);
  });
});

describe("holding a prop on a bone", () => {
  /** A character with one hand bone, VRM 1.0 or 0.x. */
  function character(metaVersion: "0" | "1") {
    const hand = new THREE.Object3D();
    return { hand, vrm: { meta: { metaVersion }, humanoid: { getNormalizedBoneNode: (bone: string) => (bone === "leftHand" ? hand : null) } } };
  }

  it("puts the prop at the mount's place and turn, at the character's scale", () => {
    const { hand, vrm } = character("1");
    const laptop = new THREE.Group();
    const holder = holdProp(vrm as never, laptop, MOUNTS.laptopHand, 0.9)!;
    expect(holder.parent).toBe(hand);
    expect(holder.rotation.y).toBe(0);
    const inner = laptop.parent!;
    expect(inner.position.toArray()).toEqual([0.05, -0.022, 0]);
    expect(inner.quaternion.toArray()).toEqual([...MOUNTS.laptopHand.quaternion]);
    expect(inner.scale.x).toBeCloseTo(0.9, 9);
  });

  it("turns the holder round for a VRM 0.x character, whose normalized bones face the other way", () => {
    const { vrm } = character("0");
    expect(holdProp(vrm as never, new THREE.Group(), MOUNTS.laptopHand, 1)!.rotation.y).toBeCloseTo(Math.PI, 9);
  });

  it("holds nothing where the character has no such bone", () => {
    const { vrm } = character("1");
    expect(holdProp(vrm as never, new THREE.Group(), MOUNTS.phoneHand, 1)).toBeNull();
  });
});

// The props are sized to the character (the owner, 2026-11-13: never bigger than she is). A body is
// described by its hips' height and its width, as measureCharacter reads them; the pack's own
// reference is the character the clips were made on.
describe("the props are sized to the character", () => {
  const tall = { hips: 1.1, width: 0.62 };
  const short = { hips: 0.62, width: 0.34 };

  it("scales by the character's measured hips height against the one the props were drawn for", () => {
    expect(propScale({ hips: REF_HIPS_HEIGHT, width: 0.5 })).toBeCloseTo(1, 6);
    expect(propScale({ hips: 0.823, width: 0.9 })).toBeCloseTo(0.823 / REF_HIPS_HEIGHT, 6);
    expect(propScale(tall) / propScale(short)).toBeCloseTo(tall.hips / short.hips, 6);
  });

  it("keeps a mismeasured character's props within reason", () => {
    expect(propScale({ hips: 0, width: 0.5 })).toBe(0.3);
    expect(propScale({ hips: 10, width: 0.5 })).toBe(2);
    expect(propScale({ hips: Number.NaN, width: 0.5 })).toBe(1);
  });

  it("reads the size from the character: the hips' height above her floor, and the width of her body", () => {
    const hips = new THREE.Object3D();
    hips.position.set(0, 0.823, 0);
    const scene = new THREE.Group();
    scene.add(hips);
    scene.updateMatrixWorld(true);
    const vrm = { scene, humanoid: { getRawBoneNode: (name: string) => (name === "hips" ? hips : null) } };
    const bounds = { min: { x: -0.26, y: -0.01, z: -0.2 }, max: { x: 0.26, y: 1.47, z: 0.2 } };
    const size = measureCharacter(vrm as never, bounds);
    expect(size.hips).toBeCloseTo(0.823, 6);
    expect(size.width).toBeCloseTo(0.52, 6);
    // No hips bone: a share of her height.
    const noHips = { scene, humanoid: { getRawBoneNode: () => null } };
    expect(measureCharacter(noHips as never, bounds).hips).toBeCloseTo(0.57 * 1.48, 6);
  });
});
