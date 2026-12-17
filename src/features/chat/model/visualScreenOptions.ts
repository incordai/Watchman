// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Visual-First Screen Inspection -> Option A / B / C -> Smooth Visual Click & Play
 *
 * When the user opens a media, browse, or desktop app (e.g. "open Apple TV and search for new movies",
 * "open Spotify and find chill music", "what's on screen"), Watchman NEVER stops blindly asking
 * "what would you like to search?". Instead it:
 *   1. Opens the target app (and triggers in-app search or section tab when requested).
 *   2. Captures the live visible screen via `incu` `visual_find` (Apple Vision Neural Engine OCR /
 *      WinRT OCR / usls ONNX) to read the real items currently visible on screen.
 *   3. Filters out OS menu bars, window chrome, timestamps, and tiny UI badges, picking the top
 *      2-4 real content titles/cards with their exact track IDs & coordinates.
 *   4. Registers them in `optionDisambiguation` as clickable **Option A / Option B / Option C**
 *      with 0-token direct executors so saying "Option C" / "open C" / "play C" smoothly glides
 *      the pointer to Option C, clicks it, and for media apps automatically hits Play!
 */

import { callIncuReversible, callIncuTool, getIncuSession } from "./incuClient";
import { normalizeAccentText } from "./accentNormalizer";
import {
  formatDisambiguationPrompt,
  setPendingDisambiguation,
  type DisambiguationOption,
  type OptionLetter,
} from "./optionDisambiguation";

export interface VisualScreenTarget {
  trackId?: number;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  confidence: number;
}

export interface VisualScanPayload {
  backend: string;
  screenWidth: number;
  screenHeight: number;
  targets: VisualScreenTarget[];
}

export interface VisualAppBrowseIntent {
  appName: string;
  displayName: string;
  isMediaApp: boolean;
  /** Optional explicit search/browse topic (e.g. "new movies", "severance", "action"). */
  query?: string;
  /** True when user asked to inspect/suggest options on the currently visible screen without opening a new app. */
  inspectCurrentScreenOnly?: boolean;
}

interface AppEntry {
  re: RegExp;
  appName: string;
  displayName: string;
  isMediaApp: boolean;
}

const VISUAL_BROWSE_APPS: readonly AppEntry[] = [
  { re: /\b(?:apple\s+tv(?:\s*\+)?|tv\s+app)\b/i, appName: "TV", displayName: "Apple TV", isMediaApp: true },
  { re: /\bspotify\b/i, appName: "Spotify", displayName: "Spotify", isMediaApp: true },
  { re: /\b(?:apple\s+)?music(?:\s+app)?\b/i, appName: "Music", displayName: "Apple Music", isMediaApp: true },
  { re: /\bnetflix\b/i, appName: "Netflix", displayName: "Netflix", isMediaApp: true },
  { re: /\bprime\s+video\b/i, appName: "Prime Video", displayName: "Prime Video", isMediaApp: true },
  { re: /\bdisney\s*\+?\b/i, appName: "Disney+", displayName: "Disney+", isMediaApp: true },
  { re: /\bpodcasts?\b/i, appName: "Podcasts", displayName: "Podcasts", isMediaApp: true },
  { re: /\bapp\s+store\b/i, appName: "App Store", displayName: "App Store", isMediaApp: false },
  { re: /\b(?:apple\s+)?books?\b/i, appName: "Books", displayName: "Books", isMediaApp: false },
];

const MEDIA_APP_NAMES = new Set([
  "tv",
  "apple tv",
  "spotify",
  "music",
  "apple music",
  "netflix",
  "prime video",
  "disney+",
  "hulu",
  "max",
  "podcasts",
  "youtube",
  "vlc",
  "quicktime player",
]);

/** Common OS menu-bar, sidebar, and chrome labels that should NEVER be suggested as content options. */
const CHROME_NOISE_EXACT = new Set([
  "file",
  "edit",
  "view",
  "window",
  "help",
  "go",
  "account",
  "controls",
  "playback",
  "song",
  "history",
  "bookmarks",
  "profiles",
  "tab",
  "apple",
  "tv",
  "apple tv",
  "apple tv+",
  "home",
  "watch now",
  "originals",
  "store",
  "library",
  "search",
  "browse",
  "listen now",
  "radio",
  "discover",
  "for you",
  "channels",
  "apps",
  "settings",
  "preferences",
  "sign in",
  "log in",
  "subscribe",
  "free trial",
  "start free trial",
  "see all",
  "show all",
  "more",
  "back",
  "next",
  "previous",
  "close",
  "cancel",
  "done",
  "ok",
  "skip",
  "all",
  "movies",
  "tv shows",
  "shows",
  "sports",
  "kids",
  "kids & family",
  "mls",
  "friday night baseball",
  "top charts",
  "new releases",
  "featured",
  "recently added",
  "up next",
  "continue watching",
  "popular",
  "trending",
  "recommended",
  "genres",
  "categories",
]);

