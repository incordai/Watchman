// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * ZERO-MCP COMPUTER-USE CLIENT + REVERSAL (UNDO) STACK FOR UMA (Voice + Chat):
 * Routes directly through Watchman's supervised `incu` Tauri bridge (`incu_call`,
 * `incu_ensure`, `incu_stop`) — backed by `incu http` on loopback — so Uma can
 * search/open system apps, open famous social/productivity sites in Chrome/Safari,
 * copy/paste clipboard, read/write/organize user folders, drive accessibility UI
 * elements, replay 0-token routines, stop instantly on voice command, AND
 * cleanly revert / undo / close / reinstate recent actions on voice command.
 */

import { invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../../../platform/web/mode";
import { openInBrowserTab } from "../../browser/model/browserTabs";
import { loadOpenLinksInWatchman } from "../../settings/model/displayPrefs";
import {
  WATCHMAN_OPERATOR_ACTIONS,
  clearAppErrorsViaOperator,
  createExplainerPageViaOperator,
  findAndOpenWatchmanSession,
  getWatchmanOperatorUI,
  isChatModelSwitchVoicePhrase,
  listAppErrorsViaOperator,
  listChatProviderAccountsViaOperator,
  navigateWatchmanSurface,
  normalizeWatchmanSurface,
  openNoteInWatchmanUI,
  parseChatModelSwitchVoiceCommand,
  parseWatchmanSurfaceNavVoiceCommand,
  resolvePendingChatModelAccountChoice,
  restoreNoteRevisionViaOperator,
  surgicalEditNoteViaOperator,
  switchChatModelViaOperator,
  verifyWatchmanSurfaceTransition,
} from "../../agent-app/model/watchmanOperatorBridge";
import { listNoteRevisions } from "../../notes/model/noteRevisions";
import { normalizeAccentText } from "./accentNormalizer";
import {
  checkForegroundWindowBinding,
  computerUseVision,
  parseWindowGeometryCommand,
  verifyComputerUseActionClosedLoop,
  type ActionVerificationResult,
  type ClickPointSpec,
  type GroundedFrameSnapshot,
} from "./computerUseVision";
import {
  evaluateComputerUseSafety,
  requestUserConfirmation,
} from "./computerUseSafety";
import { matchInstantCommand, resetInstantCommandMemory } from "./instantCommands";
import { StuckLoopDetector } from "./computerUseLoop";
import {
  listNativeLiveScreenSources,
  runNativeWindowGeometryAction,
  type LiveScreenSource,
} from "../../live/model/liveScreenSources";
import {
  clearVisualGuidance,
  flashClickGuidance,
  showVisualGuidance,
  type VisualGuidanceCueInput,
} from "./visualGuidance";
import {
  getCurrentDuplexTurnId,
  isDuplexTurnLive,
  markIncuDriving,
  markSyntheticInputWindow,
  onDuplexInterrupt,
  recordTurnTool,
} from "../../voice/model/duplexTurnFence";

export type IncuExecutionMode = "dry_run" | "background" | "drive" | "guide";

const CU_CONFIRM_STORAGE_KEY = "watchman.computerUse.confirmations.v1";
const incuStuckDetector = new StuckLoopDetector(3);

export function getComputerUseConfirmationsEnabled(): boolean {
  try {
    if (typeof localStorage === "undefined") return true;
    const raw = localStorage.getItem(CU_CONFIRM_STORAGE_KEY);
    return raw === null ? true : raw !== "false";
  } catch {
    return true;
  }
}

export function setComputerUseConfirmationsEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CU_CONFIRM_STORAGE_KEY, enabled ? "true" : "false");
    }
  } catch {
    // ignore storage errors
  }
}

export async function getIncuModeStatus(): Promise<Record<string, unknown> | null> {
  if (isWebClient()) return null;
  return invoke<Record<string, unknown>>("incu_get_mode").catch(() => null);
}

export async function setIncuModeConfig(payload: {
  mode?: IncuExecutionMode;
  private_enabled?: boolean;
  private_app?: string | null;
  assistive_tolerance?: boolean;
  resume_yield?: boolean;
}): Promise<Record<string, unknown> | null> {
  if (isWebClient()) return null;
  return invoke<Record<string, unknown>>("incu_set_mode", { payload }).catch(() => null);
}

export async function runIncuDoctor(): Promise<Record<string, unknown> | null> {
  if (isWebClient()) return null;
  return invoke<Record<string, unknown>>("incu_doctor").catch(() => null);
}

export async function getIncuTelemetry(): Promise<Record<string, unknown> | null> {
  if (isWebClient()) return null;
  return invoke<Record<string, unknown>>("incu_telemetry").catch(() => null);
}

export interface IncuCallResponse {
  ok?: boolean;
  isError?: boolean;
  error?: string;
  content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>;
}

export interface IncuStatus {
  running: boolean;
  origin: string;
  managed: boolean;
  incuFound: boolean;
  error?: string | null;
}

export type IncuCaller = (
  tool: string,
  argumentsObj: Record<string, unknown>,
) => Promise<IncuCallResponse>;

export type UmaReversalEntry =
  | {
      kind: "file_moves";
      label: string;
      atMs: number;
      moves: Array<{ from: string; to: string }>;
    }
  | {
      kind: "file_write";
      label: string;
      atMs: number;
      path: string;
      hadPrevious: boolean;
      previousContent: string;
    }
  | {
      kind: "clipboard";
      label: string;
      atMs: number;
      previousText: string;
    }
  | {
      kind: "watchman_browser_tab";
      label: string;
      atMs: number;
      tabId: string | null;
      target: string;
    }
  | {
      kind: "opened_window";
      label: string;
      atMs: number;
      isBrowserTab: boolean;
      target: string;
    }
  | {
      kind: "note_write";
      label: string;
      atMs: number;
      id: string;
      previousTitle: string;
      previousBody: string;
      previousTags: string[];
      restore: () => Promise<{ ok: boolean; detail: string }>;
    };

const MAX_REVERSAL_STACK = 30;
const reversalStack: UmaReversalEntry[] = [];

// ── Active Computer-Use Session State + Strict FIFO Action Queue ───────────
const INCU_SESSION_TTL_MS = 5 * 60_000;

export interface IncuSessionState {
  activeApp: string | null;
  activeBrowser: string | null;
  activeBrowserTabId: string | null;
  activeSite: string | null;
  activeWindowId: string | null;
  activeWindowTitle: string | null;
  windowIdsByApp: Record<string, string>;
  lastUrl: string | null;
  lastFolder: string | null;
  lastActionAt: number;
}

let incuSession: IncuSessionState = {
  activeApp: null,
  activeBrowser: null,
  activeBrowserTabId: null,
  activeSite: null,
  activeWindowId: null,
  activeWindowTitle: null,
  windowIdsByApp: {},
  lastUrl: null,
  lastFolder: null,
  lastActionAt: 0,
};

/** Strict FIFO promise chain so back-to-back Incu calls execute cleanly in order without racing. */
let incuQueueTail: Promise<unknown> = Promise.resolve();

const INCU_DRIVING_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "click_element",
  "visual_click",
  "type",
  "type_text",
  "key",
  "hotkey",
  "press",
  "drag",
  "scroll",
  "open_app",
  "open_url",
  "focus_window",
  "browser_open",
]);

function cancelledByTurnFence(): { ok: boolean; text: string; raw: IncuCallResponse } {
  return {
    ok: false,
    text: "Cancelled: turn interrupted by user.",
    raw: { ok: false, isError: true, error: "turn_interrupted" },
  };
}

let incuFenceSubscribed = false;
function ensureIncuFenceSubscription(): void {
  if (incuFenceSubscribed) return;
  incuFenceSubscribed = true;
  onDuplexInterrupt((ev) => {
    if (
      ev.reason === "physical_takeover_esc" ||
      ev.reason === "physical_takeover_mouse" ||
      ev.reason === "barge_in_onset"
    ) {
      void stopIncuComputerUse().catch(() => false);
    }
  });
}

export function enqueueIncuWork<T>(fn: () => Promise<T>): Promise<T> {
  const next = incuQueueTail.then(fn, fn);
  incuQueueTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export const WATCHMAN_BROWSER_NAME = "Watchman Browser";

const KNOWN_BROWSERS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\b(?:watchman(?:\s+inbuilt|\s+built[- ]?in)?\s+browser|inbuilt\s+browser|built[- ]?in\s+browser|our\s+browser|internal\s+browser)\b/i,
    WATCHMAN_BROWSER_NAME,
  ],
  [/\b(?:google\s+)?chrome\b/i, "Google Chrome"],
  [/\bsafari\b/i, "Safari"],
  [/\bbrave(?:\s+browser)?\b/i, "Brave Browser"],
  [/\bfirefox\b/i, "Firefox"],
  [/\barc\b/i, "Arc"],
  [/\b(?:microsoft\s+)?edge\b/i, "Microsoft Edge"],
];

function detectBrowserName(raw: string): string | null {
  for (const [re, canonical] of KNOWN_BROWSERS) {
    if (re.test(raw)) return canonical;
  }
  return null;
}

export function isWatchmanBrowserTarget(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const norm = raw.trim().toLowerCase().replace(/[_-]+/g, " ");
  return (
    norm === "watchman browser" ||
    norm === "watchman inbuilt browser" ||
    norm === "watchman built in browser" ||
    norm === "inbuilt browser" ||
    norm === "built in browser" ||
    norm === "internal browser" ||
    norm === "our browser"
  );
}

interface WatchmanSiteSpec {
  host: string;
  path: string;
  searchPath?: string;
}

const WATCHMAN_SITE_SPECS: Record<string, WatchmanSiteSpec> = {
  youtube: { host: "www.youtube.com", path: "/", searchPath: "/results?search_query={q}" },
  youtube_studio: { host: "studio.youtube.com", path: "/" },
  google: { host: "www.google.com", path: "/", searchPath: "/search?q={q}" },
  google_docs: { host: "docs.google.com", path: "/" },
  google_docs_new: { host: "docs.new", path: "/" },
  google_sheets: { host: "sheets.google.com", path: "/" },
  google_drive: { host: "drive.google.com", path: "/" },
  google_calendar: { host: "calendar.google.com", path: "/" },
  maps: { host: "www.google.com", path: "/maps", searchPath: "/maps/search/{q}" },
  x: { host: "x.com", path: "/home", searchPath: "/search?q={q}" },
  twitter: { host: "x.com", path: "/home", searchPath: "/search?q={q}" },
  x_post: { host: "x.com", path: "/compose/post", searchPath: "/intent/post?text={q}" },
  linkedin: { host: "www.linkedin.com", path: "/feed/", searchPath: "/search/results/all/?keywords={q}" },
  linkedin_post: { host: "www.linkedin.com", path: "/feed/?shareActive=true", searchPath: "/feed/?shareActive=true&text={q}" },
  instagram: { host: "www.instagram.com", path: "/" },
  instagram_post: { host: "www.instagram.com", path: "/" },
  facebook: { host: "www.facebook.com", path: "/", searchPath: "/search/top?q={q}" },
  facebook_post: { host: "www.facebook.com", path: "/" },
  reddit: { host: "www.reddit.com", path: "/", searchPath: "/search/?q={q}" },
  reddit_post: { host: "www.reddit.com", path: "/submit", searchPath: "/submit?selftext=true&text={q}" },
  tiktok: { host: "www.tiktok.com", path: "/", searchPath: "/search?q={q}" },
  tiktok_upload: { host: "www.tiktok.com", path: "/tiktokstudio/upload" },
  threads: { host: "www.threads.net", path: "/", searchPath: "/search?q={q}" },
  threads_post: { host: "www.threads.net", path: "/intent/post", searchPath: "/intent/post?text={q}" },
  bluesky: { host: "bsky.app", path: "/", searchPath: "/search?q={q}" },
  bluesky_post: { host: "bsky.app", path: "/intent/compose", searchPath: "/intent/compose?text={q}" },
  snapchat: { host: "web.snapchat.com", path: "/" },
  twitch: { host: "www.twitch.tv", path: "/", searchPath: "/search?term={q}" },
  substack: { host: "substack.com", path: "/", searchPath: "/search/{q}" },
  medium: { host: "medium.com", path: "/", searchPath: "/search?q={q}" },
  pinterest: { host: "www.pinterest.com", path: "/", searchPath: "/search/pins/?q={q}" },
  whatsapp: { host: "web.whatsapp.com", path: "/" },
  telegram: { host: "web.telegram.org", path: "/" },
  discord: { host: "discord.com", path: "/app" },
  gmail: { host: "mail.google.com", path: "/", searchPath: "/mail/u/0/#search/{q}" },
  github: { host: "github.com", path: "/", searchPath: "/search?q={q}" },
  notion: { host: "www.notion.so", path: "/" },
  canva: { host: "www.canva.com", path: "/" },
  figma: { host: "www.figma.com", path: "/" },
  amazon: { host: "www.amazon.com", path: "/", searchPath: "/s?k={q}" },
  chatgpt: { host: "chatgpt.com", path: "/" },
  claude: { host: "claude.ai", path: "/" },
};

/** Convert spoken hashtag/cashtag/mention phrases into real symbols (`#bitcoin`, `$BTC`, `@handle`). */
export function normalizeSpokenSearchSymbols(raw: string, siteKey?: string): string {
  let out = raw.trim();
  if (!out) return out;
  out = out.replace(
    /\b(?:hash\s*tags?|hashtags?|hastags?|hashtages?|pound\s+sign)\s+#?([a-z0-9_]+)\b/gi,
    "#$1",
  );
  out = out.replace(
    /\b([a-z0-9_]+)\s+(?:hash\s*tags?|hashtags?|hastags?|hashtages?)\b/gi,
    "#$1",
  );
  out = out.replace(
    /\b(?:cash\s*tag|cashtag|dollar\s+sign)\s+\$?([a-z0-9]{1,10})\b/gi,
    (_m, sym: string) => `$${sym.toUpperCase()}`,
  );
  out = out.replace(
    /\b([a-z0-9]{1,10})\s+(?:cash\s*tag|cashtag)\b/gi,
    (_m, sym: string) => `$${sym.toUpperCase()}`,
  );
  const socialSite =
    siteKey === "x" ||
    siteKey === "twitter" ||
    siteKey === "x_post" ||
    siteKey === "instagram" ||
    siteKey === "threads" ||
    siteKey === "tiktok";
  if (socialSite) {
    out = out.replace(/\b(?:at\s+sign|mention|handle)\s+@?([a-z0-9_]{1,30})\b/gi, "@$1");
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Resolves `{ url?, site?, query? }` into a clean `https://` address for Watchman Browser. */
export function resolveWatchmanBrowserUrl(args: Record<string, unknown>): string {
  const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
  if (rawUrl) {
    if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
    if (/^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(rawUrl)) return `https://${rawUrl}`;
  }
  const siteKey = typeof args.site === "string" ? args.site.trim().toLowerCase().replace(/\s+/g, "_") : "";
  const rawQuery = typeof args.query === "string" ? args.query.trim() : "";
  const query = rawQuery ? normalizeSpokenSearchSymbols(rawQuery, siteKey) : "";
  const spec = WATCHMAN_SITE_SPECS[siteKey];
  if (spec) {
    const path =
      query && spec.searchPath ? spec.searchPath.replace("{q}", encodeURIComponent(query)) : spec.path;
    return `https://${spec.host}${path}`;
  }
  if (query) {
    return `https://${WATCHMAN_SITE_SPECS.google.host}/search?q=${encodeURIComponent(query)}`;
  }
  return "";
}

const SEARCHABLE_SITES = new Set([
  "youtube",
  "google",
  "x",
  "twitter",
  "reddit",
  "linkedin",
  "facebook",
  "tiktok",
  "threads",
  "bluesky",
  "twitch",
  "substack",
  "medium",
  "pinterest",
  "github",
  "amazon",
  "maps",
  "gmail",
]);

export function getIncuSession(now = Date.now()): IncuSessionState {
  if (incuSession.lastActionAt > 0 && now - incuSession.lastActionAt > INCU_SESSION_TTL_MS) {
    incuSession = {
      activeApp: null,
      activeBrowser: null,
      activeBrowserTabId: null,
      activeSite: null,
      activeWindowId: null,
      activeWindowTitle: null,
      windowIdsByApp: {},
      lastUrl: null,
      lastFolder: null,
      lastActionAt: 0,
    };
  }
  return { ...incuSession, windowIdsByApp: { ...incuSession.windowIdsByApp } };
}

export function isIncuSessionActive(windowMs = 2 * 60_000, now = Date.now()): boolean {
  return incuSession.lastActionAt > 0 && now - incuSession.lastActionAt <= windowMs;
}

export function resetIncuSession(): void {
  incuSession = {
    activeApp: null,
    activeBrowser: null,
    activeBrowserTabId: null,
    activeSite: null,
    activeWindowId: null,
    activeWindowTitle: null,
    windowIdsByApp: {},
    lastUrl: null,
    lastFolder: null,
    lastActionAt: 0,
  };
}

/** Whether `raw` already looks like a real OS window ID (`pid.number`, numeric HWND, or `x11:0x...`). */
export function isNumericWindowId(raw: string): boolean {
  const s = raw.trim();
  return /^\d+\.\d+$/.test(s) || /^\d+$/.test(s) || /^x11:0x[0-9a-f]+$/i.test(s);
}

interface ParsedIncuWindow {
  id: string;
  app: string;
  title: string;
  focused: boolean;
}

/** Extracts leading JSON array/object from `incu` text output even when followed by an untrusted-data footer. */
function extractLeadingJsonPayload(trimmed: string): string | null {
  const startArr = trimmed.indexOf("[");
  const startObj = trimmed.indexOf("{");
  const start =
    startArr >= 0 && (startObj < 0 || startArr < startObj)
      ? startArr
      : startObj;
  if (start < 0) return null;
  const open = trimmed[start];
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
    } else if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        return trimmed.slice(start, i + 1);
      }
    }
  }
  return null;
}

