// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Assistant wake-word identity ("Uma" + pronunciation variants like "ooma", "oooma")
 * and low-CPU local standby listener that turns Hands-Free Voice Mode ON when the
 * owner calls the assistant by name.
 *
 * Pure local 16 kHz VAD + local Incord engine STT (`0 MCP`, `0 cloud calls while silent`).
 */

import { openMicrophone, type Capture, type OpenCapture } from "./dictation";
import { checkRustpotterWakeWord } from "./rustpotterWake";
import { denoiseVoicePcm } from "./sonoraAudio";
import { transcribePhrase } from "./voiceEngine";
import { DEFAULTS, PhraseSegmenter, isNonSpeech, toPcm16 } from "./voiceSegmenter";
import { likeness, normalisePhrase } from "./voiceCommands";
import { appLog } from "../../../shared/appLog";
import {
  isGestureToggleVoicePhrase,
  isMinimizeAppVoicePhrase,
  isSpatialHudOpen,
  isSpatialHudOpenVoicePhrase,
  SPATIAL_HUD_VOICE_EVENT,
  SPATIAL_WAKE_KEEP_WORDS,
} from "../../spatial/model/spatialHudCatalog";
import { emit } from "@tauri-apps/api/event";
import { isWebClient } from "../../../platform/web/mode";
import { isSpatialTourStartPhrase } from "../../spatial/model/spatialVoiceTour";

export const DEFAULT_ASSISTANT_NAME = "Uma";
export const DEFAULT_WAKE_PRONUNCIATIONS = [
  "uma",
  "ooma",
  "oooma",
  "oma",
  "yuma",
  "youma",
  "umar",
  "oomah",
  "umah",
  "huma",
  "umma",
  "oomma",
  "ima",
  "ema",
  "wuma",
  "umaah",
] as const;
export const MAX_WAKE_PRONUNCIATIONS = 16;

/**
 * Additional phonetic lookalikes that local CPU STT (Incord-STT-Fast) frequently outputs
 * for "Hey Uma" across Indian/Chinese/UK/US/Vietnamese accents (e.g. "Hey Omar.", "Hey Emma.",
 * "Hey Amma.", "Hey Umaar."). Accepted ONLY after an explicit wake prefix ("hey"/"hi"/"ok")
 * so casual mention of a person's name alone never falsely triggers standby wake.
 */
const PREFIXED_UMA_STT_ALIASES = [
  "omar",
  "emma",
  "amma",
  "imma",
  "umaar",
  "oomar",
  "ruma",
  "luma",
  "numa",
  "kuma",
  "oomaa",
] as const;

const NAME_KEY = "watchman.voice.assistantName";
const PRONUNCIATIONS_KEY = "watchman.voice.pronunciations";
const IDENTITY_EVENT = "watchman:wake-identity";

/** Prefixes accepted before the wake name (multi-accent STT variants: India, China, UK, US, Vietnam). */
const STANDBY_PREFIXES = new Set([
  "hey",
  "he",
  "hay",
  "ay",
  "eh",
  "ey",
  "a",
  "hi",
  "hai",
  "high",
  "ok",
  "okay",
  "yo",
  "hello",
  "halo",
  "alo",
  "oye",
  "oi",
]);

/**
 * Common English words that local Whisper/STT frequently confuses with short 2-syllable names
 * like "Uma". Never trigger wake-word activation on these.
 */
const FALSE_POSITIVE_WORDS = new Set([
  "um",
  "uh",
  "uhm",
  "hmm",
  "human",
  "humans",
  "woman",
  "women",
  "humor",
  "humour",
  "rumor",
  "rumour",
  "summer",
  "number",
  "you",
  "may",
  "coma",
  "aroma",
  "trauma",
  "drama",
  "mama",
]);

/** Pure wake-only trailing words stripped when waking from sleep ("uma wake up" -> remainder ""). */
const WAKE_FILLER_TAILS = new Set([
  "wake",
  "wake up",
  "start",
  "start listening",
  "listen",
  "are you there",
  "come back",
  "turn on",
  "hands free",
]);

