// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Unified Watchman App Operator Bridge (UI Navigation + New Features + Incu Connection)
 *
 * Connects Watchman's live app surfaces and new capabilities to ALL Operator entry points:
 *   1. Coding-session `/operator` CLI (`agentApp.ts` / `control.rs`)
 *   2. `incu` binary loopback Operator grant (`__incu_operator__`)
 *   3. `incuClient.ts` Watchman App Operator fast-path & `personalTools.ts` (`watchman_operator`)
 *
 * Covers:
 *   - Surface navigation (`chat`, `sessions`, `notes`/`pages`, `memory`, `graph`, `whiteboard`,
 *     `team`/`network`, `live`, `browser`, `inbox`, `search`, `automations`, `design`, `settings`, `terminal`)
 *   - Interactive Explainer Pages (`notes.create_explainer`, `notes.open`)
 *   - Haru Surgical Single-Section Document Editing (`notes.surgical_edit`)
 *   - Note Revision History (`notes.revisions`, `notes.restore_revision`)
 *   - Memory Graph v2 (`graph.open`)
 *   - Whiteboard Multi-Board (`whiteboard.open`)
 */

import { invoke } from "@tauri-apps/api/core";
import { NOTES_CHANGED_EVENT, getNote, loadNotes, upsertNote, type Note } from "../../notes";
import { EXPLAINER_PAGE_TEMPLATE } from "../../notes/model/explainerPage";
import { listNoteRevisions, recordNoteRevision } from "../../notes/model/noteRevisions";
import {
  applySurgicalSectionEdit,
  haruSurgicalEditDocument,
} from "../../notes/model/surgicalDocEdit";
import { openInBrowserTab } from "../../browser/model/browserTabs";
import { requestMemoryPage } from "../../memory/ui/MemoryView";
import {
  providerAccounts,
  selectProviderAccount,
  supportsProviderAccounts,
  type ProviderAccount,
} from "../../providers/model/providerAccounts";
import {
  findModel,
  modelsFor,
  preferredModelId,
  type AgentModel,
} from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { apiSourcesSnapshot } from "../../settings/model/apiSources";
import type { SettingsSectionId } from "../../settings/model/settings";
import {
  clearAllErrors,
  loadErrorHistory,
  type ErrorHistoryEntry,
} from "../../notifications/model/errorNotices";
import { isNetworkOfflineSnapshot } from "../../notifications/model/networkStatus";

export const WATCHMAN_SELECT_NOTE_EVENT = "watchman:select-note";
export const WATCHMAN_OPEN_LIVE_EVENT = "watchman:open-live";
export const WATCHMAN_CHAT_SWITCH_MODEL_EVENT = "watchman:chat-switch-model";
export const INCU_OPERATOR_SESSION_ID = "__incu_operator__";

export interface WatchmanChatSwitchModelEventDetail {
  harness: HarnessId;
  model: string;
  accountId?: string;
  accountLabel?: string;
}

export type WatchmanSurface =
  | "chat"
  | "sessions"
  | "workspace"
  | "projects"
  | "notes"
  | "pages"
  | "memory"
  | "graph"
  | "insights"
  | "topics"
  | "tool-records"
  | "whiteboard"
  | "team"
  | "network"
  | "live"
  | "inbox"
  | "search"
  | "automations"
  | "design"
  | "settings"
  | "browser"
  | "terminal"
  | "command-palette";

export interface WatchmanOperatorState {
  activeSurface: string;
  projectCwd: string;
  openSessionsCount: number;
  settingsOpen: boolean;
  notesOpen: boolean;
  memoryOpen: boolean;
  chatOpen: boolean;
  networkOpen: boolean;
  inboxOpen: boolean;
  automationsOpen: boolean;
  designOpen: boolean;
  searchOpen: boolean;
  availableActions: readonly string[];
}

export interface WatchmanOperatorSessionEntry {
  id: string;
  title: string;
  cwd: string;
  project: string;
  updatedAt: number;
  open: boolean;
}

export interface WatchmanOperatorUI {
  getState(): WatchmanOperatorState;
  openChat(): void;
  openWorkspace(): void;
  openNotes(): void;
  openMemory(): void;
  openNetwork(): void;
  openInbox(): void;
  openSearch(): void;
  openAutomations(): void;
  openDesign(): void;
  openSettings(section?: SettingsSectionId): void;
  toggleTerminal(): void;
  openCommandPalette(): void;
  openSession(sessionId: string): Promise<void>;
  selectProject?(cwd: string): void;
  listProjects?(): Array<{ cwd: string; name: string }>;
  listProjectSessions?(projectQuery?: string): Promise<WatchmanOperatorSessionEntry[]>;
}

export const WATCHMAN_OPERATOR_ACTIONS = [
  "models.list",
  "chat.switch_model",
  "chat.list_accounts",
  "sessions.list",
  "sessions.read",
  "sessions.send",
  "sessions.draft",
  "sessions.start",
  "sessions.open",
  "worktrees.list",
  "worktrees.create",
  "folders.list",
  "folders.move",
  "notes.list",
  "notes.read",
  "notes.write",
  "notes.open",
  "notes.create_explainer",
  "notes.surgical_edit",
  "notes.revisions",
  "notes.restore_revision",
  "app.state",
  "app.navigate",
  "errors.list",
  "errors.clear",
  "graph.open",
  "whiteboard.open",
] as const;

/** Reads Watchman's common error store so Uma / Operator can inspect every app & provider error. */
export function listAppErrorsViaOperator(limit = 20): {
  ok: true;
  offline: boolean;
  count: number;
  activeCount: number;
  errors: readonly ErrorHistoryEntry[];
  detail: string;
} {
  const errors = loadErrorHistory(limit);
  const offline = isNetworkOfflineSnapshot();
  const activeCount = errors.filter((e) => e.active).length;
  const detail =
    errors.length === 0
      ? offline
        ? "Watchman is currently offline (no internet connection)."
        : "No recent Watchman errors."
      : `${errors.length} recent error${errors.length === 1 ? "" : "s"} (${activeCount} active)${offline ? " · currently offline" : ""}.`;
  return { ok: true, offline, count: errors.length, activeCount, errors, detail };
}

/** Clears Watchman's common error store and active error toasts. */
export function clearAppErrorsViaOperator(): { ok: true; detail: string } {
  clearAllErrors();
  return { ok: true, detail: "Cleared Watchman error notifications." };
}

let activeOperatorUI: WatchmanOperatorUI | null = null;

export function registerWatchmanOperatorUI(ui: WatchmanOperatorUI | null): void {
  activeOperatorUI = ui;
}

