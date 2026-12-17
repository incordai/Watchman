// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { loadVoicePreferences, saveClipSounds, subscribeVoicePreferences } from "../model/voicePreferences";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { X } from "../../../shared/ui/icons";
import { Switch } from "../../memory/ui/Switch";
import { listDir, pickFiles, pickFolders } from "../../../platform/tauri/fs";
import {
  AVATAR_SIZES,
  avatarFiles,
  saveAvatarSize,
  scanAvatarFolder,
  updateAvatarPreferences,
  withBundledClips,
  type AvatarFile,
} from "../model/avatar";
import { BUNDLED_CHARACTER_LABEL, useBundledVoice } from "../model/bundledVoice";
import { creditFor, downloadedCharacters, pictureId } from "../model/characterDownloads";
import { useCharacterPictures, useOfferedCharacters, VoiceCharacterDownloads } from "./VoiceCharacterDownloads";
import { useAvatarPreferences, useAvatarSize, vroidSupported } from "./avatar/VoiceAvatar";
import {
  characterDescription,
  filesDescription,
  options,
  usableAvatarFiles,
  withFiles,
  withFolders,
  withoutPath,
} from "./voiceAvatarSettingModel";

const NO_CLIPS: string[] = [];
const clipSoundsOn = () => loadVoicePreferences().clipSounds;

type Row = ComponentType<{ label: string; description: string; children?: ReactNode }>;

const button =
  "h-7 shrink-0 rounded-md border border-content/15 px-3 text-[12px] text-content/80 hover:border-content/30 hover:bg-content/10 hover:text-content";

/**
 * The .vrm files in the owner's folders and added files, and the .vrma clips
 * there with the bundled ones beside them (model/avatar.ts
 * `withBundledClips`, as voice mode plays them), found again when any changes.
 * Called by `VoiceAvatarSetting`; calls `scanAvatarFolder`, `avatarFiles`,
 * `withBundledClips`.
 */
function useAvatarFiles(folders: string[], files: string[], bundledClips: string[]) {
  const [found, setFound] = useState<{ characters: AvatarFile[]; clips: AvatarFile[] }>({ characters: [], clips: [] });
  const key = JSON.stringify([folders, files, bundledClips]);
  useEffect(() => {
    let live = true;
    void Promise.all(folders.map((folder) => scanAvatarFolder(folder, listDir))).then((lists) => {
      if (!live) return;
      const own = [...lists.flat(), ...files];
      setFound({ characters: avatarFiles(own).characters, clips: avatarFiles(withBundledClips(own, bundledClips)).clips });
    });
    return () => {
      live = false;
    };
  }, [key]);
  return found;
}

/**
 * Settings › Voice › Voice avatar: a VRoid character, the one Watchman ships
 * (model/bundledVoice.ts), one downloaded here (VoiceCharacterDownloads.tsx)
 * or one from the owner's own files (model/avatar.ts), whose animations play
 * on their own; or the blob.
 * A clip per pose is an advanced choice, behind a closed disclosure and off
 * by default. `Row` is VoicePage.tsx's setting row.
 * Called by `VoicePage` (VoicePage.tsx); calls `VoiceAvatarKindRow`,
 * `VoiceAvatarSizeRow` and, for a VRoid character, `VoiceAvatarFilesRow`,
 * `VoiceCharacterRow`, `VoiceCharacterDownloads`, `ClipSoundsRow`.
 */
export function VoiceAvatarSetting({ Row }: { Row: Row }) {
  const prefs = useAvatarPreferences();
  const size = useAvatarSize();
  const bundled = useBundledVoice();
  const found = useAvatarFiles(prefs.folders, prefs.files, bundled?.clips ?? NO_CLIPS);
  const offered = useOfferedCharacters();
  const clipSounds = useSyncExternalStore(subscribeVoicePreferences, clipSoundsOn, clipSoundsOn);
  const characters = [...downloadedCharacters(offered.characters), ...found.characters];
  const credit = creditFor(offered.characters, prefs.character);
  const supported = vroidSupported();
  const vroid = prefs.kind === "vroid" && supported;

  return (
    <>
      <VoiceAvatarKindRow Row={Row} supported={supported} vroid={vroid} />
      {supported ? <VoiceAvatarSizeRow Row={Row} sizeId={size.id} /> : null}
      {vroid ? (
        <>
          <VoiceAvatarFilesRow Row={Row} paths={[...prefs.folders, ...prefs.files]} clipCount={found.clips.length} />
          <VoiceCharacterRow Row={Row} characters={characters} chosen={prefs.character} credit={credit} />
          <VoiceCharacterDownloads Row={Row} chosen={prefs.character} store={offered} />
          <ClipSoundsRow Row={Row} on={clipSounds} />
        </>
      ) : null}
    </>
  );
}

/**
 * The Voice avatar choice: the blob or a VRoid character (only the blob off the desktop).
 * Called by `VoiceAvatarSetting`; calls `updateAvatarPreferences`.
 */