/** Extracts window records from `incu` `list_windows` JSON or formatted text output. */
export function parseIncuWindowList(text: string): ParsedIncuWindow[] {
  const out: ParsedIncuWindow[] = [];
  const trimmed = text.trim();
  if (!trimmed) return out;
  const jsonCandidate = extractLeadingJsonPayload(trimmed) ?? trimmed;
  try {
    const parsed = JSON.parse(jsonCandidate) as unknown;
    const rows = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { windows?: unknown[] }).windows)
        ? (parsed as { windows: unknown[] }).windows
        : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const id = typeof r.id === "string" ? r.id.trim() : typeof r.id === "number" ? String(r.id) : "";
      if (!id) continue;
      out.push({
        id,
        app: typeof r.app === "string" ? r.app.trim() : "",
        title: typeof r.title === "string" ? r.title.trim() : "",
        focused: r.focused === true,
      });
    }
    if (out.length > 0) return out;
  } catch {
    // Fall through to plain-text line parsing.
  }
  for (const line of trimmed.split(/\r?\n/)) {
    // Matches lines like: `36018.4211  Google Chrome — YouTube [focused]` or `[36018.4211] Google Chrome: YouTube`
    const m = line.match(/^\s*\[?(\d+\.\d+|\d+|x11:0x[0-9a-f]+)\]?\s+(.+?)(?:\s+[—–:-]\s+(.*))?$/i);
    if (!m) continue;
    const id = m[1].trim();
    const focused = /\bfocused\b|\*/i.test(line);
    const app = (m[2] || "").replace(/\[focused\]|\(focused\)/gi, "").trim();
    const title = (m[3] || "").replace(/\[focused\]|\(focused\)/gi, "").trim();
    out.push({ id, app, title, focused });
  }
  return out;
}

function recordWindowEntries(windows: ParsedIncuWindow[], preferredApp?: string | null): ParsedIncuWindow | null {
  let matched: ParsedIncuWindow | null = null;
  const targetLc = (preferredApp || "").trim().toLowerCase();
  for (const w of windows) {
    const appKey = w.app.toLowerCase();
    if (appKey) {
      incuSession.windowIdsByApp[appKey] = w.id;
      const browser = detectBrowserName(w.app);
      if (browser) incuSession.windowIdsByApp[browser.toLowerCase()] = w.id;
    }
    if (targetLc) {
      const appMatch = appKey === targetLc || appKey.includes(targetLc) || targetLc.includes(appKey);
      const titleMatch = w.title.toLowerCase().includes(targetLc);
      if (appMatch || titleMatch) {
        if (!matched || w.focused) matched = w;
      }
    }
  }
  if (!matched && !targetLc) {
    matched = windows.find((w) => w.focused) ?? windows[0] ?? null;
  }
  if (matched) {
    incuSession.activeWindowId = matched.id;
    incuSession.activeWindowTitle = matched.title || matched.app || null;
    if (matched.app) incuSession.activeApp = matched.app;
  }
  return matched;
}

function lookupSavedWindowId(query: string): string | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const canonical = detectBrowserName(query)?.toLowerCase();
  if (canonical && incuSession.windowIdsByApp[canonical]) {
    return incuSession.windowIdsByApp[canonical];
  }
  if (incuSession.windowIdsByApp[needle]) {
    return incuSession.windowIdsByApp[needle];
  }
  for (const [appKey, id] of Object.entries(incuSession.windowIdsByApp)) {
    if (appKey.includes(needle) || needle.includes(appKey)) return id;
  }
  return null;
}

/** 1-line active desktop session hint injected on Computer-Use turns so follow-ups stay connected. */
export function formatIncuSessionBlock(now = Date.now()): string {
  const s = getIncuSession(now);
  if (!s.lastActionAt) return "";
  const parts: string[] = [];
  if (s.activeBrowser) parts.push(`browser="${s.activeBrowser}"`);
  if (s.activeBrowserTabId) parts.push(`watchman_browser_tab_id="${s.activeBrowserTabId}"`);
  if (s.activeSite) parts.push(`site="${s.activeSite}"`);
  if (s.activeApp && s.activeApp !== s.activeBrowser) parts.push(`app="${s.activeApp}"`);
  if (s.activeWindowId) parts.push(`window_id="${s.activeWindowId}"`);
  if (s.activeWindowTitle) parts.push(`window_title="${s.activeWindowTitle}"`);
  if (s.lastUrl) parts.push(`last_url="${s.lastUrl}"`);
  if (s.lastFolder) parts.push(`folder="${s.lastFolder}"`);
  if (parts.length === 0) return "";
  return `Active Incu desktop session (keep chained follow-ups in this SAME browser/site/app and pass window_id when inspecting or clicking UI): ${parts.join(", ")}.`;
}

function updateIncuSessionFromCall(
  tool: string,
  args: Record<string, unknown>,
  responseText: string,
): void {
  const now = Date.now();
  incuSession.lastActionAt = now;
  if (tool === "open_app" && typeof args.name === "string" && args.name.trim()) {
    const appName = args.name.trim();
    incuSession.activeApp = appName;
    const browser = detectBrowserName(appName);
    if (browser) {
      incuSession.activeBrowser = browser;
    }
  } else if (tool === "open_url") {
    if (typeof args.browser === "string" && args.browser.trim()) {
      const browser = detectBrowserName(args.browser) ?? args.browser.trim();
      incuSession.activeBrowser = browser;
      incuSession.activeApp = browser;
    }
    if (typeof args.site === "string" && args.site.trim()) {
      incuSession.activeSite = args.site.trim().toLowerCase();
    }
    try {
      const parsed = JSON.parse(responseText) as { url?: string; browser?: string };
      if (typeof parsed.url === "string" && parsed.url) incuSession.lastUrl = parsed.url;
      if (typeof parsed.browser === "string" && parsed.browser) {
        const b = detectBrowserName(parsed.browser) ?? parsed.browser;
        incuSession.activeBrowser = b;
        incuSession.activeApp = b;
      }
    } catch {
      if (typeof args.url === "string" && args.url.trim()) incuSession.lastUrl = args.url.trim();
    }
  } else if (tool === "list_windows") {
    recordWindowEntries(parseIncuWindowList(responseText));
  } else if (tool === "focus_window" && typeof args.window === "string" && isNumericWindowId(args.window)) {
    incuSession.activeWindowId = args.window.trim();
  } else if (
    (tool === "file_list" || tool === "file_organize") &&
    typeof (args.folder ?? args.path) === "string"
  ) {
    const folder = String(args.folder ?? args.path).trim();
    if (folder) incuSession.lastFolder = folder;
  }
}

const VISUALLY_VERIFIED_TOOLS = new Set([
  "open_url",
  "open_app",
  "web_action",
  "file_open",
  "click_element",
  "visual_click",
  "click",
  "mouse_click",
  "double_click",
  "type_in_element",
  "type_text",
  "press_key",
  "scroll",
]);

/** Pointer/keyboard tools guarded by the Exact Window-Binding Guard before dispatch. */
const WINDOW_BOUND_INPUT_TOOLS = new Set([
  "click_element",
  "visual_click",
  "click",
  "mouse_click",
  "double_click",
  "type_in_element",
  "type_text",
  "press_key",
  "scroll",
]);

export interface ComputerUseVisionTestHooks {
  listWindows?: () => Promise<LiveScreenSource[]>;
  captureBefore?: () => Promise<GroundedFrameSnapshot | null>;
  captureAfter?: () => Promise<GroundedFrameSnapshot | null>;
  settleMs?: number;
}

let testVisionHooks: ComputerUseVisionTestHooks | null = null;
let lastVisualVerification: ActionVerificationResult | null = null;

/** Test hook to exercise window-binding & before/after verification deterministically in Vitest. */
export function setComputerUseVisionTestHooks(hooks: ComputerUseVisionTestHooks | null): void {
  testVisionHooks = hooks;
}

/** Returns the most recent closed-loop visual verification result across Watchman (Chat, Voice, MiniBar, Air Menu). */
export function getLastVisualVerification(): ActionVerificationResult | null {
  return lastVisualVerification;
}

function extractClickPointFromArgs(
  args: Record<string, unknown>,
  windows: LiveScreenSource[] | undefined,
): ClickPointSpec | null {
  const x = typeof args.x === "number" && Number.isFinite(args.x) ? args.x : null;
  const y = typeof args.y === "number" && Number.isFinite(args.y) ? args.y : null;
  if (x === null || y === null) return null;
  const primaryDisplay = windows?.find((w) => w.kind === "display");
  return {
    x,
    y,
    screenWidth: primaryDisplay?.width,
    screenHeight: primaryDisplay?.height,
  };
}

const WINDOW_TARGETING_TOOLS = new Set([
  "ui_tree",
  "focus_window",
  "screenshot",
  "find_element",
  "click_element",
  "type_in_element",
  "scroll",
  "wait_for",
]);

async function invokeIncuRaw(
  tool: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; text: string; raw: IncuCallResponse }> {
  const raw = testOverrideCaller
    ? await testOverrideCaller(tool, args)
    : await invoke<IncuCallResponse>("incu_call", {
        tool,
        arguments: args,
      });
  const text = incuResponseText(raw);
  const failed = raw?.ok === false || raw?.isError === true;
  if (failed) {
    return { ok: false, text: text || `incu tool '${tool}' failed`, raw };
  }
  return { ok: true, text, raw };
}

async function refreshIncuWindowId(preferredApp?: string | null): Promise<string | null> {
  try {
    const res = await invokeIncuRaw("list_windows", {});
    if (!res.ok) return null;
    const windows = parseIncuWindowList(res.text);
    if (windows.length === 0) return null;
    const matched = recordWindowEntries(windows, preferredApp);
    return matched?.id ?? (preferredApp ? lookupSavedWindowId(preferredApp) : incuSession.activeWindowId);
  } catch {
    return null;
  }
}

let testOverrideCaller: IncuCaller | null = null;
let testOverrideStopper: (() => Promise<boolean>) | null = null;

export interface WatchmanBrowserOperatorDriver {
  open(url: string): Promise<string | null>;
  tabs(): Promise<Array<{ id: string; url?: string; title?: string; active?: boolean }>>;
  read(id: string): Promise<unknown>;
  act(
    id: string,
    action: "click" | "type",
    target: Record<string, unknown>,
    text?: string,
  ): Promise<string>;
  navigate(id: string, url: string): Promise<void>;
  reload(id: string): Promise<string>;
  close(id: string): Promise<void>;
}

let testWatchmanBrowserDriver: WatchmanBrowserOperatorDriver | null = null;

/** Test hook for Watchman Browser Operator mode without a live Tauri webview. */
export function setWatchmanBrowserTestDriver(driver: WatchmanBrowserOperatorDriver | null): void {
  testWatchmanBrowserDriver = driver;
}

function getWatchmanBrowserDriver(): WatchmanBrowserOperatorDriver {
  if (testWatchmanBrowserDriver) return testWatchmanBrowserDriver;
  return {
    open: (url) => openInBrowserTab(url),
    tabs: () =>
      invoke<Array<{ id: string; url?: string; title?: string; active?: boolean }>>("browser_agent_tabs"),
    read: (id) => invoke<unknown>("browser_agent_read", { id }),
    act: (id, action, target, text) =>
      invoke<string>("browser_agent_act", {
        id,
        action,
        target,
        ...(typeof text === "string" ? { text } : {}),
      }),
    navigate: (id, url) => invoke<void>("browser_agent_navigate", { id, url }),
    reload: (id) => invoke<string>("browser_agent_reload", { id }),
    close: (id) => invoke<void>("browser_tab_close", { id }),
  };
}

const WATCHMAN_OPERATOR_BROWSER_TOOLS = new Set([
  "watchman_browser_open",
  "watchman_browser_tabs",
  "watchman_browser_read",
  "watchman_browser_act",
  "watchman_browser_navigate",
  "watchman_browser_reload",
  "watchman_browser_close",
  "browser_open",
  "browser_tabs",
  "browser_read",
  "browser_act",
  "browser_click",
  "browser_type",
  "browser_navigate",
  "browser_reload",
  "browser_close",
]);

const WATCHMAN_OPERATOR_APP_TOOLS = new Set([
  "watchman_operator",
  "watchman_navigate",
  "watchman_state",
  "watchman_open_note",
  "watchman_create_explainer",
  "watchman_surgical_edit",
  "watchman_open_graph",
  "watchman_open_whiteboard",
  "watchman_open_settings",
  "watchman_switch_chat_model",
  "watchman_list_chat_accounts",
]);

function resolveWatchmanAppOpenTarget(rawName: unknown): { surface: string; section?: string } | null {
  const clean = typeof rawName === "string" ? rawName.trim().toLowerCase() : "";
  if (!clean || isWatchmanBrowserTarget(clean)) return null;
  if (clean === "watchman" || clean === "watchman app") {
    return { surface: "workspace" };
  }
  const m = /^watchman\s+(.+)$/i.exec(clean);
  if (!m) return null;
  const sub = m[1].trim();
  const normalized = normalizeWatchmanSurface(sub);
  if (normalized) return { surface: normalized };
  if (/^settings?\b/.test(sub)) {
    const section = sub.replace(/^settings?\s*/i, "").trim() || undefined;
    return { surface: "settings", section };
  }
  return null;
}

