import type { WorkState } from "../ui/blob/WorkBlob";
import type { FsEntry } from "../../../platform/tauri/fs";

/*
 * Who stands in voice mode: the blob (the default), or a VRoid character the
 * owner keeps on this computer (.vrm), moving to animation clips (.vrma) they
 * also keep. Nothing here names a file or a folder: the owner adds folders and
 * files in Settings › Voice (ui/VoicePage.tsx), and picks the character and a
 * clip for each of the states below from what those hold.
 *
 * Read by ui/avatar/VoiceAvatar.tsx, which VoiceMode.tsx (the voice panel and
 * its pill) and the floating bar's minibar/ui/BarVoice.tsx draw. Kept on this
 * machine, in localStorage, which the floating bar's window shares: the bar
 * hears a change through the `storage` event.
 */

export type AvatarKind = "blob" | "vroid";

/** The poses a clip is chosen for. */
export type ClipRole = "idle" | "listening" | "thinking" | "talking";
export const CLIP_ROLES: readonly ClipRole[] = ["idle", "listening", "thinking", "talking"];

export interface AvatarPreferences {
  kind: AvatarKind;
  /** Folders whose .vrm and .vrma files are offered. */
  folders: string[];
  /** Single files added on their own. */
  files: string[];
  /** The .vrm shown, by path; "" for none yet. */
  character: string;
  /** A .vrma per pose, by path; "" for none (the idle clip stands in). */
  clips: Record<ClipRole, string>;
}

const KEY = "watchman.voice.avatar";
const CHANGE_EVENT = "watchman:voice-avatar";

const NO_CLIPS: Record<ClipRole, string> = { idle: "", listening: "", thinking: "", talking: "" };

export const DEFAULT_AVATAR: AvatarPreferences = {
  kind: "blob",
  folders: [],
  files: [],
  character: "",
  clips: NO_CLIPS,
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];

/** The saved choice, with anything missing or malformed reading as the default. */
export function parseAvatarPreferences(raw: string | null): AvatarPreferences {
  if (!raw) return DEFAULT_AVATAR;
  let saved: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_AVATAR;
    saved = parsed as Record<string, unknown>;
  } catch {
    return DEFAULT_AVATAR;
  }
  const clips = (saved.clips && typeof saved.clips === "object" ? saved.clips : {}) as Record<string, unknown>;
  return {
    kind: saved.kind === "vroid" ? "vroid" : "blob",
    folders: strings(saved.folders),
    files: strings(saved.files),
    character: typeof saved.character === "string" ? saved.character : "",
    clips: Object.fromEntries(
      CLIP_ROLES.map((role) => [role, typeof clips[role] === "string" ? (clips[role] as string) : ""]),
    ) as Record<ClipRole, string>,
  };
}

function readRaw(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export const loadAvatarPreferences = (): AvatarPreferences => parseAvatarPreferences(readRaw());

/** The saved value as a string: a stable snapshot for `useSyncExternalStore`. */
export const avatarSnapshot = (): string => readRaw() ?? "";

export function saveAvatarPreferences(next: AvatarPreferences) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: the choice lasts for this run only.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function updateAvatarPreferences(change: (current: AvatarPreferences) => AvatarPreferences) {
  saveAvatarPreferences(change(loadAvatarPreferences()));
}

/** Calls `listener` on a change here, or in another of Watchman's windows (the floating bar). */
export function subscribeAvatarPreferences(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === KEY) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * The pose for the conversation's state, as voiceMode.ts names it: speaking
 * talks, thinking (and writing down what was said) thinks, listening listens;
 * muted, failed or stopped stands idle.
 */
export function clipRole(state: WorkState, muted: boolean): ClipRole {
  if (state === "running") return "talking";
  if (state === "thinking" || state === "writing") return "thinking";
  if (state === "idle") return muted ? "idle" : "listening";
  return "idle";
}

/** The clip to play for `role`: its own, else the idle one, else none (""). */
export function clipFor(role: ClipRole, clips: Record<ClipRole, string>): string {
  return clips[role] || clips.idle || "";
}

/** The least reply level drawn as voice, as BarVoice.tsx's wave. */
const QUIET = 0.04;
/** How far the mouth opens at most: wide open reads as shouting. */
const MOUTH_MAX = 0.75;
/** With no level heard this long while speaking, the voice is the system's (speech.ts can't hear it): the mouth moves on its own. */
export const UNHEARD_MS = 1200;

/**
 * How open the mouth is (the VRM "aa" expression, 0..1). While a reply is
 * spoken it follows the voice's level (speech.ts `speechLevel`), as vidol's
 * lip sync follows its audio's volume; when that level can't be heard (the
 * system's voice), it opens and closes at speaking pace instead. Shut while
 * the agent is not speaking.
 */
export function mouthOpen(input: { speaking: boolean; level: number; unheardMs: number; seconds: number }): number {
  if (!input.speaking) return 0;
  if (input.level >= QUIET) return Math.min(1, input.level * 1.4) * MOUTH_MAX;
  if (input.unheardMs < UNHEARD_MS) return 0;
  // Two rates beating, so the flap is uneven like syllables, never a metronome.
  const t = input.seconds;
  const flap = Math.abs(Math.sin(t * 9.5)) * (0.55 + 0.45 * Math.abs(Math.sin(t * 2.3)));
  return flap * MOUTH_MAX * 0.8;
}

export type AvatarFile = { path: string; label: string };

const extension = (path: string) => path.slice(path.lastIndexOf(".") + 1).toLowerCase();
export const isCharacterFile = (path: string) => extension(path) === "vrm";
export const isClipFile = (path: string) => extension(path) === "vrma";

/** A file's name without its folder or extension. */
export function fileLabel(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Splits found paths into characters and clips, each once, sorted by name. */
export function avatarFiles(paths: readonly string[]): { characters: AvatarFile[]; clips: AvatarFile[] } {
  const unique = [...new Set(paths)];
  const pick = (test: (path: string) => boolean) =>
    unique
      .filter(test)
      .map((path) => ({ path, label: fileLabel(path) }))
      .sort((a, b) => a.label.localeCompare(b.label) || a.path.localeCompare(b.path));
  return { characters: pick(isCharacterFile), clips: pick(isClipFile) };
}

/** How deep under an added folder files are looked for (a folder per character is common), and how many entries at most. */
const SCAN_DEPTH = 2;
const SCAN_LIMIT = 2000;

/**
 * The .vrm and .vrma files in `folder` and its subfolders, `SCAN_DEPTH` deep.
 * A folder that can't be read adds nothing.
 */
export async function scanAvatarFolder(
  folder: string,
  list: (path: string) => Promise<FsEntry[]>,
): Promise<string[]> {
  const found: string[] = [];
  let seen = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: FsEntry[];
    try {
      entries = await list(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++seen > SCAN_LIMIT) return;
      if (entry.isDir) {
        if (depth < SCAN_DEPTH) await walk(entry.path, depth + 1);
      } else if (isCharacterFile(entry.path) || isClipFile(entry.path)) {
        found.push(entry.path);
      }
    }
  };
  await walk(folder, 0);
  return found;
}
