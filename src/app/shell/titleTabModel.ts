// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessId } from "../../features/sessions/model/session";
import type { ExplorerMenuItem } from "../../features/files/ui/ExplorerMenu";
import { basename } from "../../platform/tauri/fs";
import { MOD, SHIFT } from "../../platform/tauri/platform";

/*
 * The title bar's tabs as data (`TitleBar.tsx`, `TitleTabItem.tsx`): a tab's
 * text, which tabs may close, what the tab menu offers, and the window title.
 * Built by App.tsx (`toTitleTab`); `features/workspace/model/tabGroups.ts`
 * reads the `Tab` shape too.
 */

export type Tab = {
  id: string;
  /** Project folder name, e.g. `agent-terminal`. */
  project: string;
  /** Focused conversation title; empty for a fresh session. */
  title: string;
  /** Other conversation titles in this tab, focused session omitted. */
  more: string[];
  sessionCount: number;
  /**
   * The tab's sessions, focused first. One playing a game in its empty pane
   * (`features/terminal/arcade/arcadePlaying.ts`) names that game in the tab.
   */
  sessionIds?: string[];
  harnesses: HarnessId[];
  /** Harnesses with an in-flight turn in this tab. */
  busyHarnesses: HarnessId[];
  /** Harnesses with a finished response that has not been focused yet. */
  doneHarnesses?: HarnessId[];
  /** Open file basenames, active files first. */
  files: string[];
  /** Split layout with more than one pane in this tab. */
  multiPane?: boolean;
  /** Focus is on a file/terminal pane rather than a conversation pane. */
  fileFocused?: boolean;
  /** The sole pane is a fresh conversation with no user turn or open file. */
  blank?: boolean;
  /** Explicit tab group; absent means ungrouped. */
  groupId?: string;
  dirty?: boolean;
  terminal?: boolean;
  /** The tab is a Watchman Browser page (`layout.ts` isBrowserTab): its site's icon. */
  browser?: boolean;
  /** That page's address, which says whose icon to show (`BrowserTabIcon`). */
  browserUrl?: string;
  /** File id when the whole tab is one preview file; double-click pins it. */
  previewFileId?: string;
};

const UNTITLED = "New session";

function sessionMeta(tab: Tab): string {
  if (tab.more.length === 1) return tab.more[0];
  if (tab.sessionCount > 1) return `${tab.sessionCount} sessions`;
  return "";
}

/**
 * A tab's first line and the detail beside it. A split tab leads with what is
 * focused: the file when a file pane is, else the conversation, else a file.
 */
function headlineAndDetail(
  tab: Tab,
  conversation: string,
  file: string,
  sessions: string,
): { headline: string; detail: string } {
  if (!tab.multiPane) return { headline: conversation || file || UNTITLED, detail: sessions };
  if (tab.fileFocused && file) return { headline: file, detail: conversation || sessions };
  if (conversation) return { headline: conversation, detail: file || sessions };
  return { headline: file || UNTITLED, detail: sessions };
}

function tabTooltip(tab: Tab, project: string, conversation: string): string {
  const parts = [project];
  if (conversation) parts.push(conversation);
  parts.push(...tab.more);
  if (tab.files.length > 0) parts.push(tab.files.join(", "));
  if (tab.dirty) parts.push("Unsaved changes");
  return parts.join(" · ");
}

/**
 * A tab's text. `showProject` (the bar holds tabs of more than one project,
 * `App.tsx` `deckProjectTabs`) leads its second line with the project, so a
 * tab says whose it is without hovering.
 */
export function tabCopy(
  tab: Tab,
  { showProject = false }: { showProject?: boolean } = {},
): {
  headline: string;
  meta: string;
  tooltip: string;
} {
  const project = tab.project.trim() || "~";
  const conversation = tab.title.trim();
  const { headline, detail } = headlineAndDetail(tab, conversation, tab.files[0] ?? "", sessionMeta(tab));
  const meta = [showProject ? project : "", detail].filter(Boolean).join(" · ");
  return { headline, meta, tooltip: tabTooltip(tab, project, conversation) };
}