export interface WakeIdentity {
  name: string;
  pronunciations: string[];
}

export type WakeMatchMode = "standby" | "sleep";

export interface WakeWordMatch {
  matched: boolean;
  mode: WakeMatchMode;
  matchedPhrase: string;
  /** Any command spoken immediately after the wake word ("Hey Uma, check coding status" -> "check coding status"). */
  remainder: string;
}

/** Parse a comma/newline/semicolon-separated string of pronunciation spellings into normalized unique tokens. */
export function parsePronunciationInput(raw: string): string[] {
  const parts = raw
    .split(/[,;\n]+/)
    .map((item) => normalisePhrase(item))
    .filter((item) => item.length >= 2);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    if (out.length >= MAX_WAKE_PRONUNCIATIONS) break;
  }
  return out;
}

export function formatPronunciationInput(list: readonly string[]): string {
  return list.join(", ");
}

/** Build the effective list of wake aliases for `name`, ensuring default Uma pronunciations when applicable. */
export function resolvePronunciations(
  name: string,
  pronunciations?: readonly string[] | null,
): string[] {
  const cleanName = normalisePhrase(name || DEFAULT_ASSISTANT_NAME) || "uma";
  const seed: string[] = [cleanName];
  if (pronunciations && pronunciations.length > 0) {
    for (const raw of pronunciations) {
      const n = normalisePhrase(raw);
      if (n.length >= 2) seed.push(n);
    }
  } else if (cleanName === "uma") {
    seed.push(...DEFAULT_WAKE_PRONUNCIATIONS);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of seed) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= MAX_WAKE_PRONUNCIATIONS) break;
  }
  return out;
}

export function loadWakeIdentity(): WakeIdentity {
  try {
    const rawName = localStorage.getItem(NAME_KEY)?.trim() ?? "";
    const name = rawName || DEFAULT_ASSISTANT_NAME;
    const rawList = localStorage.getItem(PRONUNCIATIONS_KEY);
    let parsed: string[] | null = null;
    if (rawList) {
      try {
        const arr = JSON.parse(rawList);
        if (Array.isArray(arr)) {
          parsed = arr.filter((x): x is string => typeof x === "string");
        }
      } catch {
        parsed = parsePronunciationInput(rawList);
      }
    }
    return {
      name,
      pronunciations: resolvePronunciations(name, parsed),
    };
  } catch {
    return {
      name: DEFAULT_ASSISTANT_NAME,
      pronunciations: [...DEFAULT_WAKE_PRONUNCIATIONS],
    };
  }
}

export function saveWakeIdentity(
  name: string,
  pronunciations?: readonly string[] | null,
): WakeIdentity {
  const trimmedName = name.trim() || DEFAULT_ASSISTANT_NAME;
  const current = loadWakeIdentity();
  const nameChanged =
    normalisePhrase(current.name) !== normalisePhrase(trimmedName);
  // If the caller didn't pass explicit pronunciations:
  // - keep existing pronunciations when the name stayed the same
  // - reset to defaults for the new name when the name changed
  const basePronunciations =
    pronunciations !== undefined
      ? pronunciations
      : nameChanged
        ? null
        : current.pronunciations;
  const resolved: WakeIdentity = {
    name: trimmedName,
    pronunciations: resolvePronunciations(trimmedName, basePronunciations),
  };
  try {
    localStorage.setItem(NAME_KEY, resolved.name);
    localStorage.setItem(PRONUNCIATIONS_KEY, JSON.stringify(resolved.pronunciations));
    window.dispatchEvent(new Event(IDENTITY_EVENT));
  } catch {
    // Storage unavailable in restricted environments.
  }
  return resolved;
}