function VoiceAvatarKindRow({ Row, supported, vroid }: { Row: Row; supported: boolean; vroid: boolean }) {
  return (
    <Row
      label="Voice avatar"
      description={
        supported
          ? "Default Uma: living 3D Expressive Avatar (morphs smoothly between Half-Human when active and calm 3D Blob when silent), or switch to a VRoid character."
          : "Living 3D Expressive Uma (Half-Human ↔ Blob)."
      }
    >
      <SearchableSelect
        variant="pill"
        align="end"
        label="Voice avatar"
        value={vroid ? "vroid" : "blob"}
        disabled={!supported}
        options={[
          { value: "blob", label: "3D Expressive Uma (Blob ↔ Human)" },
          { value: "vroid", label: "VRoid character" },
        ]}
        onChange={(value) => updateAvatarPreferences((p) => ({ ...p, kind: value === "vroid" ? "vroid" : "blob" }))}
      />
    </Row>
  );
}

/**
 * How big the character or blob stands.
 * Called by `VoiceAvatarSetting`; calls `saveAvatarSize`.
 */
function VoiceAvatarSizeRow({ Row, sizeId }: { Row: Row; sizeId: string }) {
  return (
    <Row
      label="Size"
      description="How big it stands, the character or the blob: in the voice panel and on the floating bar."
    >
      <SearchableSelect
        variant="pill"
        align="end"
        label="Size"
        value={sizeId}
        options={AVATAR_SIZES.map((choice) => ({ value: choice.id, label: choice.label }))}
        onChange={saveAvatarSize}
      />
    </Row>
  );
}

/**
 * The owner's folders and files of characters and clips: each removable, and
 * Add folder… / Add files… to pick more.
 * Called by `VoiceAvatarSetting`; calls `pickFolders`, `pickFiles`,
 * `updateAvatarPreferences` and the model's `withFolders`, `withFiles`, `withoutPath`.
 */
function VoiceAvatarFilesRow({ Row, paths, clipCount }: { Row: Row; paths: string[]; clipCount: number }) {
  const addFolders = async () => {
    const picked = await pickFolders("Folders with VRoid characters or clips");
    if (picked.length === 0) return;
    updateAvatarPreferences((p) => withFolders(p, picked));
  };
  const addFiles = async () => {
    const picked = (await pickFiles("VRoid characters (.vrm) or clips (.vrma)")) ?? [];
    const usable = usableAvatarFiles(picked);
    if (usable.length === 0) return;
    updateAvatarPreferences((p) => withFiles(p, usable));
  };
  const remove = (path: string) => updateAvatarPreferences((p) => withoutPath(p, path));

  return (
    <Row label="Your files" description={filesDescription(clipCount)}>
      <span className="flex flex-col items-end gap-1.5">
        {paths.map((path) => (
          <span key={path} className="flex max-w-[260px] items-center gap-1 text-[12px] text-content/70" title={path}>
            <span className="truncate">{path}</span>
            <button
              type="button"
              onClick={() => remove(path)}
              aria-label={`Remove ${path}`}
              className="grid size-5 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content"
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        <span className="flex gap-2">
          <button type="button" className={button} onClick={() => void addFolders()}>
            Add folder…
          </button>
          <button type="button" className={button} onClick={() => void addFiles()}>
            Add files…
          </button>
        </span>
      </span>
    </Row>
  );
}

/**
 * Which character stands: the built-in one, a downloaded one or one of the owner's.
 * Called by `VoiceAvatarSetting`; calls `options`, `characterDescription`,
 * `updateAvatarPreferences`.
 */
function VoiceCharacterRow({
  Row,
  characters,
  chosen,
  credit,
}: {
  Row: Row;
  characters: AvatarFile[];
  chosen: string;
  credit: string | null;
}) {
  const pictures = useCharacterPictures();
  const picture = pictures[pictureId(chosen)];
  return (
    <Row label="Character" description={characterDescription(credit)}>
      <span className="flex items-center gap-2.5">
        {picture ? <img src={picture} alt="" data-chosen-picture="" className="size-10 shrink-0 rounded-lg bg-content/5 object-cover" /> : null}
        <SearchableSelect
          variant="pill"
          align="end"
          label="Character"
          value={chosen}
          options={options(characters, chosen, BUNDLED_CHARACTER_LABEL)}
          onChange={(value) => updateAvatarPreferences((p) => ({ ...p, character: value }))}
        />
      </span>
    </Row>
  );
}

/**
 * Whether each animation plays its short sound.
 * Called by `VoiceAvatarSetting`; calls `saveClipSounds`.
 */
function ClipSoundsRow({ Row, on }: { Row: Row; on: boolean }) {
  return (
    <Row
      label="Sounds with animations"
      description="A short sound with each move, in the replies' voice: “yahoooo!” as it jumps, a laugh when something's funny. Never over a reply; still on while the microphone is muted."
    >
      <Switch label="Sounds with animations" on={on} onChange={saveClipSounds} />
    </Row>
  );
}
