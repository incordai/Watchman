// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { fetchEngine } from "../../memory/model/memoryEngine";
import type { WatchmanLiveMode } from "./liveLinks";

/**
 * Watchman Live — Uma Meeting Audio Decoder & Memory Ingestion Engine.
 *
 * Decodes recorded WebM/audio meetings into 16 kHz mono 16-bit PCM WAV slices,
 * transcribes each slice through `inmem` (`POST /v1/memory/stt/transcribe`), extracts
 * topics, action items, and decisions, and ingests the meeting into Uma's
 * topic-indexed Agent DNA & AI Knowledge Base so Uma recalls every call.
 */

export const UMA_DECODE_SAMPLE_RATE = 16_000;
const DEFAULT_CHUNK_SECONDS = 25;

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  speaker: string;
  text: string;
}

export interface DecodedMeetingReport {
  id: string;
  roomId: string;
  mode: WatchmanLiveMode;
  recordedAt: number;
  durationMs: number;
  speakers: string[];
  topics: string[];
  actionItems: string[];
  decisions: string[];
  segments: TranscriptSegment[];
  transcript: string;
  summary: string;
}

/** Linearly resamples mono float PCM samples from `inputRate` to `targetRate` (16 kHz). */
export function resampleMonoPcm(
  samples: Float32Array,
  inputRate: number,
  targetRate: number = UMA_DECODE_SAMPLE_RATE,
): Float32Array {
  if (!samples.length || inputRate <= 0 || inputRate === targetRate) {
    return samples;
  }
  const ratio = inputRate / targetRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

/** Encodes mono float32 PCM samples (`-1..1`) into a 16-bit PCM RIFF/WAV buffer. */
export function encodeWav16BitMono(
  samples: Float32Array,
  sampleRate: number = UMA_DECODE_SAMPLE_RATE,
): ArrayBuffer {
  const bytesPerSample = 2;
  const dataBytes = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }
  return buffer;
}

/** Mixes a multi-channel AudioBuffer down to mono Float32Array. */
export function mixAudioBufferToMono(audioBuffer: AudioBuffer): Float32Array {
  const channels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;
  if (channels <= 1) return audioBuffer.getChannelData(0);
  const mono = new Float32Array(length);
  const scale = 1 / channels;
  for (let ch = 0; ch < channels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] * scale;
    }
  }
  return mono;
}

/** Decodes a recorded `.webm`/audio Blob into 16 kHz mono WAV slices for `inmem` STT. */
export async function decodeRecordingBlobToWavChunks(
  blob: Blob,
  chunkSeconds: number = DEFAULT_CHUNK_SECONDS,
): Promise<Array<{ startSec: number; endSec: number; wav: Blob }>> {
  const raw = await blob.arrayBuffer();
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(raw.slice(0));
    const mono = mixAudioBufferToMono(decoded);
    const pcm16k = resampleMonoPcm(mono, decoded.sampleRate, UMA_DECODE_SAMPLE_RATE);

    const chunkSamples = Math.max(UMA_DECODE_SAMPLE_RATE, Math.round(chunkSeconds * UMA_DECODE_SAMPLE_RATE));
    const chunks: Array<{ startSec: number; endSec: number; wav: Blob }> = [];

    for (let start = 0; start < pcm16k.length; start += chunkSamples) {
      const end = Math.min(pcm16k.length, start + chunkSamples);
      const slice = pcm16k.subarray(start, end);
      let peak = 0;
      for (let i = 0; i < slice.length; i++) {
        const abs = Math.abs(slice[i]);
        if (abs > peak) peak = abs;
      }
      if (peak < 0.002) continue;
      const wavBuf = encodeWav16BitMono(slice, UMA_DECODE_SAMPLE_RATE);
      chunks.push({
        startSec: Math.floor(start / UMA_DECODE_SAMPLE_RATE),
        endSec: Math.ceil(end / UMA_DECODE_SAMPLE_RATE),
        wav: new Blob([wavBuf], { type: "audio/wav" }),
      });
    }

    return chunks;
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/** Formats seconds as `MM:SS` for timestamped meeting transcripts. */
export function formatTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

const ACTION_RE =
  /\b(?:todo|to do|action item|we need to|i will|i'll|let's|lets|remember to|follow up|make sure|assign|ship|fix|deploy|build|update|schedule)\b/i;
const DECISION_RE =
  /\b(?:decided|decision|agreed|we'll go with|finalized|approved|mistake|lesson|never do|always do|rule)\b/i;
const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "have", "will", "your", "about",
  "they", "them", "there", "their", "what", "when", "where", "which", "would", "could",
  "should", "into", "just", "like", "then", "than", "also", "been", "being", "some",
  "more", "very", "here", "yeah", "okay", "sure", "right", "going", "need", "want",
]);