export function getWatchmanOperatorUI(): WatchmanOperatorUI | null {
  return activeOperatorUI;
}

const SETTINGS_SECTIONS = new Set<SettingsSectionId>([
  "general",
  "profile",
  "dna",
  "appearance",
  "keybindings",
  "phones",
  "permissions",
  "agents",
  "chat",
  "design",
  "research",
  "voice",
  "gestures",
  "local-models",
  "providers",
  "skills",
  "plugins",
  "guards",
  "rules",
  "account",
  "services",
  "project-sites",
  "project-secrets",
  "connectors",
  "companies",
  "team",
  "inbox",
  "worktrees",
  "archive",
]);

const SETTINGS_SECTION_ALIASES: Record<string, SettingsSectionId> = {
  general: "general",
  profile: "profile",
  "my-profile": "profile",
  dna: "dna",
  "user-dna": "dna",
  "agent-dna": "dna",
  "dna-helix": "dna",
  appearance: "appearance",
  theme: "appearance",
  "dark-mode": "appearance",
  "light-mode": "appearance",
  keybindings: "keybindings",
  shortcuts: "keybindings",
  "keyboard-shortcuts": "keybindings",
  hotkeys: "keybindings",
  phones: "phones",
  phone: "phones",
  mobile: "phones",
  "phone-access": "phones",
  devices: "phones",
  permissions: "permissions",
  approvals: "permissions",
  agents: "agents",
  "coding-agents": "agents",
  chat: "chat",
  design: "design",
  research: "research",
  "web-search": "research",
  voice: "voice",
  speech: "voice",
  gestures: "gestures",
  gesture: "gestures",
  "hand-gestures": "gestures",
  "air-menu": "gestures",
  "local-models": "local-models",
  "local-model": "local-models",
  "incord-mini": "local-models",
  "offline-models": "local-models",
  models: "providers",
  providers: "providers",
  provider: "providers",
  "provider-accounts": "providers",
  "api-keys": "providers",
  skills: "skills",
  "agent-skills": "skills",
  plugins: "plugins",
  mcp: "plugins",
  extensions: "plugins",
  guards: "guards",
  "safety-guards": "guards",
  rules: "rules",
  "global-rules": "rules",
  account: "account",
  billing: "account",
  services: "services",
  engine: "services",
  "project-sites": "project-sites",
  sites: "project-sites",
  "project-secrets": "project-secrets",
  secrets: "project-secrets",
  connectors: "connectors",
  integrations: "connectors",
  companies: "companies",
  spaces: "companies",
  departments: "companies",
  team: "team",
  inbox: "inbox",
  notifications: "inbox",
  worktrees: "worktrees",
  "git-worktrees": "worktrees",
  archive: "archive",
  archived: "archive",
  memory: "services",
  security: "permissions",
  privacy: "permissions",
};

export function normalizeSettingsSection(raw: string | undefined): SettingsSectionId | undefined {
  if (!raw) return undefined;
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/\b(?:settings?|preferences?|prefs?|tab|section|page)\b/gi, " ")
    .replace(/[_\s]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!key) return undefined;
  if (SETTINGS_SECTIONS.has(key as SettingsSectionId)) return key as SettingsSectionId;
  return SETTINGS_SECTION_ALIASES[key];
}

export function normalizeWatchmanSurface(raw: string): WatchmanSurface | null {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/\b(?:tab|page|view|screen|window|panel|section)\b/gi, " ")
    .replace(/[_\s]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!s) return null;
  if (s === "chat" || s === "uma" || s === "assistant" || s === "personal-chat") return "chat";
  if (
    s === "sessions" ||
    s === "session" ||
    s === "station" ||
    s === "stations" ||
    s === "coding" ||
    s === "coding-station" ||
    s === "coding-sessions" ||
    s === "code"
  ) {
    return "sessions";
  }
  if (s === "workspace" || s === "home" || s === "main") return "workspace";
  if (s === "projects" || s === "project") return "projects";
  if (
    s === "notes" ||
    s === "note" ||
    s === "notepad" ||
    s === "note-pad" ||
    s === "notemap" ||
    s === "note-map" ||
    s === "pages" ||
    s === "page" ||
    s === "docs" ||
    s === "doc"
  ) {
    return "notes";
  }
  if (s === "graph" || s === "memory-graph" || s === "knowledge-graph") return "graph";
  if (s === "insights" || s === "memory-insights" || s === "telemetry" || s === "benchmarks")
    return "insights";
  if (s === "topics" || s === "memory-topics") return "topics";
  if (s === "tool-records" || s === "memory-tool-records" || s === "tool-logs")
    return "tool-records";
  if (s === "memory" || s === "memories" || s === "memory-overview" || s === "brain")
    return "memory";
  if (s === "whiteboard" || s === "board" || s === "canvas") return "whiteboard";
  if (s === "live" || s === "hang-live" || s === "hang" || s === "call" || s === "meeting")
    return "live";
  if (s === "team" || s === "team-chat" || s === "network" || s === "teams") return "network";
  if (s === "inbox" || s === "notifications" || s === "mail" || s === "email") return "inbox";
  if (s === "search" || s === "global-search" || s === "find") return "search";
  if (s === "automations" || s === "automation" || s === "jobs" || s === "cron")
    return "automations";
  if (s === "design" || s === "studio" || s === "design-studio") return "design";
  if (s === "settings" || s === "setting" || s === "preferences" || s === "prefs")
    return "settings";
  if (
    s === "browser" ||
    s === "watchman-browser" ||
    s === "inbuilt-browser" ||
    s === "built-in-browser" ||
    s === "web"
  ) {
    return "browser";
  }
  if (s === "terminal" || s === "project-terminal" || s === "agent-terminal" || s === "shell")
    return "terminal";
  if (s === "command-palette" || s === "commands" || s === "palette") return "command-palette";
  return null;
}

