// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { DRAWINGS } from "./deckDraw";
import { EXPLAIN_SCENES, paintScene, sceneById } from "./scenes";

/** A 2D context that accepts every call and every setting, so a scene's drawings can be run without a canvas. */
function fakeContext(): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get: (t, key) => (key in t ? t[key as string] : () => undefined),
    set: (t, key, value) => {
      t[key as string] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/*
 * WATCHMAN'S OWN SCENE LIBRARY (the owner, 2026-11-17): each scene tagged with what it means, drawn only with the
 * dot-art drawings, enough of them that explanations of ordinary questions find a fitting picture.
 */
describe("the scene library", () => {
  // Fails if two scenes share an id (a card in the history would show the wrong one) or one says nothing it means.
  it("has a unique id and a meaning for every scene", () => {
    const ids = EXPLAIN_SCENES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(40);
    for (const scene of EXPLAIN_SCENES) expect(scene.meaning.split(/\s+/).length, scene.id).toBeGreaterThanOrEqual(6);
  });

  // Fails if a scene names a drawing that does not exist, or one of its drawings throws when painted.
  it("draws every scene with the dot-art drawings only", () => {
    for (const scene of EXPLAIN_SCENES) {
      for (const [name] of scene.draw) expect(DRAWINGS, `${scene.id} names ${name}`).toHaveProperty(name);
      expect(() => paintScene(scene, fakeContext()), scene.id).not.toThrow();
    }
  });

  it("finds a scene by id, and an unknown id finds the first", () => {
    expect(sceneById("database").id).toBe("database");
    expect(sceneById("gone").id).toBe(EXPLAIN_SCENES[0].id);
  });
});
