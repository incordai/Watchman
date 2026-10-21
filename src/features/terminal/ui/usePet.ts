import { useEffect, useSyncExternalStore } from "react";
import { allPets, loadPet, PETS, subscribePet, type Pet } from "../arcade/pets";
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
    // A pet picked from the gallery shows once the list is read; Kai until then.
    refreshDownloadedPets().catch(() => undefined);
  }, []);
  return allPets().find((pet) => pet.id === id) ?? PETS[0]!;
}
