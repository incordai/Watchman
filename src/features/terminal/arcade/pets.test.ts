import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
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
  it("starts with Kai, and falls back to him when the stored pet is gone", () => {
    expect(loadPet().id).toBe("kai");
    kept.set("watchman.pet", "retired-pet");
    expect(loadPet().id).toBe("kai");
  });

  it("keeps a picked pet and tells the screens drawing it", () => {
    const heard = vi.fn();
    const off = subscribePet(heard);
    savePet("kai");
    off();
    expect(kept.get("watchman.pet")).toBe("kai");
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

  it("adds the pets downloaded from the gallery after Kai, pickable, and drops them when removed", () => {
    const usagi = { id: "usagi", name: "Usagi", description: "a bunny", sheetUrl: "asset://pets/usagi/spritesheet.webp" };
    const heard = vi.fn();
    const off = subscribePet(heard);
    // One claiming Kai's id never replaces him.
    setDownloadedPets([usagi, { ...usagi, id: "kai", name: "Fake Kai" }]);
    expect(allPets().map((pet) => pet.name)).toEqual(["Kai", "Usagi"]);
    expect(allPets()).toBe(allPets());
    savePet("usagi");
    expect(loadPet().id).toBe("usagi");
    setDownloadedPets([]);
    off();
    expect(allPets()).toEqual(PETS);
    expect(loadPet().id).toBe("kai");
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it("draws the pet at the owner's size: Large unless they chose another", () => {
    expect(loadPetSize().id).toBe("large");
    expect(petPx(43)).toBe(56);
    savePetSize("extra-large");
    expect(petPx(20)).toBe(32);
    savePetSize("normal");
    expect(petPx(43)).toBe(43);
    savePetSize("giant");
    expect(loadPetSize().id).toBe("normal");
  });

  it("draws each pet from its own sheet, which ships with the app", () => {
    for (const pet of PETS) {
      expect(petSheetStyle(pet).backgroundImage).toBe(`url(${pet.sheetUrl})`);
      const file = pet.sheetUrl.replace(/^.*\/sprites\//, "sprites/");
      expect(existsSync(join(process.cwd(), "public", file))).toBe(true);
    }
  });
});
