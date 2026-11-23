// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { profileSnapshot, subscribeProfile, type ProfileState } from "../../profile/model/userProfile";
import { prepareSpeech } from "./speech";
import { loadVoicePreferences, subscribeVoicePreferences } from "./voicePreferences";

/*
 * What hands-free says the moment a message is sent, before the answer is
 * ready: a short line, by the person's name when their profile has one
 * ("Okay <name>, let me find that for you" — the first name saved in the
 * profile, read each time, so a changed name is used at once), so the wait feels like being
 * heard rather than silence. Which line fits what was sent:
 *
 *   - answer:   a plain question in a chat;
 *   - research: research is on, so the answer takes longer;
 *   - agent:    a coding session's agent is doing the work;
 *   - plan:     a plan or the Orchestrator is being drawn up.
 *
 * The lines are made in the engine's voice ahead of time and kept decoded
 * (`warmAcknowledgements`, when hands-free opens and when the name or voice
 * changes), so one plays at once. Said by voice/model/readAloud.ts
 * acknowledgeSend, called from the Chat page's send (chat/ui/ChatPage.tsx)
 * and a coding session's (app/App.tsx onSubmit).
 */

export type AckKind = "answer" | "research" | "agent" | "plan";

/** Each kind's lines, said in turn so the same words don't come every time. */
const LINES: Record<AckKind, ((name: string) => string)[]> = {
  answer: [
    (n) => `Okay${n ? ` ${n}` : ""}, let me find that for you.`,
    (n) => `Sure${n ? ` ${n}` : ""}, give me a moment.`,
    (n) => `On it${n ? `, ${n}` : ""}. Let me look into that.`,
  ],
  research: [
    (n) => `Let me do some research for you${n ? `, ${n}` : ""}. Give it a little time.`,
    (n) => `Okay${n ? ` ${n}` : ""}, I'll search around and get back to you.`,
  ],
  agent: [
    (n) => `Let me hand this to my agent${n ? `, ${n}` : ""}. I'll get back to you with more.`,
    (n) => `Okay${n ? ` ${n}` : ""}, my agent is on it. I'll tell you how it goes.`,
  ],
  plan: [
    (n) => `Let me plan that out for you${n ? `, ${n}` : ""}.`,
    (n) => `Okay${n ? ` ${n}` : ""}, let me work out a plan.`,
  ],
};

/**
 * The line for a coding session's message: a plan or the Orchestrator is
 * planned, research takes a while, anything else goes to the agent.
 */
export function sessionAcknowledgement(options?: { intent?: string; research?: boolean }): AckKind {
  if (options?.intent === "plan" || options?.intent === "orchestrate") return "plan";
  if (options?.research) return "research";
  return "agent";
}

/** The name a line uses: the profile's first word, or none. */
export function firstName(state: ProfileState): string {
  if (state.status !== "saved") return "";
  return state.profile.name.trim().split(/\s+/)[0]?.slice(0, 40) ?? "";
}

/**
 * Every line of every kind for `name`, as it would be said: each kind's first
 * line before any second one, since the engine makes them one by one (two to
 * four seconds each, measured) and every kind should have one ready soonest.
 */
export function acknowledgementLines(name: string): string[] {
  const kinds = Object.values(LINES);
  const most = Math.max(...kinds.map((lines) => lines.length));
  const out: string[] = [];
  for (let turn = 0; turn < most; turn++) {
    for (const lines of kinds) if (lines[turn]) out.push(lines[turn]!(name));
  }
  return out;
}

const turns: Record<AckKind, number> = { answer: 0, research: 0, agent: 0, plan: 0 };

/** The next line for `kind`, by `name`. */
export function nextAcknowledgement(kind: AckKind, name: string): string {
  const lines = LINES[kind];
  const line = lines[turns[kind] % lines.length]!;
  turns[kind] += 1;
  return line(name);
}

/** Lines in the engine's voice, by voice and words: being made, or made (`audio`). */
const prepared = new Map<string, { audio: AudioBuffer | null }>();
const keyOf = (voice: string, text: string) => `${voice}\u0000${text}`;

/**
 * Makes every line in the engine's voice for the current name, once each, so
 * one plays with no wait. Only when replies are spoken in the engine's voice;
 * a line the engine can't make is tried again next time.
 */
export function warmAcknowledgements(): void {
  watchForChanges();
  const prefs = loadVoicePreferences();
  if (prefs.voiceSource !== "engine") return;
  const voice = prefs.engineVoice;
  for (const text of acknowledgementLines(firstName(profileSnapshot()))) {
    const key = keyOf(voice, text);
    if (prepared.has(key)) continue;
    const entry: { audio: AudioBuffer | null } = { audio: null };
    prepared.set(key, entry);
    // Made AHEAD: one at a time, and after any sentence to be said now (engineSpeech.ts), so warming all of them as
    // hands-free opens never holds a reply back (the owner, 2026-11-23).
    prepareSpeech(text, voice, "ahead").then(
      (audio) => {
        entry.audio = audio;
      },
      () => prepared.delete(key),
    );
  }
}

/** A line made earlier, if it is ready now; never waits for one still being made. */
export function preparedAcknowledgement(text: string): AudioBuffer | null {
  const prefs = loadVoicePreferences();
  if (prefs.voiceSource !== "engine") return null;
  return prepared.get(keyOf(prefs.engineVoice, text))?.audio ?? null;
}

let watching = false;
/** A new name or voice makes the lines again (only once hands-free has been used). */
function watchForChanges() {
  if (watching) return;
  watching = true;
  subscribeProfile(warmAcknowledgements);
  subscribeVoicePreferences(warmAcknowledgements);
}

export function resetAcknowledgementsForTests(): void {
  prepared.clear();
  for (const kind of Object.keys(turns) as AckKind[]) turns[kind] = 0;
}
