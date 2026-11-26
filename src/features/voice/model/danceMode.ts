// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { fileLabel } from "./avatar";
import { DANCE_CLIP_SET, DANCE_DURATIONS } from "./gestures";

const fileClipName = (path: string) => fileLabel(path).toLowerCase();

/*
 * Dance mode ("dance entertainment"): pairs Watchman's bundled music tracks
 * with the full library of dance animations, slicing longer routines and
 * fitting transitions to match each song's length without repeating back-to-back.
 */

/** Measured durations (seconds) of the bundled dance music tracks. */
export const TRACK_DURATIONS: Readonly<Record<string, number>> = {
  "watchman-full-1": 141.08,
  "watchman-full-2": 165.16,
  "watchman-full-3": 174.77,
  "watchman-full-4": 163.55,
  "watchman-short": 53.7,
  "watchman-short-2": 47.68,
};

/** Target phrase length bounds (seconds) when mixing dances inside a song. */
const MIN_DANCE_SLICE_SEC = 10;
const MAX_DANCE_SLICE_SEC = 32;
const SHORT_SONG_SEC = 70;
const LONG_SONG_CAP_SEC = 180;

export type DanceCue = {
  /** Path to the .vrma clip on disk / bundle. */
  path: string;
  /** How long this dance plays before cross-fading to the next clip (ms). */
  durationMs: number;
};

/** True when a sound file path is one of the dance music tracks (`Watchman-*`). */
export function isDanceTrackPath(path: string): boolean {
  return fileClipName(path).startsWith("watchman-");
}

/** Filters bundled/user sound paths down to the dance music tracks, sorted by name. */
export function danceTracks(soundPaths: readonly string[]): string[] {
  return soundPaths.filter(isDanceTrackPath).sort((a, b) => a.localeCompare(b));
}

/** Filters loaded clip paths down to the dance animations. */
export function danceClipPaths(clipPaths: readonly string[]): string[] {
  return clipPaths.filter((path) => DANCE_CLIP_SET.has(fileClipName(path)));
}

/** Best known duration in seconds for a music track path. */
export function trackDurationSec(path: string, decodedDurationSec?: number): number {
  if (typeof decodedDurationSec === "number" && decodedDurationSec > 1) return decodedDurationSec;
  return TRACK_DURATIONS[fileClipName(path)] ?? 60;
}

/** Preferred phrase length in seconds for a single dance clip inside a track mix. */
function segmentSecondsFor(clipName: string, trackSec: number): number {
  const natural = DANCE_DURATIONS[clipName] ?? 20;
  // Looping short phrases (dancing = 1.1s, dance_groove = 8s) hold for a full musical phrase.
  if (natural < MIN_DANCE_SLICE_SEC) return Math.min(20, Math.max(12, Math.round(natural * 2)));
  // Very long full-song choreography (catch_catch_* = 180s) shares time with the rest of the mix.
  if (natural > MAX_DANCE_SLICE_SEC) {
    return trackSec <= SHORT_SONG_SEC ? 22 : Math.min(34, natural);
  }
  return trackSec <= SHORT_SONG_SEC ? Math.min(24, natural) : natural;
}

/**
 * Builds a non-repeating shuffled order of `items` so every entry is played
 * before any item appears again, avoiding an immediate repeat after `avoidLast`.
 */
export function shuffleDeck<T>(items: readonly T[], avoidLast?: T, random: () => number = Math.random): T[] {
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  if (avoidLast !== undefined && pool.length > 1 && pool[0] === avoidLast) {
    const swap = 1 + Math.floor(random() * (pool.length - 1));
    [pool[0], pool[swap]] = [pool[swap]!, pool[0]!];
  }
  return pool;
}

/**
 * Plans a sequence of dance clips whose durations sum to `trackSec * 1000`
 * (capped cleanly to `LONG_SONG_CAP_SEC` per pass if a custom track is longer).
 * `recent` is mutated in-place (optional) so back-to-back songs keep rotating
 * through previously unplayed dances instead of restarting from clip #1.
 */
export function planDanceSet(
  trackSec: number,
  clipPaths: readonly string[],
  options: { avoidFirst?: string; random?: () => number } = {},
): DanceCue[] {
  if (!clipPaths.length || trackSec <= 0) return [];
  const totalMs = Math.max(1000, Math.round(Math.min(LONG_SONG_CAP_SEC, trackSec) * 1000));
  const random = options.random ?? Math.random;
  let deck = shuffleDeck(clipPaths, options.avoidFirst, random);
  let cursor = 0;
  let lastPath = options.avoidFirst;

  const drawNext = (): string => {
    if (cursor >= deck.length) {
      deck = shuffleDeck(clipPaths, lastPath, random);
      cursor = 0;
    }
    const next = deck[cursor++]!;
    lastPath = next;
    return next;
  };

  const cues: DanceCue[] = [];
  let elapsedMs = 0;
  while (elapsedMs < totalMs) {
    const remainingMs = totalMs - elapsedMs;
    // Never leave a tiny orphan sliver at the end of the song: fold short tail into previous cue.
    if (cues.length > 0 && remainingMs < MIN_DANCE_SLICE_SEC * 1000) {
      cues[cues.length - 1]!.durationMs += remainingMs;
      break;
    }
    const path = drawNext();
    const rawMs = Math.round(segmentSecondsFor(fileClipName(path), trackSec) * 1000);
    const durationMs = remainingMs <= rawMs + 4000 ? remainingMs : rawMs;
    cues.push({ path, durationMs });
    elapsedMs += durationMs;
  }
  return cues;
}