/** Which tab-strip edges still have overflow to scroll toward. */
export function tabStripOverflow(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
): { left: boolean; right: boolean } {
  const maxScroll = scrollWidth - clientWidth;
  if (maxScroll <= 1) return { left: false, right: false };
  return {
    left: scrollLeft > 1,
    right: scrollLeft < maxScroll - 1,
  };
}

export function titleTabClosable(tab: Tab, tabCount: number): boolean {
  return tabCount > 1 || !tab.blank;
}

/** Close All has work unless the only tab left is already blank. */
export function titleTabsCanCloseAll(tabs: readonly Tab[]): boolean {
  return tabs.some((tab) => titleTabClosable(tab, tabs.length));
}

export type TitleTabContextAction = "others" | "right" | "left";

/** Tab ids affected by a context-menu action relative to its clicked tab. */
export function titleTabContextCloseIds(
  tabs: readonly Tab[],
  targetId: string,
  action: TitleTabContextAction,
): string[] {
  const targetIndex = tabs.findIndex((tab) => tab.id === targetId);
  if (targetIndex < 0) return [];
  if (action === "left") {
    return tabs.slice(0, targetIndex).map((tab) => tab.id);
  }
  if (action === "right") {
    return tabs.slice(targetIndex + 1).map((tab) => tab.id);
  }
  return tabs.filter((tab) => tab.id !== targetId).map((tab) => tab.id);
}

/** Which of the tab menu's optional actions the title bar was given. */
export type TitleTabMenuActions = { closeAll: boolean; archive: boolean; delete: boolean };

/** Archive and Delete act on every conversation in the tab; only a tab with one shows them. */
function sessionMenuItems(tab: Tab, actions: TitleTabMenuActions): ExplorerMenuItem[] {
  if (tab.sessionCount === 0 || (!actions.archive && !actions.delete)) return [];
  const many = tab.sessionCount > 1;
  const items: ExplorerMenuItem[] = [{ kind: "sep" }];
  if (actions.archive) {
    items.push({
      kind: "item",
      id: "archive",
      label: "Archive",
      description: many ? `All ${tab.sessionCount} conversations in this tab` : undefined,
    });
  }
  if (actions.delete) {
    items.push({
      kind: "item",
      id: "delete",
      label: "Delete",
      description: many ? `Permanently delete all ${tab.sessionCount} conversations in this tab` : undefined,
      danger: true,
    });
  }
  return items;
}

/** The menu a tab opens on right-click (`TitleBar.tsx` TitleTabMenu). */
export function titleTabMenuItems(
  tabs: readonly Tab[],
  tab: Tab,
  actions: TitleTabMenuActions,
): ExplorerMenuItem[] {
  const none = (action: TitleTabContextAction) => titleTabContextCloseIds(tabs, tab.id, action).length === 0;
  const items: ExplorerMenuItem[] = [
    { kind: "item", id: "close", label: "Close Tab", shortcut: `${MOD}W`, disabled: !titleTabClosable(tab, tabs.length) },
    { kind: "sep" },
    { kind: "item", id: "others", label: "Close Other Tabs", disabled: none("others") },
    { kind: "item", id: "right", label: "Close Tabs to the Right", disabled: none("right") },
    { kind: "item", id: "left", label: "Close Tabs to the Left", disabled: none("left") },
  ];
  if (actions.closeAll) {
    items.push({
      kind: "item",
      id: "all",
      label: "Close All Tabs",
      shortcut: `${MOD}${SHIFT}W`,
      disabled: !titleTabsCanCloseAll(tabs),
    });
  }
  return [...items, ...sessionMenuItems(tab, actions)];
}

/** The window's title: the active tab's file or project, then the project open here. */
export function windowTitle(activeTab: Tab | undefined, cwd: string): string {
  const activeName = activeTab ? (activeTab.files[0] ? basename(activeTab.files[0]) : activeTab.project) : "";
  const project = cwd ? basename(cwd) : "";
  if (activeName && project && activeName !== project) return `${activeName} — ${project} — Watchman`;
  if (project) return `${project} — Watchman`;
  return "Watchman";
}
