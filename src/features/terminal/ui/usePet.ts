import { useEffect, useSyncExternalStore } from "react";
import { allPets, loadPet, loadPetSize, PETS, subscribePet, type Pet, type PetSize } from "../arcade/pets";

/** The owner's pet size (Settings › Pet), kept up to date as they change it. */
export function usePetSize(): PetSize {
  return useSyncExternalStore(subscribePet, loadPetSize, loadPetSize);
}
import { refreshDownloadedPets } from "../arcade/petGallery";

const petId = () => loadPet().id;

/** The downloaded pets are read once a run, by the first thing that shows a pet. */
let readDownloaded = false;

/** The pet the owner picked (`arcade/pets.ts`), kept up to date as they change it. */
export function usePet(): Pet {
  const id = useSyncExternalStore(subscribePet, petId, petId);
  useEffect(() => {
    if (readDownloaded) return;
    readDownloaded = true;
    // A pet picked from the gallery shows once the list is read; Ravi until then.
    refreshDownloadedPets().catch(() => undefined);
  }, []);
  return allPets().find((pet) => pet.id === id) ?? PETS[0]!;
}
