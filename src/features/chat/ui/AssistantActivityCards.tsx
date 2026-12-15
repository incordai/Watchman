// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { openLink } from "../../browser/model/openLink";
import {
  CONNECTOR_BRAND_META,
  ConnectorBrandIcon,
  normalizeConnectorBrand,
} from "../../../shared/ui/ConnectorBrandIcon";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  File,
  ImagePlus,
  Mic,
  MicOff,
  PenLine,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Undo2,
  User,
  X,
} from "../../../shared/ui/icons";
import {
  buildCardVoiceSummary,
  playingCardAudioId,
  registerCardAudioSummary,
  subscribeCardAudioPlaying,
  toggleCardAudioPlayback,
} from "../model/cardAudio";
import {
  decideApprovalCard,
  fetchDailyFeed,
  promoteEarnedAutonomy,
  undoActionCard,
  type ActivityCard,
  type EarnedAutonomySuggestion,
  type LiveSystemContext,
  type LiveSystemWeather,
} from "../model/inagentClient";
import {
  buildExecutiveSummary,
  classifyCardChannel,
  extractDocsFromCard,
  extractNewsFromCard,
  extractRadarChartsFromCard,
  extractTodayChannelCounts,
  isRawXHashtagNoise,
  normalizeWeatherCardData,
  type TodayChannelKey,
  type WeatherCardData,
} from "../model/chatCardsData";
import { DocsBox } from "./DocsBox";
import { NewsBox } from "./NewsBox";
import { RadarChartBox } from "./RadarChartBox";
import { TodayChannelStrip } from "./TodayChannelStrip";
import { WeatherBox } from "./WeatherBox";
import { Dictation, type DictationState } from "../../voice/model/dictation";
import { fetchEngineVoices, type EngineVoices } from "../../voice/model/engineSpeech";
import { speak, stopSpeaking } from "../../voice/model/speech";
import {
  dictationLanguage,
  loadVoicePreferences,
  saveEngineVoice,
} from "../../voice/model/voicePreferences";
import { GreetingDotArt, parseBriefingSlot } from "./GreetingDotArt";

/*
 * Daily Autonomous Personal Assistant feed cards rendered inside the standalone
 * Personal Chat window (`GET /v1/personal/feed?date=YYYY-MM-DD`).
 *
 * Renders brand-icon Receipt, Draft Approval, Watch/Trend/Calendar cards, and
 * Earned Autonomy promotion banners. Returns `null` when empty or offline.
 */

export interface AssistantActivityCardsProps {
  /** Local `"YYYY-MM-DD"` date of the currently selected Personal Chat thread. */
  date: string;
  /** Incrementing token to trigger a fresh feed load (e.g. after send or "Sync Watch & DNA"). */
  refreshToken?: number;
  /** Populates the Chat composer with a 1-tap draft prompt from Watch/Trend/Calendar cards. */
  onAskToDraft?: (prompt: string) => void;
  /** Called when cards finish loading so the parent History chat records the exact latest date & time. */
  onActivityLoaded?: (latestTimestampMs: number, count: number) => void;
  /** Optional clock override for deterministic unit tests (epoch seconds). */
  nowUnix?: () => number;
  /** Optional live system context (weather, date/day) from `GET /v1/personal/context/live`. */
  liveContext?: LiveSystemContext | null;
}

function defaultNowUnix(): number {
  return Math.floor(Date.now() / 1000);
}

function parseCardDate(card: ActivityCard): Date | null {
  if (card.timestamp) {
    const parsed = Date.parse(card.timestamp);
    if (!Number.isNaN(parsed)) return new Date(parsed);
  }
  if (card.created_at_unix && card.created_at_unix > 0) {
    return new Date(card.created_at_unix * 1000);
  }
  return null;
}

/** Format the exact date & time of a message, email, draft, or calendar event (never drops the date). */
export function formatCardTimestamp(card: ActivityCard): string {
  const dt = parseCardDate(card);
  if (dt) {
    return dt.toLocaleString([], {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return card.timestamp || "";
}

export interface StructuredCardView {
  partyLabel: "From" | "To" | null;
  partyName: string | null;
  partyAddress: string | null;
  subject: string;
  calendarSlots: string | null;
  summaryLine: string | null;
  cleanBody: string;
  imageUrls: string[];
  mediaBadges: Array<{ kind: "image" | "video" | "audio" | "file"; label: string }>;
}

const IMAGE_URL_RE =
  /https?:\/\/(?:pbs\.twimg\.com\/(?:media|ext_tw_video_thumb|tweet_video_thumb|card_img)\/[^\s<>"')]+|[^\s<>"')]+?\.(?:png|jpe?g|webp|gif|avif)(?:\?[^\s<>"')]*)?)/gi;

/** Strip noisy scraped X/social UI chrome ("New post notifications for...", t.co shortlinks, raw counters) so only clean readable content shows. */
export function cleanReadableSocialBody(raw: string, connector: string): string {
  const brand = normalizeConnectorBrand(connector);
  let text = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\r\n/g, "\n");
  const lowConn = connector.toLowerCase();
  if (brand === "x" || brand === "linkedin" || lowConn.includes("reddit")) {
    const lines = text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => {
        if (!l) return false;
        if (/^new\s+post\s+notifications?\s+for\b/i.test(l)) return false;
        if (/^(?:show\s+more|show\s+less|translate\s+post|view\s+more\s+replies|reposted|liked\s+your|quoted|bookmarked|views?|follow\s+back)$/i.test(l)) return false;
        if (/^replying\s+to\s+@[\w_]+(?:\s+and\s+@[\w_]+)*$/i.test(l)) return false;
        if (/^(?:\d+(?:\.\d+)?[KMB]?\s*(?:likes?|reposts?|retweets?|replies|views?|bookmarks?)|\d+(?:\.\d+)?[KMB]?)$/i.test(l)) return false;
        return true;
      })
      .map((l) =>
        l
          .replace(/https?:\/\/t\.co\/[A-Za-z0-9]+/gi, "")
          .replace(IMAGE_URL_RE, "")
          .replace(/\s{2,}/g, " ")
          .trim(),
      )
      .filter(Boolean);
    text = lines.join("\n");
  }
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

const SPAM_PROMO_RE =
  /\b(?:giveaway|airdrop|claim\s+now|dm\s+(?:for|me\s+for)\s+promo|follow\s*\+?\s*(?:rt|retweet)|retweet\s+to\s+win|100x\s+gem|join\s+(?:my|our)\s+telegram|free\s+signals?|limited\s+time\s+offer|discount\s+code|use\s+code\b|sponsored\s+post|click\s+the\s+link\s+in\s+bio|new\s+post\s+notifications?\s+for)\b/i;

