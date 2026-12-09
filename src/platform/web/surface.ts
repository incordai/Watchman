// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isWebClient } from "./mode";

/**
 * Where the app is drawn, and which of its entry points work there.
 *
 * "phone" is the web client (`mode.ts` `isWebClient`): the hosted phone app,
 * or a browser on the computer's network. It reaches the desktop only through
 * the bridge (`bridge.ts` ROUTES and LOCAL), so a button whose action needs a
 * command the bridge does not carry, or the desktop's own window, does nothing
 * there. The owner's rule (2026-10-27): on the phone, an icon, tab, button or
 * menu entry shows ONLY if it works there.
 *
 * Settings keep their own list in the same shape (`features/settings/model/
 * settings.ts`: each section's `phone` flag and PHONE_HIDDEN_SETTINGS); every
 * other entry point is in PHONE_ENTRIES below, read through `worksHere`,
 * `whereItWorks` and `itemsThatWorkHere`. An entry not listed works on both.
 */
export type AppSurface = "desktop" | "phone";

export function appSurface(): AppSurface {
  return isWebClient() ? "phone" : "desktop";
}

type Entry = {
  /** Shown on the phone. */
  phone: boolean;
  /** Why: what the action needs, and whether the bridge carries it. */
  reason: string;
};

/**
 * Every entry point the phone shows, by `<place>:<id>` (the place is the menu
 * or bar it sits in, so the same id in two menus can differ), with whether it
 * works on the phone and why.
 */
export const PHONE_ENTRIES = {
  // The footer (`app/mobile/PhoneFooter.tsx`).
  "footer:sessions": { phone: true, reason: "sessions.list / getTail are carried." },
  "footer:new-session": { phone: true, reason: "agents.spawn runs the agent on the desktop." },
  "footer:chat": { phone: true, reason: "Chat runs its agent on the desktop (chat.workspaceDir, agents.*)." },
  "footer:design": { phone: true, reason: "Design Studio runs through the desktop's memory engine and chat agent." },
  "footer:projects": { phone: true, reason: "projects.list is carried." },
  "footer:inbox": { phone: true, reason: "GitHub work items, threads and PR checks are carried." },
  "footer:automations": {
    phone: true,
    reason: "The page lists the engine's built-ins (Background jobs, Proxy, Auditor), read through the desktop's memory engine.",
  },
  "footer:explorer": { phone: true, reason: "files.list / files.read are carried." },
  "footer:changes": { phone: true, reason: "git.diff* / git.history are carried (its write actions are listed below)." },
  "footer:terminal": { phone: false, reason: "A terminal belongs on the computer (the owner, 2026-10-27); pty_status is not carried." },
  "footer:memory": { phone: true, reason: "The memory engine, reached through the desktop." },
  "footer:notes": { phone: true, reason: "notes.* are carried." },
  "footer:network": { phone: true, reason: "The memory engine, reached through the desktop." },
  "footer:search": { phone: false, reason: "Project search runs on the computer (search_project, not carried)." },
  "footer:settings": { phone: true, reason: "Shows only the settings that work there (settings.ts)." },
  "footer:alerts": { phone: true, reason: "The phone's own notification tray." },
  "footer:workers": {
    phone: true,
    reason: "sessions.list (Watchman's sessions at work) and the engine's live agent feed (terminal agents) are carried.",
  },
  // The workspace's buttons (`app/shell/TitleBarControls.tsx` WorkspaceTitleActions, title bar).
  "workspace:notes": { phone: true, reason: "notes.* are carried." },
  "workspace:browser": { phone: false, reason: "Opens a browser window on the computer (a webview, not carried)." },
  "workspace:agent-terminal": { phone: false, reason: "An agent in a terminal tab is refused by the bridge (pty_spawn with an agent)." },
  "workspace:new-terminal": { phone: false, reason: "A terminal belongs on the computer (the owner, 2026-10-27)." },
  "workspace:go-to-file": { phone: true, reason: "files.projectFiles is carried." },
  "workspace:new-session": { phone: true, reason: "agents.spawn runs the agent on the desktop." },
  // Go to File's commands (`features/files/ui/FilePicker.tsx`).
  "picker:reload": { phone: true, reason: "Reloads the page." },
  "picker:open_browser": { phone: false, reason: "Opens a browser window on the computer." },
  "picker:new_agent_terminal": { phone: false, reason: "An agent in a terminal tab is refused by the bridge." },
  // The Explorer's file menu (`features/files/ui/FileTree.tsx`).
  "files:new-file": { phone: false, reason: "Writes on the computer (create_path, not carried)." },
  "files:new-folder": { phone: false, reason: "Writes on the computer (create_path, not carried)." },
  "files:cut": { phone: false, reason: "Moves files on the computer (move_path, not carried)." },
  "files:copy": { phone: false, reason: "Copies files on the computer's clipboard (copy_file_to_clipboard, not carried)." },
  "files:paste": { phone: false, reason: "Writes on the computer (copy_path / move_path, not carried)." },
  "files:duplicate": { phone: false, reason: "Writes on the computer (copy_path, not carried)." },
  "files:copy-path": { phone: true, reason: "The phone's own clipboard." },
  "files:copy-relative-path": { phone: true, reason: "The phone's own clipboard." },
  "files:rename": { phone: false, reason: "Writes on the computer (rename_path, not carried)." },
  "files:delete": { phone: false, reason: "Writes on the computer (delete_path, not carried)." },
  "files:open-terminal": { phone: false, reason: "A terminal belongs on the computer." },
  "files:reveal": { phone: false, reason: "Opens the computer's file manager (reveal_path, not carried)." },
  "files:find-in-project": { phone: false, reason: "Project search runs on the computer (search_project, not carried)." },
  // A file's editor (`features/files/ui/FileEditor.tsx`).
  "files:edit": { phone: false, reason: "Saving writes on the computer (write_text_file, not carried): read-only there." },
  // A file tab's and a file link's menus (`workspace/ui/SurfaceTabs.tsx`, `sessions/ui/AgentMarkdown.tsx`).
  "file-menu:open-default": { phone: false, reason: "Opens an app on the computer (open_path_with_default_app, not carried)." },
  "file-menu:reveal": { phone: false, reason: "Opens the computer's file manager (reveal_path, not carried)." },
  // A project's menu (`app/shell/useProjectMenu.tsx`).
  "project:background": { phone: false, reason: "Saves the image on the computer (save_project_chat_background, not carried)." },
  "project:reveal": { phone: false, reason: "Opens the computer's file manager (reveal_path, not carried)." },
  "project:external-editor": { phone: false, reason: "Opens an editor on the computer (open_in_external_editor, not carried)." },
  "project:notifications-settings": { phone: true, reason: "Opens Settings › Inbox, which is bridged on mobile." },
  // The composer's top-left upload menu (`features/sessions/ui/ComposerTopBar.tsx`).
  // On the phone app it opens the device's native file picker (`<input type="file">`)
  // and sends images and text/code documents inline in both Sessions and Chat.
  "composer:upload-file": {
    phone: true,
    reason: "Uses the browser file picker on mobile and sends images and text documents inline.",
  },
  // Settings' top bar (`features/settings/ui/SettingsView.tsx`).
  "settings:search": {
    phone: true,
    reason: "Mobile Settings now supports quick search across all bridged settings.",
  },
  // Changes (`source-control/ui/GitChangesPanel.tsx`): the commit box, stage,
  // unstage, discard, pull, sync, publish and PR.
  "changes:git-writes": {
    phone: false,
    reason: "git_commit / git_stage_* / git_discard_* / git_push / git_pull / git_sync / git_pr_create are not carried.",
  },
} as const satisfies Record<string, Entry>;

