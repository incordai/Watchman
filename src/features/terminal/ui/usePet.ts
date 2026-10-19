import { useSyncExternalStore } from "react";
import { PETS, loadPet, subscribePet, type Pet } from "../arcade/pets";

const petId = () => loadPet().id;

/** The pet the owner picked (`arcade/pets.ts`), kept up to date as they change it. */
export function usePet(): Pet {
  const id = useSyncExternalStore(subscribePet, petId, petId);
  return PETS.find((pet) => pet.id === id) ?? PETS[0]!;
}
