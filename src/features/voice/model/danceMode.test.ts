// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { DANCE_CLIPS, DANCE_DURATIONS } from "./gestures";
import { TRACK_DURATIONS, danceClipPaths, danceTracks, planDanceSet } from "./danceMode";

describe("danceMode", () => {
  it("picks the Watchman music tracks and all 13 dance clips", () => {
    const sounds = [
      "/s/laugh-girl.mp3",
      "/s/Watchman-short.mp3",
      "/s/Watchman-full-2.mp3",
      "/s/giggle-female.mp3",
    ];
    expect(danceTracks(sounds)).toEqual(["/s/Watchman-full-2.mp3", "/s/Watchman-short.mp3"]);

    const clips = [...DANCE_CLIPS.map((c) => `/c/${c}.vrma`), "/c/idle_breathe.vrma", "/c/talk_base.vrma"];
    expect(danceClipPaths(clips)).toHaveLength(DANCE_CLIPS.length);
  });

  it("mixes multiple dance clips to match each music track's exact duration without immediate repeats", () => {
    const paths = DANCE_CLIPS.map((clip) => `/c/${clip}.vrma`);
    for (const [track, sec] of Object.entries(TRACK_DURATIONS)) {
      const cues = planDanceSet(sec, paths);
      expect(cues.length, track).toBeGreaterThanOrEqual(2);
      const total = cues.reduce((sum, cue) => sum + cue.durationMs, 0);
      expect(total, track).toBe(Math.round(sec * 1000));
      for (let i = 1; i < cues.length; i++) {
        expect(cues[i]!.path).not.toBe(cues[i - 1]!.path);
      }
    }
  });

  it("caps long 3-minute routines so even a single song mixes several dances", () => {
    const paths = ["/c/catch_catch_stand.vrma", "/c/catch_catch_floor.vrma", "/c/go_wild.vrma", "/c/hack.vrma"];
    const cues = planDanceSet(165.16, paths);
    expect(cues.length).toBeGreaterThanOrEqual(5);
    expect(cues.every((cue) => cue.durationMs <= 45_000)).toBe(true);
    expect(Object.keys(DANCE_DURATIONS)).toHaveLength(13);
  });
});