/** Builds a structured meeting report (topics, action items, decisions, transcript) for Uma. */
export function buildDecodedMeetingReport(
  segments: TranscriptSegment[],
  meta: { roomId: string; mode: WatchmanLiveMode; recordedAt: number; durationMs: number; speakers: string[] },
): DecodedMeetingReport {
  const cleaned = segments
    .map((s) => ({ ...s, text: s.text.trim() }))
    .filter((s) => s.text.length > 0);

  const transcript = cleaned
    .map((s) => `[${formatTimestamp(s.startSec)}] ${s.speaker}: ${s.text}`)
    .join("\n");

  const sentences = cleaned.flatMap((s) =>
    s.text
      .split(/(?<=[.!?])\s+|\n+/)
      .map((line) => line.trim())
      .filter((line) => line.length >= 8)
      .map((line) => `${s.speaker}: ${line}`),
  );

  const actionItems: string[] = [];
  const decisions: string[] = [];
  for (const line of sentences) {
    if (ACTION_RE.test(line) && actionItems.length < 10) actionItems.push(line);
    if (DECISION_RE.test(line) && decisions.length < 8) decisions.push(line);
  }

  const freq = new Map<string, number>();
  for (const seg of cleaned) {
    for (const token of seg.text.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) ?? []) {
      if (STOP_WORDS.has(token)) continue;
      freq.set(token, (freq.get(token) ?? 0) + 1);
    }
  }
  const topics = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([word]) => word);

  const uniqueSpeakers = [...new Set([...meta.speakers, ...cleaned.map((s) => s.speaker)].filter(Boolean))];
  const mins = Math.max(1, Math.round(meta.durationMs / 60_000));
  const topicLine = topics.length ? `Topics: ${topics.join(", ")}.` : "General discussion.";
  const actionLine = actionItems.length ? ` ${actionItems.length} action item(s) captured.` : "";
  const summary = `${meta.mode === "team" ? "Team live meeting" : "Uma live session"} (${meta.roomId}, ~${mins}m, speakers: ${uniqueSpeakers.join(", ") || "local"}). ${topicLine}${actionLine}`;

  const slug = `${meta.mode}_${meta.roomId}_${meta.recordedAt}`
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .slice(0, 60);

  return {
    id: `uma_meeting_${slug}`,
    roomId: meta.roomId,
    mode: meta.mode,
    recordedAt: meta.recordedAt,
    durationMs: meta.durationMs,
    speakers: uniqueSpeakers,
    topics,
    actionItems,
    decisions,
    segments: cleaned,
    transcript,
    summary,
  };
}

async function engineRequest(
  path: string,
  init: RequestInit,
  explicitOrigin?: string,
): Promise<Response> {
  if (explicitOrigin && explicitOrigin.trim()) {
    const base = explicitOrigin.trim().replace(/\/+$/, "");
    return fetch(`${base}${path}`, init);
  }
  return fetchEngine(path, init);
}

