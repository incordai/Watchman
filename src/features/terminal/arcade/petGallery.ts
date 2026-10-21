import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../../../platform/web/mode";
import { setDownloadedPets, type Pet } from "./pets";

/*
 * The optional pet gallery: a repository apart from Watchman, of third-party
 * pets each owner chooses to download to this machine
 * (`src-tauri/src/pets.rs`, `src-tauri/pet-gallery.json`). Watchman ships only
 * Kai. Shown by `settings/ui/PetPicker.tsx`; the downloaded pets join the
 * picker, the runner and the break strip through `pets.ts` `allPets`.
 */

/** A pet the gallery offers (`catalog.json`). */
export type GalleryPet = {
  id: string;
  displayName: string;
  description: string;
  bytes: number;
};

type InstalledPet = { id: string; displayName: string; description: string; sheetPath: string };

const asPet = (pet: InstalledPet): Pet => ({
  id: pet.id,
  name: pet.displayName,
  description: pet.description,
  sheetUrl: convertFileSrc(pet.sheetPath),
});

/** The gallery's pets. */
export const fetchPetGallery = () => invoke<GalleryPet[]>("pet_gallery");

/** Reads the pets downloaded to this machine into the pickable list. A phone has none of its own. */
export async function refreshDownloadedPets(): Promise<Pet[]> {
  if (isWebClient()) return [];
  const pets = (await invoke<InstalledPet[]>("pets_installed")).map(asPet);
  setDownloadedPets(pets);
  return pets;
}

/** Downloads `id`, checked against the gallery's catalog, and makes it pickable. */
export async function downloadPet(id: string): Promise<void> {
  await invoke("pet_install", { id });
  await refreshDownloadedPets();
}

/** Deletes a downloaded pet from this machine. */
export async function removePet(id: string): Promise<void> {
  await invoke("pet_remove", { id });
  await refreshDownloadedPets();
}
