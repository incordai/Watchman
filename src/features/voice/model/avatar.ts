// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { WorkState } from "../ui/blob/WorkBlob";
import type { FsEntry } from "../../../platform/tauri/fs";
import type { BundledVoice } from "./bundledVoice";

/*
 * Who stands in voice mode: a VRoid character (.vrm) moving to animation
 * clips (.vrma), or the blob. With nothing chosen it is the character and the
 * clips Watchman ships (model/bundledVoice.ts: rin and the owner's 24 clips;
 * `voiceSources`). Nothing here names a file or a folder: the owner adds
 * folders and files in Settings › Voice (ui/VoicePage.tsx), whose clips join
 * the bundled ones (`withBundledClips`), and may pick another character;
 * every clip found plays on its own (`pickClip`,
 * `clipRotation`), the livelier ones while it talks and the calmer ones while
 * it thinks, judged by how much the clip moves the arms (`armMotion`), never
 * by its name. Choosing a clip per pose is an advanced option, off by default.
 * Local only: the files stay where they are, and nothing is uploaded.
 *
 * Read by ui/avatar/VoiceAvatar.tsx, which VoiceMode.tsx (the voice panel and
 * its pill) and the floating bar's minibar/ui/BarVoice.tsx draw. Kept on this
 * machine, in localStorage, which the floating bar's window shares: the bar
 * hears a change through the `storage` event.
 */

export type AvatarKind = "blob" | "vroid";

/** The poses a clip is chosen for. */
export type ClipRole = "idle" | "listening" | "thinking" | "talking";

export interface AvatarPreferences {
  kind: AvatarKind;
  /** Folders whose .vrm and .vrma files are offered. */
  folders: string[];
  /** Single files added on their own. */
  files: string[];
  /** The .vrm shown, by path; "" for the bundled one (model/bundledVoice.ts). */
  character: string;
}

const KEY = "watchman.voice.avatar";
const CHANGE_EVENT = "watchman:voice-avatar";

/** Nothing chosen: the living 3D Expressive Uma (Half-Human ↔ Blob). */
export const DEFAULT_AVATAR: AvatarPreferences = {
  kind: "blob",
  folders: [],
  files: [],
  character: "",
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
  // A clip per pose (`customClips`, `clips`), saved while that setting was
  // offered, is read as nothing: the clips choose themselves, by the moment
  // and the reply's words (model/gestures.ts; the owner, 2026-11-01).
  return {
    // Living 3D Expressive Uma (Half-Human ↔ Blob) by default; VRoid when explicitly chosen.
    kind: saved.kind === "vroid" ? "vroid" : "blob",
    folders: strings(saved.folders),
    files: strings(saved.files),
    character: typeof saved.character === "string" ? saved.character : "",
  };
}

const MIGRATED_3D_BLOB_KEY = "watchman.voice.avatar.expressive3d.v1";

function readRaw(): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    // One-time upgrade for existing installs still holding the old default VRoid with no custom VRM files:
    // switches default Uma to the new living 3D Expressive Blob (users can still pick VRoid in Settings).
    if (raw && !localStorage.getItem(MIGRATED_3D_BLOB_KEY)) {
      localStorage.setItem(MIGRATED_3D_BLOB_KEY, "1");
      const parsed = parseAvatarPreferences(raw);
      if (parsed.kind === "vroid" && !parsed.character && parsed.folders.length === 0 && parsed.files.length === 0) {
        const upgraded = JSON.stringify({ ...parsed, kind: "blob" });
        localStorage.setItem(KEY, upgraded);
        return upgraded;
      }
    }
    return raw;
  } catch {
    return null;
  }
}

export const loadAvatarPreferences = (): AvatarPreferences => parseAvatarPreferences(readRaw());

/** The saved value as a string: a stable snapshot for `useSyncExternalStore`. */
export const avatarSnapshot = (): string => readRaw() ?? "";

