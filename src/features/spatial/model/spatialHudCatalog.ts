// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Module 2 — Unified Spatial Air-HUD Menu, Hierarchical Sub-Menus & Voice/Gesture Router
 *
 * Powers the floating icon menu overlay (matching the Spatial Air-HUD design) driven identically
 * by BOTH MediaPipe hand pointing/pinch/dwell gestures AND voice commands ("show menu", "open items",
 * "projects", "open x", "post", "search", "option A", "back", "close menu"):
 *   - Root curved Left & Right icon arcs: Projects, Chat, Pages/Notes, YouTube, Spotify,
 *     X (Twitter), GitHub, Gmail, Apple TV, Google Drive (+ user-customizable tiles).
 *   - Drill-down Sub-Menus with Option A/B/C/D badges:
 *       * Projects → dynamically lists every real project in Watchman's recent projects folder!
 *       * X (Twitter) → Open X, Create Post, Search X, Notifications
 *       * Chat → New Chat, Open Chat, Draft Document / Page, Hands-Free Voice
 *       * Gmail → Open Gmail, Compose Email, Search Inbox, Unread
 *       * Apple TV → Open Apple TV, Search New Movies (Visual A/B/C), Watch Now
 *       * YouTube → Open YouTube, Search Videos, Subscriptions, Music
 *       * Spotify → Open Spotify, Play/Pause, Next Track, Search
 *       * GitHub → Open GitHub, Pull Requests, Notifications, Repositories
 *       * Google Drive → Open Drive, Recent Files, New Doc, Search
 *       * Pages & Notes → All Notes & Pages, New Explainer Page, Memory Graph, Whiteboard
 */

import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { isWebClient } from "../../../platform/web/mode";
import { appLog } from "../../../shared/appLog";
import {
  getWatchmanOperatorUI,
  navigateWatchmanSurface,
  type WatchmanSurface,
} from "../../agent-app/model/watchmanOperatorBridge";
import { openInBrowserTab } from "../../browser/model/browserTabs";
import { goToBar } from "../../minibar/model/minibar";
import { loadRecents } from "../../projects/model/recents";
import { stopSpeaking } from "../../voice/model/speech";

export type SpatialTileKind = "site" | "app" | "surface" | "submenu" | "project" | "prompt" | "incu_key";
export type SpatialRailSide = "left" | "right";

export interface SpatialSubAction {
  id: string;
  label: string;
  subtitle?: string;
  /** Keywords matched when the user speaks this sub-menu item by voice. */
  voiceAliases?: readonly string[];
  kind: "site" | "app" | "surface" | "project" | "prompt" | "incu_key";
  /** URL (`site`), app name (`app`), surface (`surface`), folder path (`project`), chat prompt (`prompt`), or media key (`incu_key`). */
  target: string;
  /** Optional platform app-name aliases tried before falling back to `fallbackUrl` (e.g. `["TV", "Apple TV"]`). */
  appAliases?: readonly string[];
  fallbackUrl?: string;
}

export interface SpatialTile {
  id: string;
  label: string;
  kind: SpatialTileKind;
  /** Primary target when opened directly (or fallback if no sub-menu). */
  target: string;
  appAliases?: readonly string[];
  fallbackUrl?: string;
  /** Voice keywords that match this root tile when the menu is open (e.g. "twitter", "x", "projects"). */
  voiceAliases?: readonly string[];
  /** Static sub-menu actions (or `"dynamic:projects"` for live Watchman project list). */
  subActions?: readonly SpatialSubAction[];
  dynamicSubmenu?: "projects";
  glyph:
    | "projects"
    | "x"
    | "instagram"
    | "tiktok"
    | "chatgpt"
    | "youtube"
    | "spotify"
    | "github"
    | "gmail"
    | "appletv"
    | "drive"
    | "notes"
    | "graph"
    | "whiteboard"
    | "sessions"
    | "chat"
    | "claude"
    | "brave"
    | "slack"
    | "terminal"
    | "custom";
  bg: string;
  fg: string;
  badgeDot?: string;
}

export const WATCHMAN_SPATIAL_CHAT_PROMPT_EVENT = "watchman:spatial-chat-prompt";
export const WATCHMAN_WAKE_VOICE_MODE_EVENT = "watchman:wake-voice-mode";
export const WATCHMAN_MINIBAR_VOICE_TEXT_EVENT = "watchman:minibar-voice-text";
export const SPATIAL_HUD_WORKSPACE_ACTION_EVENT = "spatial-hud:workspace-action";
export const SPATIAL_HUD_VOICE_EVENT = "spatial-hud:voice";
export const SPATIAL_HUD_OPEN_STATE_EVENT = "spatial-hud:open-state";
export const SPATIAL_HUD_CONTROL_EVENT = "spatial-hud:control";
export const SPATIAL_HUD_CONTROL_STATE_EVENT = "spatial-hud:control-state";
export const SPATIAL_HUD_PREFS_EVENT = "spatial-hud:prefs-changed";
export const SPATIAL_HUD_OPEN_STORAGE_KEY = "watchman.spatialHud.open.v1";

export type SpatialHudMiniBarControlAction = "toggle_pause" | "toggle_customize" | "close";

export interface SpatialHudControlState {
  paused: boolean;
  customizeOpen: boolean;
}

function writeSpatialHudOpenFlag(open: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SPATIAL_HUD_OPEN_STORAGE_KEY, open ? "1" : "0");
    }
  } catch {
    // ignore storage errors
  }
  if (hasTauriDesktopRuntime()) {
    void emit(SPATIAL_HUD_OPEN_STATE_EVENT, open).catch(() => undefined);
  }
}

