// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * PRE-RECORDED CARD VOICE SUMMARY CACHE:
 * Every Watchman card (Markets/News/Travel/Deals Radar, Briefings, Calendar, Email, WhatsApp,
 * Drafts, Receipts) registers its crisp spoken conclusion here. Watchman gently pre-synthesizes
 * its audio buffer in the background on the low-priority "later" TTS lane (1 at a time, cached
 * by card ID + content hash) so tapping the Sound icon — or asking in chat/voice ("play that
 * card", "play summary", "play briefing") — plays the full voice summary INSTANTLY with 0 LLM
 * tokens and zero waiting.
 */

import { playPrepared, prepareSpeech, speak, stopSpeaking, subscribeSpeaking } from "../../voice/model/speech";
import { sayableText, sentences } from "../../voice/model/speakable";
import { loadVoicePreferences } from "../../voice/model/voicePreferences";
import type { DocCardItem, NewsCardItem, RadarChartAsset } from "./chatCardsData";
import type { ActivityCard } from "./inagentClient";
import { normalizeAccentText } from "./accentNormalizer";

export interface RegisteredCardAudio {
  cardId: string;
  title: string;
  spokenText: string;
  tags: string[];
  updatedAt: number;
}

const MAX_REGISTERED_CARDS = 30;
const MAX_CACHED_BUFFERS = 20;

const registry = new Map<string, RegisteredCardAudio>();
const bufferCache = new Map<string, AudioBuffer>();
const pendingPrep = new Set<string>();
const prepQueue: Array<{ key: string; cardId: string; text: string; voice: string }> = [];
let prepActive = false;

let activeCardId: string | null = null;
const playingListeners = new Set<(cardId: string | null) => void>();

function notifyPlaying(next: string | null) {
  if (activeCardId === next) return;
  activeCardId = next;
  for (const fn of playingListeners) fn(next);
}

subscribeSpeaking((speakingNow) => {
  if (!speakingNow && activeCardId !== null) {
    notifyPlaying(null);
  }
});

export function subscribeCardAudioPlaying(listener: (cardId: string | null) => void): () => void {
  playingListeners.add(listener);
  return () => {
    playingListeners.delete(listener);
  };
}

export function playingCardAudioId(): string | null {
  return activeCardId;
}

function cleanSpokenPiece(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[*_`#>[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function trimToCompleteSentence(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const parts = sentences(text);
  let out = "";
  for (const part of parts) {
    const next = out ? `${out} ${part}` : part;
    if (next.length > maxChars && out) break;
    out = next;
  }
  return out || text.slice(0, maxChars).trimEnd();
}

/** Build the complete, natural spoken AI conclusion for any card (zero raw URLs or messy symbols). */
export function buildCardVoiceSummary(params: {
  card: ActivityCard;
  executiveSummary?: string | null;
  subject?: string;
  cleanBody?: string;
  calendarSlots?: string | null;
  charts?: readonly RadarChartAsset[];
  news?: readonly NewsCardItem[];
  docs?: readonly DocCardItem[];
}): string {
  const { card, executiveSummary, subject, cleanBody, calendarSlots, charts = [], news = [], docs = [] } = params;
  // 1. Prefer the backend's unified one-call AI spoken conclusion (`card.meta.voice_summary`)
  //    which already weaves weather + BTC/markets + top news + full DNA health/life tips + inbox
  //    into one warm, natural voice briefing — never clip mid-sentence!
  const metaRec = card.meta && typeof card.meta === "object" ? (card.meta as Record<string, unknown>) : null;
  const aiVoiceSummary = typeof metaRec?.voice_summary === "string" ? cleanSpokenPiece(metaRec.voice_summary) : "";
  if (aiVoiceSummary.length >= 24) {
    return trimToCompleteSentence(aiVoiceSummary, 1400);
  }

  const parts: string[] = [];
  const head = cleanSpokenPiece(subject || card.title);
  if (head) parts.push(`${head}.`);

  const exec = cleanSpokenPiece(executiveSummary);
  if (exec && !head.toLowerCase().includes(exec.toLowerCase().slice(0, 28))) {
    parts.push(exec.endsWith(".") ? exec : `${exec}.`);
  }

  if (charts.length > 0 && !exec) {
    const topCharts = charts
      .slice(0, 3)
      .map((c) => {
        const dir = c.changePct >= 0 ? `up ${c.changePct.toFixed(1)} percent` : `down ${Math.abs(c.changePct).toFixed(1)} percent`;
        return `${c.name} is ${dir}`;
      })
      .join(", ");
    if (topCharts) parts.push(`${topCharts}.`);
  }

  if (news.length > 0) {
    const leadNews = news
      .slice(0, 2)
      .map((n) => {
        const t = cleanSpokenPiece(n.title);
        const s = cleanSpokenPiece(n.summary || n.why);
        if (!t) return "";
        if (s && s.toLowerCase() !== t.toLowerCase() && parts.join(" ").length < 280) {
          return `${t}. ${s}`;
        }
        return t;
      })
      .filter(Boolean);
    if (leadNews.length > 0) {
      parts.push(`Top highlights: ${leadNews.join(". ")}.`);
    }
  }

  if (calendarSlots) {
    const slots = cleanSpokenPiece(calendarSlots);
    if (slots) parts.push(`Free calendar slots: ${slots}.`);
  }

  if (parts.length <= 1) {
    const body = cleanSpokenPiece(cleanBody || card.summary || card.body);
    if (body) parts.push(body);
  }

  if (docs.length > 0 && parts.join(" ").length < 440) {
    parts.push(`${docs.length} reference ${docs.length === 1 ? "document is" : "documents are"} attached.`);
  }

  const joined = parts.join(" ").replace(/\.\s*\./g, ".").replace(/\s+/g, " ").trim();
  return trimToCompleteSentence(joined, 1200);
}

function concatAudioBuffers(buffers: readonly AudioBuffer[]): AudioBuffer {
  if (buffers.length === 1) return buffers[0]!;
  const first = buffers[0]!;
  const sampleRate = first.sampleRate;
  const channels = first.numberOfChannels;
  const gapSamples = Math.round(sampleRate * 0.08);
  const totalLen =
    buffers.reduce((acc, b) => acc + b.length, 0) + gapSamples * Math.max(0, buffers.length - 1);
  // Prefer standalone AudioBuffer constructor (no throwaway AudioContext needed in WKWebView/Safari).
  let merged: AudioBuffer;
  if (typeof AudioBuffer === "function") {
    merged = new AudioBuffer({ numberOfChannels: channels, length: totalLen, sampleRate });
  } else if (typeof AudioContext !== "undefined") {
    const ctx = new AudioContext();
    merged = ctx.createBuffer(channels, totalLen, sampleRate);
    void ctx.close().catch(() => undefined);
  } else {
    return first;
  }
  for (let ch = 0; ch < channels; ch += 1) {
    const dest = merged.getChannelData(ch);
    let offset = 0;
    for (let i = 0; i < buffers.length; i += 1) {
      const src = buffers[i]!;
      const data = src.getChannelData(Math.min(ch, src.numberOfChannels - 1));
      dest.set(data, offset);
      offset += data.length + gapSamples;
    }
  }
  return merged;
}

async function prepareMergedCardAudio(text: string, voice: string): Promise<AudioBuffer> {
  const spoken = sayableText(text);
  const parts = sentences(spoken).filter((s) => s.trim().length > 0);
  if (parts.length <= 1 || spoken.length <= 180) {
    return prepareSpeech(spoken || text, voice, "ahead");
  }
  // Synthesize sentence chunks cleanly in order on the low-priority ahead lane and stitch into ONE
  // continuous AudioBuffer so every single sentence plays smoothly from start to finish.
  const decoded: AudioBuffer[] = [];
  for (const part of parts) {
    decoded.push(await prepareSpeech(part, voice, "ahead"));
  }
  return concatAudioBuffers(decoded);
}

function cacheKey(cardId: string, voice: string, text: string): string {
  return `${cardId}|${voice}|${text.length}|${text.slice(0, 48)}`;
}

function pumpPrepQueue() {
  if (prepActive) return;
  const next = prepQueue.shift();
  if (!next) return;
  if (bufferCache.has(next.key)) {
    pendingPrep.delete(next.key);
    pumpPrepQueue();
    return;
  }
  prepActive = true;
  void prepareMergedCardAudio(next.text, next.voice)
    .then((buf) => {
      bufferCache.set(next.key, buf);
      if (bufferCache.size > MAX_CACHED_BUFFERS) {
        const oldest = bufferCache.keys().next().value;
        if (oldest !== undefined) bufferCache.delete(oldest);
      }
    })
    .catch(() => {
      // Engine offline or test env without full Web Audio — live speak() handles playback on demand.
    })
    .finally(() => {
      pendingPrep.delete(next.key);
      prepActive = false;
      if (prepQueue.length > 0) pumpPrepQueue();
    });
}

/**
 * Register a card's spoken conclusion and lazily pre-record its voice buffer in the background
 * (low-priority "later" lane, max 1 in flight) so clicking the Sound icon plays immediately.
 */
export function registerCardAudioSummary(
  cardId: string,
  title: string,
  spokenText: string,
  tags: readonly string[] = [],
  opts: { preRecord?: boolean } = {},
): void {
  const clean = spokenText.trim();
  if (!cardId || !clean) return;
  registry.delete(cardId);
  registry.set(cardId, {
    cardId,
    title: title.trim() || cardId,
    spokenText: clean,
    tags: tags.map((t) => t.toLowerCase()).filter(Boolean),
    updatedAt: Date.now(),
  });
  if (registry.size > MAX_REGISTERED_CARDS) {
    const oldest = registry.keys().next().value;
    if (oldest !== undefined) registry.delete(oldest);
  }

  if (opts.preRecord === false) return;
  if (typeof AudioContext === "undefined") return;
  const prefs = loadVoicePreferences();
  if (prefs.voiceSource !== "engine") return;
  const voice = prefs.engineVoice || "";
  const key = cacheKey(cardId, voice, clean);
  if (bufferCache.has(key) || pendingPrep.has(key)) return;
  pendingPrep.add(key);
  // Keep at most 2 cards queued for background pre-recording (newest cards win) so old history
  // cards never flood local Kokoro TTS when the user taps Listen on the latest briefing.
  while (prepQueue.length >= 2) {
    const dropped = prepQueue.shift();
    if (dropped) pendingPrep.delete(dropped.key);
  }
  prepQueue.push({ key, cardId, text: clean, voice });
  pumpPrepQueue();
}

export function hasPreRecordedCardAudio(cardId: string, spokenText: string): boolean {
  const prefs = loadVoicePreferences();
  const key = cacheKey(cardId, prefs.engineVoice || "", spokenText.trim());
  return bufferCache.has(key);
}

/** Play a card's pre-recorded voice summary immediately (or stop if already playing this card). */
export async function toggleCardAudioPlayback(cardId: string, fallbackText?: string): Promise<boolean> {
  if (activeCardId === cardId) {
    stopSpeaking();
    notifyPlaying(null);
    return false;
  }
  const entry = registry.get(cardId);
  const text = (entry?.spokenText || fallbackText || "").trim();
  if (!text) return false;

  const prefs = loadVoicePreferences();
  const voice = prefs.engineVoice || "";
  const key = cacheKey(cardId, voice, text);
  const cached = bufferCache.get(key);

  notifyPlaying(cardId);
  try {
    if (cached) {
      await playPrepared(cached, "card_summary", { text });
    } else {
      await speak(text, {
        source: prefs.voiceSource,
        engineVoice: voice,
        voiceName: prefs.speechVoice,
        lang: prefs.language,
        what: "card_summary",
      });
    }
    return true;
  } finally {
    if (activeCardId === cardId) notifyPlaying(null);
  }
}

const PLAY_CARD_SUMMARY_RE =
  /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:play|read|listen(?:\s+to)?|speak)\s+(?:the\s+|that\s+|this\s+|my\s+|last\s+|latest\s+)?(?:(?:market|markets|radar|news|briefing|morning|afternoon|evening|night|draft|email|whatsapp|calendar|travel|deals)\s+)?(?:card|summary|briefing|radar|recording|audio|voice\s+(?:summary|note|recording))(?:\s+(?:aloud|for\s+me|please|now))?[?!.\s]*$/i;

/** True when the user asks to play/read a card's pre-recorded voice summary (0 LLM tokens, accent-tolerant). */
export function isPlayCardSummaryRequest(raw: string): boolean {
  const clean = normalizeAccentText(raw).replace(/\s+/g, " ").trim();
  if (!clean || clean.length > 64) return false;
  return PLAY_CARD_SUMMARY_RE.test(clean);
}

/** Match the user's "play <topic> card/summary" command against registered cards (newest first, accent-tolerant). */
export function findMatchingCardAudio(query: string): RegisteredCardAudio | null {
  const all = Array.from(registry.values()).reverse();
  if (all.length === 0) return null;
  const low = normalizeAccentText(query).toLowerCase();
  const keywords = ["market", "radar", "news", "briefing", "morning", "afternoon", "evening", "night", "draft", "email", "whatsapp", "calendar", "travel", "deals"];
  const asked = keywords.filter((kw) => low.includes(kw));
  if (asked.length > 0) {
    const matched = all.find((card) => {
      const hay = `${card.title} ${card.tags.join(" ")} ${card.spokenText.slice(0, 140)}`.toLowerCase();
      return asked.some((kw) => hay.includes(kw));
    });
    if (matched) return matched;
  }
  return all[0] ?? null;
}

/** Test helper to reset card audio cache state. */
export function clearCardAudioRegistryForTests(): void {
  registry.clear();
  bufferCache.clear();
  pendingPrep.clear();
  prepQueue.length = 0;
  prepActive = false;
  notifyPlaying(null);
}
