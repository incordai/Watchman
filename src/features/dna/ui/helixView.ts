// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import type { CanvasTheme } from "../../memory/ui/network/themeColors";
import { createStageView } from "../../voice/ui/avatar/vrmView";
import { HELIX, helixBounds, helixPairs, helixStep, helixTurn } from "../model/dna";

/*
 * The DNA double helix in three.js (Settings › DNA; the owner, 2026-11-23). Loaded only when the page opens (DnaHelix.tsx
 * imports it), so three.js stays out of the Settings bundle. It stands on the voice character's own stage
 * (`createStageView`, vrmView.ts): the same see-through renderer, lights and camera, which frames the helix's bounds as it
 * frames a character. Two strands wind round the axis; each template field is one base pair between them, LIT in the theme's
 * accent when the field is filled and DIM in the text colour when it is not. Every colour comes from the theme
 * (`readCanvasTheme`), never a fixed one, and is read again when the theme changes (`setTheme`).
 */

export type HelixOptions = {
  /** One entry per base pair, top to bottom: whether that field is filled. */
  filled: readonly boolean[];
  /** Reduced motion: drawn once at rest, and again only when something on it changes. */
  still: boolean;
  theme: CanvasTheme;
  /** The base pair under the pointer, or null off every pair. */
  onHover: (index: number | null) => void;
};

export type HelixView = {
  /** The pair shown as chosen (hovered on the helix or focused in the list), or null for none. */
  setActive: (index: number | null) => void;
  setTheme: (theme: CanvasTheme) => void;
  dispose: () => void;
};

const STRAND_RADIUS = 0.035;
/** A rod's and a bead's radius at the full rise; a denser helix scales them with its step so neighbours never touch. */
const PAIR_RADIUS = 0.045;
const NODE_RADIUS = 0.075;

/** The ink colour (the theme's text colour) as three.js takes it. */
const ink = (theme: CanvasTheme) => new THREE.Color(`rgb(${theme.inkRgb})`);
const accent = (theme: CanvasTheme) => new THREE.Color(theme.accent);

/** A point on a strand at height `y` and angle `angle` round the axis. */
const at = (y: number, angle: number) => new THREE.Vector3(Math.cos(angle) * HELIX.radius, y, Math.sin(angle) * HELIX.radius);

export function createHelixView(canvas: HTMLCanvasElement, options: HelixOptions): HelixView {
  const count = options.filled.length;
  const bounds = helixBounds(count);
  const { renderer, scene, camera, observer } = createStageView(canvas, () => bounds);
  const helix = new THREE.Group();
  scene.add(helix);

  const pairs = helixPairs(count);
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  // The two strands: each a smooth tube through the ends of every pair, carried half a rise past the first and the last.
  const strandMaterial = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.55, roughness: 0.6 });
  materials.push(strandMaterial);
  // `t` is a pair's index, fractional between pairs, so each strand passes exactly through its end of every pair.
  const { rise, twist } = helixStep(count);
  const top = ((count - 1) * rise) / 2;
  const steps = Math.max(1, count - 1) * 8;
  for (const phase of [0, Math.PI]) {
    const points: THREE.Vector3[] = [];
    for (let step = -4; step <= steps + 4; step++) {
      const t = step / 8;
      points.push(at(top - t * rise, t * twist + phase));
    }
    const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), points.length * 4, STRAND_RADIUS, 8, false);
    geometries.push(tube);
    helix.add(new THREE.Mesh(tube, strandMaterial));
  }

  // The base pairs: a rod across the axis with a bead at each end, each pair its own material so one can light alone.
  const scale = rise / HELIX.rise;
  const rod = new THREE.CylinderGeometry(PAIR_RADIUS * Math.max(0.6, scale), PAIR_RADIUS * Math.max(0.6, scale), 1, 10);
  const bead = new THREE.SphereGeometry(NODE_RADIUS * Math.max(0.55, scale), 16, 12);
  geometries.push(rod, bead);
  const pairMaterials = pairs.map(() => new THREE.MeshStandardMaterial({ roughness: 0.45, transparent: true }));
  materials.push(...pairMaterials);
  const pickable: THREE.Object3D[] = [];
  pairs.forEach(({ y, angle }, index) => {
    const a = at(y, angle);
    const b = at(y, angle + Math.PI);
    const bar = new THREE.Mesh(rod, pairMaterials[index]);
    bar.position.copy(a).add(b).multiplyScalar(0.5);
    bar.scale.y = a.distanceTo(b);
    // The cylinder stands along Y; turn it to lie from one strand to the other.
    bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    const ends = [a, b].map((point) => {
      const end = new THREE.Mesh(bead, pairMaterials[index]);
      end.position.copy(point);
      return end;
    });
    for (const mesh of [bar, ...ends]) {
      mesh.userData.pair = index;
      pickable.push(mesh);
      helix.add(mesh);
    }
  });

  let theme = options.theme;
  let active: number | null = null;

  /** Every colour from the theme: a filled pair lit in the accent, an empty one dim, the chosen one brightest. */
  const paint = () => {
    strandMaterial.color.copy(ink(theme));
    pairMaterials.forEach((material, index) => {
      const on = options.filled[index];
      const chosen = index === active;
      material.color.copy(on ? accent(theme) : ink(theme));
      material.emissive.copy(on ? accent(theme) : ink(theme));
      material.emissiveIntensity = on ? (chosen ? 0.9 : 0.45) : chosen ? 0.35 : 0;
      material.opacity = on ? 1 : chosen ? 0.6 : 0.22;
    });
  };
  paint();

  // The turn: time runs only while the helix spins; it stops while the pointer rests on it, so a label can be read.
  let turned = 0;
  let last = 0;
  let resting = false;
  let frame = 0;
  const draw = (now = 0) => {
    if (!options.still && last && !resting) turned += (now - last) / 1000;
    last = now;
    helix.rotation.y = helixTurn(turned, options.still);
    renderer.render(scene, camera);
    if (!options.still) frame = requestAnimationFrame(draw);
  };
  const redraw = () => {
    if (options.still) draw();
  };
  draw();

  // A still helix draws again after the stage has fitted itself to a new size.
  const refit = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(redraw);
  refit?.observe(canvas);

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let hovered: number | null = null;
  const hover = (index: number | null) => {
    if (index === hovered) return;
    hovered = index;
    options.onHover(index);
  };
  const onMove = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return;
    pointer.set(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(pickable, false)[0];
    resting = true;
    hover(hit ? (hit.object.userData.pair as number) : null);
  };
  const onLeave = () => {
    resting = false;
    hover(null);
  };
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerleave", onLeave);

  return {
    setActive(index) {
      if (index === active) return;
      active = index;
      paint();
      redraw();
    },
    setTheme(next) {
      theme = next;
      paint();
      redraw();
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      refit?.disconnect();
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      renderer.dispose();
    },
  };
}
