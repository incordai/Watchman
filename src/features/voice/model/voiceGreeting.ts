// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * What the character says as hands-free opens (the owner, 2026-11-11): one line, said with its
 * wave once the voice is ready, never two hellos over each other. "Hi" the first time,
 * "Welcome back" after, with the owner's name, then what comes next: a coding session asks for
 * the next task, the chat starts a conversation. Said by the first hello clip of the opening
 * (`clipSounds.ts` playClipSound), set by `ui/VoiceButton.tsx` openVoiceMode.
 */

const GREETED_KEY = "watchman.voice.greeted";

/** The greeting for `name` (a first name, or ""), the first time or `returning`, in a coding session or the chat. */
export function greetingLine(name: string, returning: boolean, place: "code" | "chat"): string {
  const who = name ? `, ${name}` : "";
  const hello = returning ? `Welcome back${who}.` : `Hi${who}.`;
  const next = place === "code" ? "Let us start the session. What is the next task?" : "Let us start our conversation.";
  return `${hello} ${next}`;
}

/** Whether the owner was greeted before on this machine; marks it from now on. */
export function greetedBefore(): boolean {
  try {
    const before = localStorage.getItem(GREETED_KEY) === "true";
    localStorage.setItem(GREETED_KEY, "true");
    return before;
  } catch {
    return false;
  }
}