export type PhoneEntryId = keyof typeof PHONE_ENTRIES;

/** Whether entry point `id` is drawn on `surface`. */
export function worksHere(id: PhoneEntryId, surface: AppSurface = appSurface()): boolean {
  return surface === "desktop" || PHONE_ENTRIES[id].phone;
}

/** `handler` where entry point `id` works, else nothing: a button with no handler is left out. */
export function whereItWorks<T>(
  id: PhoneEntryId,
  handler: T | undefined,
  surface: AppSurface = appSurface(),
): T | undefined {
  return worksHere(id, surface) ? handler : undefined;
}

/**
 * The items of menu `place` that work on `surface`: an item whose
 * `<place>:<id>` is listed and not shown there is dropped, with a separator it
 * leaves at either end or doubled.
 */
export function itemsThatWorkHere<T extends { id?: string; kind?: string }>(
  place: string,
  items: readonly T[],
  surface: AppSurface = appSurface(),
): T[] {
  if (surface === "desktop") return [...items];
  const kept = items.filter((item) => {
    if (item.id == null) return true;
    const entry = (PHONE_ENTRIES as Record<string, Entry>)[`${place}:${item.id}`];
    return entry ? entry.phone : true;
  });
  const tidy: T[] = [];
  for (const item of kept) {
    const isSep = item.kind === "sep";
    if (isSep && (tidy.length === 0 || tidy[tidy.length - 1]!.kind === "sep")) continue;
    tidy.push(item);
  }
  if (tidy[tidy.length - 1]?.kind === "sep") tidy.pop();
  return tidy;
}