export function isSpatialHudOpenCrossWindow(): boolean {
  if (hudState.open) return true;
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(SPATIAL_HUD_OPEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function isRunningInSpatialHudWindow(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.pathname.endsWith("/air-hud.html") || window.location.pathname.endsWith("air-hud.html");
}

function hasTauriDesktopRuntime(): boolean {
  if (isWebClient() || typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window;
}

export const BUILTIN_SPATIAL_TILES: readonly SpatialTile[] = [
  // Left Arc defaults: Projects, Chat, X, YouTube, Spotify
  {
    id: "projects",
    label: "Projects",
    kind: "submenu",
    target: "projects",
    voiceAliases: ["project", "projects", "workspace", "workspaces", "folders", "code"],
    dynamicSubmenu: "projects",
    glyph: "projects",
    bg: "linear-gradient(145deg, #2563EB, #1D4ED8)",
    fg: "#FFFFFF",
  },
  {
    id: "chat",
    label: "Chat",
    kind: "submenu",
    target: "chat",
    voiceAliases: ["chat", "uma", "uma chat", "assistant", "ai chat"],
    subActions: [
      {
        id: "chat-open",
        label: "Open Uma Chat",
        subtitle: "Continue your current conversation",
        voiceAliases: ["open", "open chat", "continue"],
        kind: "surface",
        target: "chat",
      },
      {
        id: "chat-doc",
        label: "Draft a Document / Page",
        subtitle: "Create an interactive Watchman explainer page",
        voiceAliases: ["draft", "document", "page", "write doc"],
        kind: "prompt",
        target: "Draft a structured explainer document for me. Ask me the topic first.",
      },
      {
        id: "chat-notes",
        label: "Notes & Pages",
        subtitle: "Browse saved docs & revisions",
        voiceAliases: ["notes", "pages"],
        kind: "surface",
        target: "notes",
      },
      {
        id: "chat-graph",
        label: "Memory Graph",
        subtitle: "Visual knowledge graph & architecture",
        voiceAliases: ["graph", "memory", "memory graph"],
        kind: "surface",
        target: "graph",
      },
      {
        id: "chat-whiteboard",
        label: "Whiteboard",
        subtitle: "Visual diagram & drawing studio",
        voiceAliases: ["whiteboard", "board", "draw"],
        kind: "surface",
        target: "whiteboard",
      },
    ],
    glyph: "chat",
    bg: "linear-gradient(145deg, #7C3AED, #5B21B6)",
    fg: "#FFFFFF",
  },
  {
    id: "x",
    label: "X (Twitter)",
    kind: "submenu",
    target: "https://x.com",
    voiceAliases: ["x", "ex", "twitter", "x.com", "tweet", "social"],
    subActions: [
      {
        id: "x-post",
        label: "Create Post",
        subtitle: "Open X compose box / draft a tweet",
        voiceAliases: ["post", "tweet", "compose", "create post", "new post", "draft"],
        kind: "site",
        target: "https://x.com/compose/post",
      },
      {
        id: "x-search",
        label: "Search X",
        subtitle: "Explore & search trending posts",
        voiceAliases: ["search", "explore", "find", "trending"],
        kind: "site",
        target: "https://x.com/explore",
      },
      {
        id: "x-home",
        label: "Open X Home",
        subtitle: "Open X app (or browser if not installed)",
        voiceAliases: ["open", "home", "feed", "timeline"],
        kind: "app",
        target: "X",
        fallbackUrl: "https://x.com/home",
      },
      {
        id: "x-notifications",
        label: "Notifications",
        subtitle: "Check mentions & replies",
        voiceAliases: ["notifications", "mentions", "alerts"],
        kind: "site",
        target: "https://x.com/notifications",
      },
    ],
    glyph: "x",
    bg: "#0B0B0D",
    fg: "#FFFFFF",
  },
  {
    id: "youtube",
    label: "YouTube",
    kind: "submenu",
    target: "https://www.youtube.com",
    voiceAliases: ["youtube", "yt", "videos", "video"],
    subActions: [
      {
        id: "yt-home",
        label: "Open YouTube",
        subtitle: "Open YouTube app (or browser if not installed)",
        voiceAliases: ["open", "home", "feed"],
        kind: "app",
        target: "YouTube",
        fallbackUrl: "https://www.youtube.com",
      },
      {
        id: "yt-search",
        label: "Search YouTube",
        subtitle: "Ask Uma to search & pick a video",
        voiceAliases: ["search", "find", "look up"],
        kind: "prompt",
        target: "Open YouTube and search for videos. Ask me what to search for.",
      },
      {
        id: "yt-subs",
        label: "Subscriptions",
        subtitle: "Latest uploads from your channels",
        voiceAliases: ["subscriptions", "subs", "channels"],
        kind: "site",
        target: "https://www.youtube.com/feed/subscriptions",
      },
      {
        id: "yt-music",
        label: "YouTube Music",
        subtitle: "Listen to playlists & mixes",
        voiceAliases: ["music", "songs", "playlist"],
        kind: "site",
        target: "https://music.youtube.com",
      },
    ],
    glyph: "youtube",
    bg: "#FFFFFF",
    fg: "#FF0000",
  },
  {
    id: "spotify",
    label: "Spotify",
    kind: "submenu",
    target: "Spotify",
    fallbackUrl: "https://open.spotify.com",
    voiceAliases: ["spotify", "music", "songs"],
    subActions: [
      {
        id: "spotify-open",
        label: "Open Spotify",
        subtitle: "Launch desktop app",
        voiceAliases: ["open", "launch", "start"],
        kind: "app",
        target: "Spotify",
        fallbackUrl: "https://open.spotify.com",
      },
      {
        id: "spotify-play",
        label: "Play / Pause",
        subtitle: "Toggle music playback",
        voiceAliases: ["play", "pause", "toggle"],
        kind: "incu_key",
        target: "space",
      },
      {
        id: "spotify-search",
        label: "Search Music",
        subtitle: "Open Spotify search",
        voiceAliases: ["search", "find"],
        kind: "site",
        target: "https://open.spotify.com/search",
      },
    ],
    glyph: "spotify",
    bg: "#121212",
    fg: "#1ED760",
  },
  // Right Arc defaults: GitHub, Gmail, Apple TV, Google Drive, ChatGPT
  {
    id: "github",
    label: "GitHub",
    kind: "submenu",
    target: "https://github.com",
    voiceAliases: ["github", "git", "repos", "prs", "pull requests"],
    subActions: [
      {
        id: "gh-home",
        label: "Open GitHub",
        subtitle: "Dashboard & activity",
        voiceAliases: ["open", "home", "dashboard"],
        kind: "site",
        target: "https://github.com",
      },
      {
        id: "gh-prs",
        label: "Pull Requests",
        subtitle: "Open & review PRs",
        voiceAliases: ["pr", "prs", "pull requests", "reviews"],
        kind: "site",
        target: "https://github.com/pulls",
      },
      {
        id: "gh-notifs",
        label: "Notifications",
        subtitle: "Issues & mentions",
        voiceAliases: ["notifications", "alerts", "inbox"],
        kind: "site",
        target: "https://github.com/notifications",
      },
      {
        id: "gh-repos",
        label: "Repositories",
        subtitle: "Your code repositories",
        voiceAliases: ["repos", "repositories", "code"],
        kind: "site",
        target: "https://github.com/?tab=repositories",
      },
    ],
    glyph: "github",
    bg: "#FFFFFF",
    fg: "#181717",
  },
  {
    id: "gmail",
    label: "Email (Gmail)",
    kind: "submenu",
    target: "https://mail.google.com",
    voiceAliases: ["gmail", "email", "mail", "inbox"],
    subActions: [
      {
        id: "gmail-inbox",
        label: "Open Inbox",
        subtitle: "Open Gmail app (or browser if not installed)",
        voiceAliases: ["open", "inbox", "check", "read"],
        kind: "app",
        target: "Gmail",
        fallbackUrl: "https://mail.google.com/mail/u/0/#inbox",
      },
      {
        id: "gmail-compose",
        label: "Compose Email",
        subtitle: "Start a new email draft",
        voiceAliases: ["compose", "write", "new", "send", "draft"],
        kind: "site",
        target: "https://mail.google.com/mail/u/0/#inbox?compose=new",
      },
      {
        id: "gmail-unread",
        label: "Unread Emails",
        subtitle: "Filter unread messages",
        voiceAliases: ["unread", "new mail"],
        kind: "site",
        target: "https://mail.google.com/mail/u/0/#search/is%3Aunread",
      },
      {
        id: "gmail-search",
        label: "Search Email",
        subtitle: "Ask Uma to search your inbox",
        voiceAliases: ["search", "find"],
        kind: "prompt",
        target: "Search my emails and summarize the most important ones.",
      },
    ],
    glyph: "gmail",
    bg: "#FFFFFF",
    fg: "#EA4335",
  },
  {
    id: "appletv",
    label: "Apple TV",
    kind: "submenu",
    target: "TV",
    fallbackUrl: "https://tv.apple.com",
    voiceAliases: ["apple tv", "tv", "movies", "shows", "watch"],
    subActions: [
      {
        id: "tv-open",
        label: "Open Apple TV",
        subtitle: "Launch TV app (or web if not installed)",
        voiceAliases: ["open", "launch", "watch"],
        kind: "app",
        target: "TV",
        appAliases: ["TV", "Apple TV"],
        fallbackUrl: "https://tv.apple.com",
      },
      {
        id: "tv-movies",
        label: "Search New Movies",
        subtitle: "Scan Apple TV & suggest Option A / B / C",
        voiceAliases: ["search", "movies", "new movies", "suggest", "recommend"],
        kind: "prompt",
        target: "Open Apple TV and search for new movies, then give me Option A, B, and C from what is on screen.",
      },
      {
        id: "tv-web",
        label: "Apple TV Web",
        subtitle: "Open tv.apple.com in browser",
        voiceAliases: ["web", "browser"],
        kind: "site",
        target: "https://tv.apple.com",
      },
    ],
    glyph: "appletv",
    bg: "linear-gradient(145deg, #EF4444, #B91C1C)",
    fg: "#FFFFFF",
  },
  {
    id: "drive",
    label: "Google Drive",
    kind: "submenu",
    target: "https://drive.google.com",
    voiceAliases: ["drive", "google drive", "files", "docs"],
    subActions: [
      {
        id: "drive-home",
        label: "Open Drive",
        subtitle: "My Drive files & folders",
        voiceAliases: ["open", "home", "files"],
        kind: "site",
        target: "https://drive.google.com/drive/my-drive",
      },
      {
        id: "drive-recent",
        label: "Recent Files",
        subtitle: "Jump to recently edited docs",
        voiceAliases: ["recent", "latest"],
        kind: "site",
        target: "https://drive.google.com/drive/recent",
      },
      {
        id: "drive-newdoc",
        label: "New Google Doc",
        subtitle: "Create a blank document",
        voiceAliases: ["new", "doc", "new doc", "document", "create"],
        kind: "site",
        target: "https://docs.new",
      },
    ],
    glyph: "drive",
    bg: "#FFFFFF",
    fg: "#1A73E8",
  },
  {
    id: "instagram",
    label: "Instagram",
    kind: "submenu",
    target: "Instagram",
    fallbackUrl: "https://www.instagram.com",
    voiceAliases: ["instagram", "insta", "ig", "reels"],
    subActions: [
      {
        id: "ig-home",
        label: "Open Instagram",
        subtitle: "Open Instagram app (or browser if not installed)",
        voiceAliases: ["open", "home", "feed"],
        kind: "app",
        target: "Instagram",
        fallbackUrl: "https://www.instagram.com",
      },
      {
        id: "ig-reels",
        label: "Watch Reels",
        subtitle: "Browse short videos & reels",
        voiceAliases: ["reels", "videos", "watch"],
        kind: "site",
        target: "https://www.instagram.com/reels/",
      },
      {
        id: "ig-dm",
        label: "Direct Messages",
        subtitle: "Open Instagram inbox & chats",
        voiceAliases: ["messages", "dm", "dms", "inbox", "chat"],
        kind: "site",
        target: "https://www.instagram.com/direct/inbox/",
      },
      {
        id: "ig-explore",
        label: "Explore",
        subtitle: "Discover trending posts",
        voiceAliases: ["explore", "search", "trending"],
        kind: "site",
        target: "https://www.instagram.com/explore/",
      },
    ],
    glyph: "instagram",
    bg: "linear-gradient(135deg, #F58529 0%, #DD2A7B 50%, #8134AF 100%)",
    fg: "#FFFFFF",
  },
  {
    id: "tiktok",
    label: "TikTok",
    kind: "submenu",
    target: "TikTok",
    fallbackUrl: "https://www.tiktok.com",
    voiceAliases: ["tiktok", "tik tok", "short videos"],
    subActions: [
      {
        id: "tt-home",
        label: "Open TikTok",
        subtitle: "Open TikTok app (or browser if not installed)",
        voiceAliases: ["open", "home", "for you", "feed"],
        kind: "app",
        target: "TikTok",
        fallbackUrl: "https://www.tiktok.com",
      },
      {
        id: "tt-following",
        label: "Following Feed",
        subtitle: "Latest videos from creators you follow",
        voiceAliases: ["following", "creators"],
        kind: "site",
        target: "https://www.tiktok.com/following",
      },
      {
        id: "tt-explore",
        label: "Explore TikTok",
        subtitle: "Browse trending videos",
        voiceAliases: ["explore", "trending", "discover"],
        kind: "site",
        target: "https://www.tiktok.com/explore",
      },
      {
        id: "tt-search",
        label: "Search TikTok",
        subtitle: "Ask Uma to search TikTok videos",
        voiceAliases: ["search", "find"],
        kind: "prompt",
        target: "Open TikTok and search for trending videos. Ask me what to search for.",
      },
    ],
    glyph: "tiktok",
    bg: "#0B0B0F",
    fg: "#FFFFFF",
  },
  {
    id: "notes",
    label: "Notepad & Pages",
    kind: "submenu",
    target: "notes",
    voiceAliases: ["notepad", "note pad", "notes", "note", "pages", "page", "docs", "documents"],
    subActions: [
      {
        id: "notes-browse",
        label: "Open Notepad & Pages",
        subtitle: "Open Watchman's built-in Notepad & saved pages",
        voiceAliases: ["open", "notepad", "browse", "all", "notes", "pages"],
        kind: "surface",
        target: "notes",
      },
      {
        id: "notes-draft",
        label: "New Note / Page",
        subtitle: "Ask Uma to draft a new note or explainer page",
        voiceAliases: ["new", "draft", "create", "explainer", "write", "new note"],
        kind: "prompt",
        target: "Create a new structured note / explainer page in Watchman Notes. Ask me the topic first.",
      },
      {
        id: "notes-graph",
        label: "Open Memory Graph",
        subtitle: "Explore connected notes & project memory",
        voiceAliases: ["graph", "memory"],
        kind: "surface",
        target: "graph",
      },
    ],
    glyph: "notes",
    bg: "linear-gradient(145deg, #F59E0B, #D97706)",
    fg: "#FFFFFF",
  },
  {
    id: "graph",
    label: "Memory Graph",
    kind: "submenu",
    target: "graph",
    voiceAliases: ["graph", "memory", "memory graph", "knowledge"],
    subActions: [
      {
        id: "graph-open",
        label: "Open Memory Graph",
        subtitle: "Visual architecture & knowledge graph",
        voiceAliases: ["open", "graph", "view"],
        kind: "surface",
        target: "graph",
      },
      {
        id: "graph-search",
        label: "Search Memory",
        subtitle: "Ask Uma to recall past work & decisions",
        voiceAliases: ["search", "recall", "find"],
        kind: "prompt",
        target: "Search my Watchman memory and summarize our latest active work.",
      },
    ],
    glyph: "graph",
    bg: "linear-gradient(145deg, #4F46E5, #7C3AED)",
    fg: "#FFFFFF",
  },
  {
    id: "whiteboard",
    label: "Whiteboard",
    kind: "submenu",
    target: "whiteboard",
    voiceAliases: ["whiteboard", "board", "canvas", "draw", "diagram"],
    subActions: [
      {
        id: "wb-open",
        label: "Open Whiteboard",
        subtitle: "Launch Watchman visual drawing studio",
        voiceAliases: ["open", "board", "draw"],
        kind: "surface",
        target: "whiteboard",
      },
      {
        id: "wb-diagram",
        label: "Diagram Architecture",
        subtitle: "Ask Uma to sketch a flowchart on the board",
        voiceAliases: ["diagram", "flowchart", "sketch", "create"],
        kind: "prompt",
        target: "Open Watchman Whiteboard and help me sketch an architecture diagram. Ask me what to draw.",
      },
    ],
    glyph: "whiteboard",
    bg: "linear-gradient(145deg, #0EA5E9, #2563EB)",
    fg: "#FFFFFF",
  },
  // Extra built-in tiles users can swap onto either rail in Customize
  {
    id: "chatgpt",
    label: "ChatGPT",
    kind: "app",
    target: "ChatGPT",
    fallbackUrl: "https://chatgpt.com",
    voiceAliases: ["chatgpt", "gpt", "openai"],
    glyph: "chatgpt",
    bg: "#FFFFFF",
    fg: "#0B0B0D",
  },
  {
    id: "sessions",
    label: "Coding Sessions",
    kind: "surface",
    target: "sessions",
    voiceAliases: ["sessions", "coding", "workspace"],
    glyph: "sessions",
    bg: "linear-gradient(145deg, #10B981, #047857)",
    fg: "#FFFFFF",
  },
  {
    id: "claude",
    label: "Claude",
    kind: "app",
    target: "Claude",
    fallbackUrl: "https://claude.ai",
    voiceAliases: ["claude", "anthropic"],
    glyph: "claude",
    bg: "#F5EFE6",
    fg: "#C15F3C",
  },
  {
    id: "brave",
    label: "Brave Browser",
    kind: "app",
    target: "Brave Browser",
    fallbackUrl: "https://search.brave.com",
    voiceAliases: ["brave", "browser"],
    glyph: "brave",
    bg: "#FFFFFF",
    fg: "#FB542B",
  },
  {
    id: "slack",
    label: "Slack",
    kind: "app",
    target: "Slack",
    fallbackUrl: "https://app.slack.com",
    voiceAliases: ["slack", "team chat"],
    glyph: "slack",
    bg: "#4A154B",
    fg: "#FFFFFF",
  },
  {
    id: "terminal",
    label: "Terminal",
    kind: "surface",
    target: "terminal",
    voiceAliases: ["terminal", "shell"],
    glyph: "terminal",
    bg: "#18181B",
    fg: "#4ADE80",
  },
];

export const DEFAULT_LEFT_RAIL_IDS = ["projects", "chat", "notes", "whiteboard", "x", "instagram"];
export const DEFAULT_RIGHT_RAIL_IDS = ["tiktok", "youtube", "spotify", "gmail", "appletv", "graph"];

export interface SpatialHudPrefs {
  leftIds: string[];
  rightIds: string[];
  customTiles: SpatialTile[];
  dwellMs: number;
  soundEnabled: boolean;
  openSitesInWatchmanBrowser: boolean;
  closeOnWatchmanSurface: boolean;
  /** Always-ready background hand-raise gesture wake (opens transparent Air Menu without clicking any button). */
  gestureWakeEnabled: boolean;
}

const PREFS_KEY = "watchman.spatialHud.prefs.v3";
const LEGACY_PREFS_KEY_V2 = "watchman.spatialHud.prefs.v2";

const DEFAULT_PREFS: SpatialHudPrefs = {
  leftIds: [...DEFAULT_LEFT_RAIL_IDS],
  rightIds: [...DEFAULT_RIGHT_RAIL_IDS],
  customTiles: [],
  dwellMs: 650,
  soundEnabled: true,
  openSitesInWatchmanBrowser: false,
  closeOnWatchmanSurface: true,
  gestureWakeEnabled: true,
};

const prefListeners = new Set<() => void>();
let memoryPrefsFallback: SpatialHudPrefs | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === PREFS_KEY) {
      for (const l of prefListeners) l();
    } else if (event.key === SPATIAL_HUD_OPEN_STORAGE_KEY) {
      if (event.newValue === "1") syncSpatialHudOpenedFromOverlay();
      else if (event.newValue === "0") syncSpatialHudClosedFromOverlay();
    }
  });
  if (hasTauriDesktopRuntime()) {
    void listen(SPATIAL_HUD_PREFS_EVENT, () => {
      for (const l of prefListeners) l();
    }).catch(() => undefined);
    // Keep every window's (Main + MiniBar) local `hudState.open` 100% in sync whenever the
    // standalone `spatial-hud` overlay opens OR closes, so Main yields its mic immediately on
    // open and MiniBar/Main resume cleanly on close!
    if (!isRunningInSpatialHudWindow()) {
      void listen("spatial-hud:closed", () => {
        syncSpatialHudClosedFromOverlay();
      }).catch(() => undefined);
      void listen<boolean>(SPATIAL_HUD_OPEN_STATE_EVENT, ({ payload }) => {
        if (payload) syncSpatialHudOpenedFromOverlay();
        else syncSpatialHudClosedFromOverlay();
      }).catch(() => undefined);
    }
  }
}

