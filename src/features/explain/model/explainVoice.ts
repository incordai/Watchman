// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { prepareSpeech } from "../../voice/model/speech";

/*
 * THE EXPLANATION'S VOICE (the owner, 2026-11-17): the engine's speech model says each sentence, in the owner's
 * engine voice (Settings › Voice, `voicePreferences.ts` engineVoice), as its own clip, so each clip's length times
 * its scene (`explainCues.ts`). Made when the card is first played, then kept for this view, so a replay or the
 * same card opened again in the history plays at once. A sentence the engine cannot speak is left without audio:
 * the card still shows it, for a reading time.
 */

/** One sentence's clip and its length in seconds; both null when the engine could not make it. */
export interface SpokenSentence {
  audio: AudioBuffer | null;
  duration: number | null;
}

/** Makes one sentence's clip: the engine's speech, decoded (`speech.ts` prepareSpeech), or a stand-in in tests. */
export type MakeClip = (text: string, voice: string) => Promise<AudioBuffer>;

/** Clips made in this view, by voice and sentence. A failed one is dropped, so it is tried again next time. */
const clips = new Map<string, Promise<AudioBuffer>>();

/** Each sentence's clip, made in order (the engine speaks one at a time) or taken from those already made. */
export async function voiceSentences(
  sentences: readonly string[],
  voice: string,
  make: MakeClip = prepareSpeech,
): Promise<SpokenSentence[]> {
  const spoken: SpokenSentence[] = [];
  for (const text of sentences) {
    const key = `${voice}\u0000${text}`;
    let made = clips.get(key);
    if (!made) {
      made = make(text, voice);
      clips.set(key, made);
    }
    try {
      const audio = await made;
      spoken.push({ audio, duration: audio.duration });
    } catch {
      clips.delete(key);
      spoken.push({ audio: null, duration: null });
    }
  }
  return spoken;
}