export function saveAvatarPreferences(next: AvatarPreferences) {
  try {
    localStorage.setItem(MIGRATED_3D_BLOB_KEY, "1");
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
    if (event.key === null || event.key === KEY || event.key === SIZE_KEY) listener();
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

/**
 * Whether asking for a clip can leave the action playing as it is
 * (ui/avatar/VrmAvatar.tsx `play`): only the same clip, asked to loop, that is
 * already looping. A clip that last played once and ended holds its last
 * frame, so asking for it as a loop must start it again, or the figure froze
 * after a gesture that is also a loop clip ("waiting": an idle stage, and a
 * working and calm loop; the review, 2026-10-31). A gesture always restarts.
 */
export function keepsPlaying(sameClip: boolean, once: boolean, looping: boolean): boolean {
  return sameClip && !once && looping;
}

/** The bones whose turning makes a clip lively: arms and hands are what read as gesturing. */
export const ARM_BONES: readonly string[] = [
  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
];

/** A rotation track as a clip holds it: key times, and a quaternion (x, y, z, w) per key. */
export type RotationTrack = { times: ArrayLike<number>; values: ArrayLike<number> };

/**
 * How much a clip moves the arms and hands: the angle each such bone turns
 * from key to key, summed over the bones, per second of clip (radians per
 * second). Read from the clip's own data (a VRMAnimation's humanoid rotation
 * tracks), so a clip is judged by what it does, never by what it is called.
 */
export function armMotion(rotation: ReadonlyMap<string, RotationTrack>, duration: number): number {
  let turned = 0;
  for (const bone of ARM_BONES) {
    const track = rotation.get(bone);
    if (!track) continue;
    const { values } = track;
    for (let i = 4; i + 3 < values.length; i += 4) {
      const dot =
        values[i - 4]! * values[i]! +
        values[i - 3]! * values[i + 1]! +
        values[i - 2]! * values[i + 2]! +
        values[i - 1]! * values[i + 3]!;
      // The angle between two orientations; |dot| as q and -q are the same turn.
      turned += 2 * Math.acos(Math.min(1, Math.abs(dot)));
    }
  }
  return duration > 0 ? turned / duration : 0;
}

/** A clip found in the owner's folders, and how much it moves (`armMotion`). */
export type ScoredClip = { path: string; motion: number };

/** The clips a pose chooses from: the livelier half to talk, the calmer half to think, any of them otherwise. */
export function clipPool(role: ClipRole, clips: readonly ScoredClip[]): ScoredClip[] {
  if (clips.length <= 1 || role === "idle" || role === "listening") return [...clips];
  const ranked = [...clips].sort((a, b) => a.motion - b.motion || a.path.localeCompare(b.path));
  const half = Math.ceil(ranked.length / 2);
  return role === "talking" ? ranked.slice(ranked.length - half) : ranked.slice(0, half);
}

/** The next clip for `role`: from its pool, not the one just played when there is another; "" with none (it stands). */
export function pickClip(role: ClipRole, clips: readonly ScoredClip[], previous: string, random: () => number = Math.random): string {
  const pool = clipPool(role, clips);
  if (pool.length === 0) return "";
  const fresh = pool.length > 1 ? pool.filter((clip) => clip.path !== previous) : pool;
  return fresh[Math.min(fresh.length - 1, Math.floor(random() * fresh.length))]!.path;
}

/**
 * How long a clip plays before the next, in ms (vidol's rotation): 5 to 14
 * seconds while idle or listening, 5 to 9 while talking, and slower, 12 to
 * 20, while thinking.
 */
export const ROTATION_MS: Record<ClipRole, readonly [number, number]> = {
  idle: [5000, 14000],
  listening: [5000, 14000],
  talking: [5000, 9000],
  thinking: [12000, 20000],
};

/**
 * How long `talking` holds across brief silences between sentences before falling
 * back to `thinking`, so sentence gaps do not thrash `talk_base` ↔ laptop clips.
 */
export const TALK_PAUSE_HOLD_MS = 1800;

/**
 * Least dwell on a phase-driven clip before `recheck()` switches for a new tool phase,
 * stopping rapid Read → Edit → Test loops from swapping clips every second.
 */
export const THINKING_PHASE_HOLD_MS = 8000;

export function rotationDelay(role: ClipRole, random: () => number = Math.random): number {
  const [least, most] = ROTATION_MS[role];
  return least + (most - least) * random();
}

/**
 * Plays the owner's clips on its own: a clip for the pose now (`setRole`),
 * then another after `rotationDelay`, until `stop`. One clip loops; none
 * plays "" (the character stands). `clips` is read at each change, so clips
 * still loading join as they arrive.
 *
 * When `idleClips` is supplied, every active clip alternates with a rotating
 * idle pose (`animation 1 -> idle pose 1 -> animation 2 -> idle pose 2`), and
 * both pools cycle through every clip without repeating until exhausted.
 *
 * `key` names what the pool depends on besides the pose (the agent's work phase, while it
 * thinks); `recheck` picks again when it changed since the last pick, respecting `minHoldMs`
 * so quick tool bursts wait in the current pose until a real dwell has passed.
 */
function drawClipFromBag(params: {
  role: ClipRole;
  current: string;
  pool: readonly ScoredClip[];
  bag: Set<string>;
  preferFirst: boolean;
  uniform: boolean;
  random: () => number;
}): string {
  const { role, current, pool, bag, preferFirst, uniform, random } = params;
  const allowed = uniform ? [...pool] : clipPool(role, pool);
  if (!allowed.length) return "";
  if (preferFirst && allowed[0] && allowed[0].path !== current && !bag.has(allowed[0].path)) {
    bag.add(allowed[0].path);
    return allowed[0].path;
  }
  let fresh = allowed.filter((clip) => clip.path !== current && !bag.has(clip.path));
  if (!fresh.length) {
    bag.clear();
    fresh = allowed.filter((clip) => clip.path !== current);
  }
  const candidates = fresh.length ? fresh : allowed;
  const chosen = uniform
    ? candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))]!.path
    : pickClip(role, candidates, current, random);
  if (chosen) bag.add(chosen);
  return chosen;
}

