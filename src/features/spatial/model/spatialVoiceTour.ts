// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Module 2 — Guided Spatial Voice Briefing ("Move With Sound" Tour)
 *
 * Glides around the Spatial Air-Menu icons one by one with visual highlight + spatial chime,
 * reading live Watchman context aloud (real projects, real email count & read-aloud, live
 * Bitcoin/X trend pulse, saved notes, GitHub, Apple TV, YouTube, Spotify) and responding to
 * hands-free voice commands:
 *   - "brief me" / "read all" / "go around" / "start tour" → opens Air-Menu & starts tour
 *   - "pass" / "next" / "skip" → glides with sound to the next icon & briefs it
 *   - "previous" / "back" → glides back to the previous icon
 *   - "repeat" → repeats current icon briefing
 *   - "read" → reads latest email aloud (on Email)
 *   - "draft" / "reply" / "post" → opens compose/draft action for current icon (e.g. X post about BTC!)
 *   - "open <project>" / "open" / "search" → executes the matching action immediately
 *   - "stop tour" / "pause" → ends the tour while keeping Air-Menu open
 */

import { appLog } from "../../../shared/appLog";
import { listEmailItems, openEmailItem } from "../../inbox/model/agentMailInbox";
import type { InboxItem } from "../../inbox/model/githubTasks";
import { loadNotes } from "../../notes";
import { speak, stopSpeaking } from "../../voice/model/speech";
import { loadVoicePreferences } from "../../voice/model/voicePreferences";
import {
  closeSpatialHud,
  executeSpatialSubAction,
  executeSpatialTile,
  loadSpatialHudPrefs,
  openSpatialHud,
  openSpatialSubmenu,
  resolveRailTiles,
  resolveSubActionsForTile,
  setSpatialHudBanner,
  type SpatialHudPrefs,
  type SpatialTile,
} from "./spatialHudCatalog";

export interface SpatialTourState {
  active: boolean;
  tileId: string | null;
  index: number;
  total: number;
  spokenLine: string;
  busy: boolean;
}

export interface SpatialTourDeps {
  listEmails?: () => Promise<InboxItem[]>;
  openEmail?: (item: Pick<InboxItem, "id">) => Promise<{ from: string; subject: string; text: string }>;
  fetchBtcPulse?: () => Promise<{ usd: number; change24h: number } | null>;
  speakText?: (text: string) => void;
  stopSpeech?: () => void;
  playStepChime?: () => void;
}

const BTC_CACHE_TTL_MS = 120_000;
let cachedBtc: { usd: number; change24h: number; at: number } | null = null;
let cachedEmails: InboxItem[] = [];
let tourDeps: SpatialTourDeps = {};

let tourState: SpatialTourState = {
  active: false,
  tileId: null,
  index: 0,
  total: 0,
  spokenLine: "",
  busy: false,
};

let tourOrder: SpatialTile[] = [];
let tourRunToken = 0;

const tourListeners = new Set<() => void>();

function emitTour(patch: Partial<SpatialTourState>): void {
  tourState = { ...tourState, ...patch };
  for (const l of tourListeners) l();
}

export function getSpatialTourState(): SpatialTourState {
  return tourState;
}

export function subscribeSpatialTourState(listener: () => void): () => void {
  tourListeners.add(listener);
  return () => tourListeners.delete(listener);
}

/** Tests / UI chime injection hook. */
export function configureSpatialTourDeps(deps: SpatialTourDeps): void {
  tourDeps = { ...tourDeps, ...deps };
}

export function resetSpatialTourForTest(): void {
  tourRunToken++;
  tourDeps = {};
  cachedBtc = null;
  cachedEmails = [];
  tourOrder = [];
  emitTour({
    active: false,
    tileId: null,
    index: 0,
    total: 0,
    spokenLine: "",
    busy: false,
  });
}

