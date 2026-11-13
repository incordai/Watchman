// The props the owner's pack clips use (vrmProps.ts), as the pack's README places them.
import { describe, expect, it } from "vitest";
import { SCENE_CLIPS } from "../../model/gestures";
import { WORK_LOOPS } from "../../model/workGestures";
import * as THREE from "three";
import { fullBodyView } from "../../model/avatar";
import { FOV } from "./vrmView";
import {
  DESK_LAPTOP_Z,
  DESK_WIDTH,
  DESK_WIDTH_MARGIN,
  PROPS_FOR,
  REF_HIPS_HEIGHT,
  deskWidthFor,
  fitProps,
  measureCharacter,
  propScale,
  propsForClip,
} from "./vrmProps";

describe("the pack's props", () => {
  it("puts the desk set under the desk clips, pushing the laptop back while she dozes", () => {
    expect(propsForClip("/r/voice/clips/desk_typing.vrma")).toEqual([{ prop: "desk" }]);
    expect(propsForClip("C:\\r\\voice\\clips\\Desk_Thinking.vrma")).toEqual([{ prop: "desk" }]);
    const sleepy = propsForClip("/r/desk_sleepy.vrma")[0];
    expect(sleepy).toEqual({ prop: "desk", laptopZ: 0.68 });
    expect(sleepy?.prop === "desk" && sleepy.laptopZ! > DESK_LAPTOP_Z).toBe(true);
  });

  it("gives the floor laptop clip its laptop, the cross-legged one its cushion, and the phone clip a phone", () => {
    expect(propsForClip("/r/floor_laptop.vrma")).toEqual([{ prop: "lapLaptop" }]);
    expect(propsForClip("/r/floor_crosslegged.vrma")).toEqual([{ prop: "cushion" }]);
    expect(propsForClip("/r/phone_scroll.vrma")).toEqual([{ prop: "phone" }]);
  });

  it("shows nothing for a standing clip, or with none playing", () => {
    expect(propsForClip("/r/wave_hello.vrma")).toEqual([]);
    expect(propsForClip("/r/floor_hug_knees.vrma")).toEqual([]);
    expect(propsForClip(null)).toEqual([]);
  });

  it("names only the pack's own clips, and every work loop that sits at a desk or holds something has its prop", () => {
    for (const clip of Object.keys(PROPS_FOR)) expect(SCENE_CLIPS.has(clip), clip).toBe(true);
    for (const clip of ["desk_typing", "desk_thinking", "floor_laptop", "phone_scroll"]) {
      expect(Object.values(WORK_LOOPS)).toContain(clip);
      expect(PROPS_FOR[clip]?.length, clip).toBeGreaterThan(0);
    }
  });
});

