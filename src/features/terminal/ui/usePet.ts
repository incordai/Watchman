// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import { allPets, loadPet, loadPetSize, PETS, subscribePet, type Pet, type PetSize } from "../arcade/pets";

/** The owner's pet size (Settings › Pet), kept up to date as they change it. */
export function usePetSize(): PetSize {
  return useSyncExternalStore(subscribePet, loadPetSize, loadPetSize);
}
import { refreshDownloadedPets, updateDownloadedPets } from "../arcade/petGallery";

const petId = () => loadPet().id;

/** The downloaded pets are read once a run, by the first thing that shows a pet. */
let readDownloaded = false;

/** The pet the owner picked (`arcade/pets.ts`), kept up to date as they change it. */
export function usePet(): Pet {
  const id = useSyncExternalStore(subscribePet, petId, petId);
  useEffect(() => {
    if (readDownloaded) return;
    readDownloaded = true;
    // A pet picked from the gallery shows once the list is read; Ravi until then. Then any
    // downloaded pet whose picture the gallery has changed is brought up to date (offline: next run).
    refreshDownloadedPets()
      .then(() => updateDownloadedPets())
      .catch(() => undefined);
  }, []);
  return allPets().find((pet) => pet.id === id) ?? PETS[0]!;
}