export function loadSpatialHudPrefs(): SpatialHudPrefs {
  try {
    if (typeof localStorage === "undefined") {
      return memoryPrefsFallback ? { ...memoryPrefsFallback } : { ...DEFAULT_PREFS };
    }
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) {
      // Carry forward user settings (gestures, sound, dwell, custom tiles) from v2 while upgrading default rails
      const rawV2 = localStorage.getItem(LEGACY_PREFS_KEY_V2);
      if (rawV2) {
        const parsedV2 = JSON.parse(rawV2) as Partial<SpatialHudPrefs>;
        return {
          ...DEFAULT_PREFS,
          customTiles: Array.isArray(parsedV2.customTiles) ? parsedV2.customTiles : [],
          dwellMs:
            typeof parsedV2.dwellMs === "number"
              ? Math.max(300, Math.min(1800, parsedV2.dwellMs))
              : DEFAULT_PREFS.dwellMs,
          soundEnabled:
            typeof parsedV2.soundEnabled === "boolean" ? parsedV2.soundEnabled : DEFAULT_PREFS.soundEnabled,
          openSitesInWatchmanBrowser: Boolean(parsedV2.openSitesInWatchmanBrowser),
          closeOnWatchmanSurface:
            typeof parsedV2.closeOnWatchmanSurface === "boolean" ? parsedV2.closeOnWatchmanSurface : true,
          gestureWakeEnabled:
            typeof parsedV2.gestureWakeEnabled === "boolean" ? parsedV2.gestureWakeEnabled : true,
        };
      }
      return memoryPrefsFallback ? { ...memoryPrefsFallback } : { ...DEFAULT_PREFS };
    }
    const parsed = JSON.parse(raw) as Partial<SpatialHudPrefs>;
    return {
      leftIds: Array.isArray(parsed.leftIds) && parsed.leftIds.length > 0 ? parsed.leftIds : [...DEFAULT_LEFT_RAIL_IDS],
      rightIds: Array.isArray(parsed.rightIds) && parsed.rightIds.length > 0 ? parsed.rightIds : [...DEFAULT_RIGHT_RAIL_IDS],
      customTiles: Array.isArray(parsed.customTiles) ? parsed.customTiles : [],
      dwellMs: typeof parsed.dwellMs === "number" ? Math.max(300, Math.min(1800, parsed.dwellMs)) : DEFAULT_PREFS.dwellMs,
      soundEnabled: typeof parsed.soundEnabled === "boolean" ? parsed.soundEnabled : DEFAULT_PREFS.soundEnabled,
      openSitesInWatchmanBrowser: Boolean(parsed.openSitesInWatchmanBrowser),
      closeOnWatchmanSurface:
        typeof parsed.closeOnWatchmanSurface === "boolean" ? parsed.closeOnWatchmanSurface : true,
      gestureWakeEnabled:
        typeof parsed.gestureWakeEnabled === "boolean" ? parsed.gestureWakeEnabled : true,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveSpatialHudPrefs(patch: Partial<SpatialHudPrefs>): SpatialHudPrefs {
  const next: SpatialHudPrefs = { ...loadSpatialHudPrefs(), ...patch };
  memoryPrefsFallback = next;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors
  }
  if (hasTauriDesktopRuntime()) {
    void emit(SPATIAL_HUD_PREFS_EVENT, next).catch(() => undefined);
  }
  for (const l of prefListeners) l();
  return next;
}

export function subscribeSpatialHudPrefs(listener: () => void): () => void {
  prefListeners.add(listener);
  return () => prefListeners.delete(listener);
}

export function getAllSpatialTiles(prefs: SpatialHudPrefs = loadSpatialHudPrefs()): SpatialTile[] {
  return [...BUILTIN_SPATIAL_TILES, ...prefs.customTiles];
}

export function resolveRailTiles(ids: readonly string[], prefs: SpatialHudPrefs = loadSpatialHudPrefs()): SpatialTile[] {
  const byId = new Map(getAllSpatialTiles(prefs).map((t) => [t.id, t]));
  return ids.map((id) => byId.get(id)).filter((t): t is SpatialTile => Boolean(t));
}

export function addCustomSpatialTile(
  label: string,
  kind: "site" | "app" | "surface",
  target: string,
  side: SpatialRailSide = "right",
): SpatialHudPrefs {
  const cleanLabel = label.trim() || target.trim();
  const cleanTarget = target.trim();
  const id = `custom-${cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36).slice(-4)}`;
  const tile: SpatialTile = {
    id,
    label: cleanLabel,
    kind,
    target: kind === "site" && !/^https?:\/\//i.test(cleanTarget) ? `https://${cleanTarget}` : cleanTarget,
    voiceAliases: [cleanLabel.toLowerCase()],
    glyph: "custom",
    bg: "linear-gradient(145deg, #27272A, #18181B)",
    fg: "#FFFFFF",
  };
  const current = loadSpatialHudPrefs();
  const customTiles = [...current.customTiles, tile];
  const leftIds = side === "left" ? [...current.leftIds, id] : current.leftIds;
  const rightIds = side === "right" ? [...current.rightIds, id] : current.rightIds;
  return saveSpatialHudPrefs({ customTiles, leftIds, rightIds });
}

/** Resolves a tile's live sub-menu actions (including dynamic project folders!). */
export function resolveSubActionsForTile(tile: SpatialTile): SpatialSubAction[] {
  if (tile.dynamicSubmenu === "projects") {
    const uiProjects = getWatchmanOperatorUI()?.listProjects?.() ?? [];
    const seen = new Set<string>();
    const actions: SpatialSubAction[] = [];

    const addProject = (cwd: string, name?: string) => {
      const cleanPath = cwd.trim();
      if (!cleanPath) return;
      const key = cleanPath.toLowerCase().replace(/[\\/]+$/, "");
      if (seen.has(key)) return;
      seen.add(key);
      const base =
        (name && name.trim()) ||
        cleanPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ||
        cleanPath;
      actions.push({
        id: `project-${actions.length}-${base.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        label: base,
        subtitle: cleanPath,
        voiceAliases: [base.toLowerCase(), `open ${base.toLowerCase()}`],
        kind: "project",
        target: cleanPath,
      });
    };

    for (const p of uiProjects) addProject(p.cwd, p.name);
    for (const r of loadRecents()) addProject(r.path);

    if (actions.length === 0) {
      actions.push({
        id: "projects-workspace",
        label: "Open Workspace",
        subtitle: "Browse coding sessions & folders",
        voiceAliases: ["workspace", "open", "sessions"],
        kind: "surface",
        target: "workspace",
      });
    }
    return actions.slice(0, 8);
  }

  return tile.subActions ? [...tile.subActions] : [];
}

/* -------------------------------------------------------------------------- */
/*  Global Spatial Air-HUD Open + Active Sub-Menu Bus (Gesture + Voice Sync)  */
/* -------------------------------------------------------------------------- */

export interface SpatialHudUiState {
  open: boolean;
  activeSubmenuTileId: string | null;
  statusBanner: string;
}

let hudState: SpatialHudUiState = {
  open: false,
  activeSubmenuTileId: null,
  statusBanner: "",
};

const stateListeners = new Set<() => void>();

function emitHudState(patch: Partial<SpatialHudUiState>): void {
  hudState = { ...hudState, ...patch };
  for (const l of stateListeners) l();
}

export function getSpatialHudUiState(): SpatialHudUiState {
  return hudState;
}

export function subscribeSpatialHudUiState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

export function subscribeSpatialHudOpenOrPrefs(listener: () => void): () => void {
  const u1 = subscribeSpatialHudUiState(listener);
  const u2 = subscribeSpatialHudPrefs(listener);
  return () => {
    u1();
    u2();
  };
}

export function isSpatialHudOpen(): boolean {
  return hudState.open;
}

let lastHudOpenedAt = 0;

export function openSpatialHud(submenuTileId: string | null = null): void {
  lastHudOpenedAt = Date.now();
  appLog("spatial.hud_open", submenuTileId ? `submenu=${submenuTileId}` : "root");
  writeSpatialHudOpenFlag(true);
  if (hasTauriDesktopRuntime() && !isRunningInSpatialHudWindow()) {
    // Ensure Watchman's ONE unified Voice Agent (`VoiceMode`) is active (yielding its mic cleanly
    // while `spatial-hud` is open), so the single 3D blob glides from Air Menu -> MiniBar -> App!
    void emit(WATCHMAN_WAKE_VOICE_MODE_EVENT, { ensureOnly: true, hudOpening: true }).catch(() => undefined);
    // Auto-minimize Watchman onto the floating bar so the desktop is clear behind the transparent Air Menu.
    void goToBar().catch(() => undefined);
    // Launch the dedicated 100% transparent full-screen desktop overlay window over the Mac/Windows screen!
    emitHudState({
      open: true,
      activeSubmenuTileId: submenuTileId,
      statusBanner: submenuTileId ? "" : "Floating Air Menu active over desktop",
    });
    void invoke("spatial_hud_open")
      .then(() => {
        if (submenuTileId) {
          void emit(SPATIAL_HUD_VOICE_EVENT, { submenuTileId }).catch(() => undefined);
        }
      })
      .catch(() => undefined);
    return;
  }
  emitHudState({
    open: true,
    activeSubmenuTileId: submenuTileId,
    statusBanner: submenuTileId ? "" : "Point at any icon, pinch, or say an item name",
  });
}

export function closeSpatialHud(): void {
  writeSpatialHudOpenFlag(false);
  if (hasTauriDesktopRuntime()) {
    void invoke("spatial_hud_close").catch(() => undefined);
    if (isRunningInSpatialHudWindow()) {
      void emit("spatial-hud:closed", {}).catch(() => undefined);
    }
  }
  if (!hudState.open) return;
  appLog("spatial.hud_close");
  emitHudState({ open: false, activeSubmenuTileId: null, statusBanner: "" });
}

/**
 * Called by Main/MiniBar when another window opens the standalone `spatial-hud` overlay.
 * Keeps `hudState.open` true across windows so Main immediately yields its mic without contention.
 */
export function syncSpatialHudOpenedFromOverlay(): void {
  lastHudOpenedAt = Date.now();
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SPATIAL_HUD_OPEN_STORAGE_KEY, "1");
    }
  } catch {
    // ignore storage errors
  }
  if (hudState.open) return;
  emitHudState({ open: true });
}

/**
 * Called by the main window when Rust emits `"spatial-hud:closed"`.
 * Updates local state cleanly (restarting standby gesture wake) WITHOUT calling
 * `spatial_hud_close` back into Rust, and ignores stale teardown events arriving
 * within 600 ms of a brand-new `openSpatialHud()`.
 */
export function syncSpatialHudClosedFromOverlay(): void {
  if (Date.now() - lastHudOpenedAt < 600) return;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SPATIAL_HUD_OPEN_STORAGE_KEY, "0");
    }
  } catch {
    // ignore storage errors
  }
  if (!hudState.open) return;
  appLog("spatial.hud_close");
  emitHudState({ open: false, activeSubmenuTileId: null, statusBanner: "" });
}

export function toggleSpatialHud(): void {
  if (hudState.open) closeSpatialHud();
  else openSpatialHud();
}

export function openSpatialSubmenu(tileId: string | null): void {
  emitHudState({ open: true, activeSubmenuTileId: tileId });
}

export function setSpatialHudBanner(text: string): void {
  emitHudState({ statusBanner: text });
}

/* -------------------------------------------------------------------------- */
/*  Action Execution (Watchman Projects, Surfaces, Chat Prompts, Incu Apps)   */
/* -------------------------------------------------------------------------- */

export interface SpatialExecuteResult {
  ok: boolean;
  summary: string;
  shouldCloseHud?: boolean;
  openedSubmenuId?: string;
}

type SpatialIncuInvoker = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<{ ok?: boolean; isError?: boolean; error?: string }>;

let spatialIncuTestInvoker: SpatialIncuInvoker | null = null;

/** Test hook to deterministically test native-app-first vs browser-fallback launching in Vitest. */
export function setSpatialIncuTestInvoker(fn: SpatialIncuInvoker | null): void {
  spatialIncuTestInvoker = fn;
}

async function callIncu(tool: string, args: Record<string, unknown>): Promise<boolean> {
  if (spatialIncuTestInvoker) {
    try {
      const res = await spatialIncuTestInvoker(tool, args);
      return res?.ok !== false && res?.isError !== true && !res?.error;
    } catch {
      return false;
    }
  }
  if (isWebClient()) return false;
  try {
    const res = await invoke<{ ok?: boolean; isError?: boolean; error?: string }>("incu_call", {
      tool,
      arguments: args,
    });
    return res?.ok !== false && res?.isError !== true && !res?.error;
  } catch {
    return false;
  }
}

export async function executeSpatialSubAction(
  action: SpatialSubAction,
  prefs: SpatialHudPrefs = loadSpatialHudPrefs(),
): Promise<SpatialExecuteResult> {
  appLog("spatial.subaction_trigger", `id=${action.id} kind=${action.kind} target=${action.target.slice(0, 80)}`);

  if (action.kind === "project") {
    const ui = getWatchmanOperatorUI();
    if (ui?.selectProject) {
      ui.selectProject(action.target);
      ui.openWorkspace();
      return {
        ok: true,
        summary: `Switched to project ${action.label}`,
        shouldCloseHud: true,
      };
    }
    if (hasTauriDesktopRuntime() && isRunningInSpatialHudWindow()) {
      await emit(SPATIAL_HUD_WORKSPACE_ACTION_EVENT, {
        kind: "project",
        target: action.target,
        label: action.label,
      }).catch(() => undefined);
      await invoke("spatial_hud_focus_main").catch(() => undefined);
      return {
        ok: true,
        summary: `Switched to project ${action.label}`,
        shouldCloseHud: true,
      };
    }
    const nav = await navigateWatchmanSurface({ surface: "workspace" });
    return {
      ok: nav.ok,
      summary: nav.ok ? `Opened ${action.label}` : `Could not open ${action.label}`,
      shouldCloseHud: nav.ok,
    };
  }

  if (action.kind === "surface") {
    if (hasTauriDesktopRuntime() && isRunningInSpatialHudWindow()) {
      await emit(SPATIAL_HUD_WORKSPACE_ACTION_EVENT, {
        kind: "surface",
        target: action.target,
        label: action.label,
      }).catch(() => undefined);
      await invoke("spatial_hud_focus_main").catch(() => undefined);
      return {
        ok: true,
        summary: `Opened ${action.label}`,
        shouldCloseHud: prefs.closeOnWatchmanSurface,
      };
    }
    const nav = await navigateWatchmanSurface({ surface: action.target as WatchmanSurface });
    return {
      ok: nav.ok,
      summary: nav.ok ? `Opened ${action.label}` : `Could not open ${action.label}`,
      shouldCloseHud: nav.ok && prefs.closeOnWatchmanSurface,
    };
  }

  if (action.kind === "prompt") {
    if (hasTauriDesktopRuntime() && isRunningInSpatialHudWindow()) {
      await emit(SPATIAL_HUD_WORKSPACE_ACTION_EVENT, {
        kind: "prompt",
        target: action.target,
        label: action.label,
      }).catch(() => undefined);
      await invoke("spatial_hud_focus_main").catch(() => undefined);
      return {
        ok: true,
        summary: `Sent "${action.label}" to Uma`,
        shouldCloseHud: true,
      };
    }
    await navigateWatchmanSurface({ surface: "chat" });
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(WATCHMAN_SPATIAL_CHAT_PROMPT_EVENT, {
          detail: { prompt: action.target, label: action.label },
        }),
      );
    }
    return {
      ok: true,
      summary: `Sent "${action.label}" to Uma`,
      shouldCloseHud: true,
    };
  }

  if (action.kind === "incu_key") {
    const ok = await callIncu("key_press", { key: action.target });
    return {
      ok,
      summary: ok ? `${action.label}` : `Could not trigger ${action.label}`,
    };
  }

  const minimizeAirMenuForExternalApp = (kind: "site" | "app", target: string): boolean => {
    if (!hasTauriDesktopRuntime()) return false;
    void invoke("spatial_hud_watch_external_app", { kind, target }).catch(() => {
      closeSpatialHud();
    });
    return true;
  };

  if (action.kind === "site") {
    if (prefs.openSitesInWatchmanBrowser) {
      openInBrowserTab(action.target, action.label);
      return {
        ok: true,
        summary: `Opened ${action.label} in Watchman Browser`,
        shouldCloseHud: true,
      };
    }
    const viaIncu = await callIncu("open_url", { url: action.target });
    if (viaIncu) {
      const watched = minimizeAirMenuForExternalApp("site", action.target);
      return {
        ok: true,
        summary: `Opened ${action.label} — Air Menu minimized until closed`,
        shouldCloseHud: !watched,
      };
    }
    try {
      window.open(action.target, "_blank", "noopener,noreferrer");
      const watched = minimizeAirMenuForExternalApp("site", action.target);
      return {
        ok: true,
        summary: `Opened ${action.label}`,
        shouldCloseHud: !watched,
      };
    } catch {
      return { ok: false, summary: `Failed to open ${action.label}` };
    }
  }

  // Native desktop app first (`Spotify`, `TV`/`Apple TV`, `ChatGPT`, `Claude`, `X`, `YouTube`, `Gmail`, `Brave Browser`, `Slack`).
  // If not installed on this machine, automatically fall back to opening `fallbackUrl` in the browser!
  const appCandidates =
    action.appAliases && action.appAliases.length > 0 ? action.appAliases : [action.target];
  for (const appName of appCandidates) {
    const launched = await callIncu("open_app", { name: appName });
    if (launched) {
      const watched = minimizeAirMenuForExternalApp("app", appName);
      return {
        ok: true,
        summary: `Launched ${action.label} — Air Menu minimized until closed`,
        shouldCloseHud: !watched,
      };
    }
  }
  if (action.fallbackUrl) {
    if (prefs.openSitesInWatchmanBrowser) {
      openInBrowserTab(action.fallbackUrl, action.label);
      return {
        ok: true,
        summary: `Opened ${action.label} in Watchman Browser`,
        shouldCloseHud: true,
      };
    }
    const viaUrl = await callIncu("open_url", { url: action.fallbackUrl });
    if (viaUrl) {
      const watched = minimizeAirMenuForExternalApp("site", action.fallbackUrl);
      return {
        ok: true,
        summary: `Opened ${action.label} in browser`,
        shouldCloseHud: !watched,
      };
    }
    try {
      window.open(action.fallbackUrl, "_blank", "noopener,noreferrer");
      const watched = minimizeAirMenuForExternalApp("site", action.fallbackUrl);
      return {
        ok: true,
        summary: `Opened ${action.label} in browser`,
        shouldCloseHud: !watched,
      };
    } catch {
      // fall through
    }
  }
  return { ok: false, summary: `Could not launch ${action.label}` };
}

export async function executeSpatialTile(
  tile: SpatialTile,
  prefs: SpatialHudPrefs = loadSpatialHudPrefs(),
): Promise<SpatialExecuteResult> {
  const subs = resolveSubActionsForTile(tile);
  if (tile.kind === "submenu" || subs.length > 0) {
    openSpatialSubmenu(tile.id);
    setSpatialHudBanner(`${tile.label} — pick an action or say Option A / B / C`);
    return {
      ok: true,
      summary: `Opened ${tile.label} menu`,
      openedSubmenuId: tile.id,
    };
  }

  return executeSpatialSubAction(
    {
      id: tile.id,
      label: tile.label,
      kind: tile.kind as SpatialSubAction["kind"],
      target: tile.target,
      appAliases: tile.appAliases,
      fallbackUrl: tile.fallbackUrl,
    },
    prefs,
  );
}

/**
 * Directly launches an app/tile's primary main page (used by 2-finger Pinch-Drag-to-Center!).
 * Skips the sub-menu and opens the native desktop app (or browser/Watchman surface fallback) right away.
 */
export async function executeSpatialTileMainPage(
  tile: SpatialTile,
  prefs: SpatialHudPrefs = loadSpatialHudPrefs(),
): Promise<SpatialExecuteResult> {
  const subs = resolveSubActionsForTile(tile);
  if (subs.length > 0) {
    const primary =
      subs.find(
        (s) =>
          (s.kind === "app" || s.kind === "site" || s.kind === "surface" || s.kind === "project") &&
          (s.voiceAliases ?? []).some((a) => a.toLowerCase() === "open" || a.toLowerCase() === "home"),
      ) ??
      subs.find((s) => s.kind === "app" || s.kind === "surface" || s.kind === "project" || s.kind === "site") ??
      subs[0]!;
    return executeSpatialSubAction(primary, prefs);
  }
  return executeSpatialTile(tile, prefs);
}

export async function closeNativeSpatialTile(tile: SpatialTile): Promise<boolean> {
  if (tile.kind === "app") {
    return callIncu("quit_app", { name: tile.target });
  }
  const appSub = tile.subActions?.find((s) => s.kind === "app");
  if (appSub) {
    return callIncu("quit_app", { name: appSub.target });
  }
  return false;
}

export async function minimizeNativeSpatialTile(tile: SpatialTile): Promise<boolean> {
  const appName =
    tile.kind === "app"
      ? tile.target
      : tile.subActions?.find((s) => s.kind === "app")?.target ?? null;
  if (!appName) return false;
  return callIncu("close_window", { app: appName });
}

export type SpatialHudCommand =
  | "close"
  | "close_named_app"
  | "minimize_last"
  | "confirm_yes"
  | "cycle_no"
  | "exit_submenu"
  | "go_back"
  | "stop_speech"
  | "cancel_mode"
  | "dashboard_4corners"
  | "clear_corners";

export type SpatialHudCommandHandler = (
  cmd: SpatialHudCommand,
  payload?: string,
) => Promise<{ handled: boolean; summary?: string }> | { handled: boolean; summary?: string };

let activeHudCommandHandler: SpatialHudCommandHandler | null = null;

export function registerSpatialHudCommandHandler(handler: SpatialHudCommandHandler | null): () => void {
  activeHudCommandHandler = handler;
  return () => {
    if (activeHudCommandHandler === handler) activeHudCommandHandler = null;
  };
}

export async function dispatchSpatialHudCommand(
  cmd: SpatialHudCommand,
  payload?: string,
): Promise<{ handled: boolean; summary?: string }> {
  if (activeHudCommandHandler) {
    return activeHudCommandHandler(cmd, payload);
  }
  return { handled: false };
}

/* -------------------------------------------------------------------------- */
/*  Unified Voice Router for Spatial Air-HUD ("show menu", "open items", etc.)*/
/* -------------------------------------------------------------------------- */

export const SPATIAL_WAKE_KEEP_WORDS: readonly string[] = [
  "open items",
  "open menu",
  "show menu",
  "air menu",
  "open air menu",
  "open ai menu",
  "open apps",
  "brief me",
  "minimize app",
  "minimize",
  "gesture off",
  "gestures off",
  "close gesture",
  "stop gesture",
  "turn off gestures",
  "voice only",
  "gesture on",
  "turn on gestures",
];

const GESTURE_OFF_RE =
  /^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar|emma|amma)\s*,?\s*|(?:uma|ooma)\s*,?\s*)?(?:can\s+you\s+|please\s+)?(?:(?:close|stop|disable|mute|deactivate|kill|end|pause|switch\s+off|turn\s+off|shut\s+off)\s+(?:the\s+|my\s+)?(?:hand\s+|camera\s+|air\s+)?(?:gesture|gestures|gesture\s+mode|gesture\s+control|gesture\s+function|hand\s+tracking)|(?:turn|switch)\s+(?:the\s+|my\s+)?(?:hand\s+|camera\s+)?(?:gesture|gestures)\s+off|(?:hand\s+|camera\s+)?(?:gesture|gestures)\s+(?:off|disabled|stop|close)|no\s+(?:more\s+)?(?:hand\s+)?(?:gesture|gestures)|(?:switch\s+to\s+|use\s+|enable\s+|go\s+)?(?:voice\s+only(?:\s+mode)?|only\s+voice(?:\s+mode)?))\s*[.!?]*$/i;

const GESTURE_ON_RE =
  /^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar|emma|amma)\s*,?\s*|(?:uma|ooma)\s*,?\s*)?(?:can\s+you\s+|please\s+)?(?:(?:open|start|enable|activate|resume|unmute|switch\s+on|turn\s+on)\s+(?:the\s+|my\s+)?(?:hand\s+|camera\s+|air\s+)?(?:gesture|gestures|gesture\s+mode|gesture\s+control|gesture\s+function|hand\s+tracking)|(?:turn|switch)\s+(?:the\s+|my\s+)?(?:hand\s+|camera\s+)?(?:gesture|gestures)\s+on|(?:hand\s+|camera\s+)?(?:gesture|gestures)\s+(?:on|enabled))\s*[.!?]*$/i;

/** Matches natural voice phrases to disable ("close gesture", "voice only", "turn off gestures") or enable ("turn on gestures") hand gestures. */
export function matchGestureToggleVoicePhrase(utterance: string): "off" | "on" | null {
  const trimmed = utterance.trim();
  if (!trimmed) return null;
  if (GESTURE_OFF_RE.test(trimmed)) return "off";
  if (GESTURE_ON_RE.test(trimmed)) return "on";
  return null;
}

export function isGestureToggleVoicePhrase(utterance: string): boolean {
  return matchGestureToggleVoicePhrase(utterance) !== null;
}

/** Applies a voice-driven hand-gesture toggle (`off` = voice-only mode, `on` = gestures enabled) immediately across all windows. */
export function applyGestureToggleVoice(mode: "off" | "on"): { handled: true; summary: string } {
  const enabled = mode === "on";
  saveSpatialHudPrefs({ gestureWakeEnabled: enabled });
  const summary = enabled
    ? "Hand gestures turned on"
    : "Hand gestures turned off — voice-only mode active";
  appLog("spatial.gesture_voice_toggle", `enabled=${enabled}`);
  setSpatialHudBanner(summary);
  return { handled: true, summary };
}

const OPEN_MENU_RE =
  /^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar|emma|amma)\s*,?\s*|(?:uma|ooma)\s*,?\s*)?(?:can\s+you\s+|please\s+)?(?:(?:show|open|launch|start)\s+(?:the\s+|my\s+|all\s+)?(?:item|items|menu|menus|app|apps|app\s+menu|apps\s+menu|all\s+items|all\s+apps|air|air\s+menu|ai\s+menu|ear\s+menu|are\s+menu|air\s+hud|spatial\s+menu|spatial\s+hud|gesture\s+menu|gesture\s+hud|hand\s+menu)|(?:air\s+menu|ai\s+menu|items\s+menu|apps\s+menu))\s*[.!?]*$/i;

const CLOSE_MENU_EXPLICIT_RE =
  /^(?:close|hide|exit|dismiss)\s+(?:the\s+)?(?:menu|items|air\s+menu|air\s+hud|spatial\s+menu|spatial\s+hud|gesture\s+menu|hud|all)\s*[.!?]*$/i;

const SMART_CLOSE_RE =
  /^(?:hey\s+uma\s*,?\s*)?(?:please\s+)?(?:close|close\s+(?:this|it|app|window|this\s+app|this\s+window|the\s+app|the\s+window|current\s+app))\s*[.!?]*$/i;

const CLOSE_NAMED_APP_RE =
  /^(?:hey\s+uma\s*,?\s*)?(?:please\s+)?(?:close|quit|exit)\s+(?:the\s+)?([a-z0-9.\s]{1,32})\s*[.!?]*$/i;

const STOP_SPEECH_RE =
  /^(?:hey\s+uma\s*,?\s*)?(?:please\s+)?(?:stop|stop\s+talking|stop\s+speaking|quiet|be\s+quiet|silence|shut\s+up|hold\s+on|wait)\s*[.!?]*$/i;

const GO_BACK_RE =
  /^(?:hey\s+uma\s*,?\s*)?(?:please\s+)?(?:stop\s+(?:and\s+)?)?(?:go\s+back|back|return|previous|step\s+back)\s*[.!?]*$/i;

const CONFIRM_YES_RE =
  /^(?:yes|yeah|yep|yup|confirm|do\s+it|ok|okay|sure|go\s+ahead|close\s+it|open\s+it|select\s+it|that\s+one)\s*[.!?]*$/i;

const CYCLE_NO_RE =
  /^(?:no|nope|nah|next|skip|other|other\s+one|next\s+one|switch|not\s+this)\s*[.!?]*$/i;

const EXIT_SUBMENU_PASS_RE =
  /^(?:pass|pass\s+it|paas|pars|bus|bass|past|path|pause|back|go\s+back|exit|leave|main\s+menu|root\s+menu|previous)\s*[.!?]*$/i;

const CANCEL_MODE_RE =
  /^(?:cancel|stop\s+closing|never\s*mind|keep\s+open)\s*[.!?]*$/i;

const FOUR_CORNERS_RE =
  /^(?:hey\s+uma\s*,?\s*)?(?:please\s+)?(?:open|show|launch|start)?\s*(?:4|four)\s+corners|(?:open|show)\s+(?:all\s+corners|the\s+dashboard|dashboard|spatial\s+dashboard)\s*[.!?]*$/i;

const CLEAR_CORNERS_RE =
  /^(?:clear\s+(?:corners|all|windows|apps)|close\s+all\s+(?:corners|windows|apps))\s*[.!?]*$/i;

const OPTION_LETTER_RE = /^(?:option|choose|pick|select|open)?\s*([a-h]|1|2|3|4|5|6|7|8)\s*[.!?]*$/i;

function normVoice(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['’]/g, "")
    // Strip sentence-ending / standalone periods ("Open chat." -> "open chat") while preserving domains like "x.com"
    .replace(/\.+(?=\s|$)/g, "")
    .replace(/[^a-z0-9.\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const MINIMIZE_APP_RE =
  /^(?:hey\s+uma\s*,?\s*)?(?:please\s+)?(?:minimize(?:\s+(?:the\s+)?(?:last\s+)?(?:app|watchman|window|this))?|hide\s+(?:the\s+)?(?:last\s+)?(?:app|watchman|window)|go\s+to\s+(?:the\s+)?(?:mini\s*)?bar|mini\s*bar|compact\s+mode|tuck\s+(?:the\s+)?(?:last\s+)?app)\s*[.!?]*$/i;

/**
 * Splits a multi-task spoken utterance into sequential commands so users can say things like:
 *   - "open menu open x open music" -> ["open menu", "open x", "open music"]
 *   - "open items and open X and open Spotify" -> ["open items", "open X", "open Spotify"]
 *   - "open x, open instagram, close youtube" -> ["open x", "open instagram", "close youtube"]
 */
export function splitSpatialVoiceCommands(utterance: string): string[] {
  const raw = utterance.trim();
  if (!raw) return [];
  // Normalize explicit chain delimiters into a sentinel before splitting on repeated command verbs.
  const marked = raw
    .replace(/\s*(?:,\s*|\s*;\s*|\band\s+then\b|\bthen\b)\s*/gi, " || ")
    .replace(
      /\s+\band\s+(?=(?:open|show|launch|start|close|quit|minimize|brief|go\s+back|stop|turn\s+(?:on|off)|play|search|draft|post)\b)/gi,
      " || ",
    )
    // Split adjacent verb-led clauses with no comma ("open menu open x open music")
    .replace(
      /(?<=\S)\s+(?=(?:open|show|launch|start|close|quit|minimize|brief\s+me|go\s+back)\s+[a-z0-9])/gi,
      " || ",
    );
  const parts = marked
    .split("||")
    .map((p) => p.replace(/^[\s,.;!?]+|[\s,.;!?]+$/g, "").trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [raw];
}

export function isSpatialHudOpenVoicePhrase(utterance: string): boolean {
  const trimmed = utterance.trim();
  if (OPEN_MENU_RE.test(trimmed)) return true;
  const steps = splitSpatialVoiceCommands(trimmed);
  return steps.length > 1 && OPEN_MENU_RE.test(steps[0]!);
}

/** Returns remaining chained sub-commands after an initial "open menu" / "open items" trigger (e.g. "open x, open music"). */
export function extractPostOpenSpatialCommands(utterance: string): string | null {
  const steps = splitSpatialVoiceCommands(utterance);
  if (steps.length <= 1 || !OPEN_MENU_RE.test(steps[0]!)) return null;
  const rest = steps.slice(1).join(", ").trim();
  return rest || null;
}

export function isMinimizeAppVoicePhrase(utterance: string): boolean {
  return MINIMIZE_APP_RE.test(utterance.trim());
}

/**
 * Handles single OR multi-task chained voice utterances for the Spatial Air-HUD:
 *   - Multi-task chaining: "open menu open x open music", "open x and open spotify", etc.
 *   - Anywhere: "show menu" / "open items" / "open air menu" opens the HUD!
 *   - While HUD is open:
 *        - "stop" / "go back" / "close app" / "close <app>" / "yes" / "no" / "pass" / "minimize"
 *        - "close gesture" / "voice only" / "turn on gestures"
 *        - App names & sub-actions ("projects", "open x", "instagram", "tiktok", "notepad", "music", "option A")
 * Returns `{ handled: true, summary }` if consumed by the Spatial HUD, or `{ handled: false }`.
 */
export async function tryHandleSpatialHudVoice(
  utterance: string,
  prefs: SpatialHudPrefs = loadSpatialHudPrefs(),
): Promise<{ handled: boolean; summary?: string }> {
  const steps = splitSpatialVoiceCommands(utterance);
  if (steps.length > 1) {
    const summaries: string[] = [];
    let anyHandled = false;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      // When launching the desktop Air Menu from the main/minibar window on step 0, forward remaining
      // steps into the freshly opened standalone Air Menu overlay so all cards dock cleanly!
      if (
        i === 0 &&
        OPEN_MENU_RE.test(step) &&
        hasTauriDesktopRuntime() &&
        !isRunningInSpatialHudWindow()
      ) {
        openSpatialHud(null);
        const remaining = steps.slice(1).join(", ");
        window.setTimeout(() => {
          void emit(SPATIAL_HUD_VOICE_EVENT, { text: remaining }).catch(() => undefined);
        }, 700);
        return {
          handled: true,
          summary: `Opened Air Menu → running ${steps.slice(1).join(" · ")}`,
        };
      }
      const res = await handleSingleSpatialHudVoice(step, prefs);
      if (res.handled) {
        anyHandled = true;
        if (res.summary) summaries.push(res.summary);
      }
    }
    if (anyHandled) {
      const joined = summaries.join(" · ");
      if (joined) setSpatialHudBanner(joined);
      return { handled: true, summary: joined || "Completed voice commands" };
    }
    return { handled: false };
  }
  return handleSingleSpatialHudVoice(utterance, prefs);
}

async function handleSingleSpatialHudVoice(
  utterance: string,
  prefs: SpatialHudPrefs = loadSpatialHudPrefs(),
): Promise<{ handled: boolean; summary?: string }> {
  const clean = normVoice(utterance);
  if (!clean) return { handled: false };

  const gestureToggle = matchGestureToggleVoicePhrase(utterance);
  if (gestureToggle) {
    stopSpeaking();
    return applyGestureToggleVoice(gestureToggle);
  }

  if (OPEN_MENU_RE.test(utterance.trim())) {
    openSpatialHud(null);
    return { handled: true, summary: "Opened Spatial Air-Menu" };
  }

  if (!hudState.open) {
    return { handled: false };
  }

  if (CLOSE_MENU_EXPLICIT_RE.test(utterance.trim())) {
    stopSpeaking();
    closeSpatialHud();
    return { handled: true, summary: "Closed Spatial Air-Menu" };
  }

  if (STOP_SPEECH_RE.test(utterance.trim())) {
    stopSpeaking();
    const res = await dispatchSpatialHudCommand("stop_speech");
    if (res.handled) return res;
    setSpatialHudBanner("Stopped — say go back, close app, or any item");
    return { handled: true, summary: "Stopped speaking" };
  }

  if (GO_BACK_RE.test(utterance.trim())) {
    stopSpeaking();
    const res = await dispatchSpatialHudCommand("go_back");
    if (res.handled) return res;
    if (hudState.activeSubmenuTileId) {
      openSpatialSubmenu(null);
      setSpatialHudBanner("Main menu — point or say an app name");
      return { handled: true, summary: "Returned to main menu" };
    }
    return { handled: true, summary: "Already at main menu" };
  }

  if (CANCEL_MODE_RE.test(utterance.trim())) {
    stopSpeaking();
    const res = await dispatchSpatialHudCommand("cancel_mode");
    if (res.handled) return res;
  }

  if (FOUR_CORNERS_RE.test(utterance.trim())) {
    const res = await dispatchSpatialHudCommand("dashboard_4corners");
    if (res.handled) return res;
  }

  if (CLEAR_CORNERS_RE.test(utterance.trim())) {
    const res = await dispatchSpatialHudCommand("clear_corners");
    if (res.handled) return res;
  }

  if (CONFIRM_YES_RE.test(utterance.trim())) {
    stopSpeaking();
    const res = await dispatchSpatialHudCommand("confirm_yes");
    if (res.handled) return res;
  }

  if (CYCLE_NO_RE.test(utterance.trim())) {
    stopSpeaking();
    const res = await dispatchSpatialHudCommand("cycle_no");
    if (res.handled) return res;
  }

  if (SMART_CLOSE_RE.test(utterance.trim())) {
    stopSpeaking();
    const res = await dispatchSpatialHudCommand("close");
    if (res.handled) return res;
    closeSpatialHud();
    return { handled: true, summary: "Closed Spatial Air-Menu" };
  }

  const closeNamedMatch = utterance.trim().match(CLOSE_NAMED_APP_RE);
  if (closeNamedMatch?.[1]) {
    const targetName = normVoice(closeNamedMatch[1]);
    if (targetName && !/^(?:menu|items|hud|air menu|all|this|it|app|window)$/.test(targetName)) {
      stopSpeaking();
      const res = await dispatchSpatialHudCommand("close_named_app", targetName);
      if (res.handled) return res;
      const hitTile = getAllSpatialTiles(prefs).find(
        (t) =>
          normVoice(t.label) === targetName ||
          t.id === targetName ||
          (t.voiceAliases ?? []).some((a) => normVoice(a) === targetName),
      );
      if (hitTile) {
        await closeNativeSpatialTile(hitTile).catch(() => undefined);
        return { handled: true, summary: `Closed ${hitTile.label}` };
      }
      await callIncu("quit_app", { name: targetName }).catch(() => undefined);
      return { handled: true, summary: `Closed ${targetName}` };
    }
  }

  if (MINIMIZE_APP_RE.test(utterance.trim())) {
    const res = await dispatchSpatialHudCommand("minimize_last");
    if (res.handled) return res;
    closeSpatialHud();
    void goToBar().catch(() => undefined);
    return { handled: true, summary: "Minimized Watchman to bar" };
  }

  if (hudState.activeSubmenuTileId && EXIT_SUBMENU_PASS_RE.test(utterance.trim())) {
    const res = await dispatchSpatialHudCommand("exit_submenu");
    if (res.handled) return res;
    openSpatialSubmenu(null);
    setSpatialHudBanner("Main menu — point or say an app name");
    return { handled: true, summary: "Returned to main menu" };
  }

  // If user says "pass" when no sub-menu is active (e.g. close-cycle mode), still allow cycling
  if (!hudState.activeSubmenuTileId && /^(?:pass|past|path)\s*[.!?]*$/i.test(utterance.trim())) {
    const res = await dispatchSpatialHudCommand("cycle_no");
    if (res.handled) return res;
  }

  const allTiles = getAllSpatialTiles(prefs);
  const visibleRootTiles = [
    ...resolveRailTiles(prefs.leftIds, prefs),
    ...resolveRailTiles(prefs.rightIds, prefs),
  ];

  // If currently inside a sub-menu, match Option A/B/C/1/2/3 or sub-action label/alias
  if (hudState.activeSubmenuTileId) {
    const parent = allTiles.find((t) => t.id === hudState.activeSubmenuTileId);
    if (parent) {
      const subs = resolveSubActionsForTile(parent);
      const letterMatch = clean.match(OPTION_LETTER_RE);
      if (letterMatch?.[1]) {
        const tok = letterMatch[1].toLowerCase();
        const idx = tok >= "1" && tok <= "8" ? Number(tok) - 1 : tok.charCodeAt(0) - "a".charCodeAt(0);
        if (idx >= 0 && idx < subs.length) {
          const res = await executeSpatialSubAction(subs[idx]!, prefs);
          setSpatialHudBanner(res.summary);
          if (res.shouldCloseHud) closeSpatialHud();
          return { handled: true, summary: res.summary };
        }
      }

      const stripped = clean.replace(/^(?:open|launch|start|create|go to|switch to)\s+/, "");
      const subHit = subs.find((s) => {
        const lbl = normVoice(s.label);
        if (lbl === stripped || lbl === clean || stripped.includes(lbl)) {
          return true;
        }
        // Only allow partial label match for whole words >= 4 chars so a 2-letter fragment like
        // "pa" NEVER matches inside "Open Works[pa]ce" and launches the wrong action!
        if (stripped.length >= 4 && lbl.split(/\s+/).some((w) => w === stripped)) {
          return true;
        }
        return (s.voiceAliases ?? []).some((a) => {
          const na = normVoice(a);
          return na === stripped || na === clean || (na.length >= 3 && stripped.includes(na));
        });
      });
      if (subHit) {
        const res = await executeSpatialSubAction(subHit, prefs);
        setSpatialHudBanner(res.summary);
        if (res.shouldCloseHud) closeSpatialHud();
        return { handled: true, summary: res.summary };
      }
    }
  }

  // Match any visible root icon by name or voice alias (works from root OR lets you jump straight between sub-menus!)
  const strippedRoot = clean.replace(/^(?:open|show|launch|go to)\s+/, "");
  const rootHit = visibleRootTiles.find((t) => {
    const lbl = normVoice(t.label);
    if (lbl === strippedRoot || lbl === clean) return true;
    return (t.voiceAliases ?? []).some((a) => {
      const na = normVoice(a);
      return na === strippedRoot || na === clean;
    });
  });

  if (rootHit) {
    const res = await executeSpatialTile(rootHit, prefs);
    setSpatialHudBanner(res.summary);
    if (res.shouldCloseHud) closeSpatialHud();
    return { handled: true, summary: res.summary };
  }

  return { handled: false };
}