// The props are sized to the character (the owner, 2026-11-13: the desk was far too long and hid
// her). A body is described by two numbers, its hips' height and its width, as measureCharacter
// reads them; the pack's own reference is the character the clips were made on.
describe("the props are sized to the character", () => {
  const reference = { hips: REF_HIPS_HEIGHT, width: 0.5 };
  const tall = { hips: 1.1, width: 0.62 };
  const short = { hips: 0.62, width: 0.34 };

  /** The desk set as the pack draws it: a 1.1 m top, a chair, and a laptop 0.34 m wide. */
  function drawnDesk() {
    const desk = new THREE.Group();
    const set = new THREE.Group();
    desk.add(set);
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d));
      mesh.position.set(x, y, z);
      return mesh;
    };
    const top = box(1.1, 0.03, 0.6, 0, 0.735, 0.55);
    set.add(top);
    set.add(box(0.46, 0.05, 0.44, 0, 0.445, -0.06));
    const laptop = new THREE.Group();
    laptop.name = "Laptop";
    laptop.position.set(0, 0.75, 0.43);
    laptop.add(box(0.34, 0.02, 0.24, 0, 0, 0));
    set.add(laptop);
    return { desk, top, laptop };
  }

  function fitted(size: { hips: number; width: number }) {
    const parts = drawnDesk();
    const scale = propScale(size);
    fitProps({ desk: parts.desk, deskLaptop: parts.laptop, cushion: null, lapLaptop: null, phone: new THREE.Group() }, scale);
    parts.desk.updateMatrixWorld(true);
    return { ...parts, scale };
  }

  const width = (object: THREE.Object3D) => {
    const box = new THREE.Box3().setFromObject(object);
    return box.max.x - box.min.x;
  };

  it("scales by the character's measured hips height against the one the props were drawn for", () => {
    expect(propScale(reference).size).toBeCloseTo(1, 6);
    expect(propScale({ hips: 0.823, width: 0.9 }).size).toBeCloseTo(0.823 / REF_HIPS_HEIGHT, 6);
    expect(propScale({ hips: 0.5, width: 0.9 }).size).not.toBe(propScale({ hips: 0.8, width: 0.9 }).size);
  });

  it("gives a tall character and a short one props in proportion to them", () => {
    expect(propScale(tall).size / propScale(short).size).toBeCloseTo(tall.hips / short.hips, 6);
    // Seat, desk top and the laptop's place follow, as the clip puts her hips by the same ratio.
    const big = fitted(tall);
    const small = fitted(short);
    const topOf = (parts: ReturnType<typeof fitted>) => new THREE.Box3().setFromObject(parts.desk).max.y;
    expect(topOf(big) / topOf(small)).toBeCloseTo(tall.hips / short.hips, 4);
  });

  it("never makes the desk wider than the body by more than the margin", () => {
    for (const size of [reference, tall, short, { hips: 0.9, width: 0.3 }, { hips: 1.4, width: 0.5 }, { hips: 0.4, width: 0.9 }]) {
      const { top, scale } = fitted(size);
      const cap = size.width * (1 + DESK_WIDTH_MARGIN);
      // The width the code sets is checked in full double precision: it is never over the cap.
      expect(deskWidthFor(scale), JSON.stringify(size)).toBeLessThanOrEqual(cap + 1e-12);
      // The drawn box is measured from mesh vertices, which are 32-bit floats. Where the cap binds the
      // desk is clamped to exactly the cap (propScale: desk = width * (1 + margin) / DESK_WIDTH, times
      // DESK_WIDTH), so the box can read over it by float32 rounding only: 1e-6 allows that (it read
      // 1.4e-8 over at 0.65 m) and nothing like a desk that is really too wide.
      const across = width(top);
      expect(across, JSON.stringify(size)).toBeLessThanOrEqual(cap + 1e-6);
      expect(across).toBeCloseTo(deskWidthFor(scale), 6);
    }
    // The pack's own 1.1 m desk was wider than that body.
    expect(DESK_WIDTH).toBeGreaterThan(reference.width * (1 + DESK_WIDTH_MARGIN));
  });

  it("clamps the desk to exactly the cap where the body is narrow, and leaves it at the character's scale where the cap does not bind", () => {
    // Narrow body: the cap binds, and the desk is the cap itself, not a little under or over it.
    const narrow = { hips: REF_HIPS_HEIGHT, width: 0.4 };
    expect(deskWidthFor(propScale(narrow))).toBeCloseTo(narrow.width * (1 + DESK_WIDTH_MARGIN), 12);
    expect(propScale(narrow).desk).toBeLessThan(propScale(narrow).size);
    // Wide body: the cap is far off, so the desk is only scaled by her size, and well under the cap.
    const wide = { hips: 0.6, width: 1.5 };
    const scale = propScale(wide);
    expect(scale.desk).toBe(scale.size);
    expect(deskWidthFor(scale)).toBeCloseTo(DESK_WIDTH * (0.6 / REF_HIPS_HEIGHT), 12);
    expect(deskWidthFor(scale)).toBeLessThan(wide.width * (1 + DESK_WIDTH_MARGIN) - 1);
    expect(width(fitted(wide).top)).toBeCloseTo(deskWidthFor(scale), 6);
  });

  it("keeps the desk's laptop at the character's own scale, whatever the desk's width", () => {
    for (const size of [reference, tall, short]) {
      const { laptop, scale } = fitted(size);
      expect(width(laptop)).toBeCloseTo(0.34 * scale.size, 6);
    }
  });

  it("sizes the cushion, the lap laptop (and where it sits) and the phone the same way", () => {
    const cushion = new THREE.Group();
    const lap = new THREE.Group();
    const phone = new THREE.Group();
    fitProps({ desk: null, deskLaptop: null, cushion, lapLaptop: lap, phone }, propScale(short));
    const s = propScale(short).size;
    expect(cushion.scale.x).toBeCloseTo(s, 6);
    expect(lap.scale.y).toBeCloseTo(s, 6);
    expect(lap.position.z).toBeCloseTo(0.27 * s, 6);
    expect(phone.scale.z).toBeCloseTo(s, 6);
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

  it("keeps the whole character in view, head and shoulders included, with the desk lower than her shoulders", () => {
    for (const size of [reference, tall, short]) {
      const height = size.hips / 0.557;
      const bounds = { min: { x: -size.width / 2, y: 0, z: -0.2 }, max: { x: size.width / 2, y: height, z: 0.2 } };
      const view = fullBodyView(bounds, 1, FOV);
      expect(view.top).toBeGreaterThanOrEqual(height);
      expect(view.bottom).toBeLessThanOrEqual(0);
      // The head top and the shoulders (about 0.77 of her height) are inside what the camera shows.
      const shoulders = height * 0.77;
      expect(view.top).toBeGreaterThan(shoulders);
      // The desk top sits below them, and the laptop's lid (0.99 m up as drawn) reaches no higher than
      // her standing shoulders, so neither can reach her face.
      const scale = propScale(size);
      expect(0.75 * scale.size).toBeLessThan(shoulders);
      expect(0.99 * scale.size).toBeLessThanOrEqual(shoulders + 0.05);
      expect(deskWidthFor(scale)).toBeLessThanOrEqual(view.top - view.bottom);
    }
  });
});
