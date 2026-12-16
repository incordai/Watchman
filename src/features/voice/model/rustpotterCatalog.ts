// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Verified catalog of trainable Rustpotter acoustic presets covering:
 * 1. Standby wake word ("Hey <assistantName>")
 * 2. Every Watchman voice activity command (`voiceCommands.ts` + spoken send)
 * 3. Crisp, standalone `incu` desktop/web shortcuts (`instantCommands.ts` + `incuClient.ts`)
 *
 * Every `phrase` here is verified to match Watchman's `VoiceRouter` (`voiceCommands.ts`),
 * `Dictation` (`SEND_PHRASES`), or `tryFastIncuPlan` (`incuClient.ts` / `instantCommands.ts`)
 * with ZERO LLM tokens.
 */

import { builtinPhrases, VOICE_COMMANDS, type VoiceCommand } from "./voiceCommands";
import type { RustpotterCategory } from "./rustpotterWake";

export interface RustpotterPreset {
  id: string;
  label: string;
  /** Canonical phrase fed into Watchman VoiceRouter / tryFastIncuPlan when acoustically matched. */
  phrase: string;
  category: RustpotterCategory;
  hint: string;
  /** Higher safety bar for permission-bearing commands (approve/deny). */
  threshold?: number;
}

const VOICE_CMD_SPEAK_PHRASE: Record<VoiceCommand, { label: string; phrase: string; hint: string; threshold?: number }> = {
  stop: { label: "Stop listening", phrase: "stop", hint: "Pauses dictation & instant barge-in" },
  start: { label: "Start listening", phrase: "start", hint: "Resumes hands-free after stop" },
  quiet: { label: "Be quiet", phrase: "be quiet", hint: "Stops voice playback immediately" },
  sleep: { label: "Go to sleep", phrase: "go to sleep", hint: "Hides character while mic stays ready" },
  wake: { label: "Wake up", phrase: "wake up", hint: "Brings character back from sleep" },
  chat: { label: "By the way / Chat mode", phrase: "by the way", hint: "Routes voice to the /btw side thread while agent keeps working" },
  work: { label: "Work mode", phrase: "work mode", hint: "Routes voice back to coding agent" },
  dance: { label: "Dance mode", phrase: "dance", hint: "Starts dance entertainment" },
  approve: { label: "Approve", phrase: "approve", hint: "Approves active permission popup (strict threshold)", threshold: 0.62 },
  deny: { label: "Deny", phrase: "deny", hint: "Refuses active permission popup (strict threshold)", threshold: 0.62 },
  bye: { label: "Bye bye", phrase: "bye bye", hint: "Ends hands-free and says goodbye" },
  end: { label: "Turn off voice", phrase: "turn off", hint: "Closes voice mode" },
};

export function getWatchmanActivityPresets(): RustpotterPreset[] {
  const fromCommands: RustpotterPreset[] = VOICE_COMMANDS.map((cmd) => {
    const spec = VOICE_CMD_SPEAK_PHRASE[cmd];
    return {
      id: `cmd-${cmd}`,
      label: spec.label,
      phrase: spec.phrase || builtinPhrases(cmd)[0] || cmd,
      category: "voice_cmd",
      hint: spec.hint,
      ...(spec.threshold ? { threshold: spec.threshold } : {}),
    };
  });
  fromCommands.push({
    id: "cmd-btw-short",
    label: "BTW",
    phrase: "btw",
    category: "voice_cmd",
    hint: "Short trigger to switch voice to the /btw side thread",
  });
  fromCommands.push({
    id: "cmd-send-it",
    label: "Send it",
    phrase: "send it",
    category: "voice_cmd",
    hint: "Sends the dictated chat message immediately",
  });
  return fromCommands;
}

