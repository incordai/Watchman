// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sounds = vi.hoisted(() => ({ list: [] as string[] }));
const decodeSound = vi.hoisted(() => vi.fn());
const playEffect = vi.hoisted(() => vi.fn());

vi.mock("../../model/bundledVoice", () => ({ bundledVoice: async () => ({ sounds: sounds.list }) }));
vi.mock("../../model/speech", () => ({ decodeSound, playEffect }));
vi.mock("./vrmLoad", () => ({ bytesOf: async () => new Uint8Array([1]) }));

import { createDanceController } from "./vrmDance";

const TRACKS = ["/s/Watchman-short.mp3", "/s/Watchman-short-2.mp3"];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("dance mode's music and moves", () => {
  beforeEach(() => {
    sounds.list = [...TRACKS, "/s/click.mp3"];
    decodeSound.mockReset();
    playEffect.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("plays a track and starts a dance with it, and stops the music when stopped", async () => {
    const stopAudio = vi.fn();
    decodeSound.mockResolvedValue({ duration: 50 });
    playEffect.mockReturnValue({ done: new Promise(() => undefined), stop: stopAudio });
    const playClip = vi.fn();
    const dance = createDanceController({ danceClips: () => [], playClip });

    dance.start();
    await settle();
    expect(dance.active()).toBe(true);
    expect(playEffect).toHaveBeenCalledTimes(1);

    dance.stop();
    expect(dance.active()).toBe(false);
    expect(stopAudio).toHaveBeenCalled();
  });

  it("says there is no music when no track is bundled", async () => {
    sounds.list = ["/s/click.mp3"];
    const onEmpty = vi.fn();
    const dance = createDanceController({ danceClips: () => [], playClip: vi.fn() });

    dance.start(onEmpty);
    await settle();
    expect(onEmpty).toHaveBeenCalledTimes(1);
    expect(dance.active()).toBe(false);
  });

  // A broken sound file made it read and decode the same files forever.
  it("stops after every track failed once, and says there is no music", async () => {
    decodeSound.mockRejectedValue(new Error("bad file"));
    const onEmpty = vi.fn();
    const dance = createDanceController({ danceClips: () => [], playClip: vi.fn() });

    dance.start(onEmpty);
    for (let i = 0; i < 10; i += 1) await settle();
    expect(decodeSound).toHaveBeenCalledTimes(TRACKS.length);
    expect(onEmpty).toHaveBeenCalledTimes(1);
    expect(dance.active()).toBe(false);
    expect(playEffect).not.toHaveBeenCalled();
  });

  it("plays the next track when one fails", async () => {
    decodeSound.mockRejectedValueOnce(new Error("bad file")).mockResolvedValue({ duration: 50 });
    playEffect.mockReturnValue({ done: new Promise(() => undefined), stop: vi.fn() });
    const onEmpty = vi.fn();
    const dance = createDanceController({ danceClips: () => [], playClip: vi.fn() });

    dance.start(onEmpty);
    for (let i = 0; i < 10; i += 1) await settle();
    expect(playEffect).toHaveBeenCalledTimes(1);
    expect(onEmpty).not.toHaveBeenCalled();
    expect(dance.active()).toBe(true);
    dance.stop();
  });
});
