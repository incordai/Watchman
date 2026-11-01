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
  CLIP_ROLES,
  fileLabel,
  isCharacterFile,
  isClipFile,
  scanAvatarFolder,
  updateAvatarPreferences,
  withBundledClips,
  type AvatarFile,
  type ClipRole,
} from "../model/avatar";
import { BUNDLED_CHARACTER_LABEL, useBundledVoice } from "../model/bundledVoice";
import { creditFor, downloadedCharacters } from "../model/characterDownloads";
import { useOfferedCharacters, VoiceCharacterDownloads } from "./VoiceCharacterDownloads";

const NO_CLIPS: string[] = [];
const clipSoundsOn = () => loadVoicePreferences().clipSounds;
import { useAvatarPreferences, useAvatarSize, vroidSupported } from "./avatar/VoiceAvatar";

type Row = ComponentType<{ label: string; description: string; children?: ReactNode }>;

const ROLE_TEXT: Record<ClipRole, { label: string; description: string }> = {
  idle: { label: "Idle clip", description: "Played while muted or stopped, and for any pose below left empty." },
  listening: { label: "Listening clip", description: "Played while it listens to you." },
  thinking: { label: "Thinking clip", description: "Played while it works on what you said." },
  talking: { label: "Talking clip", description: "Played while it speaks; the mouth follows the voice." },
};

const button =
  "h-7 shrink-0 rounded-md border border-content/15 px-3 text-[12px] text-content/80 hover:border-content/30 hover:bg-content/10 hover:text-content";

/**
 * The .vrm files in the owner's folders and added files, and the .vrma clips
 * there with the bundled ones beside them (model/avatar.ts
 * `withBundledClips`, as voice mode plays them), found again when any changes.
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

/** A chosen file stays offered even when its folder was taken off the list. */
function options(files: AvatarFile[], chosen: string, none: string) {
  const list = chosen && !files.some((file) => file.path === chosen) ? [...files, { path: chosen, label: fileLabel(chosen) }] : files;
  return [{ value: "", label: none }, ...list.map((file) => ({ value: file.path, label: file.label }))];
}

/**
 * Settings › Voice › Voice avatar: a VRoid character, the one Watchman ships
 * (model/bundledVoice.ts), one downloaded here (VoiceCharacterDownloads.tsx)
 * or one from the owner's own files (model/avatar.ts), whose animations play
 * on their own; or the blob.
 * A clip per pose is an advanced choice, behind a closed disclosure and off
 * by default. `Row` is VoicePage.tsx's setting row.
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
  /** The per-pose clips sit behind this, closed until opened. */
  const [advanced, setAdvanced] = useState(false);

  const addFolders = async () => {
    const picked = await pickFolders("Folders with VRoid characters or clips");
    if (picked.length === 0) return;
    updateAvatarPreferences((p) => ({ ...p, folders: [...new Set([...p.folders, ...picked])] }));
  };
  const addFiles = async () => {
    const picked = (await pickFiles("VRoid characters (.vrm) or clips (.vrma)")) ?? [];
    const usable = picked.filter((path) => isCharacterFile(path) || isClipFile(path));
    if (usable.length === 0) return;
    updateAvatarPreferences((p) => ({ ...p, files: [...new Set([...p.files, ...usable])] }));
  };
  const remove = (path: string) =>
    updateAvatarPreferences((p) => ({
      ...p,
      folders: p.folders.filter((folder) => folder !== path),
      files: p.files.filter((file) => file !== path),
    }));

  return (
    <>
      <Row
        label="Voice avatar"
        description={
          supported
            ? "What stands in voice mode: a VRoid character that moves and talks, or the blob."
            : "The phone and browser show the blob: characters are files on your computer."
        }
      >
        <SearchableSelect
          variant="pill"
          align="end"
          label="Voice avatar"
          value={vroid ? "vroid" : "blob"}
          disabled={!supported}
          options={[
            { value: "blob", label: "Blob" },
            { value: "vroid", label: "VRoid character" },
          ]}
          onChange={(value) => updateAvatarPreferences((p) => ({ ...p, kind: value === "vroid" ? "vroid" : "blob" }))}
        />
      </Row>
      {supported ? (
        <Row
          label="Size"
          description="How big it stands, the character or the blob: in the voice panel and on the floating bar."
        >
          <SearchableSelect
            variant="pill"
            align="end"
            label="Size"
            value={size.id}
            options={AVATAR_SIZES.map((choice) => ({ value: choice.id, label: choice.label }))}
            onChange={saveAvatarSize}
          />
        </Row>
      ) : null}
      {vroid ? (
        <>
          <Row
            label="Your files"
            description={`Folders holding .vrm characters and .vrma animations (their subfolders too), or single files, added to the ones built in. Every animation plays on its own${
              found.clips.length ? ` (${found.clips.length} in all)` : ""
            }. Your files stay on this computer and are never uploaded; use characters whose licence lets you.`}
          >
            <span className="flex flex-col items-end gap-1.5">
              {[...prefs.folders, ...prefs.files].map((path) => (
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
          <Row
            label="Character"
            description={`Which character stands in voice mode: the one built in, one downloaded below, or one of yours.${
              credit ? ` Credit: ${credit}` : ""
            }`}
          >
            <SearchableSelect
              variant="pill"
              align="end"
              label="Character"
              value={prefs.character}
              options={options(characters, prefs.character, BUNDLED_CHARACTER_LABEL)}
              onChange={(value) => updateAvatarPreferences((p) => ({ ...p, character: value }))}
            />
          </Row>
          <VoiceCharacterDownloads Row={Row} chosen={prefs.character} store={offered} />
          <Row
            label="Sounds with animations"
            description="A short sound with each move, in the replies' voice: “yeehaa!” as it jumps, a laugh when something's funny. Never over a reply; still on while the microphone is muted."
          >
            <Switch label="Sounds with animations" on={clipSounds} onChange={saveClipSounds} />
          </Row>
          <Row
            label="Advanced"
            description="Animations play on their own from every clip found above. Here you can choose a clip for each pose instead."
          >
            <button
              type="button"
              className={button}
              aria-expanded={advanced}
              onClick={() => setAdvanced((open) => !open)}
            >
              {advanced ? "Hide" : "Show"}
            </button>
          </Row>
          {advanced ? (
            <>
              <Row
                label="Choose a clip per pose"
                description="Off: the clips take turns, livelier ones while it talks and calmer ones while it thinks."
              >
                <Switch
                  label="Choose a clip per pose"
                  on={prefs.customClips}
                  onChange={(on) => updateAvatarPreferences((p) => ({ ...p, customClips: on }))}
                />
              </Row>
              {prefs.customClips
                ? CLIP_ROLES.map((role) => (
                    <Row key={role} label={ROLE_TEXT[role].label} description={ROLE_TEXT[role].description}>
                      <SearchableSelect
                        variant="pill"
                        align="end"
                        label={ROLE_TEXT[role].label}
                        value={prefs.clips[role]}
                        options={options(found.clips, prefs.clips[role], role === "idle" ? "Automatic" : "Same as idle")}
                        onChange={(value) => updateAvatarPreferences((p) => ({ ...p, clips: { ...p.clips, [role]: value } }))}
                      />
                    </Row>
                  ))
                : null}
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}