const PLAY_BUTTON_QUERIES = [
  "Play",
  "Watch Now",
  "Play Movie",
  "Play Episode",
  "Resume",
  "Start Watching",
  "Listen",
] as const;

const OPTION_LETTERS: readonly OptionLetter[] = ["A", "B", "C", "D"];

/** Parse `visual_find` JSON output safely. */
export function parseVisualFindOutput(rawText: string): VisualScanPayload | null {
  try {
    const parsed = JSON.parse(rawText) as {
      backend?: string;
      screen?: { width?: number; height?: number };
      targets?: Array<{
        track_id?: number;
        label?: string;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        center?: { x?: number; y?: number };
        confidence?: number;
      }>;
    };
    if (!parsed || !Array.isArray(parsed.targets)) return null;
    const screenWidth = Number(parsed.screen?.width) || 1440;
    const screenHeight = Number(parsed.screen?.height) || 900;
    const targets: VisualScreenTarget[] = [];
    for (const t of parsed.targets) {
      const label = typeof t.label === "string" ? t.label.replace(/\s+/g, " ").trim() : "";
      if (!label) continue;
      const x = Number(t.x) || 0;
      const y = Number(t.y) || 0;
      const width = Number(t.width) || 0;
      const height = Number(t.height) || 0;
      const centerX = Number(t.center?.x ?? Math.round(x + width / 2));
      const centerY = Number(t.center?.y ?? Math.round(y + height / 2));
      const confidence = Number(t.confidence) || 0;
      targets.push({
        ...(typeof t.track_id === "number" ? { trackId: t.track_id } : {}),
        label,
        x,
        y,
        width,
        height,
        centerX,
        centerY,
        confidence,
      });
    }
    return {
      backend: parsed.backend ?? "ocr",
      screenWidth,
      screenHeight,
      targets,
    };
  } catch {
    return null;
  }
}