/** Transcribes a single 16 kHz mono WAV chunk via `inmem` (`POST /v1/memory/stt/transcribe`), works on Desktop, Headless, and Mobile PWA. */
export async function transcribeWavChunkWithInmem(
  wav: Blob,
  inmemOrigin?: string,
): Promise<string> {
  const res = await engineRequest(
    "/v1/memory/stt/transcribe",
    {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: wav,
    },
    inmemOrigin,
  );
  if (!res.ok) throw new Error(`Inmem STT failed (${res.status})`);
  const body = (await res.json()) as { text?: string; transcript?: string };
  return (body.text ?? body.transcript ?? "").trim();
}

/** Persists a decoded meeting report into Inmem AI KB + Uma's topic-indexed Agent DNA (Desktop, Headless, and Mobile PWA). */
export async function ingestMeetingReportIntoInmem(
  report: DecodedMeetingReport,
  inmemOrigin?: string,
): Promise<void> {
  const primaryTopic = report.topics[0] ?? (report.mode === "team" ? `team_${report.roomId}` : "uma_live");
  const topicSlug = primaryTopic.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40) || "meeting";

  const fullContent = [
    `# ${report.mode === "team" ? "Team Live Meeting" : "Uma Live Session"} — ${report.roomId}`,
    `Date: ${new Date(report.recordedAt).toISOString()}`,
    `Speakers: ${report.speakers.join(", ") || "Local"}`,
    `Topics: ${report.topics.join(", ") || "general"}`,
    "",
    `## Summary`,
    report.summary,
    ...(report.actionItems.length ? ["", "## Action Items", ...report.actionItems.map((a) => `- ${a}`)] : []),
    ...(report.decisions.length ? ["", "## Decisions & Lessons", ...report.decisions.map((d) => `- ${d}`)] : []),
    ...(report.transcript ? ["", "## Transcript", report.transcript] : []),
  ].join("\n");

  await engineRequest(
    "/v1/memory/dna/ai/kb/ingest",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: `${report.mode === "team" ? "Team Meeting" : "Uma Live"}: ${report.roomId}`,
        content: fullContent,
        category: `topic:${topicSlug}`,
        tags: ["meeting", report.mode, `room:${report.roomId}`, ...report.topics],
        source: `watchman-live:${report.id}`,
      }),
    },
    inmemOrigin,
  ).catch(() => undefined);

  await engineRequest(
    "/v1/memory/dna/ai/refine",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: report.id,
        category: `topic:${topicSlug}`,
        key: `meeting_${report.roomId}`,
        value: `${report.summary}${report.actionItems.length ? ` Action items: ${report.actionItems.slice(0, 3).join("; ")}` : ""}`,
        confidence: 0.92,
      }),
    },
    inmemOrigin,
  ).catch(() => undefined);
}

/** Decodes a recorded meeting blob into 16 kHz WAV, transcribes via `inmem`, and saves to Uma's memory. */
export async function decodeAndIngestMeetingForUma(params: {
  blob: Blob;
  roomId: string;
  mode: WatchmanLiveMode;
  recordedAt: number;
  durationMs: number;
  speakers: string[];
  inmemOrigin?: string;
  existingSegments?: TranscriptSegment[];
  onProgress?: (step: string, percent: number) => void;
}): Promise<DecodedMeetingReport> {
  const origin = params.inmemOrigin;
  const segments: TranscriptSegment[] = [...(params.existingSegments ?? [])];

  if (segments.length === 0) {
    params.onProgress?.("Decoding audio to 16 kHz PCM…", 15);
    const chunks = await decodeRecordingBlobToWavChunks(params.blob);
    const speakerLabel =
      params.speakers.length === 1 ? params.speakers[0] : params.mode === "uma" ? "Conversation" : "Team";
    for (let i = 0; i < chunks.length; i++) {
      const pct = 20 + Math.round(((i + 1) / Math.max(1, chunks.length)) * 55);
      params.onProgress?.(`Transcribing chunk ${i + 1}/${chunks.length}…`, pct);
      try {
        const text = await transcribeWavChunkWithInmem(chunks[i].wav, origin);
        if (text) {
          segments.push({
            startSec: chunks[i].startSec,
            endSec: chunks[i].endSec,
            speaker: speakerLabel,
            text,
          });
        }
      } catch {
        // Continue decoding remaining chunks if one fails.
      }
    }
  }

  params.onProgress?.("Saving meeting insights to Uma memory…", 85);
  const report = buildDecodedMeetingReport(segments, {
    roomId: params.roomId,
    mode: params.mode,
    recordedAt: params.recordedAt,
    durationMs: params.durationMs,
    speakers: params.speakers,
  });

  await ingestMeetingReportIntoInmem(report, origin);
  params.onProgress?.("Decoded & saved to Uma memory", 100);
  return report;
}

