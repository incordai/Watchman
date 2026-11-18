// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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

type InstalledPet = { id: string; displayName: string; description: string; sheetPath: string; sha256?: string };

/**
 * A downloaded pet as the picker shows it. Its sheet's address carries the sheet's hash, so a
 * picture the gallery changed (`updateDownloadedPets`) is read anew, not from the webview's cache.
 */
export const asPet = (pet: InstalledPet): Pet => ({
  id: pet.id,
  name: pet.displayName,
  description: pet.description,
  sheetUrl: pet.sha256 ? `${convertFileSrc(pet.sheetPath)}?v=${pet.sha256.slice(0, 12)}` : convertFileSrc(pet.sheetPath),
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

/**
 * Brings each downloaded pet whose picture the gallery changed up to date (`pets_update`,
 * pets.rs), then reads the list again so the new picture shows; the names of those updated.
 * Called once a run by `usePet.ts`.
 */
export async function updateDownloadedPets(): Promise<string[]> {
  if (isWebClient()) return [];
  const updated = await invoke<string[]>("pets_update");
  if (updated.length) await refreshDownloadedPets();
  return updated;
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