function defaultSpeak(text: string): void {
  if (tourDeps.speakText) {
    tourDeps.speakText(text);
    return;
  }
  const prefs = loadVoicePreferences();
  void speak(text, {
    source: prefs.voiceSource,
    engineVoice: prefs.engineVoice,
    voiceName: prefs.speechVoice || undefined,
    lang: prefs.language || undefined,
    what: "spatial-tour",
  });
}

function defaultStopSpeech(): void {
  if (tourDeps.stopSpeech) {
    tourDeps.stopSpeech();
    return;
  }
  stopSpeaking();
}

async function fetchLiveBtcPulse(): Promise<{ usd: number; change24h: number } | null> {
  if (tourDeps.fetchBtcPulse) return tourDeps.fetchBtcPulse();
  if (cachedBtc && Date.now() - cachedBtc.at < BTC_CACHE_TTL_MS) {
    return { usd: cachedBtc.usd, change24h: cachedBtc.change24h };
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const resp = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true",
      { signal: ctrl.signal },
    );
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      bitcoin?: { usd?: number; usd_24h_change?: number };
    };
    const usd = data?.bitcoin?.usd;
    const change24h = data?.bitcoin?.usd_24h_change;
    if (typeof usd === "number" && typeof change24h === "number") {
      cachedBtc = { usd, change24h, at: Date.now() };
      return { usd, change24h };
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchLiveEmails(): Promise<InboxItem[]> {
  try {
    const items = tourDeps.listEmails ? await tourDeps.listEmails() : await listEmailItems();
    cachedEmails = Array.isArray(items) ? items : [];
    return cachedEmails;
  } catch {
    cachedEmails = [];
    return [];
  }
}

function buildTourSequence(prefs: SpatialHudPrefs): SpatialTile[] {
  const left = resolveRailTiles(prefs.leftIds, prefs);
  const right = resolveRailTiles(prefs.rightIds, prefs);
  // Prioritize the highest-signal daily briefing tiles first (Projects → Email → X → Chat → rest)
  const combined = [...left, ...right];
  const priority = ["projects", "gmail", "x", "chat", "github", "appletv", "youtube", "spotify", "drive"];
  const rank = (id: string) => {
    const idx = priority.indexOf(id);
    return idx === -1 ? 99 : idx;
  };
  return [...combined].sort((a, b) => rank(a.id) - rank(b.id));
}

/** Builds a crisp, natural spoken briefing for one Spatial Air-HUD tile using live Watchman data. */
export async function composeTileBriefing(tile: SpatialTile): Promise<string> {
  if (tile.id === "projects") {
    const projects = resolveSubActionsForTile(tile).filter((a) => a.kind === "project");
    if (projects.length === 0) {
      return "Projects. No recent projects open yet. Say open to browse workspaces, or say pass for next.";
    }
    const shown = projects.slice(0, 3).map((p) => p.label);
    const listText =
      shown.length === 1
        ? shown[0]
        : shown.length === 2
          ? `${shown[0]} and ${shown[1]}`
          : `${shown[0]}, ${shown[1]}, and ${shown[2]}`;
    return `Projects. You have ${projects.length} project${projects.length === 1 ? "" : "s"}: ${listText}. To open one, say open ${shown[0]}${shown[1] ? ` or open ${shown[1]}` : ""}. Or say pass for next.`;
  }

  if (tile.id === "gmail") {
    const emails = await fetchLiveEmails();
    if (emails.length > 0) {
      const latest = emails[0]!;
      const sender = latest.assignees?.[0]?.login?.trim() || latest.identifier || "someone";
      const subj = latest.title.trim();
      return `Email. You have ${emails.length} message${emails.length === 1 ? "" : "s"}, latest from ${sender} about ${subj}. To read it, say read. To reply or write one, say draft. Or say pass for next.`;
    }
    return "Email. No new messages in Watchman inbox right now. To open Gmail say open, to write an email say draft, or say pass for next.";
  }

  if (tile.id === "x") {
    const btc = await fetchLiveBtcPulse();
    if (btc) {
      const dir = btc.change24h >= 0 ? "up" : "down";
      const pct = Math.abs(btc.change24h).toFixed(1);
      const price = Math.round(btc.usd).toLocaleString("en-US");
      return `X. Bitcoin is ${dir} ${pct} percent today at ${price} dollars and trending. If you want me to draft a post, say draft. To check trending, say search. Or say pass for next.`;
    }
    return "X. No new direct messages waiting. If you want me to draft a post, say draft. To search trending topics, say search. Or say pass for next.";
  }

  if (tile.id === "chat") {
    let noteCount = 0;
    try {
      noteCount = (await loadNotes()).length;
    } catch {
      noteCount = 0;
    }
    return `Chat and Pages. You have ${noteCount} saved page${noteCount === 1 ? "" : "s"}. Say open for Uma Chat, draft for a new document, graph for Memory Graph, or say pass for next.`;
  }

  if (tile.id === "github") {
    return "GitHub. Say pull requests to check open PRs, notifications for mentions, open for dashboard, or say pass for next.";
  }

  if (tile.id === "appletv") {
    return "Apple TV. Say search to scan new movies and pick Option A, B, or C. Say open to launch Apple TV, or say pass for next.";
  }

  if (tile.id === "youtube") {
    return "YouTube. Say open for your feed, search to find a video, music for YouTube Music, or say pass for next.";
  }

  if (tile.id === "spotify") {
    return "Spotify. Say open to launch Spotify, play to toggle music, search to find tracks, or say pass for next.";
  }

  if (tile.id === "drive") {
    return "Google Drive. Say open for Drive, recent for recent files, new doc to create a document, or say pass for next.";
  }

  return `${tile.label}. Say open to launch ${tile.label}, or say pass for next.`;
}

async function presentTourStep(index: number): Promise<void> {
  if (tourOrder.length === 0) {
    stopSpatialVoiceTour();
    return;
  }
  const wrapped = ((index % tourOrder.length) + tourOrder.length) % tourOrder.length;
  const tile = tourOrder[wrapped]!;
  const myToken = ++tourRunToken;

  defaultStopSpeech();
  tourDeps.playStepChime?.();
  // Open the briefed app's sub-menu cleanly beside its icon rail so the user sees its options live!
  openSpatialSubmenu(tile.id);
  emitTour({
    active: true,
    tileId: tile.id,
    index: wrapped,
    total: tourOrder.length,
    busy: true,
    spokenLine: `Checking ${tile.label}…`,
  });
  setSpatialHudBanner(`${tile.label} (${wrapped + 1}/${tourOrder.length}) — checking…`);

  const line = await composeTileBriefing(tile);
  if (myToken !== tourRunToken || !tourState.active) return;

  emitTour({
    active: true,
    tileId: tile.id,
    index: wrapped,
    total: tourOrder.length,
    busy: false,
    spokenLine: line,
  });
  setSpatialHudBanner(line);
  defaultSpeak(line);
}

/** Starts the Guided Spatial Voice Briefing ("move with sound" around every menu icon). */
export async function startSpatialVoiceTour(prefs: SpatialHudPrefs = loadSpatialHudPrefs()): Promise<void> {
  openSpatialHud(null);
  tourOrder = buildTourSequence(prefs);
  appLog("spatial.tour_start", `tiles=${tourOrder.length}`);
  if (tourOrder.length === 0) return;
  await presentTourStep(0);
}

/** Stops the Guided Spatial Voice Briefing cleanly. */
export function stopSpatialVoiceTour(announce = false): void {
  tourRunToken++;
  defaultStopSpeech();
  if (tourState.active) {
    appLog("spatial.tour_stop");
  }
  emitTour({
    active: false,
    tileId: null,
    busy: false,
    spokenLine: "",
  });
  if (announce) {
    setSpatialHudBanner("Voice tour paused — point, pinch, or say an item");
  }
}

export async function nextSpatialTourStep(): Promise<void> {
  if (!tourState.active || tourOrder.length === 0) return;
  await presentTourStep(tourState.index + 1);
}

export async function prevSpatialTourStep(): Promise<void> {
  if (!tourState.active || tourOrder.length === 0) return;
  await presentTourStep(tourState.index - 1);
}

export async function repeatSpatialTourStep(): Promise<void> {
  if (!tourState.active || tourOrder.length === 0) return;
  await presentTourStep(tourState.index);
}

const START_TOUR_RE =
  /^(?:hey\s+uma\s*,?\s*)?(?:please\s+)?(?:brief(?:\s+me)?|briefly|read\s+all|read\s+me\s+all|go\s+around|start\s+tour|start\s+briefing|guide\s+me|daily\s+briefing|menu\s+tour|voice\s+tour|check\s+everything|whats?\s+new)\s*[.!?]*$/i;

// Local CPU STT frequently transcribes short plosive "pass" as "past", "path", "pause", or "us".
// Accept all of those + "next" / "no" / "skip" while the guided voice briefing tour is active!
const PASS_NEXT_RE =
  /^(?:pass|past|path|pause|us|next|no|skip|move\s+on|next\s+one|go\s+next|skip\s+it|keep\s+going)\s*[.!?]*$/i;

const PREV_STEP_RE = /^(?:previous|prev|go\s+back|last\s+one)\s*[.!?]*$/i;
const REPEAT_STEP_RE = /^(?:repeat|say\s+again|again|what\s+did\s+you\s+say)\s*[.!?]*$/i;
const STOP_TOUR_RE =
  /^(?:hey\s+uma\s*,?\s*)?(?:please\s+)?(?:stop|stop\s+talking|stop\s+speaking|quiet|be\s+quiet|silence|shut\s+up|hold\s+on|stop\s+tour|stop\s+briefing|end\s+tour|pause\s+tour|stop\s+reading)\s*[.!?]*$/i;

export function isSpatialTourStartPhrase(utterance: string): boolean {
  return START_TOUR_RE.test(utterance.trim());
}

/**
 * Intercepts voice commands for the Guided Spatial Voice Briefing:
 *   - Anywhere: "brief me" / "read all" / "go around" opens Air-Menu & starts moving icon-to-icon with sound!
 *   - While tour is active:
 *       * "pass" / "next" / "skip" → glides to next icon with sound
 *       * "previous" → glides to previous icon
 *       * "repeat" → repeats current icon
 *       * "read" (on Email) → opens & reads the latest email aloud!
 *       * "draft" / "reply" / "post" → triggers smart draft/compose for the current icon (incl. live BTC context on X!)
 *       * "open <project>" (on Projects) → switches directly into that Watchman project!
 *       * "open" / "search" / sub-action name → runs that sub-action on the highlighted icon!
 */
export async function tryHandleSpatialTourVoice(
  utterance: string,
  prefs: SpatialHudPrefs = loadSpatialHudPrefs(),
): Promise<{ handled: boolean; summary?: string }> {
  const raw = utterance.trim();
  if (!raw) return { handled: false };

  if (START_TOUR_RE.test(raw)) {
    await startSpatialVoiceTour(prefs);
    return { handled: true, summary: "Started Spatial Voice Briefing" };
  }

  if (!tourState.active || !tourState.tileId) {
    return { handled: false };
  }

  if (STOP_TOUR_RE.test(raw)) {
    stopSpatialVoiceTour(true);
    return { handled: true, summary: "Stopped Voice Briefing" };
  }

  if (PASS_NEXT_RE.test(raw)) {
    await nextSpatialTourStep();
    return { handled: true, summary: "Moved to next item" };
  }

  if (PREV_STEP_RE.test(raw)) {
    await prevSpatialTourStep();
    return { handled: true, summary: "Moved to previous item" };
  }

  if (REPEAT_STEP_RE.test(raw)) {
    await repeatSpatialTourStep();
    return { handled: true, summary: "Repeated briefing" };
  }

  const currentTile = tourOrder[tourState.index];
  if (!currentTile) return { handled: false };

  const clean = raw
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Special live "read" handler when touring Email: reads the latest email aloud!
  if (currentTile.id === "gmail" && /^(?:read|read it|read email|read message|read them)$/.test(clean)) {
    defaultStopSpeech();
    if (cachedEmails.length > 0) {
      const latest = cachedEmails[0]!;
      try {
        const opened = tourDeps.openEmail ? await tourDeps.openEmail(latest) : await openEmailItem(latest);
        const excerpt = opened.text.replace(/\s+/g, " ").trim().slice(0, 260);
        const speech = `Email from ${opened.from}. Subject: ${opened.subject}. ${excerpt}. Say draft to reply, or say pass for next.`;
        emitTour({ spokenLine: speech });
        setSpatialHudBanner(speech);
        defaultSpeak(speech);
        return { handled: true, summary: `Read email: ${opened.subject}` };
      } catch {
        // fallback to opening Gmail inbox
      }
    }
    stopSpatialVoiceTour(false);
    const inboxSub = resolveSubActionsForTile(currentTile)[0];
    if (inboxSub) {
      const res = await executeSpatialSubAction(inboxSub, prefs);
      setSpatialHudBanner(res.summary);
      if (res.shouldCloseHud) closeSpatialHud();
      return { handled: true, summary: res.summary };
    }
  }

  // Special smart "draft" / "post" handler on X (injects live BTC pulse into Uma prompt if available!)
  if (currentTile.id === "x" && /^(?:draft|post|create post|tweet|draft post|write post)$/.test(clean)) {
    stopSpatialVoiceTour(false);
    if (cachedBtc) {
      const dir = cachedBtc.change24h >= 0 ? "up" : "down";
      const pct = Math.abs(cachedBtc.change24h).toFixed(1);
      const price = Math.round(cachedBtc.usd).toLocaleString("en-US");
      const res = await executeSpatialSubAction(
        {
          id: "x-draft-btc",
          label: "Draft X Post about Bitcoin",
          kind: "prompt",
          target: `Draft a crisp, engaging X (Twitter) post about Bitcoin being ${dir} ${pct}% today at $${price}, then offer me Option A (post via browser X.com) or Option B (post via Watchman connector).`,
        },
        prefs,
      );
      setSpatialHudBanner(res.summary);
      if (res.shouldCloseHud) closeSpatialHud();
      return { handled: true, summary: res.summary };
    }
  }

  // Match any sub-action of the currently highlighted tour tile (e.g., "open watchman", "draft", "search", "open")
  const subs = resolveSubActionsForTile(currentTile);
  const stripped = clean.replace(/^(?:open|launch|start|create|switch to|go to)\s+/, "");
  const matchedSub = subs.find((s) => {
    const lbl = s.label.toLowerCase();
    if (lbl === stripped || lbl === clean || stripped.includes(lbl) || lbl.includes(stripped)) {
      return true;
    }
    return (s.voiceAliases ?? []).some((a) => {
      const na = a.toLowerCase();
      return na === stripped || na === clean || stripped.includes(na);
    });
  });

  if (matchedSub) {
    stopSpatialVoiceTour(false);
    const res = await executeSpatialSubAction(matchedSub, prefs);
    setSpatialHudBanner(res.summary);
    if (res.shouldCloseHud) closeSpatialHud();
    return { handled: true, summary: res.summary };
  }

  // Saying "open" or "details" on a highlighted tile opens its sub-menu!
  if (/^(?:open|show|details|options|expand)$/.test(clean)) {
    stopSpatialVoiceTour(false);
    const res = await executeSpatialTile(currentTile, prefs);
    setSpatialHudBanner(res.summary);
    if (res.shouldCloseHud) closeSpatialHud();
    return { handled: true, summary: res.summary };
  }

  return { handled: false };
}