export async function navigateWatchmanSurface(params: {
  surface: string;
  section?: string;
  url?: string;
  layout?: string;
  query?: string;
}): Promise<{ ok: boolean; surface: string; detail: string }> {
  const ui = activeOperatorUI;
  const surface = normalizeWatchmanSurface(params.surface);
  if (!surface) {
    throw new Error(
      `Unknown Watchman surface "${params.surface}". Supported: chat, sessions, notes, memory, graph, whiteboard, team, live, inbox, search, automations, design, settings, browser, terminal.`,
    );
  }
  if (!ui && surface !== "browser" && surface !== "whiteboard") {
    throw new Error("Watchman UI navigation bridge is not mounted in this window.");
  }

  switch (surface) {
    case "chat":
      ui!.openChat();
      return { ok: true, surface, detail: "Opened Watchman Chat." };
    case "sessions":
    case "workspace":
    case "projects": {
      const projQuery = params.query?.trim().toLowerCase();
      if (projQuery && ui!.listProjects && ui!.selectProject) {
        const projects = ui!.listProjects();
        const hit =
          projects.find((p) => p.name.toLowerCase() === projQuery) ??
          projects.find(
            (p) =>
              p.name.toLowerCase().includes(projQuery) ||
              p.cwd.toLowerCase().includes(projQuery),
          );
        if (hit) {
          ui!.selectProject(hit.cwd);
          ui!.openWorkspace();
          return { ok: true, surface: "projects", detail: `Opened project ${hit.name} in Watchman.` };
        }
      }
      ui!.openWorkspace();
      return { ok: true, surface, detail: "Switched to Watchman coding workspace." };
    }
    case "notes":
    case "pages":
      ui!.openNotes();
      return { ok: true, surface: "notes", detail: "Opened Watchman Notes & Pages." };
    case "graph":
      requestMemoryPage("graph");
      ui!.openMemory();
      if (typeof window !== "undefined" && (params.layout || params.query)) {
        window.dispatchEvent(
          new CustomEvent("watchman:graph-focus", {
            detail: { layout: params.layout, query: params.query },
          }),
        );
      }
      return { ok: true, surface: "graph", detail: "Opened Watchman Memory Graph v2." };
    case "insights":
      requestMemoryPage("insights");
      ui!.openMemory();
      return { ok: true, surface: "insights", detail: "Opened Watchman Memory Insights." };
    case "topics":
      requestMemoryPage("topics");
      ui!.openMemory();
      return { ok: true, surface: "topics", detail: "Opened Watchman Memory Topics." };
    case "tool-records":
      requestMemoryPage("tool-records");
      ui!.openMemory();
      return { ok: true, surface: "tool-records", detail: "Opened Watchman Memory Tool Records." };
    case "memory":
      requestMemoryPage("overview");
      ui!.openMemory();
      return { ok: true, surface: "memory", detail: "Opened Watchman Memory." };
    case "network":
    case "team":
      ui!.openNetwork();
      return { ok: true, surface: "network", detail: "Opened Watchman Team & Network." };
    case "live":
      ui!.openNetwork();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(WATCHMAN_OPEN_LIVE_EVENT));
      }
      return { ok: true, surface: "live", detail: "Opened Watchman Hang Live." };
    case "inbox":
      ui!.openInbox();
      return { ok: true, surface: "inbox", detail: "Opened Watchman Inbox." };
    case "search":
      ui!.openSearch();
      return { ok: true, surface: "search", detail: "Opened Watchman Search." };
    case "automations":
      ui!.openAutomations();
      return { ok: true, surface: "automations", detail: "Opened Watchman Automations." };
    case "design":
      ui!.openDesign();
      return { ok: true, surface: "design", detail: "Opened Watchman Design." };
    case "settings": {
      const validSec = normalizeSettingsSection(params.section);
      ui!.openSettings(validSec);
      return {
        ok: true,
        surface: "settings",
        detail: validSec ? `Opened Watchman Settings (${validSec}).` : "Opened Watchman Settings.",
      };
    }
    case "terminal":
      ui!.toggleTerminal();
      return { ok: true, surface: "terminal", detail: "Toggled Watchman project terminal." };
    case "command-palette":
      ui!.openCommandPalette();
      return { ok: true, surface: "command-palette", detail: "Opened Watchman Command Palette." };
    case "browser": {
      const targetUrl = params.url?.trim() || "https://google.com";
      const tabId = await openInBrowserTab(targetUrl);
      return {
        ok: true,
        surface: "browser",
        detail: tabId
          ? `Opened Watchman Browser tab (${tabId}) at ${targetUrl}.`
          : `Opened ${targetUrl} in Watchman Browser.`,
      };
    }
    case "whiteboard": {
      let url = params.url?.trim();
      if (!url) {
        try {
          const started = await invoke<string | { url?: string }>("whiteboard_open", {});
          url = typeof started === "string" ? started : started?.url;
        } catch {
          // Fallback: if no dedicated Tauri whiteboard_open command exists, open the local board URL if known.
          url = undefined;
        }
      }
      if (url) {
        await openInBrowserTab(url);
        return { ok: true, surface: "whiteboard", detail: `Opened Watchman Whiteboard (${url}).` };
      }
      ui?.openChat();
      return {
        ok: true,
        surface: "whiteboard",
        detail: "Opened Watchman Chat ready for Whiteboard mode.",
      };
    }
  }
}

export async function openNoteInWatchmanUI(params: {
  id?: string;
  query?: string;
}): Promise<{ ok: boolean; note?: { id: string; title: string }; detail: string }> {
  const ui = activeOperatorUI;
  const notes = await loadNotes();
  let target: Note | undefined;
  if (params.id?.trim()) {
    target = notes.find((n) => n.id === params.id!.trim());
  }
  if (!target && params.query?.trim()) {
    const q = params.query.trim().toLowerCase();
    target =
      notes.find((n) => n.title.toLowerCase() === q) ??
      notes.find((n) => n.title.toLowerCase().includes(q));
  }
  ui?.openNotes();
  if (target && typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(WATCHMAN_SELECT_NOTE_EVENT, { detail: { id: target.id } }),
    );
    return {
      ok: true,
      note: { id: target.id, title: target.title },
      detail: `Opened note "${target.title}" in Watchman Pages & Notes.`,
    };
  }
  return {
    ok: true,
    detail: params.id || params.query
      ? "Opened Watchman Pages & Notes (exact note not found)."
      : "Opened Watchman Pages & Notes.",
  };
}

