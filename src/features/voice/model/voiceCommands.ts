// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * What the owner can say to voice mode itself. A command counts only when it
 * is the WHOLE utterance: "stop the server" and "don't stop" are for the agent.
 * Add a phrase here and `VoiceButton.tsx` acts on it.
 */

import { normalizeAccentText } from "../../chat/model/accentNormalizer";

export type VoiceCommand = "sleep" | "wake" | "stop" | "start" | "quiet" | "approve" | "deny" | "chat" | "work" | "dance" | "end" | "bye";

// Short words first, several per action (the owner, 2026-11-11: "turn off, turn on, that is
// sufficient" and "add more words per action, not one"). Approve and deny stay few and exact:
// a mishearing must not answer an approval (`CONFIRMED_ONLY`, never near-matched).
const PHRASES: Record<VoiceCommand, readonly string[]> = {
  sleep: ["sleep", "go to sleep", "hide", "hide yourself", "sleep now", "go away"],
  wake: ["wake", "wake up", "show", "show yourself", "come back", "come here", "appear"],
  stop: ["stop", "stop listening", "mute", "mic off", "pause", "hold on"],
  start: ["start", "turn on", "start listening", "unmute", "mic on", "resume", "listen"],
  quiet: [
    "quiet",
    "be quiet",
    "stop talking",
    "shut up",
    "silence",
    "hush",
    "enough",
    "stop speaking",
    "stop dancing",
    "stop dance",
    "stop music",
    "end dance",
  ],
  approve: ["approve", "approve it", "allow", "allow it"],
  deny: ["deny", "deny it", "reject", "reject it", "dismiss", "dont allow", "do not allow"],
  chat: ["by the way", "btw", "chat mode", "personal mode", "talk mode", "side chat"],
  work: ["work mode", "back to work", "code mode", "coding mode"],
  dance: ["dance entertainment", "start dance entertainment", "dance mode", "start dancing", "lets dance", "let's dance", "dance for me", "dance"],
  end: ["turn off", "end voice mode", "turn off voice mode", "voice off", "exit voice", "close voice"],
  bye: ["bye", "bye bye", "goodbye", "good bye", "bye for now", "see you", "see you later"],
};

/**
 * What each command does, in the order the hands-free popup lists them
 * (ui/VoiceButton.tsx; the owner, 2026-11-04: "so users know what works"). A
 * Record, so a new command can't be added without saying here what it does.
 */
const WHAT_IT_DOES: Record<VoiceCommand, string> = {
  stop: "Keeps listening but writes nothing. A red circle shows on the mic.",
  start: "Back to normal after stop.",
  quiet: "Stops it talking.",
  sleep: "The character walks away, and the mic stays on.",
  wake: "Brings the character back.",
  chat: "Switches to /btw side thread (or say “by the way …” before any question).",
  work: "Your words go to the agent again.",
  dance: "Starts dancing with music (say “stop” to finish).",
  approve: "Allows what the agent is asking approval for.",
  deny: "Refuses it.",
  bye: "The character walks off and the mic closes. Tap the mic to come back.",
  end: "Closes voice mode.",
};

/** The popup's rows: the phrases to say, the two plainest of each command's, and what it does. */
export function voiceCommandGuide(): { command: VoiceCommand; say: readonly string[]; does: string }[] {
  return (Object.keys(WHAT_IT_DOES) as VoiceCommand[]).map((command) => ({
    command,
    say: PHRASES[command].slice(0, 2),
    does: WHAT_IT_DOES[command],
  }));
}

const BY_PHRASE = new Map<string, VoiceCommand>(
  (Object.entries(PHRASES) as [VoiceCommand, readonly string[]][]).flatMap(([command, phrases]) =>
    phrases.map((phrase) => [phrase, command] as const),
  ),
);

