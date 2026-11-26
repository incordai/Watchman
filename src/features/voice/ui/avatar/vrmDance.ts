// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { bundledVoice } from "../../model/bundledVoice";
import { danceClipPaths, danceTracks, planDanceSet, shuffleDeck, trackDurationSec } from "../../model/danceMode";
import { decodeSound, playEffect } from "../../model/speech";
import { bytesOf } from "./vrmLoad";

/**
 * Coordinates music playback and dance choreography for Dance Mode ("dance entertainment"):
 * shuffles bundled music tracks (`Watchman-*`), fits mixed dance routines to each track's
 * exact length, and stops audio + timers immediately when stopped or disposed.
 */
export function createDanceController(options: {
  danceClips: () => readonly string[];
  playClip: (path: string) => void;
}) {
  let running = false;
  let generation = 0;
  let trackDeck: string[] = [];
  let trackCursor = 0;
  let lastTrack = "";
  let lastDance = "";
  let cueTimer: ReturnType<typeof setTimeout> | undefined;
  let audio: { done: Promise<void>; stop: () => void } | null = null;
  let onTrackError: (() => void) | undefined;

  const clearPlayback = () => {
    clearTimeout(cueTimer);
    cueTimer = undefined;
    audio?.stop();
    audio = null;
  };

  /** Tracks in a row that could not be read or decoded; a full round of them ends the dance as having no music. */
  let failedInRow = 0;
  let trackCount = 0;

  const nextTrack = async (): Promise<string | null> => {
    const bundled = await bundledVoice().catch(() => null);
    const tracks = danceTracks(bundled?.sounds ?? []);
    trackCount = tracks.length;
    if (!tracks.length) return null;
    if (trackCursor >= trackDeck.length) {
      trackDeck = shuffleDeck(tracks, lastTrack);
      trackCursor = 0;
    }
    const chosen = trackDeck[trackCursor++]!;
    lastTrack = chosen;
    return chosen;
  };

  const runTrack = async (gen: number) => {
    const trackPath = await nextTrack();
    if (!running || gen !== generation || !trackPath) {
      if (!trackPath) {
        running = false;
        onTrackError?.();
      }
      return;
    }
    let buffer: AudioBuffer;
    try {
      buffer = await decodeSound(await bytesOf(trackPath));
    } catch (error) {
      console.warn(`[dance] could not play ${trackPath}`, error);
      if (!running || gen !== generation) return;
      failedInRow += 1;
      // Every track failed once: stop as when there is no music, instead of reading the same broken files forever.
      if (failedInRow >= trackCount) {
        running = false;
        onTrackError?.();
        return;
      }
      void runTrack(gen);
      return;
    }
    if (!running || gen !== generation) return;
    failedInRow = 0;
    const clips = danceClipPaths(options.danceClips());
    const cues = planDanceSet(trackDurationSec(trackPath, buffer.duration), clips, { avoidFirst: lastDance });
    if (cues.length) lastDance = cues[cues.length - 1]!.path;

    const currentAudio = playEffect(buffer);
    audio = currentAudio;

    let cueIndex = 0;
    const advanceCue = () => {
      if (!running || gen !== generation || cueIndex >= cues.length) return;
      const cue = cues[cueIndex++]!;
      options.playClip(cue.path);
      if (cueIndex < cues.length) cueTimer = setTimeout(advanceCue, cue.durationMs);
    };
    advanceCue();

    void currentAudio.done.then(() => {
      if (!running || gen !== generation || audio !== currentAudio) return;
      clearTimeout(cueTimer);
      cueTimer = undefined;
      audio = null;
      void runTrack(gen);
    });
  };

  return {
    active: () => running,
    start(onEmpty?: () => void) {
      if (running) return;
      onTrackError = onEmpty;
      running = true;
      failedInRow = 0;
      generation += 1;
      clearPlayback();
      void runTrack(generation);
    },
    stop() {
      if (!running && !audio) return;
      running = false;
      generation += 1;
      clearPlayback();
    },
  };
}