export async function createExplainerPageViaOperator(params: {
  title?: string;
  body?: string;
  tags?: string[];
  cwd?: string;
}): Promise<{ ok: boolean; note: Note }> {
  const title = params.title?.trim() || "System Explainer";
  const body = params.body?.trim() || EXPLAINER_PAGE_TEMPLATE;
  const tags =
    Array.isArray(params.tags) && params.tags.length > 0
      ? params.tags
      : ["explainer", "page"];
  const id = `explainer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const saved = await upsertNote({
    id,
    title,
    body,
    tags,
    ...(params.cwd ? { sourceCwd: params.cwd } : {}),
  });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
    activeOperatorUI?.openNotes();
    window.dispatchEvent(
      new CustomEvent(WATCHMAN_SELECT_NOTE_EVENT, { detail: { id: saved.id } }),
    );
  }
  return { ok: true, note: saved };
}

export async function surgicalEditNoteViaOperator(params: {
  id: string;
  instruction?: string;
  sectionId?: string;
  replacement?: string;
  forceLocal?: boolean;
}): Promise<Record<string, unknown>> {
  const note = await getNote(params.id);
  if (!note) {
    throw new Error(`Note "${params.id}" not found.`);
  }

  // Path A: Direct surgical replacement/diff supplied -> splice & verify untouched sections immediately.
  if (typeof params.replacement === "string" && params.replacement.trim()) {
    const targetId = params.sectionId?.trim() || "sec-0";
    const spliced = applySurgicalSectionEdit({
      body: note.body,
      sectionId: targetId,
      replacement: params.replacement,
    });
    if (!spliced.ok) {
      throw new Error(spliced.error ?? spliced.guard.reason ?? "Surgical guard rejected patch.");
    }
    recordNoteRevision(note.id, note.title, note.body, `Before operator patch (${spliced.guard.targetTitle})`);
    const saved = await upsertNote({
      id: note.id,
      title: note.title,
      body: spliced.nextBody,
      tags: note.tags,
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
    }
    return {
      ok: true,
      mode: "direct_splice",
      noteId: saved.id,
      title: saved.title,
      guard: spliced.guard,
    };
  }

  // Path B: Natural-language instruction -> Haru local scoper & $0 editor (with surgical escalation fallback).
  const instruction = params.instruction?.trim();
  if (!instruction) {
    throw new Error("notes.surgical_edit requires either `instruction` or `replacement`.");
  }
  const res = await haruSurgicalEditDocument({
    title: note.title,
    body: note.body,
    instruction,
    explicitSectionId: params.sectionId?.trim() || undefined,
    forceLocal: params.forceLocal === true,
  });
  if (!res.ok) {
    throw new Error(res.reason ?? "Haru surgical edit failed.");
  }
  if (res.mode === "haru_local" && res.nextBody && res.guard) {
    recordNoteRevision(note.id, note.title, note.body, `Before Haru edit (${res.targetTitle})`);
    const saved = await upsertNote({
      id: note.id,
      title: note.title,
      body: res.nextBody,
      tags: note.tags,
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
    }
    return {
      ok: true,
      mode: "haru_local",
      noteId: saved.id,
      title: saved.title,
      targetSectionId: res.targetSectionId,
      targetTitle: res.targetTitle,
      guard: res.guard,
      reason: res.reason,
    };
  }
  return {
    ok: true,
    mode: "needs_escalation",
    noteId: note.id,
    title: note.title,
    targetSectionId: res.targetSectionId,
    targetTitle: res.targetTitle,
    escalationPrompt: res.escalationPrompt,
    reason: res.reason,
  };
}

async function waitUiFrame(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 40));
}

function surfaceMatchesExpected(actual: string, expected: string): boolean {
  const a = actual.trim().toLowerCase();
  const e = expected.trim().toLowerCase();
  if (a === e) return true;
  if ((e === "sessions" || e === "projects" || e === "workspace") && a === "workspace") return true;
  if ((e === "pages" || e === "notes") && a === "notes") return true;
  if ((e === "graph" || e === "memory" || e === "insights" || e === "topics" || e === "tool-records") && a === "memory") return true;
  if ((e === "team" || e === "live" || e === "network") && a === "network") return true;
  return false;
}

/**
 * Closed-loop UI verification for Watchman Operator actions:
 * confirms the live Watchman window actually transitioned to `expectedSurface`,
 * retries `retryAction` once if still stuck (e.g. stayed in Chat), and returns
 * `{ verified: false }` if it still did not move so we NEVER report false success.
 */
export async function verifyWatchmanSurfaceTransition(
  expectedSurface: string,
  retryAction: () => Promise<void> | void,
): Promise<{ verified: boolean; actualSurface: string; retried: boolean }> {
  const ui = activeOperatorUI;
  if (!ui) return { verified: false, actualSurface: "unmounted", retried: false };
  await waitUiFrame();
  let actual = ui.getState().activeSurface;
  if (surfaceMatchesExpected(actual, expectedSurface)) {
    return { verified: true, actualSurface: actual, retried: false };
  }
  await retryAction();
  await waitUiFrame();
  actual = ui.getState().activeSurface;
  return {
    verified: surfaceMatchesExpected(actual, expectedSurface),
    actualSurface: actual,
    retried: true,
  };
}

export interface OpenWatchmanSessionResult {
  ok: boolean;
  verified: boolean;
  retried?: boolean;
  needsChoice?: boolean;
  session?: WatchmanOperatorSessionEntry;
  candidates?: WatchmanOperatorSessionEntry[];
  detail: string;
}

/**
 * Opens a Watchman coding session either by exact `sessionId` OR by project/title query
 * (searching both open tabs and saved project history across all known projects), then
 * runs closed-loop verification to confirm Watchman actually switched out of Chat into
 * the coding workspace (retrying once if needed, or reporting an honest failure).
 */
export async function findAndOpenWatchmanSession(params: {
  sessionId?: string;
  project?: string;
  query?: string;
  which?: "latest" | "oldest" | "any";
}): Promise<OpenWatchmanSessionResult> {
  const ui = activeOperatorUI;
  if (!ui) {
    return {
      ok: false,
      verified: false,
      detail: "Watchman UI navigation bridge is not mounted in this window.",
    };
  }

  const openAndVerify = async (
    targetId: string,
    meta?: WatchmanOperatorSessionEntry,
  ): Promise<OpenWatchmanSessionResult> => {
    await ui.openSession(targetId);
    const check = await verifyWatchmanSurfaceTransition("workspace", async () => {
      ui.openWorkspace();
      await ui.openSession(targetId);
    });
    if (!check.verified) {
      return {
        ok: false,
        verified: false,
        retried: check.retried,
        session: meta,
        detail: `Tried to open session "${meta?.title || targetId}", but Watchman stayed on "${check.actualSurface}" instead of switching to the workspace.`,
      };
    }
    const label = meta
      ? `"${meta.title}" (${meta.project})`
      : targetId;
    return {
      ok: true,
      verified: true,
      retried: check.retried,
      session: meta,
      detail: `Opened session ${label} in Watchman workspace.`,
    };
  };

  const explicitId = params.sessionId?.trim();
  if (explicitId) {
    return openAndVerify(explicitId);
  }

  const needle = (params.project || params.query || "").trim();
  if (!needle) {
    return {
      ok: false,
      verified: false,
      detail: "sessions.open requires sessionId, project, or query.",
    };
  }

  if (!ui.listProjectSessions) {
    return {
      ok: false,
      verified: false,
      detail: `Cannot search saved sessions for "${needle}" because session history listing is unavailable in this window.`,
    };
  }

  const matches = await ui.listProjectSessions(needle);
  if (matches.length === 0) {
    return {
      ok: false,
      verified: false,
      detail: `No open or saved Watchman coding sessions found matching "${needle}".`,
    };
  }

  const sorted = [...matches].sort((a, b) => b.updatedAt - a.updatedAt);
  if (params.which === "oldest") {
    const oldest = sorted[sorted.length - 1]!;
    return openAndVerify(oldest.id, oldest);
  }
  if (params.which === "latest" || sorted.length === 1) {
    const top = sorted[0]!;
    return openAndVerify(top.id, top);
  }

  // Multiple matching sessions found -> return top 3 candidates for crisp Option A / B / C selection!
  const candidates = sorted.slice(0, 3);
  return {
    ok: true,
    verified: true,
    needsChoice: true,
    candidates,
    detail: `Found ${sorted.length} sessions matching "${needle}".`,
  };
}

export async function restoreNoteRevisionViaOperator(params: {
  id: string;
  revisionId: string;
}): Promise<{ ok: boolean; note: Note; restoredRevisionId: string }> {
  const note = await getNote(params.id);
  if (!note) throw new Error(`Note "${params.id}" not found.`);
  const revs = listNoteRevisions(params.id);
  const rev = revs.find((r) => r.id === params.revisionId);
  if (!rev) throw new Error(`Revision "${params.revisionId}" not found for note "${params.id}".`);
  recordNoteRevision(note.id, note.title, note.body, "Before operator restore");
  const saved = await upsertNote({
    id: note.id,
    title: rev.title,
    body: rev.body,
    tags: note.tags,
  });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
  }
  return { ok: true, note: saved, restoredRevisionId: rev.id };
}

/* -------------------------------------------------------------------------- */
/*  Watchman Operator: Chat Input Box Model & Account Switcher (Voice + Chat) */
/* -------------------------------------------------------------------------- */

const PENDING_SWITCH_TTL_MS = 120_000;
const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;

interface PendingChatModelSwitch {
  harness: HarnessId;
  model: string;
  modelName: string;
  accounts: ProviderAccount[];
  createdAtMs: number;
}

let pendingChatModelSwitch: PendingChatModelSwitch | null = null;

export function clearPendingChatModelAccountChoice(): void {
  pendingChatModelSwitch = null;
}

export function hasPendingChatModelAccountChoice(nowMs = Date.now()): boolean {
  if (!pendingChatModelSwitch) return false;
  if (nowMs - pendingChatModelSwitch.createdAtMs > PENDING_SWITCH_TTL_MS) {
    pendingChatModelSwitch = null;
    return false;
  }
  return true;
}

/** Complete Watchman agent range — ALL 14 harnesses (zero agents omitted!). */
const ALL_OPERATOR_HARNESSES: readonly HarnessId[] = [
  "codex",
  "claude",
  "antigravity",
  "grok",
  "incode",
  "cursor",
  "opencode",
  "copilot",
  "hermes",
  "pi",
  "omp",
  "fx",
  "local",
  "api",
];

const HARNESS_VOICE_ALIASES: ReadonlyArray<{ harness: HarnessId; pattern: RegExp }> = [
  {
    harness: "codex",
    pattern:
      /\b(?:codex|codeex|coodex|coddex|codexx|codix|codax|kodex|codecs|codeks|codacs|code[\s-]?x|open\s*ai|chat\s*gpt|chat\s*chpt|chpt|gpt(?:-[a-z0-9.]+)?|o3|o4|sol|astra|tera|luna)\b/i,
  },
  {
    harness: "claude",
    pattern: /\b(?:claude|claud|claudee|clod|clode|claudie|anthropic|sonnet|sonet|opus|opas|haiku|hyku)\b/i,
  },
  {
    harness: "antigravity",
    pattern: /\b(?:antigravity|anti[\s-]?gravity|agy|gemini|gemni|jiminy|neon|hydrogen|carbon)\b/i,
  },
  {
    harness: "grok",
    pattern: /\b(?:grok|gork|grokk|grock|groq|x\.?ai)\b/i,
  },
  {
    harness: "incode",
    pattern: /\b(?:incode|in[\s-]?code|manthan|openrouter|open\s+router|z\.?ai|deepseek|deep\s+seek|qwen|kimi|glm|minimax)\b/i,
  },
  {
    harness: "cursor",
    pattern: /\b(?:cursor|curser|cursar)\b/i,
  },
  {
    harness: "opencode",
    pattern: /\b(?:opencode|open[\s-]?code)\b/i,
  },
  {
    harness: "copilot",
    pattern: /\b(?:copilot|co[\s-]?pilot|github\s+copilot)\b/i,
  },
  {
    harness: "hermes",
    pattern: /\b(?:hermes|hermez)\b/i,
  },
  {
    harness: "pi",
    pattern: /\b(?:pi\s+agent|pi\s+model|pi\s+cli|^pi$)\b/i,
  },
  {
    harness: "omp",
    pattern: /\bomp\b/i,
  },
  {
    harness: "fx",
    pattern: /\b(?:fx\s+agent|fx\s+model|fx\s+cli|^fx$)\b/i,
  },
  {
    harness: "local",
    pattern: /\b(?:local|incord\s+mini|mini\s*lm|offline\s+model|ollama)\b/i,
  },
  {
    harness: "api",
    pattern: /\b(?:custom\s+api|api\s+model)\b/i,
  },
];

/** Canonical keywords for lightweight Whisper STT typo tolerance ("codeex" -> "codex", "gemni" -> "gemini"). */
const FUZZY_HARNESS_KEYWORDS: ReadonlyArray<readonly [string, HarnessId]> = [
  ["codex", "codex"],
  ["chatgpt", "codex"],
  ["openai", "codex"],
  ["claude", "claude"],
  ["sonnet", "claude"],
  ["haiku", "claude"],
  ["anthropic", "claude"],
  ["antigravity", "antigravity"],
  ["gemini", "antigravity"],
  ["hydrogen", "antigravity"],
  ["carbon", "antigravity"],
  ["grok", "grok"],
  ["incode", "incode"],
  ["openrouter", "incode"],
  ["manthan", "incode"],
  ["deepseek", "incode"],
  ["cursor", "cursor"],
  ["opencode", "opencode"],
  ["copilot", "copilot"],
  ["hermes", "hermes"],
];

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

function matchHarnessFuzzyToken(tokens: readonly string[]): HarnessId | null {
  let best: { harness: HarnessId; dist: number } | null = null;
  for (const tok of tokens) {
    if (tok.length < 4) continue;
    for (const [kw, harness] of FUZZY_HARNESS_KEYWORDS) {
      if (Math.abs(tok.length - kw.length) > 2) continue;
      if (tok[0] !== kw[0]) continue;
      const maxDist = kw.length >= 6 ? 2 : 1;
      const dist = levenshteinDistance(tok, kw);
      if (dist <= maxDist && (!best || dist < best.dist)) {
        best = { harness, dist };
      }
    }
  }
  return best?.harness ?? null;
}

function resolveChatModelTarget(rawQuery: string): {
  harness: HarnessId;
  model: string;
  modelName: string;
} | null {
  const clean = rawQuery.trim().toLowerCase();
  if (!clean) return null;

  const tokens = clean
    .replace(/\b(?:model|moder|modal|modle|cli|provider|chat|switch|change|flip|set|to|the|my|use|agent|engine|ai|please|now|for|me|here|back)\b/gi, " ")
    .replace(/[^a-z0-9.\s-]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  let matchedHarness: HarnessId | null = null;
  for (const entry of HARNESS_VOICE_ALIASES) {
    if (entry.pattern.test(clean)) {
      matchedHarness = entry.harness;
      break;
    }
  }
  if (!matchedHarness && tokens.length > 0) {
    matchedHarness = matchHarnessFuzzyToken(tokens);
  }

  // First check configured API sources (Z.ai, OpenRouter, Manthan, Anthropic API, xAI/Grok via API)
  // so Chat switches directly to `harness: "api"` (`api:<value>`) when a matching API model is configured!
  if (tokens.length > 0 && (!matchedHarness || matchedHarness === "api" || matchedHarness === "incode" || matchedHarness === "grok")) {
    for (const src of apiSourcesSnapshot()) {
      const srcHay = `${src.key} ${src.title}`.toLowerCase();
      const apiHit = src.models.find((m) => {
        const hay = `${srcHay} ${m.value} ${m.label} ${m.group ?? ""}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
      if (apiHit) {
        return {
          harness: "api",
          model: `api:${apiHit.value}`,
          modelName: apiHit.label,
        };
      }
    }
  }

  const searchHarnesses: readonly HarnessId[] = matchedHarness
    ? [matchedHarness]
    : ALL_OPERATOR_HARNESSES;

  let specificHit: AgentModel | null = null;
  for (const h of searchHarnesses) {
    const list = modelsFor(h);
    if (tokens.length > 0) {
      specificHit =
        list.find((m) => {
          const hay = `${m.id} ${m.name} ${m.nativeId ?? ""}`.toLowerCase();
          return tokens.every((tok) => hay.includes(tok));
        }) ??
        list.find((m) => {
          const hay = `${m.id} ${m.name} ${m.nativeId ?? ""}`.toLowerCase();
          return tokens.some((tok) => tok !== h && hay.includes(tok));
        }) ??
        null;
      if (specificHit) {
        matchedHarness = h;
        break;
      }
    }
  }

  if (!matchedHarness) return null;
  const chosenModelId = specificHit?.id || preferredModelId(matchedHarness) || modelsFor(matchedHarness)[0]?.id || "";
  const chosenMeta = specificHit ?? (chosenModelId ? findModel(chosenModelId) : undefined);
  const modelName = chosenMeta?.name ?? (chosenModelId || HARNESS_TITLE[matchedHarness] || matchedHarness);
  return {
    harness: matchedHarness,
    model: chosenModelId,
    modelName,
  };
}

