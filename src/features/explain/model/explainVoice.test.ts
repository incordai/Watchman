// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { voiceSentences } from "./explainVoice";

const clip = (duration: number) => ({ duration }) as AudioBuffer;

/*
 * THE VOICE IS THE ENGINE'S SPEECH MODEL (the owner, 2026-11-17): each sentence is made as its own clip, in the
 * owner's engine voice, and its length times its scene.
 */
describe("speaking an explanation", () => {
  // Fails if a sentence is not made as its own clip in the given voice, or its length is not the clip's.
  it("makes one clip per sentence in the engine voice, with its length", async () => {
    const make = vi.fn(async (text: string) => clip(text.length / 10));
    const spoken = await voiceSentences(["One two.", "Three four five."], "af_bella", make);
    expect(make.mock.calls).toEqual([["One two.", "af_bella"], ["Three four five.", "af_bella"]]);
    expect(spoken.map((s) => s.duration)).toEqual([0.8, 1.6]);
  });

  // Fails if one sentence the engine cannot speak stops the whole card (it is shown, with no audio).
  it("leaves a sentence the engine cannot speak without audio, and speaks the rest", async () => {
    const make = vi.fn(async (text: string) => {
      if (text.startsWith("Bad")) throw new Error("the engine could not speak (503)");
      return clip(1);
    });
    const spoken = await voiceSentences(["Good.", "Bad one."], "af_heart", make);
    expect(spoken.map((s) => s.duration)).toEqual([1, null]);
    expect(spoken[1].audio).toBeNull();
  });

  // Fails if replaying a card (or opening it again in the history) makes its audio again.
  it("makes each clip once for a voice", async () => {
    const make = vi.fn(async () => clip(2));
    await voiceSentences(["Kept once, shared."], "af_sky", make);
    await voiceSentences(["Kept once, shared."], "af_sky", make);
    expect(make).toHaveBeenCalledTimes(1);
  });
});
