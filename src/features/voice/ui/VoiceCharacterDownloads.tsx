// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { updateAvatarPreferences } from "../model/avatar";
import {
  characterPictures,
  characterSnapshot,
  downloadCharacter,
  refreshCharacters,
  removeCharacter,
  subscribeCharacters,
  type CharacterStore,
  type OfferedCharacter,
} from "../model/characterDownloads";

import gallery from "../../../../src-tauri/character-gallery.json";

type Row = ComponentType<{ label: string; description: string; children?: ReactNode }>;

/** The downloadable characters, read once Settings › Voice opens. */
export function useOfferedCharacters(): CharacterStore {
  const store = useSyncExternalStore(subscribeCharacters, characterSnapshot, characterSnapshot);
  useEffect(() => {
    void refreshCharacters()
      .then((problems) => {
        clearError("voice:characters");
        // A downloaded file that no longer matched Watchman's list was deleted: say so.
        if (problems.length)
          reportError("voice:characters", "A downloaded character was deleted", {
            say: "A downloaded character did not match its original and was deleted. Download it again.",
            details: problems.join("\n"),
          });
      })
      .catch((reason: unknown) =>
        reportError("voice:characters", "Couldn't read the downloaded characters", {
          say: "Your downloaded characters could not be loaded. Try again in a moment.",
          details: reasonText(reason),
        }),
      );
  }, []);
  return store;
}

const megabytes = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

/** Each character's picture by id (model/characterDownloads.ts `characterPictures`); empty until they come. */
export function useCharacterPictures(): Record<string, string> {
  const [pictures, setPictures] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    void characterPictures().then((found) => {
      if (live) setPictures(found);
    });
    return () => {
      live = false;
    };
  }, []);
  return pictures;
}

/** A character's picture, or a plain tile with its first letter while there is none. */
export function CharacterPicture({ src, label }: { src: string | undefined; label: string }) {
  return src ? (
    <img src={src} alt="" data-character-picture="" className="size-14 shrink-0 rounded-lg bg-content/5 object-cover" />
  ) : (
    <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-content/5 text-[16px] text-content/40">
      {label.slice(0, 1)}
    </span>
  );
}

function CharacterItem({
  character,
  picture,
  chosen,
  busy,
  onDownload,
  onRemove,
}: {
  character: OfferedCharacter;
  picture: string | undefined;
  chosen: string;
  busy: string | null;
  onDownload: (character: OfferedCharacter) => void;
  onRemove: (character: OfferedCharacter) => void;
}) {
  return (
    <li data-character={character.id} className="flex items-start gap-3">
      <CharacterPicture src={picture} label={character.label} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-content">
          {character.label}
          <span className="text-content/55">
            {" "}
            · “{character.name}” by {character.author}
          </span>
        </div>
        <div className="text-content/45">
          {character.licence}{" "}
          <button type="button" className="underline hover:text-content" onClick={() => void openUrl(character.licenceUrl)}>
            Licence
          </button>
        </div>
        {character.credit ? <div data-credit="" className="text-content/70">Credit: {character.credit}</div> : null}
      </div>
      {character.path ? (
        <span className="flex shrink-0 gap-1.5">
          <button
            type="button"
            className="btn btn-sm"
            disabled={character.path === chosen}
            onClick={() => updateAvatarPreferences((p) => ({ ...p, kind: "vroid", character: character.path! }))}
          >
            {character.path === chosen ? "In use" : "Use"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={busy !== null}
            onClick={() => onRemove(character)}
          >
            Remove
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="btn btn-sm shrink-0"
          disabled={busy !== null}
          onClick={() => onDownload(character)}
        >
          {busy === character.id ? "Downloading…" : `Download · ${megabytes(character.bytes)}`}
        </button>
      )}
    </li>
  );
}

/**
 * Settings › Voice › More characters: each character the character gallery
 * offers (src-tauri/character-gallery.json, through model/characterDownloads.ts),
 * with its name, author, licence and the credit its licence asks for; one
 * click downloads it, checked against the list before use, and chooses it.
 * `Row` is VoicePage.tsx's setting row; shown by VoiceAvatarSetting.tsx.
 */
export function VoiceCharacterDownloads({ Row, chosen, store }: { Row: Row; chosen: string; store: CharacterStore }) {
  const { characters, busy, galleryError } = store;
  const pictures = useCharacterPictures();

  const download = async (character: OfferedCharacter) => {
    try {
      const path = await downloadCharacter(character.id);
      clearError(`voice:character:${character.id}`);
      updateAvatarPreferences((p) => ({ ...p, kind: "vroid", character: path }));
    } catch (reason) {
      reportError(`voice:character:${character.id}`, `Couldn't download ${character.label}`, {
        say: `${character.label} was not downloaded. Check your internet connection, then try again.`,
        details: reasonText(reason),
      });
    }
  };
  const remove = async (character: OfferedCharacter) => {
    try {
      await removeCharacter(character.id);
      clearError(`voice:character:${character.id}`);
      // It stood in voice mode: the built-in character stands instead.
      updateAvatarPreferences((p) => (p.character === character.path ? { ...p, character: "" } : p));
    } catch (reason) {
      reportError(`voice:character:${character.id}`, `Couldn't remove ${character.label}`, {
        say: `${character.label} was not removed. Try again in a moment.`,
        details: reasonText(reason),
      });
    }
  };

  return (
    <Row
      label="More characters"
      description="Characters by other people, from a gallery apart from Watchman. Download one to choose it: each is checked against the gallery's list before it is used, and stays on this computer."
    >
      {characters === null ? (
        <span className="text-[12px] text-content/45">Loading…</span>
      ) : (
        <ul aria-label="More characters" className="flex w-full max-w-[420px] flex-col gap-2.5 text-[12px]">
          {galleryError ? (
            <li data-gallery-error="" className="text-content/55">
              The gallery couldn't be reached ({galleryError}).{" "}
              <button type="button" className="underline hover:text-content" onClick={() => void refreshCharacters()}>
                Try again
              </button>
            </li>
          ) : null}
          {characters.map((character) => (
            <CharacterItem
              key={character.id}
              character={character}
              picture={pictures[character.id]}
              chosen={chosen}
              busy={busy}
              onDownload={(c) => void download(c)}
              onRemove={(c) => void remove(c)}
            />
          ))}
          <li className="text-content/45">
            <button type="button" className="underline hover:text-content" onClick={() => void openUrl(gallery.repository)}>
              About the gallery
            </button>
          </li>
        </ul>
      )}
    </Row>
  );
}