function matchAccountFromList(accounts: readonly ProviderAccount[], rawQuery: string): ProviderAccount | null {
  const q = rawQuery
    .trim()
    .toLowerCase()
    .replace(/^(?:use|pick|choose|select|switch\s+to|with|on|from)\s+/i, "")
    .replace(/\s+account[.!?]*$/i, "")
    .replace(/[.!?]+$/g, "")
    .trim();
  if (!q) return null;

  const optMatch = /^(?:option\s+)?([a-h]|[1-8])$/i.exec(q);
  if (optMatch?.[1]) {
    const tok = optMatch[1].toLowerCase();
    const idx = tok >= "1" && tok <= "8" ? Number(tok) - 1 : tok.charCodeAt(0) - "a".charCodeAt(0);
    if (idx >= 0 && idx < accounts.length) return accounts[idx]!;
  }

  if (q === "default" || q === "default account" || q === "main" || q === "primary") {
    return accounts.find((a) => a.isDefault) ?? accounts[0] ?? null;
  }

  return (
    accounts.find((a) => a.label.toLowerCase() === q || a.id.toLowerCase() === q) ??
    accounts.find((a) => a.label.toLowerCase().includes(q) || q.includes(a.label.toLowerCase())) ??
    null
  );
}

function applyChatModelSwitch(
  harness: HarnessId,
  model: string,
  account?: ProviderAccount | null,
): void {
  if (account && supportsProviderAccounts(harness)) {
    selectProviderAccount(harness, undefined, account.id);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<WatchmanChatSwitchModelEventDetail>(WATCHMAN_CHAT_SWITCH_MODEL_EVENT, {
        detail: {
          harness,
          model,
          accountId: account?.id,
          accountLabel: account?.label,
        },
      }),
    );
  }
}

