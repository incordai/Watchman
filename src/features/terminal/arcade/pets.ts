import { KAI_SHEET_STYLE, KAI_SHEET_URL } from "./spritePet";

/**
 * The pets the owner can pick in Settings › Appearance › Pet. Every pet's
 * sheet is laid out like Kai's (`spritePet.ts` `KAI_ATLAS` and
 * `KAI_ANIMATIONS`: the same grid, one animation per row in the same order),
 * so the same frames and timings play any of them. To add one, put its sheet
 * and `pet.json` under `public/sprites/<id>/` and list it here.
 *
 * Read by `ui/KaiSprite.tsx` (the break strip and the code puzzle), the
 * composer's runner (`sessions/ui/ComposerRunner.tsx`) and the picker
 * (`settings/ui/PetPicker.tsx`), through `ui/usePet.ts`.
 */
export type Pet = {
  id: string;
  name: string;
  /** One line for the picker. */
  description: string;
  sheetUrl: string;
};

export const PETS: readonly Pet[] = [
  {
    id: "kai",
    name: "Kai",
    description: "A martial-arts hero with the Watchwheel.",
    sheetUrl: KAI_SHEET_URL,
  },
];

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
  return PETS.find((pet) => pet.id === id) ?? PETS[0]!;
}

export function savePet(id: string) {
  if (!PETS.some((pet) => pet.id === id)) return;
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

/** `KAI_SHEET_STYLE` with `pet`'s sheet: one frame fills the element, `kaiBackgroundPosition` picks it. */
export function petSheetStyle(pet: Pet) {
  return { ...KAI_SHEET_STYLE, backgroundImage: `url(${pet.sheetUrl})` };
}