function isNoiseLabel(label: string, target: VisualScreenTarget, screenW: number, screenH: number): boolean {
  const clean = label.trim();
  if (clean.length < 3 || clean.length > 68) return true;
  if (!/[a-zA-Z0-9]{2,}/.test(clean)) return true;

  const lower = clean.toLowerCase();
  if (CHROME_NOISE_EXACT.has(lower)) return true;

  // Exclude macOS/Windows top menu bar and bottom dock/taskbar regions
  const topCutoff = Math.max(40, Math.round(screenH * 0.055));
  const bottomCutoff = Math.round(screenH * 0.94);
  if (target.centerY < topCutoff || target.centerY > bottomCutoff) return true;

  // Exclude narrow left navigation rail icons/headings when wide screen has sidebar
  if (screenW >= 900 && target.x < Math.round(screenW * 0.14) && clean.split(/\s+/).length <= 2 && target.height < 24) {
    return true;
  }

  // Exclude timestamps, durations, battery %, resolutions, ratings, and pure price/metadata badges
  if (/^\d{1,2}:\d{2}(?:\s*[ap]m)?$/i.test(clean)) return true;
  if (/^(?:mon|tue|wed|thu|fri|sat|sun)\b.*\d{1,2}:\d{2}/i.test(clean)) return true;
  if (/^\d{1,3}%$/.test(clean)) return true;
  if (/^(?:hd|4k|uhd|dolby|atmos|sdh|cc|ad|pg|pg-13|tv-ma|tv-14|tv-pg|r|nr|\d+\s*(?:min|hr|hrs|seasons?|episodes?))$/i.test(clean)) {
    return true;
  }
  if (/^\$?\d+(?:\.\d{2})?(?:\s*\/\s*mo(?:nth)?)?$/i.test(clean)) return true;
  if (/^(?:buy|rent|free|new|top\s*\d+|#\d+)$/i.test(clean)) return true;

  return false;
}

/**
 * Selects up to `limit` clean, deduplicated, prominent on-screen content items (movies, shows,
 * songs, products, cards) from a visual OCR scan, ready to present as Option A / B / C.
 */
export function selectVisualContentCandidates(
  scan: VisualScanPayload,
  options?: { query?: string; limit?: number },
): VisualScreenTarget[] {
  const limit = Math.max(2, Math.min(4, options?.limit ?? 3));
  const queryWords = (options?.query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !["new", "the", "for", "and", "movie", "movies", "show", "shows", "watch", "find", "search"].includes(w));

  const filtered = scan.targets.filter(
    (t) => t.confidence >= 0.4 && !isNoiseLabel(t.label, t, scan.screenWidth, scan.screenHeight),
  );

  // Deduplicate identical labels (case-insensitive) or near-overlapping boxes
  const unique: VisualScreenTarget[] = [];
  const seenLabels = new Set<string>();
  for (const item of filtered) {
    const key = item.label.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!key || seenLabels.has(key)) continue;
    const overlaps = unique.some(
      (u) => Math.abs(u.centerX - item.centerX) < 36 && Math.abs(u.centerY - item.centerY) < 22,
    );
    if (overlaps) continue;
    seenLabels.add(key);
    unique.push(item);
  }

  // Score by query relevance, visual prominence (box height/area), central position, and confidence
  const scored = unique.map((item) => {
    const lower = item.label.toLowerCase();
    const queryBoost = queryWords.reduce((acc, w) => acc + (lower.includes(w) ? 35 : 0), 0);
    const heightScore = Math.min(30, item.height * 0.8);
    const wordCount = item.label.split(/\s+/).length;
    const titleLengthScore = wordCount >= 1 && wordCount <= 6 ? 12 : 4;
    const upperMiddleBoost =
      item.centerY >= scan.screenHeight * 0.14 && item.centerY <= scan.screenHeight * 0.82 ? 15 : 0;
    const score = queryBoost + heightScore + titleLengthScore + upperMiddleBoost + item.confidence * 15;
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score || a.item.centerY - b.item.centerY);
  return scored.slice(0, limit).map((s) => s.item);
}

/**
 * Detects requests that open a desktop/media app to browse or search (e.g. "open Apple TV and
 * search for new movies", "open Spotify and find jazz", "what movies are on screen").
 */
export function parseVisualAppBrowseIntent(raw: string): VisualAppBrowseIntent | null {
  const norm = normalizeAccentText(raw).replace(/\s+/g, " ").trim();
  if (!norm || norm.length > 220) return null;

  // Direct "what do you see / show me options on screen" inspection request
  if (
    /^(?:please\s+|can\s+you\s+)?(?:what(?:'s|\s+is|\s+are)\s+(?:on\s+(?:the\s+)?screen|visible|showing)|(?:scan|check|look\s+at|inspect)\s+(?:the\s+)?screen|(?:give|show)\s+me\s+options(?:\s+on\s+screen)?)[.!?]*$/i.test(
      norm,
    )
  ) {
    const activeApp = getIncuSession().activeApp ?? "this app";
    return {
      appName: activeApp,
      displayName: activeApp === "TV" ? "Apple TV" : activeApp,
      isMediaApp: MEDIA_APP_NAMES.has(activeApp.toLowerCase()),
      inspectCurrentScreenOnly: true,
    };
  }

  // Match "open/launch <App> [and/to] search/find/browse/show/watch/play <query?>"
  const matchedApp = VISUAL_BROWSE_APPS.find((entry) => entry.re.test(norm));
  if (!matchedApp) return null;

  const hasOpen = /\b(?:open|launch|start|go\s+to|switch\s+to)\b/i.test(norm);
  const browseMatch =
    /\b(?:search(?:\s+for)?|find|look\s+for|browse|show(?:\s+me)?|suggest|recommend|pick|watch|play)\s+(.+)$/i.exec(
      norm,
    );
  const hasBrowseVerb = Boolean(browseMatch) || /\b(?:movies?|shows?|series|songs?|music|albums?|playlists?|episodes?)\b/i.test(norm);

  if (!hasOpen && !hasBrowseVerb) return null;
  // Plain "open Spotify" without any browse/search intent can still stay on fast open_app,
  // EXCEPT media discovery apps when user asks to search/find/browse/watch/suggest.
  if (!hasBrowseVerb) return null;

  const rawQuery = browseMatch?.[1]
    ?.replace(/\b(?:in|on)\s+(?:apple\s+tv(?:\s*\+)?|tv\s+app|spotify|apple\s+music|music|netflix|prime\s+video|disney\+?)\b/gi, "")
    .replace(/^(?:some|any|me|for|the)\s+/i, "")
    .replace(/[.!?]+$/g, "")
    .trim();

  return {
    appName: matchedApp.appName,
    displayName: matchedApp.displayName,
    isMediaApp: matchedApp.isMediaApp,
    ...(rawQuery ? { query: rawQuery } : {}),
  };
}

function isGenericDiscoveryQuery(query: string | undefined): boolean {
  if (!query) return true;
  const q = query.trim().toLowerCase();
  return /^(?:new\s+movies?|new\s+shows?|new\s+releases?|movies?|shows?|trending|popular|recommended|something\s+(?:good|new)|what(?:'s|\s+is)\s+new)$/.test(
    q,
  );
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function keywordsForLabel(label: string): string[] {
  const words = label
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  return [...new Set([label.toLowerCase(), ...words])].slice(0, 6);
}

/**
 * Clicks the chosen on-screen item smoothly via `visual_click` (falling back to exact saved
 * coordinates) and, for media apps, automatically locates & clicks the visible Play button!
 */
export async function executeVisualScreenOption(params: {
  target: VisualScreenTarget;
  appDisplayName: string;
  isMediaApp: boolean;
  chosenLetter: OptionLetter;
  settleMs?: number;
}): Promise<{ ok: boolean; reply: string; toolsUsed: string[] }> {
  const toolsUsed: string[] = [];
  const clickRes = await callIncuTool("visual_click", {
    query: params.target.label,
    ...(params.target.trackId !== undefined ? { track_id: params.target.trackId } : {}),
    smooth: true,
  });
  toolsUsed.push("incu.visual_click");

  let clicked = clickRes.ok;
  if (!clicked) {
    const fallbackRes = await callIncuTool("click", {
      x: params.target.centerX,
      y: params.target.centerY,
      smooth: true,
    });
    toolsUsed.push("incu.click");
    clicked = fallbackRes.ok;
    if (!clicked) {
      return {
        ok: false,
        reply: `Could not click Option ${params.chosenLetter} ("${params.target.label}") in ${params.appDisplayName}: ${fallbackRes.text}`,
        toolsUsed,
      };
    }
  }

  if (!params.isMediaApp) {
    return {
      ok: true,
      reply: `Opened Option ${params.chosenLetter}: **${params.target.label}** in ${params.appDisplayName}.`,
      toolsUsed,
    };
  }

  // Media app: wait briefly for detail/player view to settle, then visually locate and click Play!
  if ((params.settleMs ?? 750) > 0) {
    await sleepMs(params.settleMs ?? 750);
  }
  const postScanRes = await callIncuTool("visual_find", {
    min_confidence: 0.4,
    max_results: 40,
  });
  toolsUsed.push("incu.visual_find");
  const postScan = postScanRes.ok ? parseVisualFindOutput(postScanRes.text) : null;
  if (postScan) {
    const playTarget = PLAY_BUTTON_QUERIES.map((needle) =>
      postScan.targets.find((t) => {
        const lbl = t.label.trim().toLowerCase();
        return lbl === needle.toLowerCase() || lbl.startsWith(`${needle.toLowerCase()} `);
      }),
    ).find(Boolean);

    if (playTarget) {
      const playClick = await callIncuTool("visual_click", {
        query: playTarget.label,
        ...(playTarget.trackId !== undefined ? { track_id: playTarget.trackId } : {}),
        smooth: true,
      });
      toolsUsed.push("incu.visual_click");
      if (playClick.ok) {
        return {
          ok: true,
          reply: `Started playing Option ${params.chosenLetter}: **${params.target.label}** in ${params.appDisplayName}.`,
          toolsUsed,
        };
      }
    }
  }

  // Fallback for players that start playback on Return/Enter after selecting a card
  await callIncuTool("key", { key: "Return" }).catch(() => undefined);
  toolsUsed.push("incu.key");
  return {
    ok: true,
    reply: `Selected Option ${params.chosenLetter}: **${params.target.label}** in ${params.appDisplayName} and triggered playback.`,
    toolsUsed,
  };
}

/**
 * End-to-end Visual-First Computer Use flow:
 * Opens app (if needed) -> triggers in-app search/tab -> takes visual snapshot via `visual_find` ->
 * registers clickable Option A / B / C in `optionDisambiguation` -> returns spoken/chat prompt!
 */
export async function runVisualAppBrowseAndOfferOptions(params: {
  chatId: string;
  userText: string;
  intent: VisualAppBrowseIntent;
  settleMs?: number;
}): Promise<{ ok: boolean; reply: string; toolsUsed: string[]; optionsCount: number }> {
  const { chatId, userText, intent } = params;
  const settle = params.settleMs ?? 650;
  const toolsUsed: string[] = [];

  if (!intent.inspectCurrentScreenOnly) {
    const opened = await callIncuReversible("open_app", {
      name: intent.appName,
      wait_ms: Math.min(1200, settle),
    });
    toolsUsed.push("incu.open_app");
    if (!opened.ok) {
      return {
        ok: false,
        reply: `Could not open ${intent.displayName}: ${opened.text}`,
        toolsUsed,
        optionsCount: 0,
      };
    }
    if (settle > 0) await sleepMs(settle);
  }

  // If the user requested a specific query (or "new movies"), try navigating to the relevant tab or search box first.
  if (intent.query && !intent.inspectCurrentScreenOnly) {
    if (isGenericDiscoveryQuery(intent.query) && /\bmovies?\b/i.test(intent.query)) {
      const tabClick = await callIncuTool("visual_click", { query: "Movies", smooth: true });
      if (tabClick.ok) {
        toolsUsed.push("incu.visual_click");
        if (settle > 0) await sleepMs(settle);
      }
    } else if (!isGenericDiscoveryQuery(intent.query)) {
      const searchBtn = await callIncuTool("visual_click", { query: "Search", smooth: true });
      if (searchBtn.ok) {
        toolsUsed.push("incu.visual_click");
      } else {
        await callIncuTool("key", { key: "cmd+f" });
        toolsUsed.push("incu.key");
      }
      if (settle > 0) await sleepMs(Math.min(350, settle));
      await callIncuTool("type", { text: intent.query });
      toolsUsed.push("incu.type");
      await callIncuTool("key", { key: "Return" });
      toolsUsed.push("incu.key");
      if (settle > 0) await sleepMs(Math.max(settle, 750));
    }
  }

  // Capture live visual screen snapshot via `visual_find` (Apple Vision / WinRT OCR / usls)
  const scanRes = await callIncuTool("visual_find", {
    min_confidence: 0.4,
    max_results: 60,
  });
  toolsUsed.push("incu.visual_find");

  const scan = scanRes.ok ? parseVisualFindOutput(scanRes.text) : null;
  const candidates = scan ? selectVisualContentCandidates(scan, { query: intent.query, limit: 3 }) : [];

  if (candidates.length < 2) {
    const fallbackMsg = intent.inspectCurrentScreenOnly
      ? `I looked at ${intent.displayName}, but could not read enough distinct titles on screen yet. Tell me what you'd like to search or click.`
      : `Opened ${intent.displayName}${intent.query ? ` for "${intent.query}"` : ""}, but couldn't read clear item titles on screen yet. Tell me a title to click or search.`;
    return { ok: true, reply: fallbackMsg, toolsUsed, optionsCount: candidates.length };
  }

  const options: DisambiguationOption[] = candidates.map((target, idx) => {
    const letter = OPTION_LETTERS[idx] ?? "A";
    return {
      letter,
      label: target.label,
      keywords: keywordsForLabel(target.label),
      clarifiedPrompt: `Click and ${intent.isMediaApp ? "play" : "open"} "${target.label}" in ${intent.displayName}.`,
      execute: () =>
        executeVisualScreenOption({
          target,
          appDisplayName: intent.displayName,
          isMediaApp: intent.isMediaApp,
          chosenLetter: letter,
          settleMs: params.settleMs,
        }),
    };
  });

  const actionVerb = intent.isMediaApp ? "open and play" : "open";
  const heading = intent.inspectCurrentScreenOnly
    ? `Here is what I see in ${intent.displayName} right now — which one should I ${actionVerb}?`
    : `I opened ${intent.displayName}${intent.query ? ` for ${intent.query}` : ""} and see these on screen — which one should I ${actionVerb}?`;

  const reply = formatDisambiguationPrompt(heading, options);
  setPendingDisambiguation({
    id: `visual-screen-${Date.now()}`,
    chatId,
    createdAt: Date.now(),
    originalRequest: userText,
    question: heading,
    options,
  });

  return { ok: true, reply, toolsUsed, optionsCount: options.length };
}