export interface SwitchChatModelOperatorResult {
  ok: boolean;
  needsAccountChoice?: boolean;
  harness?: HarnessId;
  model?: string;
  modelName?: string;
  accountId?: string;
  accountLabel?: string;
  accounts?: Array<{ option: string; id: string; label: string; isDefault?: boolean }>;
  detail: string;
}

export function listChatProviderAccountsViaOperator(providerQuery: string): {
  ok: boolean;
  harness?: HarnessId;
  accounts: Array<{ option: string; id: string; label: string; isDefault?: boolean }>;
  detail: string;
} {
  const resolved = resolveChatModelTarget(providerQuery);
  if (!resolved) {
    return {
      ok: false,
      accounts: [],
      detail: `Could not recognize provider "${providerQuery}". Try Codex, Claude, Antigravity (Gemini), Copilot, or Local.`,
    };
  }
  const list = supportsProviderAccounts(resolved.harness) ? providerAccounts(resolved.harness) : [];
  const formatted = list.map((a, idx) => ({
    option: OPTION_LETTERS[idx] ?? String(idx + 1),
    id: a.id,
    label: a.label,
    isDefault: a.isDefault,
  }));
  const title = HARNESS_TITLE[resolved.harness] ?? resolved.harness;
  return {
    ok: true,
    harness: resolved.harness,
    accounts: formatted,
    detail:
      formatted.length > 0
        ? `${title} accounts: ${formatted.map((a) => `Option ${a.option}: ${a.label}`).join(", ")}.`
        : `${title} does not use separate account profiles.`,
  };
}

