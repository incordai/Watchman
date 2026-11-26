// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { WorkState, BlobColours } from "../ui/blob/WorkBlob";
import type { DictationState } from "./dictation";

/*
 * What the voice mode (ui/VoiceMode.tsx) shows: the blob's state, its spoken
 * status and its colour, from the conversation's state. Kept apart
 * from the screen so the mapping is tested on its own (voiceMode.test.ts).
 */

export type VoiceModeInputs = {
  /** The microphone is off (the owner muted it). */
  muted: boolean;
  /** Said "stop": listening, but what is heard is thrown away (voiceRouter.ts). */
  stopped?: boolean;
  /** Said "chat mode": what is said goes to /btw (voiceRouter.ts). */
  chat?: boolean;
  /** Said "dance entertainment": character dances to bundled music until stopped. */
  dancing?: boolean;
  dictation: DictationState;
  /** A turn is running: the agent is working on what was said. */
  busy: boolean;
  /** A finished reply is being summarized before it is spoken (readAloud.ts). */
  preparing: boolean;
  /** A reply is being spoken (speech.ts). */
  speaking: boolean;
  /** The owner just cut the reply off. */
  interrupted: boolean;
  /** Why listening stopped, when it failed. */
  error: string | null;
};

export type VoiceModeView = { state: WorkState; status: string };

/** The first match wins: a failure outranks everything, speech outranks work. */
export function voiceModeView(input: VoiceModeInputs): VoiceModeView {
  if (input.error) return { state: "blocked", status: "Couldn't listen" };
  if (input.interrupted) return { state: "blocked", status: "Stopped" };
  if (input.speaking) return { state: "running", status: "Speaking — tap to interrupt" };
  if (input.dancing) return { state: "running", status: DANCE_STATUS };
  if (input.preparing) return { state: "thinking", status: "Getting the answer ready" };
  if (input.dictation === "transcribing") return { state: "writing", status: "Writing what you said" };
  if (input.muted) return { state: input.busy ? "thinking" : "idle", status: input.busy ? "Thinking" : "Muted" };
  if (input.stopped) return { state: input.busy ? "thinking" : "idle", status: STOPPED_STATUS };
  if (input.busy) return { state: "thinking", status: input.chat ? CHAT_STATUS : "Thinking" };
  return { state: "idle", status: input.chat ? CHAT_STATUS : "Listening" };
}

/** Where the owner's words are going, in words, for the panel and a screen reader. */
export const STOPPED_STATUS = "Stopped: nothing is written. Say “start”";
export const CHAT_STATUS = "Chat mode: your words go to /btw. Say “work mode” to return";
export const DANCE_STATUS = "Dancing — say “stop” to finish";

/**
 * The blob's colour IS the conversation's state, the owner's choice: green
 * while it listens, blue while it thinks, orange while it speaks; grey when
 * muted, red when listening failed. Light, mid and dark body colours and the
 * accent, from the owner's Incord dashboard palettes (Jade, Azure, Ember).
 */
export const VOICE_COLOURS = {
  listening: { c1: "#7ff0c0", c2: "#00c37a", c3: "#046b45", ac: "60, 220, 160" },
  thinking: { c1: "#7fa8ff", c2: "#2a6aff", c3: "#123a9e", ac: "110, 150, 255" },
  speaking: { c1: "#ffab2e", c2: "#ff5a00", c3: "#c22a00", ac: "255, 140, 50" },
  muted: { c1: "#c9c9c9", c2: "#7a7a7a", c3: "#3a3a3a", ac: "170, 170, 170" },
  failed: { c1: "#ff9aa6", c2: "#d92a40", c3: "#6e0e1c", ac: "255, 90, 110" },
} satisfies Record<string, BlobColours>;

export function voiceColours(state: WorkState, muted: boolean): BlobColours {
  if (state === "blocked") return VOICE_COLOURS.failed;
  if (state === "running") return VOICE_COLOURS.speaking;
  if (state === "thinking" || state === "writing") return VOICE_COLOURS.thinking;
  return muted ? VOICE_COLOURS.muted : VOICE_COLOURS.listening;
}
