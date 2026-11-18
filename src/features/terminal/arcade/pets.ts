// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { BUILT_IN_SHEET_URL, KAI_SHEET_STYLE } from "./spritePet";

/**
 * The pets the owner can pick in Settings › Appearance › Pet. Every pet's
 * sheet is laid out like Kai's (`spritePet.ts` `KAI_ATLAS` and
 * `KAI_ANIMATIONS`: the same grid, one animation per row in the same order),
 * so the same frames and timings play any of them. To add one, put its sheet
 * and `pet.json` under `public/sprites/<id>/` and list it here.
 *
 * Read by `ui/KaiSprite.tsx` (the break strip and the code puzzle), the
 * composer's runner (`sessions/ui/ComposerRunner.tsx`), the floating bar's
 * pet (`minibar/ui/BarPet.tsx`) and the picker (`settings/ui/PetPicker.tsx`),
 * through `ui/usePet.ts`.
 */
export type Pet = {
  id: string;
  name: string;
  /** One line for the picker. */
  description: string;
  sheetUrl: string;
};

/**
 * The pets Watchman ships: Ravi alone, who replaced Kai (the owner,
 * 2026-10-27). A choice saved as "kai" is no longer listed, so `loadPet`
 * gives Ravi. Others come from the pet gallery, by choice (`petGallery.ts`).
 */
export const PETS: readonly Pet[] = [
  {
    id: "ravi",
    name: "Ravi",
    description: "Watchman's martial-arts hero and developer at Incord AI Ravikash.",
    sheetUrl: BUILT_IN_SHEET_URL,
  },
];

/**
 * Every pet the owner can pick: Watchman's own, then those downloaded to this
 * machine from the gallery (`petGallery.ts` `refreshDownloadedPets`). One list
 * until the downloads change, so a store can hold it.
 */
let all: readonly Pet[] = PETS;

export function allPets(): readonly Pet[] {
  return all;
}

/** Replaces the downloaded pets, telling everything that shows a pet. */
export function setDownloadedPets(pets: readonly Pet[]) {
  all = [...PETS, ...pets.filter((pet) => !PETS.some((own) => own.id === pet.id))];
  window.dispatchEvent(new Event(PET_CHANGE_EVENT));
}

const KEY = "watchman.pet";
export const PET_CHANGE_EVENT = "watchman:pet-change";

/** The chosen pet; the first one when none was chosen or the chosen one is gone. */
export function loadPet(): Pet {
  let id: string | null = null;
  try {
    id = localStorage.getItem(KEY);
  } catch {
    // Storage unavailable: the default pet.
  }
  return allPets().find((pet) => pet.id === id) ?? PETS[0]!;
}

export function savePet(id: string) {
  if (!allPets().some((pet) => pet.id === id)) return;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Storage unavailable: the choice lasts for this run only.
  }
  window.dispatchEvent(new Event(PET_CHANGE_EVENT));
}

export function subscribePet(listener: () => void) {
  window.addEventListener(PET_CHANGE_EVENT, listener);
  return () => window.removeEventListener(PET_CHANGE_EVENT, listener);
}

/**
 * How big the pet is drawn, the owner's choice in Settings › Pet: every place
 * that shows it multiplies its size by `scale` — the code puzzle and the break
 * strip, the runner and its jump game (`sessions/model/composerRunner.ts`
 * `applyPetSize`, which its hitboxes and jumps follow), all at once.
 *
 * Normal is the size Large used to be, and Large and Extra large go bigger
 * (the owner, 2026-10-26: "make the normal the large size we have, and add
 * more size in large and extra large"). The ids are unchanged, so a saved
 * choice still loads.
 *
 * Every size 20 % bigger again, and Extra large the default (the owner, 2026-11-11: "extra
 * large 20 % bigger, and so on down to the small; by default extra large, both pets and voice
 * characters"; voice mode's `AVATAR_SIZES` moved the same way).
 */
export const PET_SIZES = [
  { id: "normal", label: "Normal", scale: 1.56 },
  { id: "large", label: "Large", scale: 1.98 },
  { id: "extra-large", label: "Extra large", scale: 2.4 },
] as const;
export type PetSize = (typeof PET_SIZES)[number];

const SIZE_KEY = "watchman.petSize";
/** Extra large until the owner picks another (2026-11-11). */
const DEFAULT_SIZE: PetSize = PET_SIZES[2];

export function loadPetSize(): PetSize {
  let id: string | null = null;
  try {
    id = localStorage.getItem(SIZE_KEY);
  } catch {
    // Storage unavailable: the default size.
  }
  return PET_SIZES.find((size) => size.id === id) ?? DEFAULT_SIZE;
}

export function savePetSize(id: string) {
  if (!PET_SIZES.some((size) => size.id === id)) return;
  try {
    localStorage.setItem(SIZE_KEY, id);
  } catch {
    // Storage unavailable: the choice lasts for this run only.
  }
  window.dispatchEvent(new Event(PET_CHANGE_EVENT));
}

/** `base` px at the owner's pet size. */
export const petPx = (base: number) => Math.round(base * loadPetSize().scale);

/** `KAI_SHEET_STYLE` with `pet`'s sheet: one frame fills the element, `kaiBackgroundPosition` picks it. */
export function petSheetStyle(pet: Pet) {
  return { ...KAI_SHEET_STYLE, backgroundImage: `url(${pet.sheetUrl})` };
}