export function switchChatModelViaOperator(params: {
  provider?: string;
  model?: string;
  account?: string;
}): SwitchChatModelOperatorResult {
  const query = [params.provider, params.model].filter(Boolean).join(" ").trim();
  const resolved = resolveChatModelTarget(query);
  if (!resolved) {
    return {
      ok: false,
      detail: `Could not recognize model or provider "${query}". Try Codex, Claude, Gemini / Antigravity, Copilot, or Local.`,
    };
  }

  const title = HARNESS_TITLE[resolved.harness] ?? resolved.harness;
  const accounts = supportsProviderAccounts(resolved.harness) ? providerAccounts(resolved.harness) : [];
  const accountQuery = params.account?.trim() ?? "";

  if (accounts.length > 1 && !accountQuery) {
    pendingChatModelSwitch = {
      harness: resolved.harness,
      model: resolved.model,
      modelName: resolved.modelName,
      accounts,
      createdAtMs: Date.now(),
    };
    const formatted = accounts.map((a, idx) => ({
      option: OPTION_LETTERS[idx] ?? String(idx + 1),
      id: a.id,
      label: a.label,
      isDefault: a.isDefault,
    }));
    const listText = formatted.map((a) => `Option ${a.option}: ${a.label}`).join(", ");
    return {
      ok: true,
      needsAccountChoice: true,
      harness: resolved.harness,
      model: resolved.model,
      modelName: resolved.modelName,
      accounts: formatted,
      detail: `Which ${title} account do you want to use? ${listText}. Say the account name or Option A/B.`,
    };
  }

  let chosenAccount: ProviderAccount | null = null;
  if (accounts.length > 0) {
    if (accountQuery) {
      chosenAccount = matchAccountFromList(accounts, accountQuery);
      if (!chosenAccount) {
        pendingChatModelSwitch = {
          harness: resolved.harness,
          model: resolved.model,
          modelName: resolved.modelName,
          accounts,
          createdAtMs: Date.now(),
        };
        const formatted = accounts.map((a, idx) => ({
          option: OPTION_LETTERS[idx] ?? String(idx + 1),
          id: a.id,
          label: a.label,
          isDefault: a.isDefault,
        }));
        const listText = formatted.map((a) => `Option ${a.option}: ${a.label}`).join(", ");
        return {
          ok: false,
          needsAccountChoice: true,
          harness: resolved.harness,
          model: resolved.model,
          modelName: resolved.modelName,
          accounts: formatted,
          detail: `I couldn't find a ${title} account named "${accountQuery}". Available accounts: ${listText}.`,
        };
      }
    } else {
      chosenAccount = accounts[0]!;
    }
  }

  pendingChatModelSwitch = null;
  applyChatModelSwitch(resolved.harness, resolved.model, chosenAccount);
  return {
    ok: true,
    needsAccountChoice: false,
    harness: resolved.harness,
    model: resolved.model,
    modelName: resolved.modelName,
    accountId: chosenAccount?.id,
    accountLabel: chosenAccount?.label,
    detail: chosenAccount
      ? `Switched chat to ${title} (${resolved.modelName}) using ${chosenAccount.label}.`
      : `Switched chat to ${title} (${resolved.modelName}).`,
  };
}

export function resolvePendingChatModelAccountChoice(
  utterance: string,
): SwitchChatModelOperatorResult | null {
  if (!hasPendingChatModelAccountChoice() || !pendingChatModelSwitch) return null;
  const pending = pendingChatModelSwitch;
  if (/^(?:cancel|never\s*mind|stop)[.!?]*$/i.test(utterance.trim())) {
    pendingChatModelSwitch = null;
    return { ok: true, detail: "Cancelled model switch." };
  }
  const matched = matchAccountFromList(pending.accounts, utterance);
  if (!matched) return null;
  pendingChatModelSwitch = null;
  applyChatModelSwitch(pending.harness, pending.model, matched);
  const title = HARNESS_TITLE[pending.harness] ?? pending.harness;
  return {
    ok: true,
    needsAccountChoice: false,
    harness: pending.harness,
    model: pending.model,
    modelName: pending.modelName,
    accountId: matched.id,
    accountLabel: matched.label,
    detail: `Switched chat to ${title} (${pending.modelName}) using ${matched.label}.`,
  };
}