function nextClipRotationDelay(
  role: ClipRole,
  clips: readonly ScoredClip[],
  idles: readonly ScoredClip[],
  onIdleTurn: boolean,
  random: () => number,
): number | null {
  if (role === "talking" || (clipPool(role, clips).length <= 1 && idles.length <= 1)) return null;
  if (!onIdleTurn && idles.length > 0 && role === "thinking") {
    return Math.min(rotationDelay(role, random), 9000);
  }
  return rotationDelay(role, random);
}

function holdRemainingMs(minHoldMs: number, now: () => number, lastChangedAt: number): number {
  if (minHoldMs <= 0) return 0;
  return Math.max(0, minHoldMs - (now() - lastChangedAt));
}

function pickRotationStep(params: {
  role: ClipRole;
  current: string;
  clips: readonly ScoredClip[];
  idles: readonly ScoredClip[];
  seen: Set<string>;
  idleSeen: Set<string>;
  onIdleTurn: boolean;
  keyChanged: boolean;
  uniform: boolean;
  random: () => number;
}): { chosen: string; nextOnIdleTurn: boolean } {
  const { role, current, clips, idles, seen, idleSeen, onIdleTurn, keyChanged, uniform, random } = params;
  const useIdle = onIdleTurn && idles.length > 0;
  const chosen = drawClipFromBag({
    role,
    current,
    pool: useIdle ? idles : clips,
    bag: useIdle ? idleSeen : seen,
    preferFirst: !useIdle && keyChanged,
    uniform,
    random,
  });
  const nextOnIdleTurn = idles.length > 0 && role !== "talking" ? !useIdle : false;
  return { chosen, nextOnIdleTurn };
}

