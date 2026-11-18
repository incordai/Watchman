// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PETS,
  PET_CHANGE_EVENT,
  allPets,
  loadPet,
  loadPetSize,
  petPx,
  petSheetStyle,
  savePet,
  savePetSize,
  setDownloadedPets,
  subscribePet,
} from "./pets";
import { KAI_ATLAS } from "./spritePet";

let kept: Map<string, string>;
const events = new EventTarget();

beforeEach(() => {
  kept = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
  vi.stubGlobal("window", events);
});
afterEach(() => vi.unstubAllGlobals());

describe("pets", () => {
  it("starts with Ravi, and falls back to him when the stored pet is gone", () => {
    expect(loadPet().id).toBe("ravi");
    kept.set("watchman.pet", "retired-pet");
    expect(loadPet().id).toBe("ravi");
  });

  // Ravi replaced Kai as the built-in pet (the owner, 2026-10-27).
  it("gives Ravi to an owner whose saved choice is the retired Kai", () => {
    kept.set("watchman.pet", "kai");
    expect(loadPet().id).toBe("ravi");
  });

  it("keeps a picked pet and tells the screens drawing it", () => {
    const heard = vi.fn();
    const off = subscribePet(heard);
    savePet("ravi");
    off();
    expect(kept.get("watchman.pet")).toBe("ravi");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("ignores a pet that is not on the list", () => {
    const heard = vi.fn();
    events.addEventListener(PET_CHANGE_EVENT, heard);
    savePet("ghost");
    events.removeEventListener(PET_CHANGE_EVENT, heard);
    expect(kept.has("watchman.pet")).toBe(false);
    expect(heard).not.toHaveBeenCalled();
  });

  it("adds the pets downloaded from the gallery after Ravi, pickable, and drops them when removed", () => {
    const usagi = { id: "usagi", name: "Usagi", description: "a bunny", sheetUrl: "asset://pets/usagi/spritesheet.webp" };
    const heard = vi.fn();
    const off = subscribePet(heard);
    // One claiming Ravi's id never replaces him.
    setDownloadedPets([usagi, { ...usagi, id: "ravi", name: "Fake Ravi" }]);
    expect(allPets().map((pet) => pet.name)).toEqual(["Ravi", "Usagi"]);
    expect(allPets()).toBe(allPets());
    savePet("usagi");
    expect(loadPet().id).toBe("usagi");
    setDownloadedPets([]);
    off();
    expect(allPets()).toEqual(PETS);
    expect(loadPet().id).toBe("ravi");
    expect(heard).toHaveBeenCalledTimes(3);
  });

  // SPEC CHANGED 2026-11-11 by the owner ("extra large 20 % bigger, and so on down to the
  // small; by default extra large"): every size is 20 % bigger and Extra large is the default.
  it("draws the pet at the owner's size: Extra large unless they chose another", () => {
    expect(loadPetSize().id).toBe("extra-large");
    expect(petPx(43)).toBe(103);
    savePetSize("normal");
    expect(petPx(43)).toBe(67);
    savePetSize("large");
    expect(petPx(43)).toBe(85);
    savePetSize("giant");
    expect(loadPetSize().id).toBe("large");
    kept.clear();
    expect(loadPetSize().id).toBe("extra-large");
  });

  it("draws each pet from its own sheet, which ships with the app", () => {
    for (const pet of PETS) {
      expect(petSheetStyle(pet).backgroundImage).toBe(`url(${pet.sheetUrl})`);
      const file = pet.sheetUrl.replace(/^.*\/sprites\//, "sprites/");
      expect(existsSync(join(process.cwd(), "public", file))).toBe(true);
    }
  });

  // A sheet off the grid still loads, and every frame then shows the wrong
  // cut of it: freehand art must go through `scripts/sprites/pack_pet.py`.
  it("ships each pet's sheet as the 8 x 9 atlas of 192 x 208 frames", () => {
    for (const pet of PETS) {
      const file = pet.sheetUrl.replace(/^.*\/sprites\//, "sprites/");
      expect(webpSize(readFileSync(join(process.cwd(), "public", file))), pet.id).toEqual({
        width: KAI_ATLAS.columns * KAI_ATLAS.frameWidth,
        height: KAI_ATLAS.rows * KAI_ATLAS.frameHeight,
      });
    }
  });
});

/** A WebP's canvas size from its header (RIFF, then a VP8X, VP8L or VP8 chunk). */
function webpSize(bytes: Buffer) {
  const chunk = bytes.toString("ascii", 12, 16);
  if (chunk === "VP8X") {
    return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  }
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
}