function countMeaningfulWords(text: string): number {
  const stripped = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[@#][\w_]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim();
  if (!stripped) return 0;
  return stripped.split(/\s+/).filter((w) => w.length >= 2).length;
}

/**
 * Filter out noisy, spammy, textless image-only, or unreadable scraped items so the Chat UI
 * only displays important, high-signal, readable content.
 */
export function isCardReadableForUi(card: ActivityCard): boolean {
  if (card.kind === "draft" || card.kind === "receipt" || card.kind === "calendar") return true;
  if (parseBriefingSlot(card.connector, card.title)) return true;
  const meta = (card.meta ?? {}) as Record<string, unknown>;
  if (
    (Array.isArray(meta.charts) && meta.charts.length > 0) ||
    (Array.isArray(meta.news) && meta.news.length > 0) ||
    (Array.isArray(meta.docs) && meta.docs.length > 0)
  ) {
    return true;
  }
  const brand = normalizeConnectorBrand(card.connector);
  const lowConn = card.connector.toLowerCase();
  const isSocialFeed = brand === "x" || brand === "linkedin" || lowConn.includes("reddit");
  const combinedRaw = `${card.title || ""}\n${card.body || ""}`;
  if (SPAM_PROMO_RE.test(combinedRaw)) {
    return false;
  }
  const bodyClean = cleanReadableSocialBody(card.body || "", card.connector);
  const summaryClean = (card.summary || "").trim();
  const meaningfulWords = countMeaningfulWords(bodyClean || summaryClean);

  // Never show raw unparsed JSON blobs or empty stubs.
  if (bodyClean.startsWith("{") && bodyClean.endsWith("}") && bodyClean.includes('":')) {
    return false;
  }
  // For social/X watch posts: drop textless image-only posts, hashtag/mention-only fluff, and low-value fragments.
  if (isSocialFeed) {
    if (bodyClean.length < 24 || meaningfulWords < 4) {
      return false;
    }
  }
  if (!bodyClean && !summaryClean && card.title.trim().length < 12) {
    return false;
  }
  return true;
}
const MEDIA_TAG_PATTERNS: Array<{ re: RegExp; kind: "image" | "video" | "audio" | "file"; label: string }> = [
  { re: /\[(?:image|photo|picture|img)\]/i, kind: "image", label: "Image attachment" },
  { re: /\[(?:video|gif|reel)\]/i, kind: "video", label: "Video attachment" },
  { re: /\[(?:audio|voice(?:\s+note)?|ptt)\]/i, kind: "audio", label: "Voice / Audio" },
  { re: /\[(?:document|pdf|file|attachment)\]/i, kind: "file", label: "Document attachment" },
];

/**
 * Separates raw email/WhatsApp/draft text into clean structured metadata:
 * From/To on top, clean Subject, Calendar free slots strip, clean collapsible body,
 * and inline image URLs / media attachment indicators.
 */
export function parseStructuredCard(card: ActivityCard): StructuredCardView {
  let fromName: string | null = card.recipient?.trim() || null;
  let fromAddress: string | null = null;
  let subject = card.title.trim();
  const bodyLines = (card.body || "").replace(/\r\n/g, "\n").split("\n");
  const keptLines: string[] = [];

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i] ?? "";
    if (i < 6) {
      const fromMatch = line.match(/^From:\s*(.+)$/i);
      if (fromMatch) {
        const rawFrom = fromMatch[1]!.trim();
        const addrMatch = rawFrom.match(/^(.*?)\s*<([^>]+)>$/);
        if (addrMatch) {
          const parsedName = addrMatch[1]!.trim().replace(/^["']|["']$/g, "");
          if (parsedName) fromName = parsedName;
          fromAddress = addrMatch[2]!.trim();
        } else if (rawFrom.includes("@")) {
          fromAddress = rawFrom;
        } else if (rawFrom) {
          fromName = rawFrom;
        }
        continue;
      }
      const subjMatch = line.match(/^Subject:\s*(.+)$/i);
      if (subjMatch) {
        const parsedSubj = subjMatch[1]!.trim();
        if (parsedSubj) subject = parsedSubj;
        continue;
      }
    }
    keptLines.push(line);
  }

  // Clean duplicated prefixes from titles like "Meeting email from Alice: Q4 Sync" or "Reply draft to Bob: Invoice"
  const titleFromMatch = card.title.match(
    /^(?:Meeting email from|Email from|Reply draft to|Reply to|WhatsApp from)\s+([^:—-]+?)\s*[:—-]\s*(.+)$/i,
  );
  if (titleFromMatch) {
    if (!fromName) fromName = titleFromMatch[1]!.trim();
    if (subject === card.title.trim()) {
      subject = titleFromMatch[2]!.trim();
    }
  } else {
    const waAskMatch = card.title.match(/^(.+?)\s+(?:asked if you're free|needs a reply on WhatsApp)$/i);
    if (waAskMatch && !fromName) {
      fromName = waAskMatch[1]!.trim();
    }
  }

  let cleanBody = keptLines.join("\n").replace(/^\n+/, "").trim();

  // Extract Calendar free slots cleanly from summary so they get their own dedicated strip.
  let calendarSlots: string | null = null;
  let summaryLine: string | null = card.summary?.trim() || null;
  if (summaryLine) {
    const slotMatch = summaryLine.match(
      /(?:—|-)?\s*(?:Calendar free slots:|I checked your calendar:\s*you're free)\s*(.+)$/i,
    );
    if (slotMatch) {
      calendarSlots = slotMatch[1]!.trim().replace(/\.?\s*Pick a time.*$/i, "").trim();
      summaryLine = summaryLine.slice(0, slotMatch.index).trim().replace(/[—-]\s*$/, "").trim() || null;
    }
  }
  const briefingSlot = parseBriefingSlot(card.connector, card.title);
  if (briefingSlot) {
    // GreetingDotArt already renders "Good Morning / Afternoon / Evening / Night" + the daily spark/tip.
    // Strip redundant slot prefix from the card subject and drop any duplicate tip/summary line from the body
    // so the morning message never repeats the same greeting or tip 2-3 times in one card.
    const slotPrefixRe = /^good\s+(?:morning|afternoon|evening|night)\s*(?:[·—–\-:]\s*)?/i;
    const trimmedSubject = subject.replace(slotPrefixRe, "").trim();
    if (trimmedSubject) subject = trimmedSubject;

    const rawSummary = card.summary?.trim() ?? "";
    if (rawSummary && cleanBody) {
      const normSummary = rawSummary.replace(/^[^\p{L}\p{N}]+/u, "").trim().toLowerCase();
      const keptLines = cleanBody.split("\n").filter((line) => {
        const normLine = line.replace(/^[^\p{L}\p{N}]+/u, "").trim().toLowerCase();
        if (!normLine) return true;
        if (normSummary && (normLine === normSummary || normLine.includes(normSummary))) return false;
        return true;
      });
      cleanBody = keptLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    }
    summaryLine = null;
  }

  if (summaryLine && cleanBody) {
    const normSummary = summaryLine.replace(/^[^\p{L}\p{N}]+/u, "").trim().toLowerCase();
    const probe = normSummary.slice(0, 40);
    if (probe && cleanBody.toLowerCase().includes(probe)) {
      summaryLine = null;
    }
  }

  // Extract image URLs & media placeholders from raw body/url/meta BEFORE stripping image links from display prose
  const metaRec = (card.meta ?? {}) as Record<string, unknown>;
  const metaMediaUrls = Array.isArray(metaRec.media_urls)
    ? metaRec.media_urls.filter((u): u is string => typeof u === "string")
    : [];
  const metaSingleImg = typeof metaRec.image_url === "string" ? [metaRec.image_url] : [];
  const searchSpace = `${cleanBody}\n${card.url ?? ""}`;
  const imageUrlSet = new Set<string>([...metaSingleImg, ...metaMediaUrls]);
  for (const match of searchSpace.matchAll(IMAGE_URL_RE)) {
    if (match[0]) imageUrlSet.add(match[0]);
  }
  const imageUrls = Array.from(imageUrlSet)
    .filter((u) => /^https?:\/\//i.test(u) && !/\.svg(?:\?|$)/i.test(u))
    .slice(0, 4);

  cleanBody = cleanReadableSocialBody(cleanBody, card.connector);

  const mediaBadges: Array<{ kind: "image" | "video" | "audio" | "file"; label: string }> = [];
  for (const pat of MEDIA_TAG_PATTERNS) {
    if (pat.re.test(cleanBody)) {
      mediaBadges.push({ kind: pat.kind, label: pat.label });
    }
  }

  const partyLabel: "From" | "To" | null = fromName || fromAddress
    ? card.kind === "draft" || card.kind === "receipt"
      ? "To"
      : "From"
    : null;

  return {
    partyLabel,
    partyName: fromName,
    partyAddress: fromAddress,
    subject: subject || card.title,
    calendarSlots,
    summaryLine,
    cleanBody,
    imageUrls,
    mediaBadges,
  };
}

function CardMediaStrip({
  imageUrls,
  mediaBadges,
}: {
  imageUrls: readonly string[];
  mediaBadges: readonly { kind: "image" | "video" | "audio" | "file"; label: string }[];
}) {
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});
  if (imageUrls.length === 0 && mediaBadges.length === 0) return null;

  return (
    <div data-card-media className="mt-1 flex flex-wrap items-center gap-2">
      {imageUrls.map((url) =>
        failedUrls[url] ? (
          <a
            key={url}
            href={url}
            onClick={(event) => {
              event.preventDefault();
              void openLink(url);
            }}
            className="inline-flex items-center gap-1.5 rounded border border-stroke bg-content/[0.04] px-2 py-1 text-[11px] text-content/75 hover:bg-content/[0.08]"
          >
            <ImagePlus className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <span>View image</span>
            <ExternalLink className="h-3 w-3 opacity-60" aria-hidden="true" />
          </a>
        ) : (
          <a
            key={url}
            href={url}
            onClick={(event) => {
              event.preventDefault();
              void openLink(url);
            }}
            className="group relative block overflow-hidden rounded border border-stroke bg-content/[0.03]"
            title={url}
          >
            <img
              src={url}
              alt="Message media preview"
              loading="lazy"
              onError={() => setFailedUrls((prev) => ({ ...prev, [url]: true }))}
              className="h-24 w-auto max-w-[180px] object-cover transition-transform group-hover:scale-[1.02]"
            />
          </a>
        ),
      )}
      {mediaBadges.map((badge, idx) => (
        <span
          key={`${badge.kind}-${idx}`}
          className="inline-flex items-center gap-1.5 rounded border border-stroke bg-content/[0.04] px-2 py-0.5 text-[11px] text-content/70"
        >
          {badge.kind === "image" ? (
            <ImagePlus className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          ) : (
            <File className="h-3.5 w-3.5 shrink-0 text-content/60" aria-hidden="true" />
          )}
          <span>{badge.label}</span>
        </span>
      ))}
    </div>
  );
}

function formatCountdown(secondsLeft: number): string {
  const s = Math.max(0, Math.ceil(secondsLeft));
  if (s >= 60) {
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}m ${String(rem).padStart(2, "0")}s`;
  }
  return `${s}s`;
}

const DISMISSED_CARDS_KEY = "watchman.assistant.dismissedCards.v1";
const MAX_DISMISSED_IDS = 1000;

function loadPersistedDismissedIds(): string[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(DISMISSED_CARDS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function savePersistedDismissedIds(ids: readonly string[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(DISMISSED_CARDS_KEY, JSON.stringify(ids.slice(-MAX_DISMISSED_IDS)));
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

function buildAskToDraftPrompt(card: ActivityCard): string {
  const brand = CONNECTOR_BRAND_META[normalizeConnectorBrand(card.connector)].label;
  if (card.kind === "calendar") {
    return `Draft a ${brand} reply or agenda note for "${card.title}"${card.body ? `: ${card.body}` : ""}.`;
  }
  if (card.kind === "trend") {
    return `Draft a short post or commentary in my voice about this ${brand} trend — "${card.title}"${card.body ? `: ${card.body}` : ""}.`;
  }
  return `Draft a ${brand} reply to "${card.title}"${card.body ? ` (${card.body})` : ""}.`;
}

function ConnectorLogo({ connector }: { connector: string }) {
  const brandId = normalizeConnectorBrand(connector);
  const meta = CONNECTOR_BRAND_META[brandId];
  return (
    <span
      data-connector-logo={brandId}
      title={meta.label}
      aria-label={meta.label}
      className={`inline-flex shrink-0 items-center ${meta.accentClass}`}
    >
      <ConnectorBrandIcon brand={connector} className="size-4 shrink-0" />
    </span>
  );
}

const CARD_SURFACE = "wm-msg-draft-card liquid-glass relative min-w-0 max-w-full overflow-hidden";
const CARD_BODY = "flex min-w-0 max-w-full flex-col gap-2";
const CARD_FOOTER = "mt-1.5 flex flex-wrap items-center gap-1.5";
const PRIMARY_BTN = "btn btn-ghost btn-xs text-accent font-semibold active:scale-[0.97]";
const SECONDARY_BTN = "btn btn-ghost btn-xs active:scale-[0.97]";

function SoundWaveIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

function CardAudioButton({
  cardId,
  title,
  summaryText,
  tags,
  pushRight = false,
}: {
  cardId: string;
  title: string;
  summaryText: string;
  tags: readonly string[];
  pushRight?: boolean;
}) {
  const [playingId, setPlayingId] = useState<string | null>(() => playingCardAudioId());

  useEffect(() => subscribeCardAudioPlaying(setPlayingId), []);

  useEffect(() => {
    if (!summaryText.trim()) return;
    registerCardAudioSummary(cardId, title, summaryText, tags);
  }, [cardId, title, summaryText, tags]);

  if (!summaryText.trim()) return null;
  const isPlaying = playingId === cardId;

  return (
    <button
      type="button"
      data-card-play-audio={cardId}
      aria-label={isPlaying ? `Stop voice summary for ${title}` : `Play voice summary for ${title}`}
      aria-pressed={isPlaying}
      title={isPlaying ? "Stop voice summary" : "Play recorded voice summary"}
      onClick={() => void toggleCardAudioPlayback(cardId, summaryText)}
      className={`${pushRight ? "ml-auto " : ""}inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold normal-case tracking-normal transition-colors ${
        isPlaying
          ? "border-accent bg-accent/20 text-accent"
          : "border-accent/40 bg-accent/10 text-accent hover:bg-accent/20"
      }`}
    >
      {isPlaying ? <Square className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <SoundWaveIcon />}
      <span>{isPlaying ? "Stop" : "Listen"}</span>
    </button>
  );
}

function ReceiptCardRow({
  card,
  nowSec,
  busy,
  error,
  onUndo,
  onDismiss,
}: {
  card: ActivityCard;
  nowSec: number;
  busy: boolean;
  error?: string;
  onUndo: (card: ActivityCard) => void;
  onDismiss: (id: string) => void;
}) {
  const undoUntil = card.undo_until_unix ?? 0;
  const remaining = undoUntil > nowSec ? undoUntil - nowSec : 0;
  const canUndo = card.status === "scheduled_undo" && remaining > 0 && Boolean(card.action_id || card.id);
  const timeText = formatCardTimestamp(card);
  const voiceSummary = useMemo(() => buildCardVoiceSummary({ card }), [card]);
  const audioTags = useMemo(() => [card.connector, card.kind], [card.connector, card.kind]);

  const statusTone =
    card.status === "undone"
      ? { label: "Undone", cls: "text-content/50" }
      : canUndo
        ? { label: `Sending in ${formatCountdown(remaining)}`, cls: "text-accent" }
        : { label: "Sent", cls: "text-emerald-500 dark:text-emerald-400" };

  return (
    <article
      data-activity-card={card.id}
      data-activity-kind="receipt"
      data-activity-status={card.status}
      className={CARD_SURFACE}
    >
      <div className={CARD_BODY}>
        <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-wide">
          <ConnectorLogo connector={card.connector} />
          <span
            data-receipt-status={card.id}
            className={`inline-flex items-center gap-1 tabular-nums ${statusTone.cls}`}
          >
            {canUndo ? <Clock className="h-3 w-3" aria-hidden="true" /> : null}
            <span>{statusTone.label}</span>
          </span>
          {timeText ? (
            <span
              data-card-timestamp={card.id}
              title={timeText}
              className="ml-auto font-normal normal-case tracking-normal text-content/65 tabular-nums"
            >
              {timeText}
            </span>
          ) : null}
          <CardAudioButton
            cardId={card.id}
            title={card.title}
            summaryText={voiceSummary}
            tags={audioTags}
            pushRight={!timeText}
          />
          <button
            type="button"
            data-dismiss-card={card.id}
            aria-label="Remove notification"
            title="Remove notification"
            onClick={() => onDismiss(card.id)}
            className="inline-flex items-center justify-center rounded p-0.5 text-content/40 hover:bg-content/8 hover:text-content/80"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <h3 className="text-[13px] font-semibold leading-snug text-content">{card.title}</h3>

        {card.body ? (
          <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-content/75 select-text">
            {card.body}
          </p>
        ) : null}

        {error ? (
          <p data-card-error={card.id} className="text-[11px] text-red-400">
            {error}
          </p>
        ) : null}
      </div>

      {canUndo ? (
        <div className={CARD_FOOTER}>
          <button
            type="button"
            data-card-undo={card.id}
            disabled={busy}
            onClick={() => onUndo(card)}
            className={`${SECONDARY_BTN} inline-flex items-center gap-1 tabular-nums`}
          >
            <Undo2 className="h-3 w-3" aria-hidden="true" />
            <span>{busy ? "Undoing…" : `Undo (${formatCountdown(remaining)})`}</span>
          </button>
        </div>
      ) : null}
    </article>
  );
}

let cachedVoicesPromise: Promise<EngineVoices> | null = null;
function loadLocalVoicesOnce(): Promise<EngineVoices> {
  if (!cachedVoicesPromise) {
    cachedVoicesPromise = fetchEngineVoices().catch(() => ({ voices: [], defaultVoice: "" }));
  }
  return cachedVoicesPromise;
}

function formatVoiceLabel(voiceId: string): string {
  const parts = voiceId.split("_");
  if (parts.length < 2) return voiceId;
  const name = parts.slice(1).join(" ");
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} (${parts[0]})`;
}

function DraftApprovalCardRow({
  card,
  busy,
  error,
  onDecide,
  onAskToDraft,
  onDismiss,
}: {
  card: ActivityCard;
  busy: boolean;
  error?: string;
  onDecide: (card: ActivityCard, decision: "approve" | "reject", editedBody?: string) => void;
  onAskToDraft?: (prompt: string) => void;
  onDismiss: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(card.body);
  const [rewriteOpen, setRewriteOpen] = useState(false);
  const [rewriteInput, setRewriteInput] = useState("");
  const [micState, setMicState] = useState<DictationState>("idle");
  const [micError, setMicError] = useState("");
  const [voices, setVoices] = useState<string[]>([]);
  const [selectedVoice, setSelectedVoice] = useState<string>(() => loadVoicePreferences().engineVoice);
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const dictationRef = useRef<Dictation | null>(null);

  useEffect(() => {
    setDraftText(card.body);
  }, [card.body]);

  useEffect(() => {
    let alive = true;
    void loadLocalVoicesOnce().then((res) => {
      if (!alive || res.voices.length === 0) return;
      setVoices(res.voices);
      setSelectedVoice((prev) => prev || res.defaultVoice || res.voices[0] || "");
    });
    return () => {
      alive = false;
      dictationRef.current?.stop();
      dictationRef.current = null;
    };
  }, []);

  const toggleRewriteMic = () => {
    setMicError("");
    if (dictationRef.current?.listening) {
      dictationRef.current.stop();
      return;
    }
    const d = new Dictation(
      {
        onText: (spoken) => {
          const clean = spoken.trim();
          if (!clean) return;
          setRewriteInput((prev) => (prev ? `${prev.trim()} ${clean}` : clean));
        },
        onState: (st) => setMicState(st),
        onError: (msg) => setMicError(msg),
      },
      dictationLanguage,
    );
    dictationRef.current = d;
    d.start();
  };

  const handleVoiceChange = (nextVoice: string) => {
    setSelectedVoice(nextVoice);
    saveEngineVoice(nextVoice);
  };

  const handlePreviewVoice = () => {
    const text = draftText.trim();
    if (!text) return;
    if (previewingVoice) {
      stopSpeaking();
      setPreviewingVoice(false);
      return;
    }
    setPreviewingVoice(true);
    void speak(text, {
      source: "engine",
      engineVoice: selectedVoice || undefined,
      what: "draft_preview",
    }).finally(() => setPreviewingVoice(false));
  };

  const submitRewrite = () => {
    dictationRef.current?.stop();
    const addon = rewriteInput.trim();
    if (!addon || !onAskToDraft) return;
    const target = view.partyName || view.partyAddress || card.recipient || card.title;
    const prompt = `Rewrite this ${card.connector} draft for ${target} with these changes: ${addon}\n\nCurrent draft:\n${draftText.trim()}`;
    onAskToDraft(prompt);
    setRewriteInput("");
    setRewriteOpen(false);
  };

  const isPending = card.status === "pending_approval";
  const timeText = formatCardTimestamp(card);
  const view = useMemo(() => parseStructuredCard(card), [card]);

  const statusLabel = isPending
    ? "Your move"
    : card.status === "rejected"
      ? "Rejected"
      : card.status === "sent"
        ? "Sent"
        : "Approved";

  const statusTone = isPending
    ? "text-accent"
    : card.status === "rejected"
      ? "text-content/50"
      : "text-emerald-500 dark:text-emerald-400";

  return (
    <article
      data-activity-card={card.id}
      data-activity-kind="draft"
      data-activity-status={card.status}
      className={CARD_SURFACE}
    >
      <div className={CARD_BODY}>
        <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-wide">
          <ConnectorLogo connector={card.connector} />
          <span className="rounded bg-content/[0.06] px-1.5 py-0.5 text-content/70">Draft</span>
          <span data-draft-status={card.id} className={statusTone}>
            {statusLabel}
          </span>
          {timeText ? (
            <span
              data-card-timestamp={card.id}
              title={timeText}
              className="ml-auto inline-flex items-center gap-1 font-normal normal-case tracking-normal text-content/65 tabular-nums"
            >
              <Clock className="h-3 w-3 opacity-70" aria-hidden="true" />
              <span>{timeText}</span>
            </span>
          ) : null}
          <CardAudioButton
            cardId={card.id}
            title={view.subject || card.title}
            summaryText={buildCardVoiceSummary({
              card,
              subject: view.subject,
              cleanBody: draftText,
            })}
            tags={[card.connector, "draft"]}
            pushRight={!timeText}
          />
          <button
            type="button"
            data-dismiss-card={card.id}
            aria-label="Remove notification"
            title="Remove notification"
            onClick={() => onDismiss(card.id)}
            className="inline-flex items-center justify-center rounded p-0.5 text-content/40 hover:bg-content/8 hover:text-content/80"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-1 border-b border-stroke/60 pb-2">
          {view.partyLabel ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-content/70">
              <User className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
              <span className="font-medium text-content/50">{view.partyLabel}:</span>
              <span className="font-medium text-content">{view.partyName || view.partyAddress}</span>
              {view.partyName && view.partyAddress ? (
                <span className="font-mono text-[10.5px] text-content/50">&lt;{view.partyAddress}&gt;</span>
              ) : null}
            </div>
          ) : null}
          <h3 className="text-[13px] font-semibold leading-snug text-content">{view.subject}</h3>
        </div>

        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-content/45">
              Proposed Reply
            </span>
            {voices.length > 0 ? (
              <div className="inline-flex items-center gap-1.5">
                <select
                  data-card-voice-select={card.id}
                  aria-label="Voice for reply and social preview"
                  value={selectedVoice}
                  onChange={(e) => handleVoiceChange(e.target.value)}
                  className="rounded border border-stroke/70 bg-transparent px-1.5 py-0.5 text-[10.5px] text-content/80 outline-none focus:border-accent/60"
                >
                  {voices.map((v) => (
                    <option key={v} value={v}>
                      {formatVoiceLabel(v)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-card-voice-preview={card.id}
                  onClick={handlePreviewVoice}
                  title={previewingVoice ? "Stop voice preview" : "Preview draft in selected voice"}
                  className="btn btn-ghost btn-xs inline-flex items-center gap-1 text-[10.5px]"
                >
                  <Play className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>{previewingVoice ? "Stop" : "Listen"}</span>
                </button>
              </div>
            ) : null}
          </div>
          {editing && isPending ? (
            <textarea
              data-card-edit-input={card.id}
              aria-label={`Edit draft for ${card.title}`}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              rows={3}
              className="w-full rounded-sm border border-content/15 bg-transparent px-2.5 py-1.5 text-[12px] leading-relaxed text-content outline-none focus:border-content/35"
            />
          ) : card.body ? (
            <div className="wm-draft-box">
              <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-content/85 select-text">
                {draftText}
              </p>
            </div>
          ) : null}
        </div>

        {rewriteOpen && isPending ? (
          <div
            data-card-rewrite-popup={card.id}
            className="space-y-2 rounded-sm border border-accent/35 bg-accent/[0.05] p-2.5"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-content/80">
              <span>Add to or rewrite this message (voice or text)</span>
              <button
                type="button"
                onClick={() => {
                  dictationRef.current?.stop();
                  setRewriteOpen(false);
                }}
                aria-label="Close rewrite popup"
                className="rounded p-0.5 text-content/50 hover:bg-content/10 hover:text-content"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
            <div className="flex items-start gap-1.5">
              <textarea
                data-card-rewrite-input={card.id}
                aria-label="What would you like to add or change?"
                placeholder="Type or tap the mic to add details (e.g. 'make it warmer and mention I will call at 7pm')…"
                value={rewriteInput}
                onChange={(e) => setRewriteInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitRewrite();
                  }
                }}
                rows={2}
                className="flex-1 rounded-sm border border-content/20 bg-surface px-2 py-1.5 text-[12px] text-content outline-none focus:border-accent"
              />
              <button
                type="button"
                data-card-rewrite-mic={card.id}
                onClick={toggleRewriteMic}
                aria-label={micState === "listening" ? "Stop voice dictation" : "Speak rewrite instructions"}
                title={micState === "listening" ? "Stop listening" : "Speak rewrite instructions"}
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm border transition ${
                  micState === "listening"
                    ? "border-red-500/60 bg-red-500/15 text-red-400"
                    : "border-stroke bg-content/[0.04] text-content/75 hover:bg-content/10 hover:text-content"
                }`}
              >
                {micState === "listening" ? (
                  <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
            {micState === "listening" ? (
              <p className="text-[10.5px] text-accent">Listening… speak what you want to add or change.</p>
            ) : micState === "transcribing" ? (
              <p className="text-[10.5px] text-content/60">Transcribing…</p>
            ) : null}
            {micError ? <p className="text-[10.5px] text-red-400">{micError}</p> : null}
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                data-card-rewrite-submit={card.id}
                disabled={!rewriteInput.trim() || !onAskToDraft}
                onClick={submitRewrite}
                className={`${PRIMARY_BTN} inline-flex items-center gap-1 disabled:opacity-45`}
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                <span>Rewrite Draft</span>
              </button>
            </div>
          </div>
        ) : null}

        <CardMediaStrip imageUrls={view.imageUrls} mediaBadges={view.mediaBadges} />

        {error ? (
          <p data-card-error={card.id} className="text-[11px] text-red-400">
            {error}
          </p>
        ) : null}
      </div>

      {isPending ? (
        <div className={CARD_FOOTER}>
          <button
            type="button"
            data-card-approve={card.id}
            disabled={busy}
            onClick={() => {
              const trimmed = draftText.trim();
              const editedBody = trimmed !== card.body.trim() ? trimmed : undefined;
              onDecide(card, "approve", editedBody);
            }}
            className={`${PRIMARY_BTN} inline-flex items-center gap-1`}
          >
            <Check className="h-3 w-3" aria-hidden="true" />
            <span>{busy ? "Sending…" : "Send"}</span>
          </button>
          <button
            type="button"
            data-card-rewrite={card.id}
            disabled={busy}
            onClick={() => setRewriteOpen((v) => !v)}
            className={`${SECONDARY_BTN} inline-flex items-center gap-1`}
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            <span>Rewrite</span>
          </button>
          <button
            type="button"
            data-card-edit-toggle={card.id}
            disabled={busy}
            onClick={() => setEditing((v) => !v)}
            className={`${SECONDARY_BTN} inline-flex items-center gap-1`}
          >
            <PenLine className="h-3 w-3" aria-hidden="true" />
            <span>{editing ? "Done" : "Edit"}</span>
          </button>
          <button
            type="button"
            data-card-reject={card.id}
            disabled={busy}
            onClick={() => onDecide(card, "reject")}
            className={`${SECONDARY_BTN} inline-flex items-center gap-1`}
          >
            <X className="h-3 w-3" aria-hidden="true" />
            <span>Reject</span>
          </button>
        </div>
      ) : null}
    </article>
  );
}

function WatchTrendCalendarCardRow({
  card,
  weather,
  onAskToDraft,
  onDismiss,
}: {
  card: ActivityCard;
  weather?: WeatherCardData | null;
  onAskToDraft?: (prompt: string) => void;
  onDismiss: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const briefingSlot = parseBriefingSlot(card.connector, card.title);
  const brandId = normalizeConnectorBrand(card.connector);
  const kindLabel = briefingSlot
    ? briefingSlot === "morning"
      ? "Morning"
      : briefingSlot === "afternoon"
        ? "Afternoon"
        : briefingSlot === "evening"
          ? "Evening"
          : "Night"
    : card.kind === "trend"
      ? "Trend"
      : card.kind === "calendar"
        ? "Calendar"
        : brandId === "gmail" || brandId === "email"
          ? "Email"
          : brandId === "whatsapp"
            ? "WhatsApp"
            : brandId === "x"
              ? "X"
              : "Watch";
  const timeText = formatCardTimestamp(card);
  const view = useMemo(() => parseStructuredCard(card), [card]);
  const radarCharts = useMemo(() => extractRadarChartsFromCard(card), [card]);
  const chartSymbolSet = useMemo(
    () => new Set(radarCharts.map((c) => c.symbol.toUpperCase())),
    [radarCharts],
  );
  const newsItems = useMemo(
    () => extractNewsFromCard(card, chartSymbolSet),
    [card, chartSymbolSet],
  );
  const docItems = useMemo(() => extractDocsFromCard(card), [card]);
  const cardMeta = (card.meta && typeof card.meta === "object" ? card.meta : {}) as Record<string, unknown>;
  const metaExecutiveSummary =
    typeof cardMeta.executive_summary === "string" && cardMeta.executive_summary.trim()
      ? cardMeta.executive_summary.trim()
      : null;
  const metaHealthTip =
    typeof cardMeta.health_tip === "string" && cardMeta.health_tip.trim()
      ? cardMeta.health_tip.trim()
      : null;
  const metaLifeTip =
    typeof cardMeta.life_tip === "string" && cardMeta.life_tip.trim()
      ? cardMeta.life_tip.trim()
      : null;
  const cardWeather = useMemo(() => {
    if (weather) return weather;
    const rawW = cardMeta.weather;
    if (rawW && typeof rawW === "object") {
      return normalizeWeatherCardData(rawW as LiveSystemWeather);
    }
    return null;
  }, [weather, cardMeta.weather]);
  const executiveSummary = useMemo(
    () =>
      metaExecutiveSummary ||
      view.summaryLine ||
      (radarCharts.length > 0 || newsItems.length > 0 || docItems.length > 0
        ? buildExecutiveSummary(radarCharts, newsItems, docItems)
        : null),
    [metaExecutiveSummary, view.summaryLine, radarCharts, newsItems, docItems],
  );
  const showWeather = Boolean((briefingSlot || card.connector === "research") && cardWeather);
  const isRadarCard = card.connector === "research" || card.kind === "trend";
  const voiceSummary = useMemo(
    () =>
      buildCardVoiceSummary({
        card,
        executiveSummary,
        subject: view.subject,
        cleanBody: view.cleanBody,
        calendarSlots: view.calendarSlots,
        charts: radarCharts,
        news: newsItems,
        docs: docItems,
      }),
    [card, executiveSummary, view.subject, view.cleanBody, view.calendarSlots, radarCharts, newsItems, docItems],
  );
  const audioTags = useMemo(
    () => [card.connector, card.kind, ...(briefingSlot ? ["briefing", briefingSlot] : [])],
    [card.connector, card.kind, briefingSlot],
  );
  const hideRawDump = Boolean(
    briefingSlot ||
      (isRadarCard &&
        (radarCharts.length > 0 || newsItems.length > 0 || docItems.length > 0 || Boolean(executiveSummary))),
  );
  const isLongBody = view.cleanBody.length > 220;
  const shownBody =
    hideRawDump
      ? ""
      : isLongBody && !expanded
        ? `${view.cleanBody.slice(0, 220).trimEnd()}…`
        : view.cleanBody;
  const showKindBadge = !briefingSlot && !isRadarCard;
  const showCardSubjectHeader = !briefingSlot && (!isRadarCard || Boolean(view.partyLabel));

  return (
    <article
      data-activity-card={card.id}
      data-activity-kind={card.kind}
      data-activity-status={card.status}
      className={CARD_SURFACE}
    >
      <div className={CARD_BODY}>
        <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-wide">
          <ConnectorLogo connector={card.connector} />
          {showKindBadge ? (
            <span className="rounded bg-content/[0.06] px-1.5 py-0.5 text-content/70">{kindLabel}</span>
          ) : null}
          {card.status === "needs_reply" ? (
            <span className="text-accent">Needs reply</span>
          ) : null}
          {timeText ? (
            <span
              data-card-timestamp={card.id}
              title={timeText}
              className="ml-auto inline-flex items-center gap-1 font-normal normal-case tracking-normal text-content/65 tabular-nums"
            >
              <Clock className="h-3 w-3 opacity-70" aria-hidden="true" />
              <span>{timeText}</span>
            </span>
          ) : null}
          <CardAudioButton
            cardId={card.id}
            title={view.subject || card.title}
            summaryText={voiceSummary}
            tags={audioTags}
            pushRight={!timeText}
          />
          <button
            type="button"
            data-card-dismiss={card.id}
            aria-label={`Dismiss ${card.title}`}
            onClick={() => onDismiss(card.id)}
            className="rounded-sm p-0.5 text-content/40 hover:bg-content/10 hover:text-content"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {briefingSlot ? (
          <GreetingDotArt
            slot={briefingSlot}
            dateKey={card.timestamp?.slice(0, 10)}
            assistantName={card.recipient}
            sparkOverride={card.summary}
            compact
          />
        ) : showCardSubjectHeader ? (
          /* Clean structured From + Subject header on top (skipped on briefing & radar cards to avoid duplicate titles) */
          <div className="min-w-0 space-y-1 border-b border-stroke/50 pb-2">
            {view.partyLabel ? (
              <div data-card-sender={card.id} className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-content/70">
                <User className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
                <span className="font-medium text-content/50">{view.partyLabel}:</span>
                <span className="break-words font-medium text-content">{view.partyName || view.partyAddress}</span>
                {view.partyName && view.partyAddress ? (
                  <span className="break-all font-mono text-[10.5px] text-content/50">&lt;{view.partyAddress}&gt;</span>
                ) : null}
              </div>
            ) : null}
            <h3 data-card-subject={card.id} className="break-words text-[13px] font-semibold leading-snug text-content">
              {view.subject}
            </h3>
          </div>
        ) : null}

        {/* Dedicated Calendar free slots strip when present */}
        {view.calendarSlots ? (
          <div
            data-card-calendar-slots={card.id}
            className="flex items-start gap-1.5 rounded-sm border border-accent/25 bg-accent/[0.06] px-2.5 py-1.5 text-[11px] text-content/85"
          >
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <div>
              <span className="font-medium text-content">Free slots: </span>
              <span>{view.calendarSlots}</span>
            </div>
          </div>
        ) : null}

        {/* Concise AI summary synthesizing weather, markets, news, and DNA tips */}
        {executiveSummary ? (
          <p className="break-words text-[12px] leading-relaxed text-content/85">{executiveSummary}</p>
        ) : null}

        {metaHealthTip || metaLifeTip ? (
          <div className="flex flex-col gap-1.5 rounded-sm border border-stroke/60 bg-content/[0.03] px-2.5 py-1.5 text-[11px] leading-snug text-content/80">
            {metaHealthTip ? (
              <div className="flex items-start gap-2">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500"
                  aria-label="Health tip"
                >
                  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                </svg>
                <span>{metaHealthTip}</span>
              </div>
            ) : null}
            {metaLifeTip ? (
              <div className="flex items-start gap-2">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-label="Action tip" />
                <span>{metaLifeTip}</span>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* High-end graphical Market Radar Charts + AI Up/Down Outlook (embedded in same single card box) */}
        {radarCharts.length > 0 ? <RadarChartBox assets={radarCharts} embedded /> : null}

        {/* Location Weather & Structured News — embedded seamlessly inside this same card */}
        {showWeather && cardWeather ? <WeatherBox weather={cardWeather} embedded /> : null}
        {newsItems.length > 0 ? <NewsBox items={newsItems} embedded /> : null}
        {docItems.length > 0 ? <DocsBox items={docItems} embedded /> : null}

        {/* Clean message body (stripped of raw From:/Subject: headers; hidden when visual charts/news replace raw dump) */}
        {shownBody ? (
          <div className="min-w-0 space-y-1">
            <p className="whitespace-pre-wrap break-words text-[12px] leading-relaxed text-content/75 select-text">
              {shownBody}
            </p>
            {isLongBody ? (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
              >
                {expanded ? (
                  <>
                    <ChevronUp className="h-3 w-3" aria-hidden="true" />
                    <span>Show less</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="h-3 w-3" aria-hidden="true" />
                    <span>Show full message</span>
                  </>
                )}
              </button>
            ) : null}
          </div>
        ) : null}

        <CardMediaStrip imageUrls={view.imageUrls} mediaBadges={view.mediaBadges} />
      </div>

      {!isRadarCard && !briefingSlot && onAskToDraft ? (
        <div className={CARD_FOOTER}>
          <button
            type="button"
            data-card-ask-draft={card.id}
            onClick={() => onAskToDraft(buildAskToDraftPrompt(card))}
            className={`${SECONDARY_BTN} inline-flex items-center gap-1`}
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            <span>Ask assistant to draft</span>
          </button>
        </div>
      ) : null}
    </article>
  );
}

function EarnedAutonomyBanner({
  suggestion,
  busy,
  onDecide,
}: {
  suggestion: EarnedAutonomySuggestion;
  busy: boolean;
  onDecide: (suggestion: EarnedAutonomySuggestion, accept: boolean) => void;
}) {
  return (
    <article
      data-earned-autonomy={suggestion.id}
      className={CARD_SURFACE}
      role="region"
      aria-label={`Earned autonomy suggestion for ${suggestion.contact_name}`}
    >
      <div className={CARD_BODY}>
        <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-wide">
          <ConnectorLogo connector={suggestion.connector} />
          <span className="text-accent">Auto-reply eligible</span>
        </div>
        <h3 className="text-[13px] font-semibold leading-snug text-content">
          {suggestion.contact_name} — {suggestion.clean_approvals}/{suggestion.required_approvals} clean approvals
        </h3>
        <p className="text-[12px] leading-relaxed text-content/70">
          {suggestion.reason || "Promote to auto-reply with an undo countdown window, or keep requiring draft approval."}
        </p>
      </div>

      <div className={CARD_FOOTER}>
        <button
          type="button"
          data-autonomy-promote={suggestion.id}
          disabled={busy}
          onClick={() => onDecide(suggestion, true)}
          className={PRIMARY_BTN}
        >
          Promote to Auto-Reply
        </button>
        <button
          type="button"
          data-autonomy-keep-draft={suggestion.id}
          disabled={busy}
          onClick={() => onDecide(suggestion, false)}
          className={SECONDARY_BTN}
        >
          Keep Draft
        </button>
      </div>
    </article>
  );
}

/** One chronologically ordered chat-stream item produced by the Personal Assistant feed. */
export interface AssistantTimelineItem {
  id: string;
  timestampMs: number;
  node: ReactNode;
}

/** Extract canonical epoch ms for an ActivityCard (oldest -> newest chat ordering). */
export function activityCardTimestampMs(card: ActivityCard): number {
  if (card.created_at_unix && card.created_at_unix > 0) {
    return card.created_at_unix * 1000;
  }
  if (card.timestamp) {
    const parsed = Date.parse(card.timestamp);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

export function useAssistantActivityTimeline({
  enabled = true,
  date,
  refreshToken = 0,
  onAskToDraft,
  onActivityLoaded,
  nowUnix = defaultNowUnix,
  liveContext = null,
}: AssistantActivityCardsProps & { enabled?: boolean }): readonly AssistantTimelineItem[] {
  const [cards, setCards] = useState<ActivityCard[]>([]);
  const [earnedAutonomy, setEarnedAutonomy] = useState<EarnedAutonomySuggestion[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>(() => loadPersistedDismissedIds());
  const [activeChannel, setActiveChannel] = useState<TodayChannelKey>("all");
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [nowSec, setNowSec] = useState<number>(() => nowUnix());

  const loadFeed = useCallback(
    async (signal?: AbortSignal) => {
      if (!enabled) {
        setCards([]);
        setEarnedAutonomy([]);
        return;
      }
      const res = await fetchDailyFeed(date, signal);
      if (signal?.aborted || !res.ok) return;
      setCards(res.data.cards);
      setEarnedAutonomy(res.data.earned_autonomy);
      const count = res.data.cards.length + res.data.earned_autonomy.length;
      if (count > 0 && onActivityLoaded) {
        let latestMs = 0;
        for (const c of res.data.cards) {
          const ms = activityCardTimestampMs(c);
          if (ms > latestMs) latestMs = ms;
        }
        onActivityLoaded(latestMs > 0 ? latestMs : nowUnix() * 1000, count);
      }
    },
    [enabled, date, onActivityLoaded, nowUnix],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadFeed(controller.signal);
    return () => controller.abort();
  }, [loadFeed, refreshToken]);

  useEffect(() => {
    if (!enabled) return;
    const handleFocus = () => {
      void loadFeed();
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [enabled, loadFeed]);

  // Sort chronologically oldest -> newest so Email/WhatsApp/Draft cards flow identically to chat messages:
  // older notifications scroll UP, newer notifications and replies appear at the BOTTOM.
  // Also deduplicate briefing:<slot> cards per day+connector (keeping the latest) so a service
  // restart or duplicate trigger never renders two morning/afternoon/evening/night cards.
  const visibleCards = useMemo(() => {
    const sorted = cards
      .filter((c) => !dismissedIds.includes(c.id) && isCardReadableForUi(c))
      .sort((a, b) => activityCardTimestampMs(a) - activityCardTimestampMs(b));
    const latestBriefingBySlot = new Map<string, string>();
    for (const c of sorted) {
      const slot = parseBriefingSlot(c.connector, c.title);
      if (slot) {
        const dayKey = (c.timestamp ?? "").slice(0, 10) || "today";
        latestBriefingBySlot.set(`${dayKey}:${slot}`, c.id);
      }
    }
    const deduped = sorted.filter((c) => {
      const slot = parseBriefingSlot(c.connector, c.title);
      if (!slot) return true;
      const dayKey = (c.timestamp ?? "").slice(0, 10) || "today";
      return latestBriefingBySlot.get(`${dayKey}:${slot}`) === c.id;
    });

    // Fold standalone X / Twitter trend or watch cards into the latest unified Radar / Briefing
    // card's `meta.x_trends` so X posts appear as the "X" tab in the same NewsBox instead of a separate box.
    const hostIdx = (() => {
      for (let i = deduped.length - 1; i >= 0; i -= 1) {
        const c = deduped[i]!;
        if (c.connector === "research" || c.connector.startsWith("briefing:")) return i;
      }
      return -1;
    })();
    if (hostIdx === -1) {
      return deduped.filter((c) => !isRawXHashtagNoise(c.title || "", c.summary || "", c.id));
    }

    const mergedXEntries: Record<string, unknown>[] = [];
    const absorbedIds = new Set<string>();
    for (const c of deduped) {
      const conn = (c.connector || "").toLowerCase();
      const isXFeedSignal =
        (conn === "x" || conn === "twitter") &&
        c.kind !== "draft" &&
        c.kind !== "receipt" &&
        c.status !== "needs_reply";
      if (!isXFeedSignal) continue;
      absorbedIds.add(c.id);
      // Drop raw trending #hashtag spam cards (e.g. "X Niche Radar · 5 trending #hashtags" / CJK hashtags):
      // trending hashtags stay in background AI context for post ideas and never appear inside Morning/Market cards.
      if (isRawXHashtagNoise(c.title || "", c.summary || "", c.id)) {
        continue;
      }
      const parsed = parseStructuredCard(c);
      const rawMeta = c.meta && typeof c.meta === "object" ? (c.meta as Record<string, unknown>) : {};
      const existingList = Array.isArray(rawMeta.x_trends) ? rawMeta.x_trends : [];
      if (existingList.length > 0) {
        for (const item of existingList) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const itemTitle = typeof rec.title === "string" ? rec.title : "";
          const itemSummary = typeof rec.summary === "string" ? rec.summary : "";
          if (isRawXHashtagNoise(itemTitle, itemSummary)) continue;
          mergedXEntries.push(rec);
        }
      } else {
        const title = parsed.subject || c.title;
        const summary = parsed.summaryLine || parsed.cleanBody.slice(0, 220);
        if (isRawXHashtagNoise(title, summary, c.id)) continue;
        mergedXEntries.push({
          id: c.id,
          category: "X",
          source: "X",
          topic: parsed.partyName || "X",
          title,
          summary,
          url: (c as { source_url?: string }).source_url || rawMeta.source_url,
          image_url: parsed.imageUrls[0] ?? rawMeta.image_url,
        });
      }
    }
    if (absorbedIds.size === 0) return deduped;

    return deduped
      .filter((c) => !absorbedIds.has(c.id))
      .map((c) => {
        if (c.id !== deduped[hostIdx]!.id || mergedXEntries.length === 0) return c;
        const prevMeta = c.meta && typeof c.meta === "object" ? (c.meta as Record<string, unknown>) : {};
        const prevX = Array.isArray(prevMeta.x_trends) ? prevMeta.x_trends : [];
        return {
          ...c,
          meta: {
            ...prevMeta,
            x_trends: [...prevX, ...mergedXEntries],
          },
        };
      });
  }, [cards, dismissedIds]);

  const hasActiveCountdown = useMemo(
    () =>
      visibleCards.some(
        (c) =>
          c.kind === "receipt" &&
          c.status === "scheduled_undo" &&
          (c.undo_until_unix ?? 0) > nowSec,
      ),
    [visibleCards, nowSec],
  );

  useEffect(() => {
    if (!hasActiveCountdown) return;
    const timer = window.setInterval(() => {
      setNowSec(nowUnix());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveCountdown, nowUnix]);

  const handleDecideApproval = useCallback(
    async (card: ActivityCard, decision: "approve" | "reject", editedBody?: string) => {
      const numericId = card.card_id ?? Number(card.id);
      if (!Number.isFinite(numericId)) return;

      setBusyIds((prev) => ({ ...prev, [card.id]: true }));
      setCardErrors((prev) => {
        const next = { ...prev };
        delete next[card.id];
        return next;
      });

      const res = await decideApprovalCard(
        numericId,
        decision,
        card.payload_sha256 ?? undefined,
        editedBody,
      );

      setBusyIds((prev) => ({ ...prev, [card.id]: false }));
      if (!res.ok) {
        setCardErrors((prev) => ({ ...prev, [card.id]: res.error }));
        return;
      }

      if (
        decision === "approve" &&
        res.data.dispatch_result &&
        !res.data.dispatch_result.dispatched &&
        res.data.dispatch_result.note
      ) {
        setCardErrors((prev) => ({
          ...prev,
          [card.id]: res.data.dispatch_result?.note ?? "",
        }));
      }

      setCards((prev) =>
        prev.map((c) => {
          if (c.id !== card.id) return c;
          const nextStatus = res.data.status;
          const updatedBody = editedBody !== undefined ? editedBody : c.body;
          if (decision === "approve" && nextStatus === "scheduled_undo" && res.data.undo_until_unix) {
            return {
              ...c,
              kind: "receipt",
              status: "scheduled_undo",
              body: updatedBody,
              action_id: res.data.action_id ?? c.action_id,
              undo_until_unix: res.data.undo_until_unix,
            };
          }
          return {
            ...c,
            status: nextStatus,
            body: updatedBody,
          };
        }),
      );
      setNowSec(nowUnix());
    },
    [nowUnix],
  );

  const handleUndoAction = useCallback(async (card: ActivityCard) => {
    const actionId = card.action_id || card.id;
    setBusyIds((prev) => ({ ...prev, [card.id]: true }));
    setCardErrors((prev) => {
      const next = { ...prev };
      delete next[card.id];
      return next;
    });

    const res = await undoActionCard(actionId);
    setBusyIds((prev) => ({ ...prev, [card.id]: false }));
    if (!res.ok) {
      setCardErrors((prev) => ({ ...prev, [card.id]: res.error }));
      return;
    }

    setCards((prev) =>
      prev.map((c) =>
        c.id === card.id
          ? { ...c, status: res.data.status || "undone", undo_until_unix: null }
          : c,
      ),
    );
  }, []);

  const handlePromoteAutonomy = useCallback(
    async (suggestion: EarnedAutonomySuggestion, accept: boolean) => {
      setBusyIds((prev) => ({ ...prev, [suggestion.id]: true }));
      const res = await promoteEarnedAutonomy(suggestion.connector, suggestion.contact_key, accept);
      setBusyIds((prev) => ({ ...prev, [suggestion.id]: false }));
      if (res.ok) {
        setEarnedAutonomy((prev) => prev.filter((item) => item.id !== suggestion.id));
      }
    },
    [],
  );

  const handleDismissCard = useCallback((id: string) => {
    setDismissedIds((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      savePersistedDismissedIds(next);
      return next;
    });
  }, []);

  const handleClearAllCards = useCallback(() => {
    setDismissedIds((prev) => {
      const merged = Array.from(new Set([...prev, ...cards.map((c) => c.id)]));
      savePersistedDismissedIds(merged);
      return merged;
    });
    setEarnedAutonomy([]);
  }, [cards]);

  const todayCounts = useMemo(() => extractTodayChannelCounts(visibleCards), [visibleCards]);
  const weatherData = useMemo(
    () => normalizeWeatherCardData(liveContext?.weather),
    [liveContext],
  );
  const filteredCards = useMemo(() => {
    if (activeChannel === "all") return visibleCards;
    return visibleCards.filter((card) => classifyCardChannel(card) === activeChannel);
  }, [visibleCards, activeChannel]);

  return useMemo(() => {
    if (!enabled) return [];
    const items: AssistantTimelineItem[] = [];
    for (const suggestion of earnedAutonomy) {
      items.push({
        id: `autonomy:${suggestion.id}`,
        timestampMs: 0,
        node: (
          <EarnedAutonomyBanner
            key={suggestion.id}
            suggestion={suggestion}
            busy={Boolean(busyIds[suggestion.id])}
            onDecide={(s, accept) => void handlePromoteAutonomy(s, accept)}
          />
        ),
      });
    }
    // Always render the compact channel status strip (Email / WhatsApp / X / Calendar with
    // live counts including 0 badges) whenever the personal feed has any cards, so "0 emails /
    // 0 WhatsApp" always appears as crisp brand icons rather than plain text clutter.
    if (visibleCards.length > 0) {
      items.push({
        id: "today-channel-strip",
        timestampMs: Math.max(0, activityCardTimestampMs(visibleCards[0]!) - 2),
        node: (
          <TodayChannelStrip
            counts={todayCounts}
            activeChannel={activeChannel}
            onSelectChannel={setActiveChannel}
          />
        ),
      });
    }
    if (visibleCards.length > 1) {
      items.push({
        id: "clear-all-notifications",
        timestampMs: Math.max(0, activityCardTimestampMs(visibleCards[0]!) - 1),
        node: (
          <div className="flex items-center justify-end px-1">
            <button
              type="button"
              data-clear-all-notifications
              onClick={handleClearAllCards}
              className="btn btn-ghost btn-xs inline-flex items-center gap-1 text-[11px] text-content/55"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              <span>Clear all ({visibleCards.length})</span>
            </button>
          </div>
        ),
      });
    }
    for (const card of filteredCards) {
      const timestampMs = activityCardTimestampMs(card);
      const node =
        card.kind === "receipt" ? (
          <ReceiptCardRow
            key={card.id}
            card={card}
            nowSec={nowSec}
            busy={Boolean(busyIds[card.id])}
            error={cardErrors[card.id]}
            onUndo={(c) => void handleUndoAction(c)}
            onDismiss={handleDismissCard}
          />
        ) : card.kind === "draft" ? (
          <DraftApprovalCardRow
            key={card.id}
            card={card}
            busy={Boolean(busyIds[card.id])}
            error={cardErrors[card.id]}
            onDecide={(c, decision, editedBody) =>
              void handleDecideApproval(c, decision, editedBody)
            }
            onAskToDraft={onAskToDraft}
            onDismiss={handleDismissCard}
          />
        ) : (
          <WatchTrendCalendarCardRow
            key={card.id}
            card={card}
            weather={weatherData}
            onAskToDraft={onAskToDraft}
            onDismiss={handleDismissCard}
          />
        );
      items.push({ id: card.id, timestampMs, node });
    }
    return items;
  }, [
    enabled,
    earnedAutonomy,
    visibleCards,
    filteredCards,
    todayCounts,
    activeChannel,
    weatherData,
    busyIds,
    cardErrors,
    nowSec,
    handlePromoteAutonomy,
    handleUndoAction,
    handleDecideApproval,
    onAskToDraft,
    handleDismissCard,
    handleClearAllCards,
  ]);
}

export function AssistantActivityCards(props: AssistantActivityCardsProps) {
  const items = useAssistantActivityTimeline({ ...props, enabled: true });
  if (items.length === 0) return null;

  return (
    <div
      data-assistant-activity-cards
      aria-label={`Activity for ${props.date}`}
      className="flex w-full flex-col gap-2 px-4 py-2"
    >
      {items.map((item) => (
        <div key={item.id}>{item.node}</div>
      ))}
    </div>
  );
}