export function clipRotation(options: {
  clips: () => readonly ScoredClip[];
  play: (path: string) => void;
  random?: () => number;
  key?: (role: ClipRole) => string;
  idleClips?: () => readonly ScoredClip[];
  minHoldMs?: number;
  now?: () => number;
}) {
  const random = options.random ?? Math.random;
  const now = options.now ?? (() => Date.now());
  const minHoldMs = options.minHoldMs ?? 0;
  let role: ClipRole = "idle";
  let current = "";
  let running = false;
  let pickedFor = "";
  let onIdleTurn = false;
  let lastChangedAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  const seen = new Set<string>();
  const idleSeen = new Set<string>();

  const next = () => {
    clearTimeout(timer);
    clearTimeout(holdTimer);
    timer = undefined;
    holdTimer = undefined;
    running = true;
    const nextKey = options.key?.(role) ?? "";
    const keyChanged = nextKey !== pickedFor;
    pickedFor = nextKey;
    const clips = options.clips();
    const idles = options.idleClips?.() ?? [];
    const { chosen, nextOnIdleTurn } = pickRotationStep({
      role,
      current,
      clips,
      idles,
      seen,
      idleSeen,
      onIdleTurn,
      keyChanged,
      uniform: Boolean(options.idleClips),
      random,
    });
    if (chosen !== current || !chosen) {
      options.play(chosen);
      lastChangedAt = now();
    }
    current = chosen;
    onIdleTurn = nextOnIdleTurn;
    const delay = nextClipRotationDelay(role, clips, idles, onIdleTurn, random);
    if (delay !== null) timer = setTimeout(next, delay);
  };

  const recheck = () => {
    if (!running || (options.key?.(role) ?? "") === pickedFor) return;
    const remaining = holdRemainingMs(minHoldMs, now, lastChangedAt);
    if (remaining > 0) {
      clearTimeout(holdTimer);
      holdTimer = setTimeout(recheck, remaining);
      return;
    }
    onIdleTurn = false;
    next();
  };

  return {
    setRole(nextRole: ClipRole) {
      if (running && nextRole === role) return;
      role = nextRole;
      onIdleTurn = false;
      next();
    },
    refresh: () => next(),
    resumeAfterGesture() {
      onIdleTurn = Boolean(options.idleClips?.().length);
      next();
    },
    recheck,
    stop() {
      clearTimeout(timer);
      clearTimeout(holdTimer);
      timer = undefined;
      holdTimer = undefined;
      running = false;
      onIdleTurn = false;
      current = "";
    },
  };
}

/** A figure's space, px (ui/VoiceStage.tsx): its width and height, and the blob's size inside it. */
export type StageSize = { width: number; height: number; blob: number };

/**
 * How big voice mode's figure stands, the character or the blob alike (the
 * owner, 2026-10-30: "add a size in settings: large, extra large"), as the
 * pets' sizes are kept (terminal/arcade/pets.ts `PET_SIZES`): one table, by
 * id. Each place keeps its own base space (VoiceMode.tsx's panel, BarVoice.tsx's
 * floating bar) and scales it by this (`scaleStage`).
 *
 * Every size 20 % bigger than at first, and Extra large the default (the owner, 2026-11-11:
 * "extra large 20 % bigger, and so on down to the small; by default extra large, both pets and
 * voice characters"; terminal/arcade/pets.ts `PET_SIZES` moved the same way).
 */
export const AVATAR_SIZES = [
  { id: "small", label: "Small", scale: 1.2 },
  { id: "medium", label: "Medium", scale: 1.56 },
  { id: "large", label: "Large", scale: 1.98 },
  { id: "extra-large", label: "Extra large", scale: 2.4 },
] as const;
export type AvatarSize = (typeof AVATAR_SIZES)[number];

const SIZE_KEY = "watchman.voice.avatarSize";
/** Extra large until the owner picks another (2026-11-11). */
const DEFAULT_SIZE: AvatarSize = AVATAR_SIZES[3];

export function loadAvatarSize(): AvatarSize {
  let id: string | null = null;
  try {
    id = localStorage.getItem(SIZE_KEY);
  } catch {
    // Storage unavailable: the default size.
  }
  return AVATAR_SIZES.find((size) => size.id === id) ?? DEFAULT_SIZE;
}