const APPEARANCE_OBSERVATION_RE =
  /\b(?:wearing|wear|shirt|t-?shirt|hoodie|jacket|sweater|dress|hat|cap|glasses|beard|hair|mustache|look|looking|smile|smiling|holding|showing|room|desk|background|behind you|outfit|color|blue|black|white|red|green|grey|gray|yellow|pink)\b/i;

/**
 * Persists Uma's real-time Live visual observations (how the user looks, what
 * they are wearing, what they showed or were doing on camera) into Inmem Agent
 * DNA (`topic:live_session`) & AI KB so normal non-Live chats remember and can
 * naturally reference or ask about it — zero extra LLM tokens.
 */
export async function recordUmaLiveVisualObservation(params: {
  userText: string;
  umaReply: string;
  hasCamera: boolean;
  activeWindowLabel?: string;
  inmemOrigin?: string;
}): Promise<void> {
  const cleanReply = params.umaReply
    .replace(/^Topic:\s*[^\n]*\n*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleanReply.length < 16) return;

  const cleanUser = params.userText.replace(/\s+/g, " ").trim().slice(0, 220);
  const stamp = new Date().toISOString();
  const dateLabel = stamp.slice(0, 10);
  const snippet = cleanReply.slice(0, 420);
  const hasAppearance = params.hasCamera && APPEARANCE_OBSERVATION_RE.test(cleanReply);
  const windowNote = params.activeWindowLabel ? ` Shared window: ${params.activeWindowLabel}.` : "";

  const dnaValue = `[${dateLabel} Uma Live${params.hasCamera ? " camera" : ""}] User said: "${cleanUser}". Uma observed: ${snippet}${windowNote}`;

  await engineRequest(
    "/v1/memory/dna/ai/refine",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: hasAppearance ? "uma_live_appearance_latest" : "uma_live_session_latest",
        category: "topic:live_session",
        key: hasAppearance ? "live_camera_appearance_and_outfit" : "live_session_observation",
        value: dnaValue,
        confidence: 0.9,
      }),
    },
    params.inmemOrigin,
  ).catch(() => undefined);

  await engineRequest(
    "/v1/memory/dna/ai/kb/ingest",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: `Uma Live Visual Memory (${dateLabel})`,
        content: [
          `# Uma Live Observation — ${stamp}`,
          `Camera active: ${params.hasCamera ? "yes" : "no"}`,
          ...(params.activeWindowLabel ? [`Shared window: ${params.activeWindowLabel}`] : []),
          `User: ${cleanUser}`,
          `Uma visual observation: ${snippet}`,
        ].join("\n"),
        category: "topic:live_session",
        tags: [
          "uma_live",
          "visual_memory",
          ...(params.hasCamera ? ["live_camera", "appearance", "outfit"] : []),
          ...(params.activeWindowLabel ? ["screen_share"] : []),
        ],
        source: `watchman-live:visual:${dateLabel}`,
      }),
    },
    params.inmemOrigin,
  ).catch(() => undefined);
}