export const INCU_SHORTCUT_PRESETS: readonly RustpotterPreset[] = [
  // Browsers & Apps (open / close / quit)
  { id: "incu-open-chrome", label: "Open Chrome", phrase: "open chrome", category: "incu_shortcut", hint: "Launches Google Chrome" },
  { id: "incu-close-chrome", label: "Close Chrome", phrase: "close chrome", category: "incu_shortcut", hint: "Quits Google Chrome cleanly via incu.quit_app" },
  { id: "incu-close-chrome-window", label: "Close Chrome window", phrase: "close chrome window", category: "incu_shortcut", hint: "Closes front Chrome window via incu.close_window" },
  { id: "incu-open-watchman-browser", label: "Open Watchman browser", phrase: "open watchman browser", category: "incu_shortcut", hint: "Opens built-in Watchman Browser" },
  { id: "incu-open-safari", label: "Open Safari", phrase: "open safari", category: "incu_shortcut", hint: "Launches Safari" },
  { id: "incu-open-brave", label: "Open Brave", phrase: "open brave", category: "incu_shortcut", hint: "Launches Brave Browser" },
  { id: "incu-open-notes", label: "Open Notes", phrase: "open notes", category: "incu_shortcut", hint: "Launches Notes app" },
  { id: "incu-open-finder", label: "Open Finder", phrase: "open finder", category: "incu_shortcut", hint: "Opens Finder / File Explorer" },

  // Top Social & Web Sites
  { id: "incu-open-x", label: "Open X.com", phrase: "open x.com", category: "incu_shortcut", hint: "Opens X (Twitter) reliably without STT mishears" },
  { id: "incu-open-youtube", label: "Open YouTube", phrase: "open youtube", category: "incu_shortcut", hint: "Opens YouTube" },
  { id: "incu-open-gmail", label: "Open Gmail", phrase: "open gmail", category: "incu_shortcut", hint: "Opens Gmail" },
  { id: "incu-open-linkedin", label: "Open LinkedIn", phrase: "open linkedin", category: "incu_shortcut", hint: "Opens LinkedIn" },
  { id: "incu-open-instagram", label: "Open Instagram", phrase: "open instagram", category: "incu_shortcut", hint: "Opens Instagram" },
  { id: "incu-open-whatsapp", label: "Open WhatsApp", phrase: "open whatsapp", category: "incu_shortcut", hint: "Opens WhatsApp Web" },

  // Navigation, Media & Control
  { id: "incu-scroll-down", label: "Scroll down", phrase: "scroll down", category: "incu_shortcut", hint: "Instant scroll down" },
  { id: "incu-scroll-up", label: "Scroll up", phrase: "scroll up", category: "incu_shortcut", hint: "Instant scroll up" },
  { id: "incu-page-down", label: "Page down", phrase: "page down", category: "incu_shortcut", hint: "Scroll one full page down" },
  { id: "incu-page-up", label: "Page up", phrase: "page up", category: "incu_shortcut", hint: "Scroll one full page up" },
  { id: "incu-next-tab", label: "Next tab", phrase: "next tab", category: "incu_shortcut", hint: "Switches to next browser tab" },
  { id: "incu-prev-tab", label: "Previous tab", phrase: "previous tab", category: "incu_shortcut", hint: "Switches to previous browser tab" },
  { id: "incu-pause-video", label: "Pause video", phrase: "pause video", category: "incu_shortcut", hint: "Pauses active video player" },
  { id: "incu-resume-video", label: "Resume video", phrase: "resume video", category: "incu_shortcut", hint: "Resumes active video player" },
  { id: "incu-play-first", label: "Play first video", phrase: "play first video", category: "incu_shortcut", hint: "Plays 1st video result" },
  { id: "incu-play-second", label: "Play second video", phrase: "play second video", category: "incu_shortcut", hint: "Plays 2nd video result" },
  { id: "incu-check-comments", label: "Check comments", phrase: "check comments", category: "incu_shortcut", hint: "Reads top comments on current video/post" },
  { id: "incu-undo", label: "Undo", phrase: "undo", category: "incu_shortcut", hint: "Reverts last desktop action" },
  { id: "incu-close-window", label: "Close window", phrase: "close window", category: "incu_shortcut", hint: "Closes the active window" },
  { id: "incu-stop-cu", label: "Stop computer use", phrase: "stop computer use", category: "incu_shortcut", hint: "Instant desktop kill switch" },
  { id: "incu-organize-downloads", label: "Organize Downloads", phrase: "organize downloads", category: "incu_shortcut", hint: "Snapshots & sorts Downloads folder" },
];