export function saveAvatarSize(id: string) {
  if (!AVATAR_SIZES.some((size) => size.id === id)) return;
  try {
    localStorage.setItem(SIZE_KEY, id);
  } catch {
    // Storage unavailable: the choice lasts for this run only.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * `base` (a place's Small space) at `scale`, whole pixels; no taller than
 * `room` when given, shrunk evenly to fit it, so a large figure in a small
 * window keeps its shape and its feet on the bar. Small shrinks too, when
 * the room above the chat box is short (a short window, a long draft growing
 * the box: the head went up into the title bar; the review, 2026-10-31),
 * down to `MIN_STAGE_SCALE`; with less room than that (`stageFits`) the
 * figure isn't shown on the box at all, only its bar (VoiceMode.tsx).
 */
export function scaleStage(base: StageSize, scale: number, room = Infinity): StageSize {
  const by = Math.max(MIN_STAGE_SCALE, Math.min(scale, room / base.height));
  return {
    width: Math.round(base.width * by),
    height: Math.round(base.height * by),
    blob: Math.round(base.blob * by),
  };
}

/** The least a figure is shrunk to fit its room: half its Small size; below that it would be too small to read. */
export const MIN_STAGE_SCALE = 0.5;

/** Whether `base`'s figure can stand in `room` at all, at `MIN_STAGE_SCALE` or larger. */
export const stageFits = (base: StageSize, room: number) => room >= base.height * MIN_STAGE_SCALE;

/** A character's bounds, in metres: the box its meshes fill standing at rest. */
export type Bounds = { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };

/** Room over the head, for a clip that raises the arms; and under the feet, so the soles show. */
const HEADROOM = 0.1;
const FOOTROOM = 0.01;
/** The least width kept in view, as a share of the height, for a clip that swings the arms out. */
const MIN_WIDTH = 0.62;

/**
 * Where the camera stands to show the whole character, head to feet, never
 * cut: far enough that the height (with headroom) and the width both fit the
 * view, and aimed so the feet rest on the view's bottom edge, where voice
 * mode's bar is. From the character's own bounds, so a tall or small model
 * fits alike. `fov` is the vertical field of view in degrees.
 */
export function fullBodyView(bounds: Bounds, aspect: number, fov: number) {
  const { min, max } = bounds;
  const height = Math.max(0.01, max.y - min.y);
  const width = Math.max(max.x - min.x, height * MIN_WIDTH);
  const tan = Math.tan((fov * Math.PI) / 360);
  const tall = (height * (1 + HEADROOM + FOOTROOM)) / 2 / tan;
  const wide = width / 2 / (tan * Math.max(0.05, aspect));
  const distance = Math.max(tall, wide);
  const shown = 2 * distance * tan;
  const centre = { x: (min.x + max.x) / 2, z: (min.z + max.z) / 2 };
  const lookY = min.y - height * FOOTROOM + shown / 2;
  return {
    position: { x: centre.x, y: lookY, z: centre.z + distance },
    target: { x: centre.x, y: lookY, z: centre.z },
    /** The lowest and highest heights in view, at the character's depth. */
    bottom: lookY - shown / 2,
    top: lookY + shown / 2,
  };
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

/** The most of the owner's own clips loaded (VrmAvatar.tsx): each is parsed and kept in memory. */
export const MAX_OWN_CLIPS = 40;

/**
 * The clips voice mode plays: the owner's own (from their folders and files),
 * once each and up to `MAX_OWN_CLIPS`, then the bundled ones (model/
 * bundledVoice.ts) beside them. A bundled clip whose name the owner also has
 * is left out, so the owner's own plays for that name (gestures.ts finds a
 * clip by its name, the first of a name).
 */
export function withBundledClips(own: readonly string[], bundled: readonly string[]): string[] {
  const mine = [...new Set(own.filter(isClipFile))].sort().slice(0, MAX_OWN_CLIPS);
  const names = new Set(mine.map((path) => fileLabel(path).toLowerCase()));
  return [...mine, ...bundled.filter((path) => isClipFile(path) && !names.has(fileLabel(path).toLowerCase()))];
}

/** What voice mode draws: the character, where the owner's clips are, and the bundled clips. */
export type VoiceSources = { character: string; folders: string[]; files: string[]; bundledClips: string[] };

/**
 * What voice mode draws for `prefs`, with `bundled` the character and clips
 * Watchman ships (null while they are looked up, or where there are none):
 * the owner's chosen character, else the bundled one; the owner's folders and
 * files, and the bundled clips beside them. Null for the blob: chosen, or no
 * character to show.
 */
export function voiceSources(prefs: AvatarPreferences, bundled: BundledVoice | null): VoiceSources | null {
  if (prefs.kind !== "vroid") return null;
  const character = prefs.character || bundled?.character || "";
  if (!character) return null;
  return { character, folders: prefs.folders, files: prefs.files, bundledClips: bundled?.clips ?? [] };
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