async function runWatchmanAppOperatorTool(
  tool: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; text: string; raw: IncuCallResponse }> {
  const makeOk = (payload: unknown): { ok: boolean; text: string; raw: IncuCallResponse } => {
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    return { ok: true, text, raw: { ok: true, content: [{ type: "text", text }] } };
  };
  const makeErr = (msg: string): { ok: boolean; text: string; raw: IncuCallResponse } => ({
    ok: false,
    text: msg,
    raw: { ok: false, isError: true, error: msg },
  });

  try {
    // Normalize shortcut tool names into canonical Watchman Operator `(action, input)`
    let action = tool === "watchman_operator" ? String(args.action ?? "").trim() : "";
    let input: Record<string, unknown> =
      args.input && typeof args.input === "object" && !Array.isArray(args.input)
        ? (args.input as Record<string, unknown>)
        : args;

    if (!action) {
      if (tool === "watchman_navigate") action = "app.navigate";
      else if (tool === "watchman_state") action = "app.state";
      else if (tool === "watchman_open_note") action = "notes.open";
      else if (tool === "watchman_create_explainer") action = "notes.create_explainer";
      else if (tool === "watchman_surgical_edit") action = "notes.surgical_edit";
      else if (tool === "watchman_open_graph") action = "graph.open";
      else if (tool === "watchman_open_whiteboard") action = "whiteboard.open";
      else if (tool === "watchman_switch_chat_model") action = "chat.switch_model";
      else if (tool === "watchman_list_chat_accounts") action = "chat.list_accounts";
      else if (tool === "watchman_open_settings") {
        action = "app.navigate";
        input = { surface: "settings", section: args.section };
      }
    }

    switch (action) {
      case "app.state": {
        const ui = getWatchmanOperatorUI();
        return makeOk(
          ui
            ? ui.getState()
            : { activeSurface: "unknown", availableActions: WATCHMAN_OPERATOR_ACTIONS },
        );
      }
      case "app.navigate": {
        const surface = String(input.surface ?? input.page ?? input.target ?? "").trim();
        if (!surface) return makeErr("app.navigate requires surface");
        const navArgs = {
          surface,
          section: typeof input.section === "string" ? input.section : undefined,
          url: typeof input.url === "string" ? input.url : undefined,
          layout: typeof input.layout === "string" ? input.layout : undefined,
          query: typeof input.query === "string" ? input.query : undefined,
        };
        const res = await navigateWatchmanSurface(navArgs);
        const normalized = normalizeWatchmanSurface(surface);
        if (
          normalized &&
          normalized !== "browser" &&
          normalized !== "whiteboard" &&
          normalized !== "terminal" &&
          normalized !== "command-palette"
        ) {
          const check = await verifyWatchmanSurfaceTransition(normalized, async () => {
            await navigateWatchmanSurface(navArgs);
          });
          if (!check.verified) {
            return makeErr(
              `Tried to navigate Watchman to "${surface}", but it stayed on "${check.actualSurface}".`,
            );
          }
        }
        return makeOk({ ...res, verified: true });
      }
      case "graph.open": {
        const navArgs = {
          surface: "graph",
          layout: typeof input.layout === "string" ? input.layout : undefined,
          query: typeof input.query === "string" ? input.query : undefined,
        };
        const res = await navigateWatchmanSurface(navArgs);
        const check = await verifyWatchmanSurfaceTransition("memory", async () => {
          await navigateWatchmanSurface(navArgs);
        });
        if (!check.verified) {
          return makeErr(`Tried to open Memory Graph, but Watchman stayed on "${check.actualSurface}".`);
        }
        return makeOk({ ...res, verified: true });
      }
      case "whiteboard.open": {
        const res = await navigateWatchmanSurface({
          surface: "whiteboard",
          url: typeof input.url === "string" ? input.url : undefined,
        });
        return makeOk(res);
      }
      case "errors.list": {
        const limit = typeof input.limit === "number" && Number.isFinite(input.limit) ? input.limit : 20;
        return makeOk(listAppErrorsViaOperator(limit));
      }
      case "errors.clear":
        return makeOk(clearAppErrorsViaOperator());
      case "chat.list_accounts": {
        const provider = String(input.provider ?? input.harness ?? input.model ?? "").trim();
        if (!provider) return makeErr("chat.list_accounts requires provider (e.g. codex, claude, antigravity)");
        const res = listChatProviderAccountsViaOperator(provider);
        return res.ok ? makeOk(res) : makeErr(res.detail);
      }
      case "chat.switch_model": {
        const res = switchChatModelViaOperator({
          provider: typeof input.provider === "string" ? input.provider : typeof input.harness === "string" ? input.harness : undefined,
          model: typeof input.model === "string" ? input.model : typeof input.target === "string" ? input.target : undefined,
          account: typeof input.account === "string" ? input.account : typeof input.account_name === "string" ? input.account_name : undefined,
        });
        return res.ok ? makeOk(res) : makeErr(res.detail);
      }
      case "sessions.list": {
        const ui = getWatchmanOperatorUI();
        if (ui?.listProjectSessions) {
          const query = String(input.project ?? input.query ?? "").trim() || undefined;
          const sessions = await ui.listProjectSessions(query);
          return makeOk({ ok: true, count: sessions.length, sessions });
        }
        return invokeIncuRaw("watchman_operator", { action, input });
      }
      case "sessions.open": {
        const sessionId = String(input.sessionId ?? input.session_id ?? "").trim() || undefined;
        const project = String(input.project ?? "").trim() || undefined;
        const query = String(input.query ?? input.title ?? input.name ?? "").trim() || undefined;
        const rawWhich = String(input.which ?? "").trim().toLowerCase();
        const which =
          rawWhich === "latest" || rawWhich === "oldest" || rawWhich === "any"
            ? rawWhich
            : undefined;
        const res = await findAndOpenWatchmanSession({ sessionId, project, query, which });
        if (!res.ok) return makeErr(res.detail);
        return makeOk(res);
      }
      case "notes.open": {
        const res = await openNoteInWatchmanUI({
          id: typeof input.id === "string" ? input.id : undefined,
          query: typeof input.query === "string" ? input.query : undefined,
        });
        return makeOk(res);
      }
      case "notes.create_explainer": {
        const res = await createExplainerPageViaOperator({
          title: typeof input.title === "string" ? input.title : undefined,
          body: typeof input.body === "string" ? input.body : undefined,
          tags: Array.isArray(input.tags)
            ? input.tags.filter((t): t is string => typeof t === "string")
            : undefined,
        });
        return makeOk(res);
      }
      case "notes.surgical_edit": {
        const id = String(input.id ?? "").trim();
        if (!id) return makeErr("notes.surgical_edit requires id");
        const res = await surgicalEditNoteViaOperator({
          id,
          instruction: typeof input.instruction === "string" ? input.instruction : undefined,
          sectionId:
            typeof input.sectionId === "string"
              ? input.sectionId
              : typeof input.section_id === "string"
                ? input.section_id
                : undefined,
          replacement: typeof input.replacement === "string" ? input.replacement : undefined,
          forceLocal: input.forceLocal === true || input.force_local === true,
        });
        return makeOk(res);
      }
      case "notes.revisions": {
        const id = String(input.id ?? "").trim();
        if (!id) return makeErr("notes.revisions requires id");
        const revisions = listNoteRevisions(id).map((r) => ({
          id: r.id,
          savedAt: r.savedAt,
          title: r.title,
          label: r.label,
        }));
        return makeOk({ id, count: revisions.length, revisions });
      }
      case "notes.restore_revision": {
        const id = String(input.id ?? "").trim();
        const revisionId = String(input.revisionId ?? input.revision_id ?? "").trim();
        if (!id || !revisionId) return makeErr("notes.restore_revision requires id and revisionId");
        const res = await restoreNoteRevisionViaOperator({ id, revisionId });
        return makeOk(res);
      }
      default:
        // Forward any remaining Watchman Operator actions (sessions.*, worktrees.*, folders.*, models.*) to incu's native watchman_operator bridge.
        return invokeIncuRaw("watchman_operator", { action, input });
    }
  } catch (err) {
    return makeErr(err instanceof Error ? err.message : String(err));
  }
}

async function resolveWatchmanBrowserTabId(
  driver: WatchmanBrowserOperatorDriver,
  explicitTab?: unknown,
): Promise<string | null> {
  if (typeof explicitTab === "string" && explicitTab.trim()) return explicitTab.trim();
  if (incuSession.activeBrowserTabId) return incuSession.activeBrowserTabId;
  try {
    const tabs = await driver.tabs();
    const chosen = tabs.find((t) => t.active) ?? tabs[0];
    if (chosen?.id) {
      incuSession.activeBrowserTabId = chosen.id;
      return chosen.id;
    }
  } catch {
    // Ignore when no tabs exist yet.
  }
  return null;
}

async function runWatchmanBrowserOperatorTool(
  tool: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; text: string; raw: IncuCallResponse }> {
  const driver = getWatchmanBrowserDriver();
  const makeOk = (payload: unknown): { ok: boolean; text: string; raw: IncuCallResponse } => {
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    return { ok: true, text, raw: { ok: true, content: [{ type: "text", text }] } };
  };
  const makeErr = (msg: string): { ok: boolean; text: string; raw: IncuCallResponse } => ({
    ok: false,
    text: msg,
    raw: { ok: false, isError: true, error: msg },
  });

  try {
    const canonical = tool.replace(/^watchman_/, "");
    if (canonical === "browser_open") {
      let url = resolveWatchmanBrowserUrl(args);
      let playedVideo = false;
      let videoId: string | null = null;
      let videoTitle: string | null = null;
      if (
        args.play === true &&
        (!testWatchmanBrowserDriver || testOverrideCaller) &&
        /^https?:\/\/(?:www\.)?youtube\.com\/results\?search_query=/i.test(url)
      ) {
        const resolved = await invokeIncuRaw("open_url", { ...args, resolve_only: true }).catch(() => null);
        if (resolved?.ok) {
          try {
            const parsed = JSON.parse(resolved.text) as {
              url?: string;
              played_video?: boolean;
              video_id?: string;
              video_title?: string;
            };
            if (typeof parsed.url === "string" && /^https?:\/\/(?:www\.)?youtube\.com\/watch\?v=/i.test(parsed.url)) {
              url = parsed.url;
              playedVideo = parsed.played_video === true;
              videoId = typeof parsed.video_id === "string" ? parsed.video_id : null;
              videoTitle = typeof parsed.video_title === "string" ? parsed.video_title : null;
            }
          } catch {
            // Keep search URL fallback.
          }
        }
      }
      const reuseTab = args.new_tab !== true && Boolean(url) && incuSession.activeBrowserTabId;
      let tabId: string | null = null;
      if (reuseTab && incuSession.activeBrowserTabId) {
        try {
          await driver.navigate(incuSession.activeBrowserTabId, url);
          tabId = incuSession.activeBrowserTabId;
        } catch {
          tabId = await driver.open(url);
        }
      } else {
        tabId = await driver.open(url);
      }
      incuSession.lastActionAt = Date.now();
      incuSession.activeBrowser = WATCHMAN_BROWSER_NAME;
      incuSession.activeApp = WATCHMAN_BROWSER_NAME;
      if (tabId) incuSession.activeBrowserTabId = tabId;
      if (typeof args.site === "string" && args.site.trim()) {
        incuSession.activeSite = args.site.trim().toLowerCase();
      }
      if (url) incuSession.lastUrl = url;
      return makeOk({
        opened: true,
        browser: WATCHMAN_BROWSER_NAME,
        tabId,
        url: url || "about:home",
        played_video: playedVideo,
        ...(videoId ? { video_id: videoId } : {}),
        ...(videoTitle ? { video_title: videoTitle } : {}),
      });
    }

    if (canonical === "browser_tabs") {
      const tabs = await driver.tabs();
      return makeOk({ browser: WATCHMAN_BROWSER_NAME, tabs });
    }

    if (canonical === "browser_read") {
      const tabId = await resolveWatchmanBrowserTabId(driver, args.tab ?? args.id);
      if (!tabId) return makeErr("No Watchman Browser tab is open yet. Open a URL in Watchman Browser first.");
      const read = await driver.read(tabId);
      incuSession.lastActionAt = Date.now();
      incuSession.activeBrowser = WATCHMAN_BROWSER_NAME;
      incuSession.activeBrowserTabId = tabId;
      return makeOk(read);
    }

    if (canonical === "browser_navigate") {
      const url = resolveWatchmanBrowserUrl(args);
      if (!url) return makeErr("browser_navigate requires a url or site.");
      const tabId = await resolveWatchmanBrowserTabId(driver, args.tab ?? args.id);
      if (tabId) {
        await driver.navigate(tabId, url);
        incuSession.lastActionAt = Date.now();
        incuSession.activeBrowser = WATCHMAN_BROWSER_NAME;
        incuSession.activeBrowserTabId = tabId;
        incuSession.lastUrl = url;
        return makeOk({ navigated: true, browser: WATCHMAN_BROWSER_NAME, tabId, url });
      }
      const openedId = await driver.open(url);
      incuSession.lastActionAt = Date.now();
      incuSession.activeBrowser = WATCHMAN_BROWSER_NAME;
      if (openedId) incuSession.activeBrowserTabId = openedId;
      incuSession.lastUrl = url;
      return makeOk({ opened: true, browser: WATCHMAN_BROWSER_NAME, tabId: openedId, url });
    }

    if (canonical === "browser_reload") {
      const tabId = await resolveWatchmanBrowserTabId(driver, args.tab ?? args.id);
      if (!tabId) return makeErr("No Watchman Browser tab is open to reload.");
      const out = await driver.reload(tabId);
      return makeOk({ reloaded: true, tabId, result: out });
    }

    if (canonical === "browser_close") {
      const tabId = await resolveWatchmanBrowserTabId(driver, args.tab ?? args.id);
      if (!tabId) return makeErr("No Watchman Browser tab is open to close.");
      await driver.close(tabId);
      if (incuSession.activeBrowserTabId === tabId) incuSession.activeBrowserTabId = null;
      return makeOk({ closed: true, tabId });
    }

    if (canonical === "browser_act" || canonical === "browser_click" || canonical === "browser_type") {
      const tabId = await resolveWatchmanBrowserTabId(driver, args.tab ?? args.id);
      if (!tabId) return makeErr("No Watchman Browser tab is open. Open a page in Watchman Browser first.");
      const action: "click" | "type" =
        canonical === "browser_type" || String(args.action ?? "").toLowerCase() === "type" ? "type" : "click";
      const target: Record<string, unknown> = {};
      if (typeof args.ref === "number") target.ref = args.ref;
      else if (typeof args.number === "number") target.ref = args.number;
      if (typeof args.selector === "string" && args.selector.trim()) target.selector = args.selector.trim();
      if (typeof args.role === "string" && args.role.trim()) target.role = args.role.trim();
      if (typeof args.name === "string" && args.name.trim()) target.name = args.name.trim();
      const targetText =
        action === "type"
          ? typeof args.find === "string"
            ? args.find.trim()
            : typeof args.field === "string"
              ? args.field.trim()
              : ""
          : typeof args.text === "string"
            ? args.text.trim()
            : typeof args.label === "string"
              ? args.label.trim()
              : "";
      if (targetText) target.text = targetText;
      const typedValue =
        action === "type"
          ? String(args.value ?? args.text ?? "")
          : undefined;
      const result = await driver.act(tabId, action, target, typedValue);
      incuSession.lastActionAt = Date.now();
      incuSession.activeBrowser = WATCHMAN_BROWSER_NAME;
      incuSession.activeBrowserTabId = tabId;
      return makeOk({ ok: true, action, tabId, result });
    }

    return makeErr(`Unsupported Watchman Browser operator tool '${tool}'.`);
  } catch (err) {
    return makeErr(err instanceof Error ? err.message : String(err));
  }
}

/** Test hook for unit tests without a live Tauri backend. */
export function setIncuTestDriver(
  caller: IncuCaller | null,
  stopper: (() => Promise<boolean>) | null = null,
): void {
  testOverrideCaller = caller;
  testOverrideStopper = stopper;
  if (caller === null) {
    testWatchmanBrowserDriver = null;
    reversalStack.length = 0;
    resetIncuSession();
    incuQueueTail = Promise.resolve();
  }
}

export function pushUmaReversal(entry: UmaReversalEntry): void {
  reversalStack.push(entry);
  if (reversalStack.length > MAX_REVERSAL_STACK) {
    reversalStack.splice(0, reversalStack.length - MAX_REVERSAL_STACK);
  }
}

export function listUmaReversals(limit = 6): Array<{ kind: string; label: string; atMs: number }> {
  return reversalStack
    .slice(-Math.max(1, limit))
    .reverse()
    .map((e) => ({ kind: e.kind, label: e.label, atMs: e.atMs }));
}

export function clearUmaReversals(): void {
  reversalStack.length = 0;
}

/** Extract concatenated plain text from an `incu` HTTP tool response. */
export function incuResponseText(resp: IncuCallResponse | null | undefined): string {
  if (!resp) return "";
  if (Array.isArray(resp.content)) {
    const joined = resp.content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) => c.text as string)
      .join("\n")
      .trim();
    if (joined) return joined;
  }
  if (typeof resp.error === "string" && resp.error.trim()) return resp.error.trim();
  return "";
}

