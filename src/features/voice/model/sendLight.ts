// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Whether a spoken "send"/"go" sends right now, shown on the microphone and the hands-free
 * control (ui/VoiceButton.tsx, ui/SendLightMark.tsx; the owner, 2026-11-17). Read from the hold
 * VoiceButton already keeps: `voiceTalking` (the AI's voice is playing, or within its tail) and
 * `sendWhenDone` (a send word heard meanwhile, sent once the voice is done).
 */

/** "ready": a send word sends now. "wait": the AI speaks, a send word waits. "queued": one is waiting. */
export type SendLight = "off" | "ready" | "wait" | "queued";

/** The short words beside the buttons and in their tooltips. */
export const SEND_LIGHT_LABEL: Record<Exclude<SendLight, "off">, string> = {
  ready: "Say “send” or “go” to send now",
  wait: "AI is speaking — wait to send",
  queued: "Will send when the AI stops",
};

export function sendLight(state: {
  /** The microphone is listening for this button. */
  on: boolean;
  /** Said "stop": nothing is written or sent until "start". */
  stopped?: boolean;
  voiceTalking: boolean;
  sendQueued: boolean;
}): SendLight {
  if (!state.on || state.stopped) return "off";
  if (state.sendQueued) return "queued";
  return state.voiceTalking ? "wait" : "ready";
}
