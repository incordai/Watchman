// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Watchman Live — Public Meeting Scribe, Silent / Talk-on-Demand Routing,
 * and Auto-Saved Watchman Meeting Notes.
 *
 * Supports two meeting AI behaviors (plus 1:1 normal talk):
 * - `"silent"`: STT-only listening across all speakers — Uma NEVER interrupts or speaks,
 *   captures every point into a structured Watchman Note (title, time, summary, main points,
 *   decisions, action items, timestamped transcript).
 * - `"on_demand"`: Listens & records every speaker into the live Meeting Note, and Uma ONLY
 *   speaks when someone addresses Uma by name or asks for Uma's opinion/answer.
 * - `"talk"`: Standard 1:1 interactive Uma Live conversation.
 */

import { NOTES_CHANGED_EVENT, upsertNote, type Note } from "../../notes/notes";
import {
  buildDecodedMeetingReport,
  formatTimestamp,
  ingestMeetingReportIntoInmem,
  type DecodedMeetingReport,
  type TranscriptSegment,
} from "./umaMeetingDecoder";

export type UmaMeetingVoiceMode = "talk" | "on_demand" | "silent";

export interface LiveMeetingUtterance {
  atMs: number;
  speaker: string;
  text: string;
}

export interface LiveMeetingSessionState {
  noteId: string;
  roomId: string;
  title: string;
  startedAt: number;
  endedAt?: number;
  mode: UmaMeetingVoiceMode;
  isPublic: boolean;
  shareUrl?: string;
  participants: string[];
  utterances: LiveMeetingUtterance[];
}

const UMA_ACCENT_ALIASES = ["uma", "ooma", "huma", "yuma", "umaa"];

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns `true` when a spoken meeting utterance explicitly addresses Uma (or asks the AI
 * for its opinion, summary, or an answer) so `"on_demand"` mode only speaks when invited.
 */
export function isAddressedToUma(rawText: string, assistantName = "Uma"): boolean {
  const text = rawText.trim();
  if (!text) return false;

  const custom = assistantName.trim().toLowerCase();
  const names = new Set<string>(UMA_ACCENT_ALIASES);
  if (custom.length >= 2) names.add(custom);
  const namePattern = [...names].map(escapeRegex).join("|");

  // Direct mention of Uma (or custom assistant name): "Uma what do you think", "hey uma", "ask Uma", "@uma"
  if (new RegExp(`(?:^|[\\s@,!?.(])(?:hey\\s+|hi\\s+|ask\\s+|ok\\s+|okay\\s+)?(?:${namePattern})(?:$|[\\s,!?.:)'"])`, "i").test(text)) {
    return true;
  }

  // Generic AI opinion/question callout in a meeting: "ask the AI", "what does the assistant think", "AI opinion?"
  if (
    /\b(?:ask|tell|let|what\s+does|what\s+do)\s+(?:the\s+)?(?:ai|assistant|watchman|bot)\b/i.test(text) ||
    /\b(?:hey|hi)\s+(?:ai|assistant|watchman)\b/i.test(text) ||
    /\b(?:ai|assistant|watchman)[\s,]+(?:what\s+do\s+you\s+think|your\s+opinion|any\s+thoughts|can\s+you|please|help|explain|summarize|answer)\b/i.test(
      text,
    )
  ) {
    return true;
  }

  return false;
}

const FILLER_ONLY_RE =
  /^(?:yeah|yes|yep|yup|no|nope|ok|okay|sure|right|uh|um|hmm|mhm|aha|got it|cool|nice|thanks|thank you|hello|hi|hey|bye|goodbye)[.!?\s]*$/i;

/** Extracts clean, deduplicated main discussion points across all meeting utterances. */
export function extractMainMeetingPoints(utterances: readonly LiveMeetingUtterance[], maxPoints = 10): string[] {
  const seen = new Set<string>();
  const points: string[] = [];

  for (const u of utterances) {
    const speaker = u.speaker.trim() || "Participant";
    const sentences = u.text
      .replace(/\s+/g, " ")
      .trim()
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 16 && !FILLER_ONLY_RE.test(s));

    for (const s of sentences) {
      const key = s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      points.push(`**${speaker}:** ${s}`);
      if (points.length >= maxPoints) return points;
    }
  }

  // Fallback: if all utterances were short (<16 chars), still preserve non-filler lines.
  if (points.length === 0) {
    for (const u of utterances) {
      const text = u.text.trim();
      if (!text || FILLER_ONLY_RE.test(text)) continue;
      const speaker = u.speaker.trim() || "Participant";
      points.push(`**${speaker}:** ${text}`);
      if (points.length >= maxPoints) break;
    }
  }
  return points;
}

function formatMeetingDateTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