async function callIncuToolRaw(
  tool: string,
  argumentsObj: Record<string, unknown> = {},
): Promise<{ ok: boolean; text: string; raw: IncuCallResponse }> {
  // Carry forward active browser & searchable site automatically when omitted in follow-up calls
  const effectiveArgs: Record<string, unknown> = { ...argumentsObj };
  const sess = getIncuSession();

  // Action-level safety risk gate (hard-deny destructive shell + confirm irreversible send/delete/pay/credentials)
  if (!testOverrideCaller) {
    const safetyVerdict = evaluateComputerUseSafety({
      tool,
      arguments: effectiveArgs,
      confirmationsEnabled: getComputerUseConfirmationsEnabled(),
    });
    if (safetyVerdict.decision === "deny") {
      return {
        ok: false,
        text: `Blocked by safety gate: ${safetyVerdict.reason}`,
        raw: { ok: false, isError: true, error: safetyVerdict.reason },
      };
    }
    if (safetyVerdict.decision === "confirm") {
      const targetSummary = String(
        effectiveArgs.label ?? effectiveArgs.selector ?? effectiveArgs.name ?? effectiveArgs.keys ?? tool,
      );
      const approved = await requestUserConfirmation(tool, targetSummary, safetyVerdict);
      if (!approved) {
        return {
          ok: false,
          text: `Action cancelled (confirmation required): ${safetyVerdict.reason}`,
          raw: { ok: false, isError: true, error: safetyVerdict.reason },
        };
      }
    }
  }

  if (!testOverrideCaller) {
    computerUseVision.markActiveControl(
      typeof effectiveArgs.name === "string"
        ? effectiveArgs.name
        : typeof effectiveArgs.browser === "string"
          ? effectiveArgs.browser
          : sess.activeApp,
    );
  }

  // Click-through visual guidance tools ("show, don't just tell" Option A/B/C rings over real desktop apps)
  if (tool === "guide_highlight") {
    const rawCues = Array.isArray(effectiveArgs.cues)
      ? (effectiveArgs.cues as VisualGuidanceCueInput[])
      : typeof effectiveArgs.x === "number" && typeof effectiveArgs.y === "number"
        ? [
            {
              x: effectiveArgs.x,
              y: effectiveArgs.y,
              badge: typeof effectiveArgs.badge === "string" ? effectiveArgs.badge : "A",
              label: typeof effectiveArgs.label === "string" ? effectiveArgs.label : "",
              color: typeof effectiveArgs.color === "string" ? effectiveArgs.color : undefined,
            },
          ]
        : [];
    const shown = await showVisualGuidance({
      cues: rawCues,
      headline: typeof effectiveArgs.headline === "string" ? effectiveArgs.headline : undefined,
      ttlMs: typeof effectiveArgs.ttlMs === "number" ? effectiveArgs.ttlMs : undefined,
    });
    const text = shown
      ? `Highlighted ${rawCues.length} on-screen guidance cue(s).`
      : "No guidance cues shown (invalid coordinates or web runtime).";
    return { ok: shown, text, raw: { ok: shown, content: [{ type: "text", text }] } };
  }
  if (tool === "guide_clear") {
    await clearVisualGuidance();
    return {
      ok: true,
      text: "Cleared visual guidance overlay.",
      raw: { ok: true, content: [{ type: "text", text: "Cleared visual guidance overlay." }] },
    };
  }

  // Direct Watchman App Operator Mode tools (navigate Watchman surfaces, Explainer Pages, Haru surgical edits, Memory Graph v2, Whiteboard, Revision History)
  if (WATCHMAN_OPERATOR_APP_TOOLS.has(tool)) {
    return runWatchmanAppOperatorTool(tool, effectiveArgs);
  }

  // Direct Watchman Browser Operator Mode tools (DOM read/click/type/navigate/tabs inside Watchman's own browser)
  if (WATCHMAN_OPERATOR_BROWSER_TOOLS.has(tool)) {
    return runWatchmanBrowserOperatorTool(tool, effectiveArgs);
  }

  // Opening Watchman surfaces ("open Watchman settings", "open Watchman notes", "open Watchman graph") routes directly to Watchman Operator!
  if (tool === "open_app") {
    const wmTarget = resolveWatchmanAppOpenTarget(effectiveArgs.name);
    if (wmTarget) {
      return runWatchmanAppOperatorTool("watchman_navigate", wmTarget);
    }
  }

  // Opening Watchman's own built-in browser ("open Watchman browser") routes directly into Watchman Browser tabs!
  if (tool === "open_app" && isWatchmanBrowserTarget(effectiveArgs.name)) {
    return runWatchmanBrowserOperatorTool("browser_open", { url: "" });
  }

  if (tool === "open_url") {
    if (!effectiveArgs.browser && sess.activeBrowser) {
      effectiveArgs.browser = sess.activeBrowser;
    }
    if (!effectiveArgs.site && !effectiveArgs.url && effectiveArgs.query && sess.activeSite && SEARCHABLE_SITES.has(sess.activeSite)) {
      effectiveArgs.site = sess.activeSite;
    }
    if (typeof effectiveArgs.query === "string" && effectiveArgs.query.trim()) {
      const siteKey = typeof effectiveArgs.site === "string" ? effectiveArgs.site.trim().toLowerCase() : undefined;
      effectiveArgs.query = normalizeSpokenSearchSymbols(effectiveArgs.query, siteKey);
    }

    const explicitBrowser = typeof effectiveArgs.browser === "string" ? effectiveArgs.browser.trim() : "";
    const defaultToWatchmanBrowser =
      !explicitBrowser &&
      !testOverrideCaller &&
      !isWebClient() &&
      loadOpenLinksInWatchman();
    if (isWatchmanBrowserTarget(explicitBrowser) || defaultToWatchmanBrowser) {
      return runWatchmanBrowserOperatorTool("browser_open", effectiveArgs);
    }
  }

  // Auto-resolve friendly app/window names (e.g. "Google Chrome") or omitted window args to real OS window IDs.
  let requestedWindowHint: string | null = null;
  if (WINDOW_TARGETING_TOOLS.has(tool)) {
    const rawWin = typeof effectiveArgs.window === "string" ? effectiveArgs.window.trim() : "";
    if (rawWin && !isNumericWindowId(rawWin)) {
      requestedWindowHint = rawWin;
      const resolved = lookupSavedWindowId(rawWin) ?? (await refreshIncuWindowId(rawWin));
      if (resolved) {
        effectiveArgs.window = resolved;
      }
    } else if (!rawWin && (tool === "ui_tree" || tool === "focus_window") && sess.activeWindowId) {
      effectiveArgs.window = sess.activeWindowId;
    }
  }

  ensureIncuFenceSubscription();
  const boundTurnId = getCurrentDuplexTurnId();
  if (!isDuplexTurnLive(boundTurnId)) {
    return cancelledByTurnFence();
  }

  const visionEnabled = !testOverrideCaller || testVisionHooks !== null;
  const shouldVisualVerify = visionEnabled && VISUALLY_VERIFIED_TOOLS.has(tool) && effectiveArgs.resolve_only !== true;
  const beforeVisual = shouldVisualVerify
    ? await (testVisionHooks?.captureBefore
        ? testVisionHooks.captureBefore()
        : computerUseVision.captureNow(720)
      ).catch(() => null)
    : null;

  if (!isDuplexTurnLive(boundTurnId)) {
    return cancelledByTurnFence();
  }

  const driving = INCU_DRIVING_TOOLS.has(tool);
  const targetWindowHint =
    (typeof effectiveArgs.browser === "string" && effectiveArgs.browser.trim()) ||
    (typeof effectiveArgs.name === "string" && effectiveArgs.name.trim()) ||
    (typeof effectiveArgs.app === "string" && effectiveArgs.app.trim()) ||
    requestedWindowHint ||
    sess.activeApp;

  // Exact Window-Binding Guard (Doppio): before injecting pointer/keyboard input into a known
  // target app, verify the live foreground window still matches. If another app popped in front,
  // re-focus once and re-verify; abort cleanly instead of clicking/typing into the wrong window.
  if (visionEnabled && WINDOW_BOUND_INPUT_TOOLS.has(tool) && targetWindowHint) {
    const readWindows = async (): Promise<LiveScreenSource[]> =>
      (testVisionHooks?.listWindows
        ? await testVisionHooks.listWindows().catch(() => [])
        : await listNativeLiveScreenSources(false).catch(() => []));

    const liveWindows = beforeVisual?.windows?.length ? beforeVisual.windows : await readWindows();
    const binding = checkForegroundWindowBinding(liveWindows, targetWindowHint);
    if (!binding.matched && binding.foregroundApp) {
      const savedId = lookupSavedWindowId(targetWindowHint);
      if (isDuplexTurnLive(boundTurnId)) {
        if (savedId) {
          await invokeIncuRaw("focus_window", { window: savedId }).catch(() => undefined);
        } else {
          await invokeIncuRaw("open_app", { name: targetWindowHint }).catch(() => undefined);
        }
      }
      if (!isDuplexTurnLive(boundTurnId)) {
        return cancelledByTurnFence();
      }
      const afterFocusWindows = await readWindows();
      const recheck = checkForegroundWindowBinding(afterFocusWindows, targetWindowHint);
      if (!recheck.matched && recheck.foregroundApp) {
        const msg = `Blocked ${tool}: foreground window '${recheck.foregroundApp}' does not match target '${targetWindowHint}'. Focus '${targetWindowHint}' first.`;
        return {
          ok: false,
          text: msg,
          raw: { ok: false, isError: true, error: msg },
        };
      }
    }
  }

  const clickPointForGuide =
    tool === "click" || tool === "mouse_click" || tool === "double_click" || tool === "visual_click"
      ? extractClickPointFromArgs(effectiveArgs, beforeVisual?.windows)
      : null;
  if (clickPointForGuide && visionEnabled) {
    void flashClickGuidance({
      x: clickPointForGuide.x,
      y: clickPointForGuide.y,
      label:
        (typeof effectiveArgs.label === "string" && effectiveArgs.label.trim()) ||
        (typeof effectiveArgs.query === "string" && effectiveArgs.query.trim()) ||
        (targetWindowHint ? `Click ${targetWindowHint}` : "Click"),
      screenWidth: clickPointForGuide.screenWidth,
      screenHeight: clickPointForGuide.screenHeight,
    }).catch(() => undefined);
  }

  let res: { ok: boolean; text: string; raw: IncuCallResponse };
  if (driving) {
    markIncuDriving(true, targetWindowHint);
    markSyntheticInputWindow(180);
    recordTurnTool(tool, targetWindowHint);
  }
  try {
    res = await invokeIncuRaw(tool, effectiveArgs);

    // If a prior Drive action yielded on human mouse/key input, auto-resume once
    // for this fresh user-initiated request so opening URLs/apps never stalls
    // (unless this turn itself was just interrupted by a physical takeover).
    if (!res.ok && !testOverrideCaller && /paused:\s*human/i.test(res.text) && isDuplexTurnLive(boundTurnId)) {
      await setIncuModeConfig({ resume_yield: true });
      if (!isDuplexTurnLive(boundTurnId)) {
        return cancelledByTurnFence();
      }
      if (driving) markSyntheticInputWindow(180);
      res = await invokeIncuRaw(tool, effectiveArgs);
    }
  } finally {
    if (driving) {
      markIncuDriving(false);
      recordTurnTool(null);
    }
  }

  if (!isDuplexTurnLive(boundTurnId)) {
    return cancelledByTurnFence();
  }

  if (res.ok && shouldVisualVerify) {
    const expectedApp =
      typeof effectiveArgs.browser === "string" && effectiveArgs.browser.trim()
        ? effectiveArgs.browser.trim()
        : typeof effectiveArgs.name === "string" && effectiveArgs.name.trim()
          ? effectiveArgs.name.trim()
          : typeof effectiveArgs.app === "string" && effectiveArgs.app.trim()
            ? effectiveArgs.app.trim()
            : requestedWindowHint || sess.activeApp;
    const clickPoint = extractClickPointFromArgs(effectiveArgs, beforeVisual?.windows);
    const verifyRes = await verifyComputerUseActionClosedLoop({
      actionLabel: `${tool}${expectedApp ? ` (${expectedApp})` : ""}`,
      expectedApp: expectedApp ?? undefined,
      clickPoint,
      beforeSnapshot: beforeVisual,
      settleMs: testVisionHooks?.settleMs ?? (clickPoint ? 180 : 250),
      captureAfter: testVisionHooks?.captureAfter,
    }).catch(() => undefined);
    if (verifyRes) {
      lastVisualVerification = verifyRes;
      if (!verifyRes.verified) {
        const suffix = `[visual_verify: unconfirmed — ${verifyRes.detail}]`;
        res = {
          ...res,
          text: res.text ? `${res.text}\n${suffix}` : suffix,
        };
      }
    }
  }

  // If a cached window_id went stale ("not open any more"), refresh list_windows once and retry.
  if (!res.ok && WINDOW_TARGETING_TOOLS.has(tool) && /not open any more|not a window id/i.test(res.text)) {
    const hint = requestedWindowHint || sess.activeBrowser || sess.activeApp;
    const freshId = await refreshIncuWindowId(hint);
    if (freshId && freshId !== effectiveArgs.window) {
      effectiveArgs.window = freshId;
      res = await invokeIncuRaw(tool, effectiveArgs);
    }
  }

  // Visual-action automatic fallback: when OS Accessibility `click_element` cannot see a control
  // inside a WebView, Electron app, Canvas, or custom player, fall back to `visual_click`
  // (local OCR / usls vision + smooth Bezier trajectory)!
  if (!res.ok && !testOverrideCaller && tool === "click_element") {
    const rawSelector = typeof effectiveArgs.selector === "string" ? effectiveArgs.selector : "";
    const nameMatch = /(?:^|;)\s*name~?=\s*([^;]+)/i.exec(rawSelector);
    const visualQuery =
      (typeof effectiveArgs.label === "string" && effectiveArgs.label.trim()) ||
      (nameMatch?.[1]?.trim() ?? "");
    if (visualQuery) {
      const vis = await invokeIncuRaw("visual_click", { query: visualQuery, smooth: true });
      if (vis.ok) {
        res = vis;
      }
    }
  }

  if (!res.ok) {
    return res;
  }

  updateIncuSessionFromCall(tool, effectiveArgs, res.text);

  // Immediately record the opened app/browser's window ID so follow-up UI tools (ui_tree, focus, click) always have it.
  if (!testOverrideCaller && (tool === "open_app" || tool === "open_url")) {
    const preferred = incuSession.activeBrowser || incuSession.activeApp;
    void refreshIncuWindowId(preferred);
  }

  return res;
}

/** Call any `incu` desktop tool over Watchman's supervised FIFO queue → Tauri → loopback HTTP bridge. */
export async function callIncuTool(
  tool: string,
  argumentsObj: Record<string, unknown> = {},
): Promise<{ ok: boolean; text: string; raw: IncuCallResponse }> {
  const boundTurnId = getCurrentDuplexTurnId();
  return enqueueIncuWork(async () => {
    if (!isDuplexTurnLive(boundTurnId)) {
      return cancelledByTurnFence();
    }
    return callIncuToolRaw(tool, argumentsObj);
  });
}

/**
 * Execute an `incu` desktop mutation WITH automatic reversal-stack snapshotting
 * and strict FIFO ordering so back-to-back steps stay sequenced and reversible.
 */
