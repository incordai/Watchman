// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  CONFIRMED_ONLY,
  VOICE_COMMANDS,
  normalisePhrase,
  type PersonalPhrase,
  type PersonalPhrases,
  type VoiceCommand,
} from "./voiceCommands";

/*
 * The words the owner taught the voice commands (Settings › Voice › Teach your
 * voice), kept on this device only: the text the speech model wrote when the
 * owner said a command, never the audio. Read each time a phrase is matched,
 * so a phrase taught now works at once in every window.
 */

const KEY = "watchman.voice.personalPhrases";
/** A command keeps this many taught phrases; more would turn it into a net that catches ordinary speech. */
export const MAX_PERSONAL_PHRASES = 6;

interface Stored {
  phrases: PersonalPhrase[];
  /** The owner finished teaching this command, even if every take was understood as it is. */
  checked?: boolean;
}
type StoredAll = Partial<Record<VoiceCommand, Stored>>;

function readAll(): StoredAll {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const all: StoredAll = {};
  for (const command of VOICE_COMMANDS) {
    const entry = (parsed as Record<string, unknown>)[command];
    if (typeof entry !== "object" || entry === null) continue;
    const list = (entry as { phrases?: unknown }).phrases;
    const phrases: PersonalPhrase[] = [];
    for (const item of Array.isArray(list) ? list : []) {
      const phrase = typeof (item as PersonalPhrase | null)?.phrase === "string" ? normalisePhrase((item as PersonalPhrase).phrase) : "";
      if (!phrase || phrases.some((p) => p.phrase === phrase)) continue;
      phrases.push((item as PersonalPhrase).confirmed === true ? { phrase, confirmed: true } : { phrase });
    }
    all[command] = { phrases: phrases.slice(0, MAX_PERSONAL_PHRASES), checked: (entry as Stored).checked === true };
  }
  return all;
}

const listeners = new Set<() => void>();

/** False when this device's storage refused the write: nothing was kept. */
function writeAll(all: StoredAll): boolean {
  const used = Object.fromEntries(
    Object.entries(all).filter(([, value]) => value && (value.phrases.length > 0 || value.checked)),
  );
  let kept = true;
  try {
    if (Object.keys(used).length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(used));
  } catch {
    kept = false;
  }
  for (const listener of listeners) listener();
  return kept;
}

/** Every taught phrase, per command, for `matchVoiceCommand`. */
export function loadPersonalPhrases(): PersonalPhrases {
  const out: Record<string, readonly PersonalPhrase[]> = {};
  for (const [command, stored] of Object.entries(readAll())) {
    if (stored && stored.phrases.length > 0) out[command] = stored.phrases;
  }
  return out;
}

/** What the popup shows for a command: its taught phrases, and whether teaching it was finished. */
export function personalStatus(command: VoiceCommand): { phrases: string[]; checked: boolean } {
  const stored = readAll()[command];
  return { phrases: stored?.phrases.map((p) => p.phrase) ?? [], checked: stored?.checked === true };
}

/**
 * Keeps `phrase` for `command`. A phrase for approve or deny is kept only with
 * `confirmed`, which the popup passes after its separate confirm. False when
 * it was not kept (refused, full, already there, or the device's storage said no).
 */
export function addPersonalPhrase(command: VoiceCommand, phrase: string, confirmed = false): boolean {
  const text = normalisePhrase(phrase);
  if (!text) return false;
  if (CONFIRMED_ONLY.includes(command) && !confirmed) return false;
  const all = readAll();
  const stored = all[command] ?? { phrases: [] };
  if (stored.phrases.length >= MAX_PERSONAL_PHRASES || stored.phrases.some((p) => p.phrase === text)) return false;
  all[command] = { ...stored, phrases: [...stored.phrases, confirmed ? { phrase: text, confirmed: true } : { phrase: text }] };
  return writeAll(all);
}

/** Remembers the owner went through teaching `command`. */
export function markChecked(command: VoiceCommand): void {
  const all = readAll();
  all[command] = { phrases: all[command]?.phrases ?? [], checked: true };
  writeAll(all);
}

/** Forgets one command's taught phrases, or all of them. */
export function clearPersonalPhrases(command?: VoiceCommand): void {
  if (!command) {
    writeAll({});
    return;
  }
  const all = readAll();
  delete all[command];
  writeAll(all);
}

export function subscribePersonalPhrases(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