/** The text as phrases are compared: lower case, no apostrophes or punctuation, single spaces. */
export const normalisePhrase = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[.,!?;:"“”()-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const normalise = normalisePhrase;

/** The commands, in the order the popup lists them. */
export const VOICE_COMMANDS = Object.keys(WHAT_IT_DOES) as VoiceCommand[];

/** The phrases a command has built in. */
export const builtinPhrases = (command: VoiceCommand): readonly string[] => PHRASES[command];

/** The command a built-in phrase (already normalised) belongs to. */
export const builtinCommandOf = (phrase: string): VoiceCommand | null => BY_PHRASE.get(phrase) ?? null;

/**
 * Commands that act on the owner's behalf with a permission: a personal phrase
 * for one of these counts only once the owner confirmed it in the teaching
 * popup (`confirmed`), so a misheard word never approves or denies anything.
 */
export const CONFIRMED_ONLY: readonly VoiceCommand[] = ["approve", "deny"];

/** One phrase the owner taught, as the speech model writes it, normalised. */
export interface PersonalPhrase {
  phrase: string;
  /** Set by the popup's separate confirm; required for `CONFIRMED_ONLY` commands. */
  confirmed?: boolean;
}
/** The phrases the owner taught, per command (personalPhrases.ts keeps them on this device). */
export type PersonalPhrases = Partial<Record<VoiceCommand, readonly PersonalPhrase[]>>;

/** Whether a command is matched through a built-in phrase or one the owner taught. */
export type MatchSource = "builtin" | "personal";

/**
 * Matches a spoken "by the way ..." / "btw ..." prefix before a question (including common
 * STT spellings like "buy the way", "bye the way", "b.t.w.", "/btw").
 * Returns `{ question }` when there is a real message after the prefix, or `null` when
 * "by the way" / "btw" was spoken alone (or as "by the way mode"), which is handled as the
 * standalone `chat` mode switch command instead.
 */
const BTW_PREFIX_RE =
  /^\s*(?:(?:oh|hey|um|uh|and|so|actually)\s*,?\s*)?(?:by\s+the\s+way|buy\s+the\s+way|bye\s+the\s+way|bi\s+the\s+way|b\s*\.?\s*t\s*\.?\s*w\.?|slash\s+b\s*\.?\s*t\s*\.?\s*w\.?|\/btw)\b[\s,.:;-]+(.+?)\s*$/i;

export function extractBtwVoicePrefix(text: string): { question: string } | null {
  const m = text.trim().match(BTW_PREFIX_RE);
  if (!m) return null;
  const question = (m[1] ?? "").trim();
  if (!question) return null;
  // "by the way mode" / "btw mode" is a mode switch, not a question.
  if (/^mode[.!?]*$/i.test(question)) return null;
  return { question };
}

/**
 * The command `text` is, whole, and through which kind of phrase. Built-in
 * phrases come first; a taught phrase counts only as a whole phrase too, and
 * one taught for two commands counts for neither.
 */
/** Spoken standalone aliases for `/btw` (`chat` mode) that don't need separate engine keep-word slots. */
const STANDALONE_BTW_ALIASES = new Set([
  "buy the way",
  "bye the way",
  "bi the way",
  "b t w",
  "btw mode",
  "by the way mode",
  "buy the way mode",
]);

export function matchVoiceCommandSource(
  text: string,
  personal: PersonalPhrases = {},
): { command: VoiceCommand; source: MatchSource } | null {
  if (extractBtwVoicePrefix(text)) return null;
  const heard = normalise(text);
  if (!heard) return null;
  const builtin = BY_PHRASE.get(heard);
  if (builtin) return { command: builtin, source: "builtin" };
  if (STANDALONE_BTW_ALIASES.has(heard)) return { command: "chat", source: "builtin" };
  const found = new Set<VoiceCommand>();
  for (const [command, entries] of Object.entries(personal) as [VoiceCommand, readonly PersonalPhrase[]][]) {
    if (!(command in PHRASES)) continue;
    const allowed = (entry: PersonalPhrase) => !CONFIRMED_ONLY.includes(command) || entry.confirmed === true;
    if (entries.some((entry) => allowed(entry) && normalise(entry.phrase) === heard)) found.add(command);
  }
  if (found.size === 1) return { command: [...found][0], source: "personal" };
  // Multi-accent normalization fallback (India, China, UK, US, Vietnam) for non-approval commands only.
  const accented = normalise(normalizeAccentText(heard));
  if (accented && accented !== heard) {
    const accentedBuiltin = BY_PHRASE.get(accented);
    if (accentedBuiltin && !CONFIRMED_ONLY.includes(accentedBuiltin)) {
      return { command: accentedBuiltin, source: "builtin" };
    }
    const accentedNear = nearestCommand(accented);
    if (accentedNear) return { command: accentedNear, source: "builtin" };
  }
  const near = nearestCommand(heard);
  return near ? { command: near, source: "builtin" } : null;
}

/**
 * How alike a heard phrase must be to a command's own words for it to run (the owner,
 * 2026-11-11: "turn off voice mode" was typed into the chat instead of closing voice mode; with
 * an accent the speech model writes a command a word or a letter off, so 50-60% alike counts).
 */
export const NEAR_MATCH = 0.6;
/** A heard phrase this many words longer than the command's is something said, not the command. */
const NEAR_EXTRA_WORDS = 2;

/** 1 for the same text, 0 for nothing alike: one minus the edit distance over the longer length. */
export function likeness(a: string, b: string): number {
  if (a === b) return 1;
  const longer = Math.max(a.length, b.length);
  if (longer === 0) return 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return 1 - row[b.length]! / longer;
}

/**
 * The command a heard phrase is NEARLY (`NEAR_MATCH`), when exactly one command is the best:
 * only multi-word phrases (a lone "stop" or "hide" stays exact, so "shop" never stops anything),
 * never approve or deny (`CONFIRMED_ONLY`: a mishearing must not answer an approval), and not a
 * phrase much longer than the command (`NEAR_EXTRA_WORDS`). Called by `matchVoiceCommandSource`.
 */
function nearestCommand(heard: string): VoiceCommand | null {
  const heardWords = heard.split(" ").length;
  let best: { command: VoiceCommand; score: number } | null = null;
  let tie = false;
  for (const [command, phrases] of Object.entries(PHRASES) as [VoiceCommand, readonly string[]][]) {
    if (CONFIRMED_ONLY.includes(command)) continue;
    for (const phrase of phrases) {
      const words = phrase.split(" ").length;
      if (words < 2 || heardWords > words + NEAR_EXTRA_WORDS) continue;
      const score = likeness(heard, normalise(phrase));
      if (score < NEAR_MATCH) continue;
      if (!best || score > best.score) {
        tie = false;
        best = { command, score };
      } else if (score === best.score && command !== best.command) tie = true;
    }
  }
  return best && !tie ? best.command : null;
}

/**
 * The command `text` is, whole; null when it is anything else, or holds
 * anything more. `personal` are the owner's taught phrases, tried after the
 * built-in ones (callers pass `loadPersonalPhrases()`).
 */
export function matchVoiceCommand(text: string, personal: PersonalPhrases = {}): VoiceCommand | null {
  return matchVoiceCommandSource(text, personal)?.command ?? null;
}

/** What the character says back after an approval was answered through a taught phrase; null for a built-in one or another command. */
export function personalApprovalEcho(command: VoiceCommand, heard: string, personal: PersonalPhrases): string | null {
  if (!CONFIRMED_ONLY.includes(command)) return null;
  if (matchVoiceCommandSource(heard, personal)?.source !== "personal") return null;
  return command === "approve" ? "Okay, approved." : "Okay, denied.";
}

/**
 * The microphone hears the room: a command the character itself is saying now
 * is its own voice coming back, not the owner.
 */
export function isOwnEcho(text: string, sayingNow: string): boolean {
  const said = ` ${normalise(sayingNow)} `;
  return said.trim() !== "" && said.includes(` ${normalise(text)} `);
}

/**
 * Every phrase that runs a command, as the engine's keep words (`keep_words` on its transcribe
 * route): the built-in ones, then the owner's taught ones (approve and deny only once confirmed,
 * as `matchVoiceCommandSource` counts them), normalised, once each. The engine writes a phrase
 * that is wholly one of these even when its speech model scores it as noise (the owner,
 * 2026-11-17: voice commands must always work). Called by dictation.ts with `loadPersonalPhrases()`.
 */
export function commandKeepWords(personal: PersonalPhrases = {}): string[] {
  const words = new Set<string>(Object.values(PHRASES).flat());
  for (const [command, entries] of Object.entries(personal) as [VoiceCommand, readonly PersonalPhrase[]][]) {
    if (!(command in PHRASES)) continue;
    for (const entry of entries) {
      const phrase = normalise(entry.phrase);
      if (phrase && (!CONFIRMED_ONLY.includes(command) || entry.confirmed === true)) words.add(phrase);
    }
  }
  return [...words];
}

/** The word hint for a command-only phrase (`prompt` on the engine's transcribe route, as dictation.ts `SEND_PROMPT`). */
export const COMMAND_PROMPT = "Start. Stop. Sleep. Wake. Quiet. By the way. Dance. Goodbye.";