export async function callIncuReversible(
  tool: string,
  argumentsObj: Record<string, unknown>,
): Promise<{ ok: boolean; text: string; raw: IncuCallResponse }> {
  const boundTurnId = getCurrentDuplexTurnId();
  return enqueueIncuWork(async () => {
    if (!isDuplexTurnLive(boundTurnId)) {
      return cancelledByTurnFence();
    }
    let prevClipboard: string | null = null;
    let prevFile: { exists: boolean; content: string } | null = null;

    if (tool === "clipboard_set") {
      const snap = await callIncuToolRaw("clipboard_get", {}).catch(() => null);
      if (snap?.ok) {
        try {
          const parsed = JSON.parse(snap.text) as { text?: unknown };
          prevClipboard = typeof parsed.text === "string" ? parsed.text : "";
        } catch {
          prevClipboard = snap.text;
        }
      }
    } else if (tool === "file_write" && typeof argumentsObj.path === "string" && argumentsObj.path.trim()) {
      const snap = await callIncuToolRaw("file_read", { path: argumentsObj.path.trim(), max_chars: 32_000 }).catch(
        () => null,
      );
      if (snap?.ok) {
        try {
          const parsed = JSON.parse(snap.text) as { content?: unknown };
          prevFile = { exists: true, content: typeof parsed.content === "string" ? parsed.content : "" };
        } catch {
          prevFile = { exists: true, content: snap.text };
        }
      } else {
        prevFile = { exists: false, content: "" };
      }
    }

    const res = await callIncuToolRaw(tool, argumentsObj);
    if (!res.ok) return res;

    const now = Date.now();
    if (tool === "clipboard_set" && prevClipboard !== null) {
      pushUmaReversal({
        kind: "clipboard",
        label: "Updated clipboard",
        atMs: now,
        previousText: prevClipboard,
      });
    } else if (tool === "file_write" && typeof argumentsObj.path === "string") {
      pushUmaReversal({
        kind: "file_write",
        label: `Wrote ${argumentsObj.path}`,
        atMs: now,
        path: argumentsObj.path,
        hadPrevious: prevFile?.exists === true,
        previousContent: prevFile?.content ?? "",
      });
    } else if (tool === "file_organize" && argumentsObj.dry_run !== true) {
      try {
        const parsed = JSON.parse(res.text) as {
          mode?: string;
          action?: string;
          from?: string;
          to?: string;
          folder?: string;
          moves?: Array<{ file?: string; from?: string; to?: string }>;
        };
        if (parsed.mode === "move" && parsed.from && parsed.to) {
          pushUmaReversal({
            kind: "file_moves",
            label: `Moved ${parsed.from} → ${parsed.to}`,
            atMs: now,
            moves: [{ from: parsed.from, to: parsed.to }],
          });
        } else if (
          (parsed.mode === "sort_by_type" || parsed.mode === "sort_by_date") &&
          parsed.action !== "copy" &&
          parsed.folder &&
          Array.isArray(parsed.moves) &&
          parsed.moves.length > 0
        ) {
          const sep = parsed.folder.includes("\\") ? "\\" : "/";
          const base = parsed.folder.replace(/[\\/]+$/, "");
          const moves = parsed.moves
            .filter((m): m is { file?: string; from?: string; to: string } => typeof m.to === "string" && (typeof m.from === "string" || typeof m.file === "string"))
            .map((m) => ({ from: typeof m.from === "string" && m.from ? m.from : `${base}${sep}${m.file}`, to: m.to }));
          if (moves.length > 0) {
            pushUmaReversal({
              kind: "file_moves",
              label: `Sorted ${moves.length} file(s) in ${parsed.folder}`,
              atMs: now,
              moves,
            });
          }
        }
      } catch {
        // Non-JSON response: skip manifest recording.
      }
    } else if (tool === "open_url" || tool === "watchman_browser_open" || tool === "browser_open") {
      const label = String(argumentsObj.site ?? argumentsObj.url ?? argumentsObj.query ?? "web page");
      if (incuSession.activeBrowser === WATCHMAN_BROWSER_NAME) {
        let tabId = incuSession.activeBrowserTabId;
        try {
          const parsed = JSON.parse(res.text) as { tabId?: string | null };
          if (typeof parsed.tabId === "string" && parsed.tabId) tabId = parsed.tabId;
        } catch {
          // Keep activeBrowserTabId.
        }
        pushUmaReversal({
          kind: "watchman_browser_tab",
          label: `Opened ${label} in Watchman Browser`,
          atMs: now,
          tabId,
          target: label,
        });
      } else {
        pushUmaReversal({
          kind: "opened_window",
          label: `Opened ${label} in browser`,
          atMs: now,
          isBrowserTab: true,
          target: label,
        });
      }
    } else if (tool === "open_app" && isWatchmanBrowserTarget(argumentsObj.name)) {
      pushUmaReversal({
        kind: "watchman_browser_tab",
        label: "Opened Watchman Browser",
        atMs: now,
        tabId: incuSession.activeBrowserTabId,
        target: WATCHMAN_BROWSER_NAME,
      });
    } else if (tool === "open_app" || tool === "file_open") {
      const label = String(argumentsObj.name ?? argumentsObj.path ?? "app");
      pushUmaReversal({
        kind: "opened_window",
        label: `Opened ${label}`,
        atMs: now,
        isBrowserTab: false,
        target: label,
      });
    }

    return res;
  });
}

/**
 * Reverse / undo / close / reinstate the last `steps` actions Uma performed.
 */
export async function undoLastUmaActions(steps = 1): Promise<{
  ok: boolean;
  reverted: string[];
  errors: string[];
}> {
  const count = Math.max(1, Math.min(Math.floor(steps) || 1, 5));
  const reverted: string[] = [];
  const errors: string[] = [];

  if (reversalStack.length === 0) {
    return {
      ok: false,
      reverted: [],
      errors: ["No recent reversible Uma action is on the undo stack."],
    };
  }

  const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent || "");

  for (let i = 0; i < count; i += 1) {
    const entry = reversalStack.pop();
    if (!entry) break;
    if (entry.kind === "file_moves") {
      let restored = 0;
      for (const mv of [...entry.moves].reverse()) {
        const back = await callIncuTool("file_organize", {
          mode: "move",
          source: mv.to,
          destination: mv.from,
          dry_run: false,
        });
        if (back.ok) restored += 1;
        else errors.push(`Could not reinstate ${mv.to} → ${mv.from}: ${back.text}`);
      }
      reverted.push(`Reinstated ${restored}/${entry.moves.length} file(s) from "${entry.label}"`);
    } else if (entry.kind === "file_write") {
      if (entry.hadPrevious) {
        const back = await callIncuTool("file_write", {
          path: entry.path,
          content: entry.previousContent,
          append: false,
        });
        if (back.ok) reverted.push(`Restored previous contents of ${entry.path}`);
        else errors.push(`Could not restore ${entry.path}: ${back.text}`);
      } else {
        reverted.push(`Noted "${entry.path}" was newly created (left intact for safety; delete manually if unwanted)`);
      }
    } else if (entry.kind === "clipboard") {
      const back = await callIncuTool("clipboard_set", { text: entry.previousText });
      if (back.ok) reverted.push("Restored previous clipboard text");
      else errors.push(`Could not restore clipboard: ${back.text}`);
    } else if (entry.kind === "watchman_browser_tab") {
      if (entry.tabId) {
        const closed = await callIncuTool("browser_close", { id: entry.tabId });
        if (closed.ok) reverted.push(`Closed Watchman Browser tab "${entry.target}"`);
        else errors.push(`Could not close Watchman Browser tab "${entry.target}": ${closed.text}`);
      } else {
        reverted.push(`Closed Watchman Browser "${entry.target}"`);
      }
    } else if (entry.kind === "opened_window") {
      const keys = entry.isBrowserTab
        ? isMac
          ? ["meta", "w"]
          : ["control", "w"]
        : isMac
          ? ["meta", "w"]
          : ["alt", "f4"];
      const closed = await callIncuTool("key", { keys });
      if (closed.ok) reverted.push(`Closed "${entry.target}" (${keys.join("+")})`);
      else errors.push(`Could not close "${entry.target}": ${closed.text}`);
    } else if (entry.kind === "note_write") {
      const back = await entry.restore();
      if (back.ok) reverted.push(`Reverted note "${entry.previousTitle}"`);
      else errors.push(back.detail);
    }
  }

  return { ok: errors.length === 0 && reverted.length > 0, reverted, errors };
}

export interface LiveDesktopWindow {
  id: string;
  app: string;
  title: string;
  focused: boolean;
}

/** Lists currently open desktop windows via `incu` for Live Window sharing & AI vision. */
export async function listLiveDesktopWindows(): Promise<LiveDesktopWindow[]> {
  try {
    const res = await callIncuTool("list_windows", {});
    if (!res.ok) return [];
    const parsed = parseIncuWindowList(res.text);
    return parsed.filter((w) => w.id && (w.app || w.title));
  } catch {
    return [];
  }
}

/**
 * Captures a single live JPEG/PNG frame of a specific open window (or full primary display
 * when `windowId` is omitted) via `incu` (`screenshot`) — used for Live Tab preview & real-time Uma Vision.
 */
export async function captureLiveDesktopFrame(
  windowId?: string,
  maxEdge = 1280,
): Promise<{ data: string; mimeType: "image/jpeg" | "image/png"; textMeta: string } | null> {
  try {
    const res = await callIncuTool("screenshot", {
      format: "jpeg",
      max_edge: maxEdge,
      ...(windowId && windowId.trim() ? { window: windowId.trim() } : {}),
    });
    if (!res.ok || !Array.isArray(res.raw?.content)) return null;
    const imgBlock = res.raw.content.find(
      (c) => c?.type === "image" && typeof c.data === "string" && c.data.length > 0,
    );
    if (!imgBlock?.data) return null;
    const mimeType = imgBlock.mimeType === "image/png" ? "image/png" : "image/jpeg";
    return {
      data: imgBlock.data,
      mimeType,
      textMeta: res.text,
    };
  } catch {
    return null;
  }
}

/** Instant voice kill switch: stops any running `incu` desktop action/watch immediately. */
export async function stopIncuComputerUse(): Promise<boolean> {
  if (testOverrideStopper) return testOverrideStopper();
  return invoke<boolean>("incu_stop");
}

/** Social platform compose/upload targets for Uma's `computer_social_post` workflow. */
const SOCIAL_COMPOSE_SITE: Record<string, { site: string; label: string; prefill: boolean }> = {
  x: { site: "x_post", label: "X (Twitter)", prefill: true },
  twitter: { site: "x_post", label: "X (Twitter)", prefill: true },
  linkedin: { site: "linkedin_post", label: "LinkedIn", prefill: true },
  instagram: { site: "instagram", label: "Instagram", prefill: false },
  facebook: { site: "facebook", label: "Facebook", prefill: false },
  reddit: { site: "reddit_post", label: "Reddit", prefill: true },
  youtube: { site: "youtube_studio", label: "YouTube Studio", prefill: false },
  tiktok: { site: "tiktok_upload", label: "TikTok Upload", prefill: false },
  threads: { site: "threads_post", label: "Threads", prefill: true },
  bluesky: { site: "bluesky_post", label: "Bluesky", prefill: true },
  pinterest: { site: "pinterest", label: "Pinterest", prefill: false },
};

const SOCIAL_PLATFORM_ALIASES: Record<string, keyof typeof SOCIAL_COMPOSE_SITE> = {
  x: "x",
  "x.com": "x",
  x_com: "x",
  "x (twitter)": "x",
  "x/twitter": "x",
  twitter: "twitter",
  "twitter.com": "twitter",
  twiter: "twitter",
  twtter: "twitter",
  twiiter: "twitter",
  twittr: "twitter",
  tweet: "twitter",
  x_post: "x",
  twitter_post: "twitter",
  linkedin: "linkedin",
  "linkedin.com": "linkedin",
  li: "linkedin",
  linkdin: "linkedin",
  linkedin_post: "linkedin",
  instagram: "instagram",
  "instagram.com": "instagram",
  ig: "instagram",
  insta: "instagram",
  "ig.com": "instagram",
  instgram: "instagram",
  facebook: "facebook",
  "facebook.com": "facebook",
  fb: "facebook",
  "fb.com": "facebook",
  reddit: "reddit",
  "reddit.com": "reddit",
  reddit_post: "reddit",
  youtube: "youtube",
  "youtube.com": "youtube",
  yt: "youtube",
  youtube_studio: "youtube",
  tiktok: "tiktok",
  "tiktok.com": "tiktok",
  tiktok_upload: "tiktok",
  threads: "threads",
  "threads.net": "threads",
  "threads.com": "threads",
  threads_post: "threads",
  bluesky: "bluesky",
  bsky: "bluesky",
  "bsky.app": "bluesky",
  "bluesky.app": "bluesky",
  bluesky_post: "bluesky",
  pinterest: "pinterest",
  "pinterest.com": "pinterest",
};

export function resolveSocialComposeTarget(platform: string): {
  site: string;
  label: string;
  prefill: boolean;
  canonicalKey: string;
} {
  const norm = normalizeAccentText(platform).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
  const aliasKey = SOCIAL_PLATFORM_ALIASES[norm] ?? SOCIAL_PLATFORM_ALIASES[norm.replace(/[\s-]+/g, "_")];
  if (aliasKey) {
    return { ...SOCIAL_COMPOSE_SITE[aliasKey]!, canonicalKey: aliasKey };
  }
  return { site: norm || "x_post", label: platform.trim() || "Social", prefill: false, canonicalKey: norm || "x" };
}

/**
 * Draft-first browser social compose helper:
 * 1. Requires a real post caption so we never open a blank 0-word compose popup.
 * 2. Copies the post caption to the OS clipboard (`clipboard_set`) as backup.
 * 3. Opens the platform compose target via `incu`'s `open_url` with `query: caption`
 *    so `incu` resolves pre-filled compose intent URLs (X, LinkedIn, Threads, Reddit)
 *    and verifies the browser navigated cleanly.
 * 4. If an `image_path` is provided, opens/reveals the image file for quick drag/upload.
 * Never clicks Publish without explicit owner confirmation.
 */
export async function prepareSocialBrowserPost(args: {
  platform: string;
  text: string;
  imagePath?: string;
  browser?: string;
}): Promise<{ ok: boolean; detail: string }> {
  const target = resolveSocialComposeTarget(args.platform);
  const caption = normalizeSpokenSearchSymbols(args.text.trim(), target.canonicalKey);
  if (!caption) {
    return {
      ok: false,
      detail: `Cannot open a blank ${target.label} post — write the post caption text first.`,
    };
  }

  const clip = await callIncuReversible("clipboard_set", { text: caption });
  if (!clip.ok) return { ok: false, detail: `Clipboard copy failed: ${clip.text}` };

  const opened = await callIncuReversible("open_url", {
    site: target.site,
    ...(target.prefill ? { query: caption } : {}),
    ...(args.browser?.trim() ? { browser: args.browser.trim() } : {}),
  });
  if (!opened.ok) return { ok: false, detail: `Could not open ${target.label}: ${opened.text}` };

  let verified = true;
  let activeUrl = "";
  try {
    const parsed = JSON.parse(opened.text) as { verified?: boolean; active_url?: string | null };
    if (parsed.verified === false) {
      verified = false;
      activeUrl = typeof parsed.active_url === "string" ? parsed.active_url : "";
    }
  } catch {
    // Non-JSON response: keep verified=true.
  }
  if (!verified) {
    return {
      ok: false,
      detail: `Opened ${args.browser?.trim() || "browser"}, but it stayed on ${activeUrl || "another page"} instead of ${target.label}. Your drafted post is copied to clipboard.`,
    };
  }

  let imageNote = "";
  const img = args.imagePath?.trim();
  if (img) {
    const listed = await callIncuReversible("file_open", { path: img });
    imageNote = listed.ok
      ? ` Opened media file (${img}) for quick drag/upload.`
      : ` Media path noted (${img}).`;
  }

  return {
    ok: true,
    detail: `Opened ${target.label} composer in ${args.browser?.trim() || "your browser"} with your post pre-filled${target.prefill ? "" : " (copied to clipboard, ready to paste)"} — review before publishing.${imageNote}`,
  };
}

// ── Multi-Accent Computer-Use Intent Detector + Zero-LLM Chained Fast Path ─

const SITE_KEYWORDS: ReadonlyArray<readonly [RegExp, string, string]> = [
  [/\byoutube\s+studio\b/i, "youtube_studio", "YouTube Studio"],
  [/\byoutube\b/i, "youtube", "YouTube"],
  [/\bgoogle\s+docs?\b/i, "google_docs", "Google Docs"],
  [/\bgoogle\s+sheets?\b/i, "google_sheets", "Google Sheets"],
  [/\bgoogle\s+drive\b/i, "google_drive", "Google Drive"],
  [/\bgoogle\s+calendar\b/i, "google_calendar", "Google Calendar"],
  [/\bgoogle\s+maps?\b|\bmaps\b/i, "maps", "Google Maps"],
  [/\bgoogle\b/i, "google", "Google"],
  [
    /\b(?:twitter(?:\.com)?|x\.com)\b|\b(?:on|in|to|at|and|with|only|open|launch|visit|go\s+to|check|search|show|load)\s+x\b|\bx\s+(?:feed|home|timeline|app|site|website|page|profile)\b/i,
    "x",
    "X",
  ],
  [/\blinkedin(?:\.com)?\b/i, "linkedin", "LinkedIn"],
  [/\b(?:instagram(?:\.com)?|insta)\b/i, "instagram", "Instagram"],
  [/\b(?:facebook(?:\.com)?|fb\.com)\b/i, "facebook", "Facebook"],
  [/\breddit(?:\.com)?\b/i, "reddit", "Reddit"],
  [/\btiktok(?:\.com)?\b/i, "tiktok", "TikTok"],
  [/\bthreads(?:\.(?:net|com))?\b/i, "threads", "Threads"],
  [/\b(?:bluesky|bsky(?:\.app)?)\b/i, "bluesky", "Bluesky"],
  [/\bsnapchat(?:\.com)?\b/i, "snapchat", "Snapchat"],
  [/\btwitch(?:\.tv)?\b/i, "twitch", "Twitch"],
  [/\bsubstack(?:\.com)?\b/i, "substack", "Substack"],
  [/\bmedium(?:\.com)?\b/i, "medium", "Medium"],
  [/\bpinterest(?:\.com)?\b/i, "pinterest", "Pinterest"],
  [/\bwhatsapp\b/i, "whatsapp", "WhatsApp Web"],
  [/\btelegram\b/i, "telegram", "Telegram"],
  [/\bdiscord\b/i, "discord", "Discord"],
  [/\bgmail\b/i, "gmail", "Gmail"],
  [/\bgithub\b/i, "github", "GitHub"],
  [/\bnotion\b/i, "notion", "Notion"],
  [/\bcanva\b/i, "canva", "Canva"],
  [/\bfigma\b/i, "figma", "Figma"],
  [/\bamazon\b/i, "amazon", "Amazon"],
  [/\bchatgpt\b/i, "chatgpt", "ChatGPT"],
  [/\bclaude\b/i, "claude", "Claude"],
];