const SWITCH_MODEL_VOICE_RE =
  /^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar|watchman)\s*,?\s*)?(?:can\s+you\s+|could\s+you\s+|would\s+you\s+|please\s+|i\s+want\s+to\s+|let'?s\s+)*(?:change|switch|flip|set|use|move|select|pick|swap|turn)\s+(?:back\s+)?(?:(?:the|my|our|active|current|chat|ai|coding)\s+)*(?:(?:models?|moders?|modals?|modles?|providers?|engines?|agents?|ai)\s+(?:back\s+)?(?:to\s+)?|chat\s+(?:back\s+)?to\s+(?:the\s+)?|(?:back\s+)?to\s+(?:the\s+)?)?(.+?)(?:\s+(?:with|using|on|from)\s+(.+?)\s*(?:account)?)?(?:\s+(?:please|now|for\s+me|in\s+chat|here))?[.!?]*$/i;

const WATCHMAN_NAV_VOICE_RE =
  /^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar|watchman)\s*,?\s*)?(?:can\s+you\s+|could\s+you\s+|would\s+you\s+|please\s+|let'?s\s+)*(?:(?:open|show|bring\s+up|launch|toggle)\s+(?:the\s+|my\s+|watchman\s+)?|(?:(?:go|switch|change|move|flip|jump|take\s+me|navigate|return)\s+(?:(?:the\s+|my\s+|watchman\s+)?(?:tab|page|view|screen|window|panel)\s+)?(?:back\s+)?to|back\s+to)\s+(?:the\s+|my\s+|watchman\s+)?)([a-z][a-z\s-]{1,40}?)(?:\s+(?:tab|page|view|screen|window|panel))?(?:\s+(?:in\s+watchman|please|now|for\s+me))?[.!?]*$/i;

const EXTERNAL_APP_NAV_GUARD_RE =
  /\b(?:system\s+(?:settings|preferences)|apple\s+(?:notes|mail|calendar|music|tv|books)|mac\s*os|chrome|safari|brave|firefox|arc|edge|youtube|twitter|instagram|facebook|tiktok|spotify|slack|finder|calculator|photos|messages)\b/i;

const OPERATOR_ACCOUNT_LIST_RE =
  /\b(?:list|show|check|which|what)\s+(?:my\s+|available\s+)?(?:models?|providers?|accounts?|sessions?|worktrees?|folders?|notes?|pages?|revisions?)\b/i;

export interface WatchmanSurfaceNavVoiceCommand {
  surface: WatchmanSurface;
  section?: SettingsSectionId;
  query?: string;
  label: string;
}

const DIRECT_SETTINGS_VOICE_TARGETS = new Set<string>([
  "dna",
  "user dna",
  "agent dna",
  "dna helix",
  "profile",
  "my profile",
  "keybindings",
  "shortcuts",
  "keyboard shortcuts",
  "hotkeys",
  "connectors",
  "integrations",
  "worktrees",
  "git worktrees",
  "skills",
  "agent skills",
  "plugins",
  "guards",
  "rules",
  "local models",
  "project sites",
  "project secrets",
  "companies",
  "archive",
  "archived",
  "providers",
  "gestures",
  "appearance",
]);

/**
 * Parses natural voice/chat commands that switch Watchman's own tabs/pages/projects/settings
 * (e.g. "Can you change the tab to memory?", "open notemap", "open notepad", "open project watchman",
 * "open memory insights", "open memory topics", "open user dna", "open gestures settings",
 * "switch to inbox", "go to projects", "open voice settings", "toggle terminal").
 * Carefully ignores external desktop apps ("open Apple Notes", "open System Settings", "open Chrome").
 */
export function parseWatchmanSurfaceNavVoiceCommand(
  utterance: string,
): WatchmanSurfaceNavVoiceCommand | null {
  const clean = utterance.trim();
  if (!clean || clean.length > 140) return null;
  if (EXTERNAL_APP_NAV_GUARD_RE.test(clean)) return null;
  // Never steal "open notes and create a new note ..." or compound multi-step prompts
  if (/\b(?:and|then|create|write|send|draft|check|read)\b/i.test(clean)) {
    return null;
  }

  const m = WATCHMAN_NAV_VOICE_RE.exec(clean);
  if (!m?.[1]) return null;
  const rawTarget = m[1].trim().replace(/^watchman\s+/i, "").trim();
  if (!rawTarget) return null;

  // Named Watchman project switcher: "open project watchman", "switch to project inveda"
  const projectMatch = /^project\s+([a-z0-9._ -]{2,40})$/i.exec(rawTarget);
  if (projectMatch?.[1]) {
    const projName = projectMatch[1].trim();
    return { surface: "projects", query: projName, label: `project ${projName}` };
  }

  // Settings subsection forms: "voice settings", "gestures settings", "local models settings", "settings voice"
  const settingsSecBefore = /^([a-z\s-]{2,28})\s+settings?$/i.exec(rawTarget);
  if (settingsSecBefore?.[1]) {
    const sec = normalizeSettingsSection(settingsSecBefore[1]);
    if (sec) return { surface: "settings", section: sec, label: `${sec} settings` };
  }
  const settingsSecAfter = /^settings?\s+([a-z\s-]{2,28})$/i.exec(rawTarget);
  if (settingsSecAfter?.[1]) {
    const sec = normalizeSettingsSection(settingsSecAfter[1]);
    if (sec) return { surface: "settings", section: sec, label: `${sec} settings` };
  }

  const rawLower = rawTarget.toLowerCase();
  if (DIRECT_SETTINGS_VOICE_TARGETS.has(rawLower)) {
    const sec = normalizeSettingsSection(rawLower);
    if (sec) return { surface: "settings", section: sec, label: `${rawTarget} settings` };
  }

  // Avoid stealing bare "open mail" / "open email" / "open notes" / "open terminal"
  // (desktop Apple Mail / Notes / Terminal unless explicit tab/watchman or toggle!)
  const explicitWatchmanTab =
    /\b(?:tab|page|view|screen|watchman)\b/i.test(clean) ||
    /^(?:switch|change|go|move|flip|jump|navigate|toggle)\b/i.test(
      clean.replace(/^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar|watchman)\s*,?\s*)?(?:can\s+you\s+|could\s+you\s+|please\s+)?/i, ""),
    );
  if ((rawLower === "mail" || rawLower === "email" || rawLower === "notes" || rawLower === "note" || rawLower === "terminal") && !explicitWatchmanTab) {
    return null;
  }

  const surface = normalizeWatchmanSurface(rawTarget);
  if (!surface) return null;
  // Bare "web" is too ambiguous for desktop browser vs Watchman browser
  if (rawLower === "web" && !explicitWatchmanTab) return null;

  return { surface, label: rawTarget };
}

export function parseChatModelSwitchVoiceCommand(
  utterance: string,
): { target: string; account?: string } | null {
  const m = SWITCH_MODEL_VOICE_RE.exec(utterance.trim());
  if (!m?.[1]) return null;
  const rawTarget = m[1].trim();
  const rawAccount = m[2]?.trim();
  if (!resolveChatModelTarget(rawTarget)) return null;
  return {
    target: rawTarget,
    ...(rawAccount ? { account: rawAccount } : {}),
  };
}

export function isChatModelSwitchVoicePhrase(utterance: string): boolean {
  if (parseChatModelSwitchVoiceCommand(utterance) !== null) return true;
  if (hasPendingChatModelAccountChoice() && pendingChatModelSwitch) {
    return matchAccountFromList(pendingChatModelSwitch.accounts, utterance) !== null;
  }
  return false;
}

/**
 * True when a spoken or typed command invokes ANY Watchman Operator capability
 * (chat model/account switching, Watchman surface/tab navigation, listing models/accounts/sessions/notes/worktrees).
 * Shared directly with Haru (`haruVoiceFilter.ts`) so Operator tool commands are NEVER blocked!
 */
export function isWatchmanOperatorVoiceCommand(utterance: string): boolean {
  const clean = utterance.trim();
  if (!clean) return false;
  if (isChatModelSwitchVoicePhrase(clean)) return true;
  if (parseWatchmanSurfaceNavVoiceCommand(clean) !== null) return true;
  if (OPERATOR_ACCOUNT_LIST_RE.test(clean)) return true;
  return false;
}