function formatDurationLabel(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs}s`;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

/** Converts live meeting utterances into a `DecodedMeetingReport` for unified summary & memory ingestion. */
export function buildLiveMeetingReport(session: LiveMeetingSessionState): DecodedMeetingReport {
  const segments: TranscriptSegment[] = session.utterances
    .map((u) => {
      const startSec = Math.max(0, Math.floor((u.atMs - session.startedAt) / 1000));
      return {
        startSec,
        endSec: startSec + 3,
        speaker: u.speaker.trim() || "Participant",
        text: u.text.trim(),
      };
    })
    .filter((s) => s.text.length > 0);

  const lastAt = session.endedAt ?? session.utterances[session.utterances.length - 1]?.atMs ?? Date.now();
  const durationMs = Math.max(1000, lastAt - session.startedAt);
  const speakers = [
    ...new Set([
      ...session.participants.map((p) => p.trim()).filter(Boolean),
      ...segments.map((s) => s.speaker),
    ]),
  ];

  return buildDecodedMeetingReport(segments, {
    roomId: session.roomId,
    mode: "uma",
    recordedAt: session.startedAt,
    durationMs,
    speakers,
  });
}

/** Builds a clean, structured Watchman Note (title, time, summary, main points, actions, transcript). */
export function formatMeetingNoteMarkdown(session: LiveMeetingSessionState): {
  title: string;
  body: string;
  tags: string[];
  report: DecodedMeetingReport;
} {
  const report = buildLiveMeetingReport(session);
  const when = formatMeetingDateTime(session.startedAt);
  const baseTitle = session.title.trim() || (report.topics.length ? `Meeting: ${report.topics.slice(0, 3).join(", ")}` : "Live Meeting Notes");
  const title = `${baseTitle} (${when})`.slice(0, 200);
  const modeLabel =
    session.mode === "silent"
      ? "Silent (STT & Notes only)"
      : session.mode === "on_demand"
        ? "Talk on Demand (speaks only when asked)"
        : "Interactive Live";
  const participantsLabel = report.speakers.length ? report.speakers.join(", ") : "Host";
  const mainPoints = extractMainMeetingPoints(session.utterances, 12);

  const lines: string[] = [
    `# ${baseTitle}`,
    "",
    `- **Date & Time:** ${when}`,
    `- **Duration:** ${formatDurationLabel(report.durationMs)}`,
    `- **Participants:** ${participantsLabel}`,
    `- **Uma Mode:** ${modeLabel}`,
  ];
  if (session.isPublic && session.shareUrl) {
    lines.push(`- **Public Meeting Link:** ${session.shareUrl}`);
  }

  lines.push("", "## Summary", report.summary);

  if (mainPoints.length > 0) {
    lines.push("", "## Main Points");
    for (const point of mainPoints) {
      lines.push(`- ${point}`);
    }
  }

  if (report.decisions.length > 0) {
    lines.push("", "## Decisions");
    for (const d of report.decisions) {
      lines.push(`- ${d}`);
    }
  }

  if (report.actionItems.length > 0) {
    lines.push("", "## Action Items");
    for (const item of report.actionItems) {
      lines.push(`- [ ] ${item}`);
    }
  }

  if (report.segments.length > 0) {
    lines.push("", "## Transcript");
    for (const seg of report.segments) {
      lines.push(`- \`[${formatTimestamp(seg.startSec)}]\` **${seg.speaker}:** ${seg.text}`);
    }
  }

  const tags = [
    "meeting",
    session.isPublic ? "public-meeting" : "live-meeting",
    ...report.topics.slice(0, 3),
  ];

  return {
    title,
    body: lines.join("\n"),
    tags,
    report,
  };
}

/** Builds a compact recent transcript block so Uma answers on-demand questions with full meeting context. */
export function formatRecentMeetingContext(
  session: LiveMeetingSessionState,
  maxUtterances = 24,
): string {
  const recent = session.utterances.slice(-maxUtterances);
  if (recent.length === 0) return "";
  const lines = recent.map((u) => {
    const sec = Math.max(0, Math.floor((u.atMs - session.startedAt) / 1000));
    return `[${formatTimestamp(sec)}] ${u.speaker}: ${u.text}`;
  });
  return [
    `LIVE MEETING CONTEXT ("${session.title || "Live Meeting"}", participants: ${session.participants.join(", ") || "Host"}):`,
    "Someone in the meeting just asked for your input/opinion. Answer concisely, directly, and grounded in the discussion below:",
    ...lines,
  ].join("\n");
}

/**
 * Upserts the structured Meeting Note directly into Watchman's built-in Notes store
 * and notifies the Notes UI (`NOTES_CHANGED_EVENT`). When `ingestMemory` is true
 * (on finalize / meeting end), also ingests the report into Uma's `inmem` memory.
 */
export async function saveLiveMeetingToWatchmanNotes(
  session: LiveMeetingSessionState,
  opts?: { ingestMemory?: boolean },
): Promise<{ note: Note | null; report: DecodedMeetingReport; title: string }> {
  const formatted = formatMeetingNoteMarkdown(session);
  let saved: Note | null = null;
  try {
    saved = await upsertNote({
      id: session.noteId,
      title: formatted.title,
      body: formatted.body,
      tags: formatted.tags,
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(NOTES_CHANGED_EVENT));
    }
  } catch {
    // Non-Tauri / web test environments skip native notes_upsert cleanly.
  }

  if (opts?.ingestMemory && formatted.report.segments.length > 0) {
    await ingestMeetingReportIntoInmem(formatted.report).catch(() => undefined);
  }

  return { note: saved, report: formatted.report, title: formatted.title };
}

/** Saves a decoded recording report (`DecodedMeetingReport`) into Watchman Notes as well. */
export async function saveDecodedReportToWatchmanNotes(
  report: DecodedMeetingReport,
  title?: string,
  shareUrl?: string,
): Promise<Note | null> {
  const session: LiveMeetingSessionState = {
    noteId: `meeting-note-${report.id}`,
    roomId: report.roomId,
    title: title?.trim() || (report.mode === "team" ? `Team Meeting (${report.roomId})` : "Live Meeting"),
    startedAt: report.recordedAt,
    endedAt: report.recordedAt + report.durationMs,
    mode: "silent",
    isPublic: Boolean(shareUrl),
    shareUrl,
    participants: report.speakers,
    utterances: report.segments.map((seg) => ({
      atMs: report.recordedAt + seg.startSec * 1000,
      speaker: seg.speaker,
      text: seg.text,
    })),
  };
  const res = await saveLiveMeetingToWatchmanNotes(session, { ingestMemory: false });
  return res.note;
}