const SIMPLE_DESKTOP_APPS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\b(?:watchman(?:\s+inbuilt|\s+built[- ]?in)?\s+browser|inbuilt\s+browser|built[- ]?in\s+browser|our\s+browser|internal\s+browser)\b/i,
    WATCHMAN_BROWSER_NAME,
  ],
  [/\b(?:google\s+)?chrome(?:\s+browser)?\b/i, "Google Chrome"],
  [/\bsafari(?:\s+browser)?\b/i, "Safari"],
  [/\bbrave(?:\s+browser)?\b/i, "Brave Browser"],
  [/\bfirefox(?:\s+browser)?\b/i, "Firefox"],
  [/\barc(?:\s+browser)?\b/i, "Arc"],
  [/\b(?:microsoft\s+)?edge(?:\s+browser)?\b/i, "Microsoft Edge"],
  [/\b(?:photo\s+)?gallery(?:\s+collection)?\b|\b(?:apple\s+|my\s+)?photos?(?:\s+app|\s+collection)?\b|\bcamera\s+roll\b/i, "Photos"],
  [/\bfinder\b|\bfile\s+explorer\b|\bfile\s+manager\b|\bexplorer\b/i, "Finder"],
  [/\bterminal\b|\bpowershell\b|\bcommand\s+prompt\b/i, "Terminal"],
  [/\b(?:apple\s+)?notes?(?:\s+app)?\b|\bsticky\s+notes?\b/i, "Notes"],
  [/\b(?:system\s+)?(?:settings|preferences)\b|\bcontrol\s+panel\b/i, "System Settings"],
  [/\b(?:apple\s+)?calendar\b/i, "Calendar"],
  [/\breminders?\b/i, "Reminders"],
  [/\b(?:apple\s+)?mail(?:\s+app)?\b/i, "Mail"],
  [/\bcalculator\b|\bcalc\b/i, "Calculator"],
  [/\bclock\b|\balarm\b|\btimer\b/i, "Clock"],
  [/\bcontacts?\b|\baddress\s+book\b/i, "Contacts"],
  [/\bmessages?\b|\bimessage\b/i, "Messages"],
  [/\bspotify\b/i, "Spotify"],
  [/\bslack\b/i, "Slack"],
  [/\bvscode\b|\bvs\s+code\b|\bvisual\s+studio\s+code\b/i, "Visual Studio Code"],
  [/\bpreview\b/i, "Preview"],
  [/\bmusic(?:\s+app)?\b|\bapple\s+music\b/i, "Music"],
  [/\bapple\s+tv(?:\s+app|\+)?\b|\btv\s+app\b/i, "TV"],
  [/\bnetflix\b/i, "Netflix"],
  [/\bprime\s+video\b|\bamazon\s+prime(?:\s+video)?\b/i, "Prime Video"],
  [/\bdisney(?:\s*\+|\s+plus)\b/i, "Disney+"],
  [/\bpodcasts?(?:\s+app)?\b/i, "Podcasts"],
  [/\b(?:apple\s+)?books(?:\s+app)?\b/i, "Books"],
  [/\bapp\s+store\b/i, "App Store"],
  [/\bvlc\b/i, "VLC"],
  [/\bpaint\b|\bmspaint\b|\bfreeform\b/i, "Paint"],
  [/\bnotepad\b/i, "Notepad"],
];

const COMPLEX_LLM_GUARD_RE =
  /\b(?:summarize|summary|explain|analyze|analyse|write\s+(?:a|an|me|some)|draft\s+(?:a|an|me)|create\s+(?:a|an)\s+(?:post|tweet|email|report|plan|sketch)|compare|what\s+is|why\s+did|how\s+do|tell\s+me\s+about|inbox|appointment|schedule|meeting|event|mistake|lesson|todo|remind\s+me)\b/i;

const TOPIC_LLM_GUARD_RE = /\b(?:weather|bitcoin|price|coding)\b/i;

const COMPUTER_USE_INTENT_RE =
  /\b(?:open|launch|close|undo|revert|reinstate|put\s+back|roll\s*back|rollback|organize|clean\s+up|sort|move\s+files?|new\s+note|take\s+a\s+note|clipboard|paste|copy|screenshot|click|scroll|type\s+text|stop\s+computer\s+use)\b/i;

/**
 * True when the user's message is a Computer-Use / desktop-control task (multi-accent tolerant).
 * Used to enable Quiet Computer-Use Mode (zero DNA questions, zero unsolicited suggestions)
 * and allow instant voice barge-in while Uma is speaking.
 */
export function isComputerUseRequest(raw: string): boolean {
  const norm = normalizeAccentText(raw).trim();
  if (!norm || norm.length > 260) return false;
  if (isChatModelSwitchVoicePhrase(norm)) return true;
  if (parseWatchmanSurfaceNavVoiceCommand(norm)) return true;
  if (parseWindowGeometryCommand(norm)) return true;
  if (matchInstantCommand(norm)) return true;
  if (
    /\b(?:stop\s+computer\s+use|undo|revert|reinstate|put\s+(?:it|that|them|files?)\s+back|close\s+(?:that|this|it|the\s+tab|tab|window))\b/i.test(norm) ||
    /\b(?:close|quit|exit|shut\s+down|kill)\b/i.test(norm) && (
      Boolean(detectBrowserName(norm)) ||
      SIMPLE_DESKTOP_APPS.some(([re]) => re.test(norm)) ||
      /\b(?:window|windows|tab|app|browser)\b/i.test(norm)
    )
  ) {
    return true;
  }
  if (/\b(?:open|launch)\b/i.test(norm)) {
    if (
      detectBrowserName(norm) ||
      SIMPLE_DESKTOP_APPS.some(([re]) => re.test(norm)) ||
      SITE_KEYWORDS.some(([re]) => re.test(norm)) ||
      /\b(?:app|browser|folder|desktop|downloads|documents|file|window|tab)\b/i.test(norm)
    ) {
      return true;
    }
  }
  if (/\b(?:organize|clean\s+up|sort)\s+(?:the\s+|my\s+)?(?:downloads?|desktop|documents?|pictures?|folder)\b/i.test(norm)) {
    return true;
  }
  if (/\b(?:create|make|add|open|take)\s+(?:a\s+)?new\s+note\b|^(?:please\s+)?new\s+note\b/i.test(norm)) {
    return true;
  }
  if (/\b(?:search|find|look\s+up|play|watch)\b/i.test(norm)) {
    if (SITE_KEYWORDS.some(([re]) => re.test(norm))) return true;
    if (/\b(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|next|previous)\s+(?:video|clip|song|post|result|repo)\b/i.test(norm)) {
      return true;
    }
    if (/\bvideos?\b/i.test(norm) && /\b(?:play|watch|open|search)\b/i.test(norm)) {
      return true;
    }
    // Follow-up search inside an already-open browser/site session (e.g. "search xyz movie")
    const sess = getIncuSession();
    if (sess.lastActionAt > 0 && (sess.activeSite || sess.activeBrowser) && isIncuSessionActive()) {
      return true;
    }
  }
  if (
    /\b(?:check|read|show|get|see)\s+(?:the\s+)?comments?\b/i.test(norm) ||
    /^(?:please\s+|can\s+you\s+)?(?:post\s+(?:a\s+)?|add\s+(?:a\s+)?|write\s+(?:a\s+)?|leave\s+(?:a\s+)?)?comment\b/i.test(norm) ||
    /\b(?:pause|resume|unpause|mute|unmute|fullscreen|full\s+screen|skip\s+forward|skip\s+back|rewind|fast\s+forward|like\s+this\s+video|captions|subtitles)\b/i.test(norm)
  ) {
    return true;
  }
  if (COMPUTER_USE_INTENT_RE.test(norm) && isIncuSessionActive()) {
    return !/\b(?:weather|email|inbox|calendar|bitcoin|crypto|stock|coding|project)\b/i.test(norm);
  }
  return false;
}