export function subscribeWakeIdentity(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === NAME_KEY || e.key === PRONUNCIATIONS_KEY) onChange();
  };
  window.addEventListener(IDENTITY_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(IDENTITY_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Focused Whisper prompt hint to bias local STT toward the owner's assistant name & spatial voice triggers. */
export function wakeWordPromptHint(identity: WakeIdentity = loadWakeIdentity()): string {
  const n = identity.name || DEFAULT_ASSISTANT_NAME;
  const variants = resolvePronunciations(n, identity.pronunciations);
  return `Hey ${n}, ${n}, Hi ${n}, OK ${n}, ${variants.slice(0, 8).join(", ")}. Open items, open menu, show menu, brief me, minimize app.`;
}

/**
 * Compact engine `keep_words` for wake phrases (<= 14 entries) so Inmem's STT noise filter keeps
 * calm, normal-volume "Hey Uma" / "Uma" utterances instead of forcing the owner to shout loudly,
 * while staying well within the engine's `MAX_KEEP_WORDS` budget alongside voice commands.
 */
/**
 * Compact engine `keep_words` for wake phrases (<= 14 entries) used alongside `SEND_WORDS`
 * and `commandKeepWords` inside `dictation.ts` so total keep words stay well under `MAX_KEEP_WORDS`.
 */
export function wakeWordKeepWords(identity: WakeIdentity = loadWakeIdentity()): string[] {
  const variants = resolvePronunciations(identity.name || DEFAULT_ASSISTANT_NAME, identity.pronunciations);
  const primary = variants[0] ?? "uma";
  const out = new Set<string>([
    primary,
    `hey ${primary}`,
    `hi ${primary}`,
    `ok ${primary}`,
    `okay ${primary}`,
    ...SPATIAL_WAKE_KEEP_WORDS,
  ]);
  for (const v of variants.slice(1, 8)) {
    out.add(v);
  }
  if (variants[1]) out.add(`hey ${variants[1]}`);
  return [...out];
}

/**
 * Rich engine `keep_words` (<= 155 entries) used exclusively by standby `WakeWordListener`
 * (where all 160 `MAX_KEEP_WORDS` slots are available). Ensures Inmem's Incord-STT-Fast
 * never drops calm 0.55..0.67 confidence hearings of "Hey Uma" / "Hey Omar" / "Hey Umar" /
 * "Hey Huma" / "Hey Youma" / "Hey Emma" / "Hey Amma" across accents.
 */
export function standbyWakeKeepWords(identity: WakeIdentity = loadWakeIdentity()): string[] {
  const cleanName = normalisePhrase(identity.name || DEFAULT_ASSISTANT_NAME) || "uma";
  const variants = resolvePronunciations(identity.name || DEFAULT_ASSISTANT_NAME, identity.pronunciations);
  const allAliases =
    cleanName === "uma"
      ? Array.from(new Set([...variants, ...DEFAULT_WAKE_PRONUNCIATIONS, ...PREFIXED_UMA_STT_ALIASES]))
      : variants;
  const out = new Set<string>(SPATIAL_WAKE_KEEP_WORDS);
  const prefixes = ["hey", "hi", "ok", "okay", "hay", "hai", "he"];
  for (const v of variants) {
    out.add(v);
  }
  for (const prefix of prefixes) {
    for (const alias of allAliases) {
      if (out.size >= 145) break;
      out.add(`${prefix} ${alias}`);
    }
  }
  if (cleanName === "uma") {
    for (const merged of ["heyuma", "heyouma", "hiuma", "okuma", "okayuma", "hayuma", "haiuma", "heyomar", "heyumar"]) {
      if (out.size < 158) out.add(merged);
    }
  }
  return [...out];
}

function tokenMatchesAlias(
  token: string,
  aliases: readonly string[],
  allowFuzzy: boolean,
): boolean {
  if (!token || FALSE_POSITIVE_WORDS.has(token)) return false;
  if (aliases.includes(token)) return true;
  if (!allowFuzzy) return false;
  for (const alias of aliases) {
    // Only allow tiny 1-edit phonetic fuzz for single-word aliases >= 3 chars when guarded by
    // an explicit prefix ("hey"/"hi"/"ok"), and never match 2-letter filler words.
    if (alias.includes(" ")) continue;
    if (token.length < 3 || alias.length < 3) continue;
    if (Math.abs(token.length - alias.length) > 1) continue;
    if (likeness(token, alias) >= 0.72) return true;
  }
  return false;
}

function stripWakeTail(rawRemainder: string): string {
  const trimmed = rawRemainder.trim();
  if (!trimmed) return "";
  const norm = normalisePhrase(trimmed);
  if (WAKE_FILLER_TAILS.has(norm)) return "";
  return trimmed;
}

/**
 * Matches a spoken transcript against the assistant's name + pronunciation variants.
 *
 * - `mode: "standby"` (Hands-Free OFF): requires a wake prefix (`hey` / `hi` / `ok` / `okay` / `hello` / `yo`)
 *   before the assistant name or pronunciation variant so casual speech ("um, a...", "human", "you may")
 *   never falsely activates the microphone.
 * - `mode: "sleep"` (Hands-Free ON, sleeping or stopped): wakes on BOTH prefixed phrases AND bare
 *   name/pronunciation ("uma", "ooma", "oooma", "uma check status").
 */
export function matchWakeWord(
  transcript: string,
  options: {
    name?: string;
    pronunciations?: readonly string[];
    mode: WakeMatchMode;
  },
): WakeWordMatch | null {
  const norm = normalisePhrase(transcript);
  if (!norm) return null;

  const cleanAssistantName = normalisePhrase(options.name ?? DEFAULT_ASSISTANT_NAME) || "uma";
  const aliases = resolvePronunciations(
    options.name ?? DEFAULT_ASSISTANT_NAME,
    options.pronunciations,
  );
  // After an explicit wake prefix ("hey"/"hi"/"ok"/"hay"/"hai"/"he"), always include
  // all default Uma pronunciations + CPU-STT phonetic hearings even if older localStorage
  // only stored a 3-item pronunciation list.
  const prefixedAliases =
    cleanAssistantName === "uma"
      ? Array.from(new Set([...aliases, ...DEFAULT_WAKE_PRONUNCIATIONS, ...PREFIXED_UMA_STT_ALIASES]))
      : aliases;
  const tokens = norm.split(" ").filter(Boolean);
  if (tokens.length === 0) return null;

  // Preserve original casing/punctuation for the remainder by slicing words off the cleaned text.
  const rawWords = transcript
    .trim()
    .replace(/^[,.\s!?-]+/, "")
    .split(/\s+/)
    .filter(Boolean);

  // 1. Check prefixed match: "<prefix> <alias> [remainder...]" (works in BOTH standby and sleep).
  // Allow multi-word aliases too (e.g., "hey jarvis ai") and up to 2 tiny leading filler tokens.
  for (let start = 0; start < Math.min(tokens.length, 3); start += 1) {
    // Also handle merged single-token STT forms like "heyuma", "hiuma", "okuma", "okayuma", "hayuma".
    const mergedTok = tokens[start]!;
    for (const prefix of ["hey", "hay", "hai", "hi", "okay", "ok", "ey"]) {
      if (mergedTok.startsWith(prefix) && mergedTok.length >= prefix.length + 3) {
        const tailAlias = mergedTok.slice(prefix.length);
        if (tokenMatchesAlias(tailAlias, prefixedAliases, true)) {
          const remainder = stripWakeTail(rawWords.slice(start + 1).join(" "));
          return {
            matched: true,
            mode: options.mode,
            matchedPhrase: `${prefix} ${tailAlias}`,
            remainder,
          };
        }
      }
    }

    if (!STANDBY_PREFIXES.has(mergedTok)) continue;
    const afterPrefix = tokens.slice(start + 1);
    if (afterPrefix.length === 0) continue;

    // Reject explicit "hey um a ..." / "hey you may ..." false triggers.
    if (
      afterPrefix[0] === "um" &&
      (afterPrefix[1] === "a" || afterPrefix[1] === "uh")
    ) {
      continue;
    }

    // Multi-word aliases exact check first
    for (const alias of aliases) {
      if (!alias.includes(" ")) continue;
      const aliasTokens = alias.split(" ");
      if (
        afterPrefix.length >= aliasTokens.length &&
        aliasTokens.every((t, idx) => afterPrefix[idx] === t)
      ) {
        const consumed = start + 1 + aliasTokens.length;
        const remainder = stripWakeTail(rawWords.slice(consumed).join(" "));
        return {
          matched: true,
          mode: options.mode,
          matchedPhrase: `${tokens[start]} ${alias}`,
          remainder,
        };
      }
    }

    // Single-word alias check (exact or bounded fuzzy after explicit wake prefix)
    if (tokenMatchesAlias(afterPrefix[0]!, prefixedAliases, true)) {
      const consumed = start + 2;
      const remainder = stripWakeTail(rawWords.slice(consumed).join(" "));
      return {
        matched: true,
        mode: options.mode,
        matchedPhrase: `${tokens[start]} ${afterPrefix[0]}`,
        remainder,
      };
    }
  }

  // 2. Bare assistant name/pronunciation ("Uma", "ooma", "Uma check coding status") works in
  // BOTH standby AND sleep modes while strictly rejecting false positives ("um a", "human", "woman", "mama").
  if (tokens[0] === "um" && (tokens[1] === "a" || tokens[1] === "uh")) {
    return null;
  }
  for (const alias of aliases) {
    if (!alias.includes(" ")) continue;
    const aliasTokens = alias.split(" ");
    if (
      tokens.length >= aliasTokens.length &&
      aliasTokens.every((t, idx) => tokens[idx] === t)
    ) {
      const remainder = stripWakeTail(rawWords.slice(aliasTokens.length).join(" "));
      return {
        matched: true,
        mode: options.mode,
        matchedPhrase: alias,
        remainder,
      };
    }
  }
  if (tokenMatchesAlias(tokens[0]!, aliases, false)) {
    const remainder = stripWakeTail(rawWords.slice(1).join(" "));
    return {
      matched: true,
      mode: options.mode,
      matchedPhrase: tokens[0]!,
      remainder,
    };
  }

  return null;
}

export interface WakeWordListenerOptions {
  language?: () => string;
  identity?: () => WakeIdentity;
  onWake: (match: WakeWordMatch) => void;
  onError?: (error: Error) => void;
  openCapture?: OpenCapture;
  transcribe?: typeof transcribePhrase;
  checkRustpotter?: typeof checkRustpotterWakeWord;
  denoisePcm?: typeof denoiseVoicePcm;
}

/**
 * Low-CPU local standby wake-word listener.
 * Keeps a local 16 kHz AudioWorklet + `PhraseSegmenter` active while Hands-Free is OFF.
 * Silence triggers 0 transcriptions; only short spoken phrases (<= 3.5s) are transcribed locally
 * and tested with `matchWakeWord(..., { mode: "standby" })`.
 */
export class WakeWordListener {
  private readonly opts: WakeWordListenerOptions;
  private capture: Capture | null = null;
  private running = false;
  private stopping = false;
  private inFlight = 0;
  private lastFrameAt = 0;
  private reopening = false;
  private lifecycleCleanup: (() => void) | null = null;

  constructor(opts: WakeWordListenerOptions) {
    this.opts = opts;
  }

  isRunning(): boolean {
    return this.running;
  }

  private releaseCapture(): void {
    if (this.capture) {
      try {
        this.capture.stop();
      } catch {
        // Ignore teardown errors.
      }
      this.capture = null;
    }
  }

  private async openFreshCapture(): Promise<boolean> {
    if (this.stopping || this.reopening) return false;
    this.reopening = true;
    const open = this.opts.openCapture ?? openMicrophone;
    const segmenter = new PhraseSegmenter({
      ...DEFAULTS,
      // Calm normal-volume wake sensitivity: desk-distance "Hey Uma" or "Uma" must open
      // hands-free cleanly without forcing the owner to shout loudly.
      minLevel: 0.003,
      aboveFloor: 2.0,
      voicing: 0.36,
      minVoicedMs: 110,
      minCommandMs: 70,
      preRollMs: 550,
      silenceMs: 450,
      maxMs: 3_600,
    });
    try {
      this.releaseCapture();
      const cap = await open((samples) => {
        if (!this.running || this.stopping) return;
        this.lastFrameAt = Date.now();
        for (const phrase of segmenter.push(samples)) {
          void this.handlePhrase(phrase.samples);
        }
      });
      if (this.stopping) {
        cap.stop();
        return false;
      }
      this.capture = cap;
      this.lastFrameAt = Date.now();
      return true;
    } catch (reason) {
      const err = reason instanceof Error ? reason : new Error(String(reason));
      appLog("voice", `wake-word standby unavailable: ${err.message}`);
      this.opts.onError?.(err);
      return false;
    } finally {
      this.reopening = false;
    }
  }

  async start(): Promise<boolean> {
    if (this.running) return true;
    this.stopping = false;
    const ok = await this.openFreshCapture();
    if (!ok) return false;
    this.running = true;
    appLog("voice", "wake-word standby started");

    // macOS WKWebView exclusive-mic lifecycle guard:
    // When this window hides (minimized to MiniBar or covered by Air Menu), yield the mic cleanly
    // so the visible MiniBar / Air Menu owns CoreAudio without contention. When this window returns
    // to the foreground (visibilitychange / focus), automatically re-open a fresh mic capture so
    // "Hey Uma" & "Open items" NEVER go deaf after minimize/restore!
    if (typeof window !== "undefined" && typeof document !== "undefined") {
      const onVisibility = () => {
        if (!this.running || this.stopping) return;
        if (document.hidden) {
          if (this.capture) {
            this.releaseCapture();
            appLog("voice", "wake-word standby yielded while window hidden");
          }
        } else if (!this.capture || Date.now() - this.lastFrameAt > 1_800) {
          appLog("voice", "wake-word standby resuming mic on window visible");
          void this.openFreshCapture();
        }
      };
      const onFocus = () => {
        if (!this.running || this.stopping || document.hidden) return;
        if (!this.capture || Date.now() - this.lastFrameAt > 1_800) {
          appLog("voice", "wake-word standby resuming mic on window focus");
          void this.openFreshCapture();
        }
      };
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("focus", onFocus);
      this.lifecycleCleanup = () => {
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("focus", onFocus);
      };
    }
    return true;
  }

  stop(): void {
    this.stopping = true;
    this.running = false;
    if (this.lifecycleCleanup) {
      this.lifecycleCleanup();
      this.lifecycleCleanup = null;
    }
    if (this.capture) {
      this.releaseCapture();
      appLog("voice", "wake-word standby stopped");
    }
  }

  private async handlePhrase(samples: Float32Array): Promise<void> {
    if (!this.running || this.stopping) return;
    // While the visible standalone `spatial-hud` overlay is open, its own direct mic listener
    // (`spatialHudVoiceMic.ts`) handles voice commands directly so there are zero duplicate STT calls.
    if (isSpatialHudOpen() && !isWebClient()) return;
    if (this.inFlight >= 1) return; // Never queue a backlog of wake clips.
    this.inFlight += 1;
    try {
      const id = this.opts.identity?.() ?? loadWakeIdentity();
      const rawPcm = toPcm16(samples);
      const runDenoise = this.opts.denoisePcm ?? denoiseVoicePcm;
      const cleaned = await runDenoise(rawPcm).catch(() => ({ pcm: rawPcm, denoised: false }));
      if (!this.running || this.stopping) return;
      const pcm = cleaned.pcm;
      const runRustpotter = this.opts.checkRustpotter ?? checkRustpotterWakeWord;
      const rp = await runRustpotter(pcm, {
        categories: ["wake"],
        ...(cleaned.denoised ? { skipDenoise: true } : {}),
      }).catch(() => null);
      if (!this.running || this.stopping) return;

      // When at least one local Rustpotter `.rpw` wake word is loaded, Rustpotter gates
      // standby detection in pure Rust (<5 ms, 0 STT calls on background speech/noise).
      if (rp && rp.loaded_models > 0) {
        if (!rp.detected) {
          appLog("voice.wake_miss", `rustpotter score=0 (clip=${rp.clip_ms}ms, 0 STT)`);
          return;
        }
        let remainder = "";
        const trailingMs = Math.max(0, rp.clip_ms - rp.matched_at_ms);
        if (trailingMs >= 700) {
          // User spoke a follow-up command in the same breath ("Hey Uma check my bitcoin").
          const tailOffset = Math.min(samples.length, Math.floor((rp.matched_at_ms / 1000) * 16_000));
          const tailSamples = samples.subarray(tailOffset);
          if (tailSamples.length >= 4_800) {
            const runTranscribe = this.opts.transcribe ?? transcribePhrase;
            const tailText = await runTranscribe(
              toPcm16(tailSamples),
              this.opts.language?.() ?? "",
              wakeWordPromptHint(id),
              "",
              standbyWakeKeepWords(id),
            ).catch(() => "");
            if (!this.running || this.stopping) return;
            const cleanedTail = (tailText ?? "").trim();
            if (cleanedTail && !isNonSpeech(cleanedTail)) {
              const stripped = matchWakeWord(cleanedTail, {
                name: id.name,
                pronunciations: id.pronunciations,
                mode: "standby",
              });
              remainder = stripped ? stripped.remainder : stripWakeTail(cleanedTail);
            }
          }
        }
        const matchedPhrase = (rp.name || id.name || DEFAULT_ASSISTANT_NAME).trim();
        appLog(
          "voice",
          `rustpotter wake-word matched "${matchedPhrase}" (score=${rp.score.toFixed(2)}, remainder=${remainder.length}c)`,
        );
        this.stop();
        this.opts.onWake({
          matched: true,
          mode: "standby",
          matchedPhrase,
          remainder,
        });
        return;
      }

      const runTranscribe = this.opts.transcribe ?? transcribePhrase;
      const rawText = await runTranscribe(
        pcm,
        this.opts.language?.() ?? "",
        wakeWordPromptHint(id),
        "",
        standbyWakeKeepWords(id),
      );
      if (!this.running || this.stopping) return;
      const text = (rawText ?? "").trim();
      if (!text || isNonSpeech(text)) return;
      const match = matchWakeWord(text, {
        name: id.name,
        pronunciations: id.pronunciations,
        mode: "standby",
      });
      if (match) {
        appLog("voice", `wake-word matched "${match.matchedPhrase}" (remainder=${match.remainder.length}c)`);
        // Release standby mic BEFORE Hands-Free opens its own capture to avoid double-mic contention.
        this.stop();
        this.opts.onWake(match);
      } else if (isSpatialHudOpen() && !isWebClient() && text.trim().length >= 2) {
        // Air Menu is already open while WakeWordListener is in standby: forward the spoken
        // command ("brief me", "pass", "read", "draft", "projects", "x", "close menu") straight
        // into the floating Air Menu without killing standby listening!
        appLog("voice", `spatial active standby command ${JSON.stringify(text.slice(0, 60))}`);
        if (isSpatialTourStartPhrase(text)) {
          void emit(SPATIAL_HUD_VOICE_EVENT, { startTour: true }).catch(() => undefined);
        } else {
          void emit(SPATIAL_HUD_VOICE_EVENT, { text }).catch(() => undefined);
        }
      } else if (
        isSpatialHudOpenVoicePhrase(text) ||
        isSpatialTourStartPhrase(text) ||
        isMinimizeAppVoicePhrase(text) ||
        isGestureToggleVoicePhrase(text)
      ) {
        // Keep the live standby microphone running uninterrupted so Air Menu voice commands
        // ("brief me", "pass", "read", "draft", "close menu", "hey uma") keep working immediately!
        appLog("voice", `spatial standby phrase matched ${JSON.stringify(text.slice(0, 60))}`);
        this.opts.onWake({
          matched: true,
          mode: "standby",
          matchedPhrase: text,
          remainder: text,
        });
      } else {
        appLog("voice.wake_miss", `heard=${JSON.stringify(text.slice(0, 60))}`);
      }
    } catch (reason) {
      const err = reason instanceof Error ? reason : new Error(String(reason));
      appLog("voice", `wake-word check skipped: ${err.message}`);
    } finally {
      this.inFlight = Math.max(0, this.inFlight - 1);
    }
  }
}
