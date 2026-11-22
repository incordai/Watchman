// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { allPets, PET_SIZES, savePet, savePetSize, subscribePet } from "../../terminal/arcade/pets";
import { downloadPet, fetchPetGallery, removePet, type GalleryPet } from "../../terminal/arcade/petGallery";
import { KaiSprite } from "../../terminal/ui/KaiSprite";
import { usePet, usePetSize } from "../../terminal/ui/usePet";
import { isWebClient } from "../../../platform/web/mode";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { playCue } from "../model/sounds";
import galleryConfig from "../../../../src-tauri/pet-gallery.json";

/**
 * Settings › Appearance › Pet: one card per pet (`terminal/arcade/pets.ts`
 * `allPets`), waving, with its name. The picked one runs above the chat box,
 * keeps the break strip company and helps with the code puzzle. Below them,
 * the optional pet gallery (`PetGallery`). Rendered by SettingsView.tsx
 * `AppearancePage`.
 */
export function PetPicker() {
  const picked = usePet();
  const pets = useSyncExternalStore(subscribePet, allPets, allPets);
  const size = usePetSize();
  return (
    <div className="flex flex-col items-end gap-3">
      <div role="radiogroup" aria-label="Pet size" className="flex items-center gap-1.5">
        <span className="mr-1 text-[12px] text-content/55" title="The runner above the chat box changes size the next time Watchman starts.">
          Size
        </span>
        {PET_SIZES.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={option.id === size.id}
            className={`btn btn-xs ${option.id === size.id ? "btn-primary" : "btn-ghost"}`}
            onClick={() => savePetSize(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Pet" className="flex flex-wrap justify-end gap-2">
        {pets.map((pet) => {
          const on = pet.id === picked.id;
          return (
            <button
              key={pet.id}
              type="button"
              role="radio"
              aria-checked={on}
              title={pet.description}
              onClick={() => {
                if (on) return;
                savePet(pet.id);
                playCue("switch");
              }}
              className={`flex w-20 flex-col items-center gap-1 rounded-lg border px-2 pt-2 pb-1.5 text-[12px] transition-colors ${
                on
                  ? "border-accent bg-accent/10 text-content"
                  : "border-content/15 text-content/70 hover:border-content/30 hover:bg-content/10 hover:text-content"
              }`}
            >
              <KaiSprite pet={pet} animation={on ? "wave" : "idle"} size={44} decorative />
              <span className="w-full truncate text-center">{pet.name}</span>
            </button>
          );
        })}
      </div>
      {isWebClient() ? null : <PetGallery installed={new Set(pets.map((pet) => pet.id))} pickedId={picked.id} />}
    </div>
  );
}

/**
 * The optional pets: a repository apart from Watchman, of third-party pets.
 * Nothing is fetched until the owner opens it; each pet is downloaded, to this
 * machine only, when they choose it.
 */
function PetGallery({ installed, pickedId }: { installed: ReadonlySet<string>; pickedId: string }) {
  const [open, setOpen] = useState(false);
  const [gallery, setGallery] = useState<GalleryPet[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!open || gallery) return;
    let live = true;
    fetchPetGallery()
      .then((pets) => {
        if (!live) return;
        setGallery(pets);
        clearError("pets:gallery");
      })
      .catch((reason: unknown) => {
        if (live)
          reportError("pets:gallery", "Couldn't load the pet gallery", {
            say: "The pet gallery could not be loaded. Check your internet connection, then try again.",
            details: reasonText(reason),
          });
      });
    return () => {
      live = false;
    };
  }, [open, gallery]);

  const act = async (id: string, run: () => Promise<void>, failure: string) => {
    setBusy(id);
    try {
      await run();
      clearError(`pets:${id}`);
    } catch (reason) {
      reportError(`pets:${id}`, failure, {
        say: "That did not work, so nothing was changed. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(null);
    }
  };

  if (!open) {
    return (
      <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>
        More pets…
      </button>
    );
  }
  return (
    <section aria-label="More pets" className="w-full max-w-[520px] rounded-lg border border-content/10 p-3 text-[12px]">
      <p className="text-content/70">
        These pets are third-party characters and likenesses from a separate repository, not part of Watchman and
        not owned or endorsed by Incord. They are fan-made, for personal use; you choose which to download, and
        they stay on this computer.{" "}
        <button type="button" className="underline hover:text-content" onClick={() => void openUrl(galleryConfig.repository)}>
          About the gallery
        </button>
      </p>
      {gallery === null ? (
        <p className="mt-3 text-content/45">Loading…</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-1.5">
          {gallery.map((pet) => {
            const have = installed.has(pet.id);
            return (
              <li key={pet.id} className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-content">{pet.displayName}</div>
                  <div className="truncate text-content/45" title={pet.description}>
                    {pet.description}
                  </div>
                </div>
                {have ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={busy !== null || pet.id === pickedId}
                    title={pet.id === pickedId ? "Pick another pet first" : undefined}
                    onClick={() => void act(pet.id, () => removePet(pet.id), `Couldn't remove ${pet.displayName}`)}
                  >
                    Remove
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy !== null}
                    onClick={() => void act(pet.id, () => downloadPet(pet.id), `Couldn't download ${pet.displayName}`)}
                  >
                    {busy === pet.id ? "Downloading…" : `Download · ${(pet.bytes / 1_048_576).toFixed(1)} MB`}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