function cleanSearchQuery(raw: string): string {
  return raw
    .replace(
      /\b(?:in|on)\s+(?:watchman(?:\s+inbuilt|\s+built[- ]?in)?\s+browser|inbuilt\s+browser|built[- ]?in\s+browser|our\s+browser|google\s+chrome(?:\s+window)?|chrome(?:\s+window)?|safari(?:\s+window)?|brave(?:\s+browser)?(?:\s+window)?|firefox(?:\s+window)?|arc(?:\s+window)?|edge(?:\s+window)?|browser|same\s+chrome|same\s+browser|youtube|google|twitter(?:\.com)?|x\.com|x|reddit|github|amazon|maps|linkedin|instagram|facebook|tiktok|threads|bluesky|bsky|pinterest|discord|twitch|substack|medium)\b/gi,
      " ",
    )
    .replace(/^[\s,.:;-]+|[\s,.:;!?-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseOrdinalIndex(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  const words: Record<string, number> = {
    first: 1,
    "1st": 1,
    "1": 1,
    one: 1,
    top: 1,
    second: 2,
    "2nd": 2,
    "2": 2,
    two: 2,
    third: 3,
    "3rd": 3,
    "3": 3,
    three: 3,
    fourth: 4,
    "4th": 4,
    "4": 4,
    fifth: 5,
    "5th": 5,
    "5": 5,
    sixth: 6,
    "6th": 6,
    "6": 6,
  };
  return words[s] ?? null;
}

function cleanVideoPlayNoise(raw: string): string {
  return raw
    .replace(/^(?:and\s+)?(?:open|play|watch|start|click)\s+/i, "")
    .replace(
      /^(?:the\s+|a\s+|an\s+|first\s+|1st\s+|second\s+|2nd\s+|third\s+|3rd\s+|top\s+)?(?:youtube\s+)?videos?\s+(?:of|about|on|for|called|titled|named)?\s*/i,
      "",
    )
    .replace(/^(?:of|about|for)\s+/i, "")
    .replace(
      /\s+and\s+(?:open|play|watch|start|click)(?:\s+(?:the\s+|a\s+|first\s+|1st\s+|second\s+|2nd\s+|top\s+)?(?:video|clip|song|it|that))?\s*$/i,
      "",
    )
    .replace(/\s+(?:youtube\s+)?videos?\s*$/i, "")
    .replace(/^[\s,.:;-]+|[\s,.:;!?-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractVideoOrSearchQuery(norm: string, wantsVideoPlay: boolean): string {
  const searchMatch = norm.match(/\b(?:search(?:\s+for)?|look\s+up|find)\s+(.+)$/i);
  if (searchMatch?.[1]) {
    const base = cleanSearchQuery(searchMatch[1]);
    return wantsVideoPlay ? cleanVideoPlayNoise(base) : base;
  }
  if (!wantsVideoPlay) return "";

  const playMatch = norm.match(/\b(?:play|watch)\s+(.+)$/i);
  if (playMatch?.[1]) {
    const cleaned = cleanVideoPlayNoise(cleanSearchQuery(playMatch[1]));
    if (cleaned) return cleaned;
  }
  const openVideoAfter = norm.match(
    /\b(?:open|start)\s+(?:a\s+|the\s+|first\s+|top\s+)?(?:youtube\s+)?videos?\s+(?:of|about|on|for)?\s*(.+)$/i,
  );
  if (openVideoAfter?.[1]) {
    const cleaned = cleanVideoPlayNoise(cleanSearchQuery(openVideoAfter[1]));
    if (cleaned) return cleaned;
  }
  const openVideoBefore = norm.match(/\b(?:open|start)\s+(.+?)\s+videos?\b/i);
  if (openVideoBefore?.[1]) {
    const cleaned = cleanVideoPlayNoise(cleanSearchQuery(openVideoBefore[1]));
    if (cleaned) return cleaned;
  }
  return "";
}

export interface FastIncuResult {
  matched: boolean;
  ok: boolean;
  reply: string;
  toolsUsed: string[];
}

/**
 * ZERO-LLM FAST PATH FOR CHAINED COMPUTER USE (~50ms, 0 cloud tokens, 0 DNA questions):
 * Coalesces chained utterances like:
 * - "open Chrome, open YouTube, search Inception movie" -> ONE `open_url(site=youtube, query="Inception movie", browser="Google Chrome")`
 * - Turn 1 "open Chrome and YouTube" -> Turn 2 "search xyz movie" -> inherits `browser="Google Chrome"` + `site="youtube"`
 * - "undo" / "close that" / "put files back" -> `undoLastUmaActions(1)`
 * - "stop computer use" -> `stopIncuComputerUse()`
 * - "organize my Downloads folder" -> `file_organize(sort_by_type)`
 * Returns `{ matched: false }` for complex tasks so they flow cleanly to the LLM in Quiet Computer-Use Mode.
 */
export async function tryFastIncuPlan(raw: string): Promise<FastIncuResult> {
  const norm = normalizeAccentText(raw).replace(/\s+/g, " ").trim();
  if (!norm || norm.length > 220) return { matched: false, ok: false, reply: "", toolsUsed: [] };

  // 0a. Watchman Operator Chat Model & Account Switcher (Voice + Chat) — runs BEFORE
  //     COMPLEX_LLM_GUARD_RE / TOPIC_LLM_GUARD_RE so "change coding model to codex"
  //     or "can you change the model to codeex?" NEVER gets hijacked by LLM guards!
  //   - Turn 1: "change to codex model" -> asks which Codex account (Option A / B / C) if 2+ accounts exist
  //   - Turn 2: "xyz account" / "Option B" -> switches the chat input box model & account immediately!
  const pendingModelChoice = resolvePendingChatModelAccountChoice(norm);
  if (pendingModelChoice) {
    return {
      matched: true,
      ok: pendingModelChoice.ok,
      reply: pendingModelChoice.detail,
      toolsUsed: ["watchman.operator.chat.switch_model"],
    };
  }
  const modelSwitchCmd = parseChatModelSwitchVoiceCommand(norm);
  if (modelSwitchCmd) {
    const res = switchChatModelViaOperator({
      model: modelSwitchCmd.target,
      account: modelSwitchCmd.account,
    });
    return {
      matched: true,
      ok: res.ok,
      reply: res.detail,
      toolsUsed: ["watchman.operator.chat.switch_model"],
    };
  }

  // 0b. Watchman App Operator direct tab/surface navigation ("Can you change the tab to memory?",
  //     "open inbox", "go to projects", "open memory graph", "open voice settings", "open whiteboard",
  //     "switch to station", "open automations", "open design", "open hang live") — runs BEFORE
  //     COMPLEX_LLM_GUARD_RE / TOPIC_LLM_GUARD_RE (which contain `\binbox\b` and `\bcoding\b`)!
  const wmNavCmd = parseWatchmanSurfaceNavVoiceCommand(norm);
  if (wmNavCmd && wmNavCmd.surface !== "browser" && (getWatchmanOperatorUI() || wmNavCmd.surface === "whiteboard")) {
    const res = await runWatchmanAppOperatorTool("watchman_navigate", {
      surface: wmNavCmd.surface,
      ...(wmNavCmd.section ? { section: wmNavCmd.section } : {}),
      ...(wmNavCmd.query ? { query: wmNavCmd.query } : {}),
    });
    return {
      matched: true,
      ok: res.ok,
      reply: res.ok ? `Switched to ${wmNavCmd.label} in Watchman.` : res.text,
      toolsUsed: ["watchman.operator.navigate"],
    };
  }

  if (COMPLEX_LLM_GUARD_RE.test(norm)) return { matched: false, ok: false, reply: "", toolsUsed: [] };
  if (
    TOPIC_LLM_GUARD_RE.test(norm) &&
    !SITE_KEYWORDS.some(([re]) => re.test(norm)) &&
    !detectBrowserName(norm)
  ) {
    return { matched: false, ok: false, reply: "", toolsUsed: [] };
  }

  // 1. Stop computer use
  if (/^(?:please\s+)?(?:stop|halt|kill|cancel)\s+computer\s+use[.!?]*$/i.test(norm)) {
    computerUseVision.stop();
    incuStuckDetector.reset();
    resetInstantCommandMemory();
    await stopIncuComputerUse().catch(() => false);
    resetIncuSession();
    return { matched: true, ok: true, reply: "Stopped computer use.", toolsUsed: ["incu.stop"] };
  }

  // 1b. 0-ms Instant local navigation grammar (scroll, page scroll, again, a little more, next/prev tab, zoom, press chord, literal type)
  const instant = matchInstantCommand(norm);
  if (instant) {
    const res = await callIncuTool(instant.tool, instant.arguments);
    const stuckCheck = incuStuckDetector.record(instant.tool, instant.arguments, res.ok);
    if (stuckCheck.stuck && stuckCheck.reason) {
      return { matched: true, ok: false, reply: stuckCheck.reason, toolsUsed: [`incu.${instant.tool}`] };
    }
    return {
      matched: true,
      ok: res.ok,
      reply: res.ok ? `${instant.spokenLabel}.` : `Could not run ${instant.tool}: ${res.text}`,
      toolsUsed: [`incu.${instant.tool}`],
    };
  }

  // 1b. Spatial window geometry ("move Chrome left behind Calendar", "tile Notes right", "maximize Safari")
  const winCmd = parseWindowGeometryCommand(norm);
  if (winCmd) {
    computerUseVision.markActiveControl(winCmd.app);
    const before = !testOverrideCaller ? await computerUseVision.captureNow(720).catch(() => null) : null;
    const res = await runNativeWindowGeometryAction({
      action: winCmd.action,
      app: winCmd.app,
      behindApp: winCmd.behindApp,
    });
    if (res.ok && !testOverrideCaller) {
      await verifyComputerUseActionClosedLoop({
        actionLabel: `${winCmd.action} ${winCmd.app}`,
        expectedApp: winCmd.behindApp ?? winCmd.app,
        beforeSnapshot: before,
        settleMs: 160,
      }).catch(() => undefined);
    }
    return {
      matched: true,
      ok: res.ok,
      reply: res.ok ? res.detail : `Could not arrange ${winCmd.app}: ${res.detail}`,
      toolsUsed: ["incu.window_geometry"],
    };
  }

  // 2. Undo / Revert / Close tab / Reinstate
  if (
    /^(?:please\s+)?(?:undo(?:\s+(?:that|it|last(?:\s+action)?))?|revert(?:\s+(?:that|it|last))?|reinstate(?:\s+(?:that|it|files?))?|put\s+(?:it|that|them|the\s+files?)\s+back|close\s+(?:that|this|it|the\s+tab|tab|window)|go\s+back)[.!?]*$/i.test(
      norm,
    ) &&
    reversalStack.length > 0
  ) {
    const undone = await undoLastUmaActions(1);
    return {
      matched: true,
      ok: undone.ok,
      reply: undone.ok
        ? undone.reverted[0] || "Undid last action."
        : `Could not undo: ${undone.errors[0] || "no action to revert"}.`,
      toolsUsed: ["incu.undo"],
    };
  }

  // 2b. Close a specific website tab ("close x.com in brave", "close youtube tab in chrome", "close twitter")
  // OR Close / Quit ANY desktop application or window directly (works even with an empty undo stack!)
  if (/^(?:please\s+|can\s+you\s+)?(?:close|quit|exit|shut\s+down|kill)\b/i.test(norm)) {
    const wantsWindowClose = /\bwindows?\b/i.test(norm);
    const wantsTabClose = /\btabs?\b/i.test(norm);
    const wantsAllWindows = /\ball\b|\bevery\b|\bwindows\b|\btabs\b/i.test(norm);
    const wantsForce = /\b(?:force|kill)\b/i.test(norm);

    let matchedCloseSite: { key: string; label: string } | null = null;
    for (const [re, key, label] of SITE_KEYWORDS) {
      if (re.test(norm)) {
        matchedCloseSite = { key, label };
        break;
      }
    }
    const rawDomainClose = !matchedCloseSite
      ? /\bclose\s+(?:the\s+)?([a-z0-9-]+(?:\.[a-z]{2,})+)\b/i.exec(norm)?.[1] ?? null
      : null;

    let targetApp: string | null = null;
    for (const [re, appName] of SIMPLE_DESKTOP_APPS) {
      if (re.test(norm)) {
        targetApp = appName;
        break;
      }
    }
    if (!targetApp) {
      const detectedBrowser = detectBrowserName(norm);
      if (detectedBrowser) targetApp = detectedBrowser;
    }

    // Surgical single-site tab close (e.g. "close x.com in brave", "close youtube in chrome", "close x.com tab")
    // NEVER quits the whole browser when the user only asked to close a specific site/tab!
    if ((matchedCloseSite || rawDomainClose || wantsTabClose) && !wantsWindowClose) {
      const siteNeedle =
        matchedCloseSite?.key === "x"
          ? "x.com"
          : (matchedCloseSite?.key ?? rawDomainClose ?? "");
      const siteLabel = matchedCloseSite?.label ?? rawDomainClose ?? "tab";
      const browserTarget =
        (targetApp && detectBrowserName(targetApp) ? targetApp : null) ??
        detectBrowserName(norm) ??
        getIncuSession().activeBrowser ??
        WATCHMAN_BROWSER_NAME;

      if (browserTarget === WATCHMAN_BROWSER_NAME) {
        const tabsRes = await callIncuTool("browser_tabs", {});
        let tabIdToClose = getIncuSession().activeBrowserTabId;
        if (tabsRes.ok && siteNeedle) {
          try {
            const tabs = JSON.parse(tabsRes.text) as Array<{ id: string; url?: string; title?: string }>;
            const found = tabs.find(
              (t) =>
                (t.url ?? "").toLowerCase().includes(siteNeedle.toLowerCase()) ||
                (t.title ?? "").toLowerCase().includes(siteNeedle.toLowerCase()),
            );
            if (found?.id) tabIdToClose = found.id;
          } catch {
            // Fall back to active tab
          }
        }
        if (tabIdToClose) {
          const closed = await callIncuTool("browser_close", { id: tabIdToClose });
          return {
            matched: true,
            ok: closed.ok,
            reply: closed.ok
              ? `Closed ${siteLabel} in Watchman Browser.`
              : `Could not close ${siteLabel} in Watchman Browser: ${closed.text}`,
            toolsUsed: ["watchman.browser_close"],
          };
        }
      } else {
        const res = await callIncuTool("web_action", {
          action: "close_tab",
          browser: browserTarget,
          ...(siteNeedle ? { match: siteNeedle } : {}),
          ...(wantsAllWindows ? { all: true } : {}),
        });
        return {
          matched: true,
          ok: res.ok,
          reply: res.ok
            ? `Closed ${siteLabel} in ${browserTarget}.`
            : `Could not close ${siteLabel} in ${browserTarget}: ${res.text}`,
          toolsUsed: ["incu.web_action"],
        };
      }
    }

    if (targetApp === WATCHMAN_BROWSER_NAME) {
      const activeTab = getIncuSession().activeBrowserTabId;
      if (activeTab) {
        const closed = await callIncuTool("browser_close", { id: activeTab });
        return {
          matched: true,
          ok: closed.ok,
          reply: closed.ok ? "Closed Watchman Browser tab." : `Could not close Watchman Browser: ${closed.text}`,
          toolsUsed: ["watchman.browser_close"],
        };
      }
    }

    if (targetApp && targetApp !== WATCHMAN_BROWSER_NAME) {
      if (wantsWindowClose) {
        const res = await callIncuTool("close_window", {
          app: targetApp,
          ...(wantsAllWindows ? { all: true } : {}),
        });
        return {
          matched: true,
          ok: res.ok,
          reply: res.ok
            ? `Closed ${wantsAllWindows ? "all " : ""}${targetApp} window${wantsAllWindows ? "s" : ""}.`
            : `Could not close ${targetApp} window: ${res.text}`,
          toolsUsed: ["incu.close_window"],
        };
      }
      const res = await callIncuTool("quit_app", {
        name: targetApp,
        ...(wantsForce ? { force: true } : {}),
      });
      return {
        matched: true,
        ok: res.ok,
        reply: res.ok ? `Closed ${targetApp}.` : `Could not close ${targetApp}: ${res.text}`,
        toolsUsed: ["incu.quit_app"],
      };
    }

    // Bare "close window" / "close this window" when undo stack was empty
    if (/^(?:please\s+|can\s+you\s+)?close\s+(?:the\s+|this\s+|current\s+|front\s+|active\s+)?window[.!?]*$/i.test(norm)) {
      const res = await callIncuTool("close_window", {});
      return {
        matched: true,
        ok: res.ok,
        reply: res.ok ? "Closed the active window." : `Could not close window: ${res.text}`,
        toolsUsed: ["incu.close_window"],
      };
    }
  }

  // 3. Organize / snapshot user folder ("open and organize the downloads folder", "organize downloads by date", "take snapshot and organize desktop and copy files")
  const orgFolderMatch = norm.match(
    /\b(downloads?|desktop|documents?|pictures?|music|movies|videos)\b/i,
  );
  const wantsOrganizeVerb =
    /\b(?:organize|organise|clean\s+up|sort)\b/i.test(norm) &&
    Boolean(orgFolderMatch?.[1]);
  const wantsFolderSnapshotOnly =
    !wantsOrganizeVerb &&
    /\b(?:take\s+(?:a\s+)?)?snapshot\b/i.test(norm) &&
    /\bfolder\b/i.test(norm) &&
    Boolean(orgFolderMatch?.[1]);
  const wantsRestoreSnapshot =
    /\b(?:restore|undo)\b/i.test(norm) &&
    /\bsnapshot\b/i.test(norm) &&
    Boolean(orgFolderMatch?.[1]);

  if ((wantsOrganizeVerb || wantsFolderSnapshotOnly || wantsRestoreSnapshot) && orgFolderMatch?.[1]) {
    const rawFolder = orgFolderMatch[1].toLowerCase();
    const folder = rawFolder.startsWith("download")
      ? "Downloads"
      : rawFolder.startsWith("doc")
        ? "Documents"
        : rawFolder.startsWith("pic")
          ? "Pictures"
          : rawFolder.startsWith("mus")
            ? "Music"
            : rawFolder.startsWith("mov")
              ? "Movies"
              : rawFolder.startsWith("vid")
                ? "Videos"
                : "Desktop";
    const openFolder = /\b(?:open|show)\b/i.test(norm);

    if (wantsRestoreSnapshot) {
      const res = await callIncuTool("file_organize", {
        mode: "restore_snapshot",
        folder,
        dry_run: false,
      });
      let summary = `Restored latest snapshot for ${folder}.`;
      if (res.ok) {
        try {
          const parsed = JSON.parse(res.text) as { restored_count?: number };
          if (typeof parsed.restored_count === "number") {
            summary = `Restored ${parsed.restored_count} file(s) in ${folder} from snapshot.`;
          }
        } catch {
          // Keep default summary.
        }
      }
      return {
        matched: true,
        ok: res.ok,
        reply: res.ok ? summary : `Could not restore snapshot for ${folder}: ${res.text}`,
        toolsUsed: ["incu.file_organize"],
      };
    }

    if (wantsFolderSnapshotOnly) {
      const res = await callIncuTool("file_organize", {
        mode: "snapshot",
        folder,
        open_folder: openFolder,
        dry_run: false,
      });
      let summary = `Saved folder snapshot for ${folder}.`;
      if (res.ok) {
        try {
          const parsed = JSON.parse(res.text) as { file_count?: number; snapshot_path?: string };
          if (typeof parsed.file_count === "number") {
            summary = `Saved snapshot of ${folder} (${parsed.file_count} loose file(s))${parsed.snapshot_path ? ` at ${parsed.snapshot_path}` : ""}.`;
          }
        } catch {
          // Keep default summary.
        }
      }
      return {
        matched: true,
        ok: res.ok,
        reply: res.ok ? summary : `Could not snapshot ${folder}: ${res.text}`,
        toolsUsed: ["incu.file_organize"],
      };
    }

    const byDate = /\b(?:by\s+date|date[- ]?wise|by\s+month|monthly|by\s+year|yearly|by\s+day|daily)\b/i.test(norm);
    const wantsCopy = /\b(?:copy|keep\s+originals?|without\s+moving)\b/i.test(norm);
    const dateGranularity = /\b(?:by\s+day|daily)\b/i.test(norm)
      ? "day"
      : /\b(?:by\s+year|yearly)\b/i.test(norm)
        ? "year"
        : "month";
    const mode = byDate ? "sort_by_date" : "sort_by_type";

    const res = await callIncuReversible("file_organize", {
      mode,
      folder,
      copy: wantsCopy,
      snapshot: true,
      ...(byDate ? { date_granularity: dateGranularity } : {}),
      ...(openFolder ? { open_folder: true } : {}),
      dry_run: false,
    });
    let summary = `Organized ${folder} into ${byDate ? "date" : "category"} folders.`;
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.text) as {
          moved_count?: number;
          copied_count?: number;
          processed_count?: number;
          action?: string;
          folder_summary?: Record<string, number>;
          snapshot_path?: string | null;
          opened?: boolean;
        };
        const total =
          typeof parsed.processed_count === "number"
            ? parsed.processed_count
            : (parsed.moved_count ?? 0) + (parsed.copied_count ?? 0);
        const verb = parsed.action === "copy" || wantsCopy ? "copied" : "moved";
        const buckets = parsed.folder_summary
          ? Object.entries(parsed.folder_summary)
              .map(([k, v]) => `${k} (${v})`)
              .join(", ")
          : "";
        if (total > 0) {
          summary = `${openFolder ? "Opened and organized" : "Organized"} ${folder}: ${verb} ${total} file(s) into ${buckets || (byDate ? "date folders" : "category folders")}${parsed.snapshot_path ? " (snapshot saved)" : ""}.`;
        } else {
          summary = `${openFolder ? `Opened ${folder}. ` : ""}${folder} is already organized (no loose files to ${verb === "copied" ? "copy" : "move"}).`;
        }
      } catch {
        // Keep default summary.
      }
    }
    return {
      matched: true,
      ok: res.ok,
      reply: res.ok ? summary : `Could not organize ${folder}: ${res.text}`,
      toolsUsed: ["incu.file_organize"],
    };
  }

  // 3b. Open user folder directly in Finder / File Explorer ("open downloads folder", "open desktop", "open documents")
  const openFolderMatch = norm.match(
    /^(?:please\s+|can\s+you\s+)?(?:open|show)\s+(?:the\s+|my\s+)?(downloads?|desktop|documents?|pictures?|music|movies|videos|home)(?:\s+folder)?[.!?]*$/i,
  );
  if (openFolderMatch?.[1] && !/\b(?:gallery|photos?)\b/i.test(norm)) {
    const rawF = openFolderMatch[1].toLowerCase();
    const folderPath =
      rawF === "home"
        ? "~"
        : rawF.startsWith("download")
          ? "Downloads"
          : rawF.startsWith("doc")
            ? "Documents"
            : rawF.startsWith("pic")
              ? "Pictures"
              : rawF[0]!.toUpperCase() + rawF.slice(1);
    const res = await callIncuTool("file_open", { path: folderPath });
    return {
      matched: true,
      ok: res.ok,
      reply: res.ok ? `Opened ${folderPath === "~" ? "Home" : folderPath} folder.` : `Could not open ${folderPath}: ${res.text}`,
      toolsUsed: ["incu.file_open"],
    };
  }

  // 3c. Native New Note creation ("new note", "create a new note buy milk", "open notes and add a new note about ...")
  const newNoteMatch = norm.match(
    /^(?:please\s+|can\s+you\s+)?(?:(?:open\s+(?:apple\s+)?notes?(?:\s+app)?\s+(?:and\s+)?)|)(?:create|make|add|start|take|open)?\s*(?:a\s+)?new\s+note(?:\s+(?:(?:titled|called|about|saying|with|:)\s+)?(.+))?[.!?]*$/i,
  );
  if (newNoteMatch) {
    const content = (newNoteMatch[1] ?? "").trim();
    const noteTitle = content ? content.slice(0, 64) : "Quick Note";
    const res = await callIncuReversible("open_app", {
      name: "Notes",
      new_note: true,
      note_title: noteTitle,
      note_body: content,
    });
    return {
      matched: true,
      ok: res.ok,
      reply: res.ok ? `Created new note${content ? `: ${noteTitle}` : ""}.` : `Could not create note: ${res.text}`,
      toolsUsed: ["incu.open_app"],
    };
  }

  // 4. Interactive Website Actions (Play 1st/2nd/Nth video/post, Check Comments, Comment on video, Player Controls)
  const browser = detectBrowserName(norm) ?? getIncuSession().activeBrowser ?? undefined;

  // 4.0 Check / read comments on the active video or post ("check comments of this video", "read comments")
  if (
    /^(?:please\s+|can\s+you\s+)?(?:check|read|show|get|see|list|what\s+are)\s+(?:the\s+|top\s+)?comments?(?:\s+(?:of|on|for|under|in)\s+(?:this\s+|the\s+)?(?:video|post|youtube|reddit|page))?[.!?]*$/i.test(
      norm,
    )
  ) {
    const res = await callIncuTool("web_action", {
      action: "read_comments",
      limit: 6,
      ...(browser && !isWatchmanBrowserTarget(browser) ? { browser } : {}),
    });
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.text) as {
          title?: string;
          comments?: Array<{ author?: string; text?: string; likes?: string; score?: number }>;
        };
        const list = Array.isArray(parsed.comments) ? parsed.comments : [];
        if (list.length === 0) {
          return {
            matched: true,
            ok: true,
            reply: `No comments found on ${parsed.title || "this video"}.`,
            toolsUsed: ["incu.web_action"],
          };
        }
        const lines = list.slice(0, 5).map((c, idx) => {
          const meta = c.likes ? ` (${c.likes} likes)` : typeof c.score === "number" ? ` (${c.score} pts)` : "";
          const snippet = String(c.text ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
          return `${idx + 1}. ${c.author || "User"}${meta}: ${snippet}`;
        });
        return {
          matched: true,
          ok: true,
          reply: `Top comments${parsed.title ? ` on "${parsed.title}"` : ""}:\n${lines.join("\n")}`,
          toolsUsed: ["incu.web_action"],
        };
      } catch {
        return { matched: true, ok: true, reply: res.text, toolsUsed: ["incu.web_action"] };
      }
    }
    return {
      matched: true,
      ok: false,
      reply: `Could not read comments: ${res.text}`,
      toolsUsed: ["incu.web_action"],
    };
  }

  // 4.0b Comment on active video/post ("comment great video on this video", "post comment nice work")
  const commentMatch = norm.match(
    /^(?:please\s+|can\s+you\s+)?(?:(post|submit|send)\s+(?:a\s+)?comment|(?:add|write|leave|type)?\s*(?:a\s+)?comment)(?:\s+(?:on|in|under)\s+(?:this\s+|the\s+)?(?:video|post))?\s*(?:saying|that|:)?\s*["']?(.+?)["']?(?:\s+(?:on|in|under)\s+(?:this\s+|the\s+)?(?:video|post))?[.!?]*$/i,
  );
  if (commentMatch?.[2] && commentMatch[2].trim().length > 0) {
    const commentText = commentMatch[2].trim();
    const wantsSubmit = Boolean(commentMatch[1]) || /\b(?:post|submit|send)\b/i.test(norm);
    const res = await callIncuTool("web_action", {
      action: "comment",
      text: commentText,
      submit: wantsSubmit,
      ...(browser && !isWatchmanBrowserTarget(browser) ? { browser } : {}),
    });
    let reply = res.ok
      ? wantsSubmit
        ? `Commented "${commentText}".`
        : `Drafted comment "${commentText}" in the comment box.`
      : `Could not comment: ${res.text}`;
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.text) as { method?: string; submitted?: boolean; note?: string };
        if (parsed.method === "clipboard_ready") {
          reply = `Copied "${commentText}" to clipboard and scrolled to comments — click the comment box and paste (Cmd+V) or enable Chrome's "Allow JavaScript from Apple Events" for 1-click commenting.`;
        } else if (parsed.submitted) {
          reply = `Posted comment "${commentText}".`;
        }
      } catch {
        // Keep default reply.
      }
    }
    return { matched: true, ok: res.ok, reply, toolsUsed: ["incu.web_action"] };
  }

  // 4.0c Play / open Nth video, post, or result ("play first video", "play second video", "play next video", "open 2nd post")
  const ordinalMediaMatch = norm.match(
    /^(?:please\s+|can\s+you\s+)?(?:play|open|watch|click|start)\s+(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th|top|next|previous)\s+(video|clip|song|post|result|repo)(?:\s+(?:on|in)\s+.+)?[.!?]*$/i,
  );
  const videoNumMatch = norm.match(
    /^(?:please\s+|can\s+you\s+)?(?:play|open|watch|click)\s+(?:video|post|result)\s+#?(\d+)(?:\s+(?:on|in)\s+.+)?[.!?]*$/i,
  );
  if (ordinalMediaMatch || videoNumMatch) {
    const token = (ordinalMediaMatch?.[1] ?? videoNumMatch?.[1] ?? "").toLowerCase();
    const kind = (ordinalMediaMatch?.[2] ?? "video").toLowerCase();
    const isDir = token === "next" || token === "previous";
    const idx = isDir ? undefined : (parseOrdinalIndex(token) ?? 1);
    const actionName = kind === "post" || kind === "result" || kind === "repo" ? "open_result" : "play_video";
    const useWatchmanBrowser =
      isWatchmanBrowserTarget(browser) ||
      (!browser && !testOverrideCaller && !isWebClient() && loadOpenLinksInWatchman());
    const res = await callIncuTool("web_action", {
      action: actionName,
      ...(idx ? { index: idx } : {}),
      ...(isDir ? { direction: token } : {}),
      ...(browser && !isWatchmanBrowserTarget(browser) ? { browser } : {}),
      ...(useWatchmanBrowser ? { resolve_only: true } : {}),
    });
    if (res.ok && useWatchmanBrowser) {
      try {
        const parsed = JSON.parse(res.text) as { url?: string; title?: string; index?: number };
        if (parsed.url) {
          const opened = await callIncuReversible("watchman_browser_open", { url: parsed.url });
          const label = parsed.title ? `"${parsed.title}"` : `${kind} #${parsed.index ?? idx ?? 1}`;
          return {
            matched: true,
            ok: opened.ok,
            reply: opened.ok ? `Playing ${label} in Watchman Browser.` : `Could not open ${label}: ${opened.text}`,
            toolsUsed: ["incu.web_action", "watchman.browser_open"],
          };
        }
      } catch {
        // Fall through to standard reply.
      }
    }
    let reply = res.ok ? `Opened ${token} ${kind}.` : `Could not open ${token} ${kind}: ${res.text}`;
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.text) as { title?: string; index?: number; browser?: string };
        const label = parsed.title ? `"${parsed.title}"` : `${kind} #${parsed.index ?? idx ?? 1}`;
        const inBrowser = browser ? ` in ${browser}` : "";
        reply = actionName === "play_video" ? `Playing ${label}${inBrowser}.` : `Opened ${label}${inBrowser}.`;
      } catch {
        // Keep default reply.
      }
    }
    return { matched: true, ok: res.ok, reply, toolsUsed: ["incu.web_action"] };
  }

  // 4.0d Media player controls ("pause video", "resume video", "mute video", "fullscreen", "skip forward", "rewind", "like this video", "captions")
  const playerControlMap: ReadonlyArray<readonly [RegExp, string, string]> = [
    [/^(?:please\s+|can\s+you\s+)?pause(?:\s+(?:the\s+)?(?:video|youtube|it))?[.!?]*$/i, "pause", "Paused video"],
    [/^(?:please\s+|can\s+you\s+)?(?:resume|unpause)(?:\s+(?:the\s+)?(?:video|youtube|it))?[.!?]*$/i, "resume", "Resumed video"],
    [/^(?:please\s+|can\s+you\s+)?mute(?:\s+(?:the\s+)?(?:video|youtube|it))?[.!?]*$/i, "mute", "Muted video"],
    [/^(?:please\s+|can\s+you\s+)?unmute(?:\s+(?:the\s+)?(?:video|youtube|it))?[.!?]*$/i, "unmute", "Unmuted video"],
    [/^(?:please\s+|can\s+you\s+)?(?:fullscreen|full\s+screen)(?:\s+(?:the\s+)?video)?[.!?]*$/i, "fullscreen", "Toggled fullscreen"],
    [/^(?:please\s+|can\s+you\s+)?(?:skip\s+forward|fast\s+forward)[.!?]*$/i, "skip_forward", "Skipped forward 10 seconds"],
    [/^(?:please\s+|can\s+you\s+)?(?:skip\s+back|rewind)[.!?]*$/i, "skip_back", "Rewound 10 seconds"],
    [/^(?:please\s+|can\s+you\s+)?like\s+(?:this|the)\s+video[.!?]*$/i, "like", "Liked the video"],
    [/^(?:please\s+|can\s+you\s+)?(?:toggle\s+|turn\s+(?:on|off)\s+)?(?:captions|subtitles)[.!?]*$/i, "captions", "Toggled captions"],
  ];
  for (const [re, command, label] of playerControlMap) {
    if (re.test(norm)) {
      const res = await callIncuTool("web_action", {
        action: "player_control",
        command,
        ...(browser && !isWatchmanBrowserTarget(browser) ? { browser } : {}),
      });
      return {
        matched: true,
        ok: res.ok,
        reply: res.ok ? `${label}.` : `Could not run ${command}: ${res.text}`,
        toolsUsed: ["incu.web_action"],
      };
    }
  }

  // 4. Coalesced Browser + Site + Search/Play chain!
  let matchedSite: { key: string; label: string } | null = null;
  for (const [re, key, label] of SITE_KEYWORDS) {
    if (re.test(norm)) {
      matchedSite = { key, label };
      break;
    }
  }

  const wantsYoutubeVideoPlay =
    (matchedSite?.key === "youtube" ||
      (!matchedSite && (/\bvideos?\b/i.test(norm) || getIncuSession().activeSite === "youtube"))) &&
    (/\b(?:play|watch)\b/i.test(norm) ||
      /\b(?:open|click|start)\s+(?:a\s+|the\s+|first\s+|1st\s+|second\s+|2nd\s+|top\s+)?(?:youtube\s+)?(?:video|clip|song|movie|trailer)\b/i.test(
        norm,
      ) ||
      /\b(?:search|find|look\s+up)\b.*\b(?:open|play|watch)\b/i.test(norm));

  if (!matchedSite && wantsYoutubeVideoPlay && /\bvideos?\b/i.test(norm)) {
    matchedSite = { key: "youtube", label: "YouTube" };
  }

  // Check if user requested a specific ordinal alongside a query (e.g. "play second inception video on youtube")
  const queryOrdinalMatch = wantsYoutubeVideoPlay
    ? norm.match(/\b(?:play|open|watch)\s+(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)\b/i)
    : null;
  const playIndex = queryOrdinalMatch?.[1] ? (parseOrdinalIndex(queryOrdinalMatch[1]) ?? 1) : 1;

  // Extract search or play query cleanly
  const searchQuery = extractVideoOrSearchQuery(norm, wantsYoutubeVideoPlay);

  // 4a. Site + optional query (or browser + site + query/play coalesced into ONE call!)
  if (
    matchedSite &&
    (/\b(?:open|launch|start|go\s+to|visit|navigate|search|find|look\s+up|play|watch)\b/i.test(norm) || Boolean(searchQuery))
  ) {
    const doPlay = matchedSite.key === "youtube" && wantsYoutubeVideoPlay && Boolean(searchQuery);
    const wantsNewWindow =
      /\bnew\s+(?:(?:google\s+)?chrome|safari|brave|firefox|arc|edge|browser)?\s*window\b/i.test(norm) ||
      (/\bwindow\b/i.test(norm) && /\bonly\b/i.test(norm));
    const args: Record<string, unknown> = {
      site: matchedSite.key,
      ...(searchQuery ? { query: searchQuery } : {}),
      ...(doPlay ? { play: true, ...(playIndex > 1 ? { index: playIndex } : {}) } : {}),
      ...(browser ? { browser } : {}),
      ...(wantsNewWindow ? { new_window: true } : {}),
    };
    const res = await callIncuReversible("open_url", args);
    const inBrowser = browser ? ` in ${browser}` : "";
    const normalizedDisplayQuery = searchQuery
      ? normalizeSpokenSearchSymbols(searchQuery, matchedSite.key)
      : "";
    let navOk = res.ok;
    let reply = res.ok
      ? normalizedDisplayQuery
        ? doPlay
          ? `Playing ${normalizedDisplayQuery} on ${matchedSite.label}${inBrowser}.`
          : `Searching ${matchedSite.label} for ${normalizedDisplayQuery}${inBrowser}.`
        : `Opened ${matchedSite.label}${inBrowser}.`
      : `Could not open ${matchedSite.label}: ${res.text}`;
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.text) as {
          video_title?: string;
          played_video?: boolean;
          verified?: boolean;
          active_url?: string | null;
        };
        if (parsed.verified === false) {
          navOk = false;
          reply = `Opened ${browser || "browser"}, but verified active tab is ${parsed.active_url || "not on " + matchedSite.label} instead of ${matchedSite.label}.`;
        } else if (doPlay && parsed.played_video && parsed.video_title) {
          reply = `Playing "${parsed.video_title}" on ${matchedSite.label}${inBrowser}.`;
        }
      } catch {
        // Keep default reply.
      }
    }
    return { matched: true, ok: navOk, reply, toolsUsed: ["incu.open_url"] };
  }

  // 4b. Follow-up search or play using the ALREADY-ACTIVE site/browser session (e.g. Turn 1 "open Chrome & YouTube", Turn 2 "search xyz movie" or "play xyz")
  if (searchQuery && isIncuSessionActive()) {
    const sess = getIncuSession();
    const targetSite =
      sess.activeSite && SEARCHABLE_SITES.has(sess.activeSite) ? sess.activeSite : "google";
    const siteLabel =
      SITE_KEYWORDS.find(([, key]) => key === targetSite)?.[2] ?? targetSite;
    const doPlay = targetSite === "youtube" && wantsYoutubeVideoPlay;
    const args: Record<string, unknown> = {
      site: targetSite,
      query: searchQuery,
      ...(doPlay ? { play: true, ...(playIndex > 1 ? { index: playIndex } : {}) } : {}),
      ...(browser ? { browser } : {}),
    };
    const res = await callIncuReversible("open_url", args);
    const inBrowser = browser ? ` in ${browser}` : "";
    const reply = res.ok
      ? doPlay
        ? `Playing ${searchQuery} on ${siteLabel}${inBrowser}.`
        : `Searching ${siteLabel} for ${searchQuery}${inBrowser}.`
      : `Could not search ${siteLabel}: ${res.text}`;
    return { matched: true, ok: res.ok, reply, toolsUsed: ["incu.open_url"] };
  }

  // 4c. Plain app launch ("open Watchman browser", "open browser", "open Chrome", "open Safari", "open Finder", "open Notes app", "open Spotify")
  if (/^(?:please\s+|can\s+you\s+)?(?:open|launch)\s+(?:the\s+|my\s+)?browser[.!?]*$/i.test(norm)) {
    const res = await callIncuReversible("open_app", { name: WATCHMAN_BROWSER_NAME });
    return {
      matched: true,
      ok: res.ok,
      reply: res.ok ? "Opened Watchman Browser." : `Could not open Watchman Browser: ${res.text}`,
      toolsUsed: ["watchman.browser_open"],
    };
  }
  if (/^(?:please\s+|can\s+you\s+)?(?:open|launch)\s+/i.test(norm)) {
    for (const [re, appName] of SIMPLE_DESKTOP_APPS) {
      if (re.test(norm)) {
        const res = await callIncuReversible("open_app", { name: appName, wait_ms: 400 });
        return {
          matched: true,
          ok: res.ok,
          reply: res.ok ? `Opened ${appName}.` : `Could not open ${appName}: ${res.text}`,
          toolsUsed: [appName === WATCHMAN_BROWSER_NAME ? "watchman.browser_open" : "incu.open_app"],
        };
      }
    }
  }

  return { matched: false, ok: false, reply: "", toolsUsed: [] };
}
