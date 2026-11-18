// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ExplorerMenuItem } from "../../features/files/ui/ExplorerMenu";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { folderContaining, type SessionFolder } from "../../features/sessions/model/sessionFolders";
import { formatReminderTime, reminderTime } from "../../features/sessions/model/sessionReminders";
import { sessionReminderPresets } from "../../features/sessions/ui/sessionReminderPresets";

/*
 * The session sidebar's right-click menu (`Sidebar.tsx`): what it offers for
 * the sessions it acts on — the clicked one, or every selected one with it
 * (`sessionSelection.ts` orderedSessionActionIds) — and what each pick does.
 */

/** Which of the menu's actions the sidebar was given. */
export type SessionMenuAbilities = {
  cancelReminders: boolean;
  setReminders: boolean;
  pin: boolean;
  rename: boolean;
  link: boolean;
  archive: boolean;
  delete: boolean;
};

/** The sessions a menu acts on, and what the pick needs to know about them. */
export type SessionMenuTarget = {
  /** The clicked session. */
  sessionId: string;
  ids: string[];
  sessions: SessionSummary[];
  folders: SessionFolder[];
  /** The distinct times of the reminders these sessions have. */
  reminderTimes: number[];
};

export function allPinned(target: SessionMenuTarget): boolean {
  return target.sessions.length > 0 && target.sessions.every((session) => session.pinned);
}

export function allArchived(target: SessionMenuTarget): boolean {
  return target.sessions.length > 0 && target.sessions.every((session) => session.archived);
}

/** One session can leave its folder; several can when any of them is in one. */
function canRemoveFromFolders(target: SessionMenuTarget): boolean {
  if (target.ids.length === 1) return Boolean(folderContaining(target.folders, target.ids[0]));
  return target.ids.some((id) => target.folders.some((folder) => folder.sessionIds.includes(id)));
}

type MenuItem = Extract<ExplorerMenuItem, { kind: "item" }>;

const item = (id: string, label: string, extra: Partial<Omit<MenuItem, "kind" | "id" | "label">> = {}): MenuItem => ({
  kind: "item",
  id,
  label,
  ...extra,
});
const SEP: ExplorerMenuItem = { kind: "sep" };

function reminderCancelItems(target: SessionMenuTarget, can: SessionMenuAbilities): ExplorerMenuItem[] {
  if (!can.cancelReminders || target.reminderTimes.length === 0) return [];
  const times = target.reminderTimes;
  return [
    item("reminder:cancel", "Cancel reminder", {
      description: times.length === 1 ? formatReminderTime(times[0]) : "Multiple reminder times",
    }),
    SEP,
  ];
}

/** Rename, copy an id and link GitHub work: one session at a time. */
function singleSessionItems(target: SessionMenuTarget, can: SessionMenuAbilities): ExplorerMenuItem[] {
  if (target.ids.length > 1) return [];
  const session = target.sessions[0];
  const items: ExplorerMenuItem[] = [];
  if (can.rename) items.push(item("rename", "Rename", { shortcut: "F2" }));
  items.push(
    item("copy-session-id", "Copy session ID", {
      submenu: [
        item("copy-harness-session-id", "Harness session ID", { disabled: !session?.providerSessionId }),
        item("copy-watchman-session-id", "Watchman session ID"),
      ],
    }),
  );
  if (can.link) {
    items.push(item("link-work-item", session?.linkedWorkItem ? "Edit GitHub issue or PR link…" : "Link GitHub issue or PR…"));
  }
  return items;
}

function folderItems(target: SessionMenuTarget): ExplorerMenuItem[] {
  const items: ExplorerMenuItem[] = [SEP, item("folder-new", "New folder")];
  if (target.folders.length > 0) items.push(SEP);
  for (const folder of target.folders) {
    items.push(
      item(`folder-add:${folder.id}`, `Add to ${folder.name}`, {
        checked: target.ids.length > 0 && target.ids.every((id) => folder.sessionIds.includes(id)),
      }),
    );
  }
  if (canRemoveFromFolders(target)) {
    items.push(item("folder-remove", target.ids.length > 1 ? "Remove from folders" : "Remove from folder"));
  }
  return items;
}

function archiveDeleteItems(target: SessionMenuTarget, can: SessionMenuAbilities): ExplorerMenuItem[] {
  if (!can.archive && !can.delete) return [];
  const items: ExplorerMenuItem[] = [SEP];
  if (can.archive) items.push(item("archive", allArchived(target) ? "Unarchive" : "Archive"));
  if (can.delete) items.push(item("delete", "Delete", { shortcut: "⌫", danger: true }));
  return items;
}

/** The session menu, in its fixed order. */
export function sessionMenuItems(target: SessionMenuTarget, can: SessionMenuAbilities): ExplorerMenuItem[] {
  return [
    ...reminderCancelItems(target, can),
    ...(can.pin ? [item("pin", allPinned(target) ? "Unpin" : "Pin")] : []),
    ...singleSessionItems(target, can),
    item("reminder", "Remind me", { disabled: !can.setReminders, submenu: sessionReminderPresets() }),
    ...folderItems(target),
    ...archiveDeleteItems(target, can),
  ];
}

/** What the menu's picks do; the sidebar supplies each. */
export type SessionMenuOps = {
  cancelReminders: (ids: string[]) => void;
  setReminders: (ids: string[], dueAt: number) => void;
  pin: (ids: string[], pinned: boolean) => void;
  rename: (sessionId: string) => void;
  copy: (value: string) => void;
  link: (session: SessionSummary | null) => void;
  newFolder: (ids: string[]) => void;
  addToFolder: (folderId: string, ids: string[]) => void;
  removeFromFolders: (ids: string[]) => void;
  archive: (ids: string[], archived: boolean) => void;
  delete: (ids: string[]) => void;
};

/** Run the picked item `id` on the menu's sessions. */
export function pickSessionMenuItem(id: string, target: SessionMenuTarget, ops: SessionMenuOps): void {
  const { ids, sessionId } = target;
  const exact: Record<string, () => void> = {
    "reminder:cancel": () => ops.cancelReminders(ids),
    pin: () => ops.pin(ids, !allPinned(target)),
    rename: () => ops.rename(sessionId),
    "copy-harness-session-id": () => {
      const provider = target.sessions[0]?.providerSessionId;
      if (provider) ops.copy(provider);
    },
    "copy-watchman-session-id": () => ops.copy(sessionId),
    "link-work-item": () => ops.link(target.sessions[0] ?? null),
    "folder-new": () => ops.newFolder(ids),
    "folder-remove": () => ops.removeFromFolders(ids),
    archive: () => ops.archive(ids, !allArchived(target)),
    delete: () => ops.delete(ids),
  };
  const run = exact[id];
  if (run) {
    run();
    return;
  }
  if (id.startsWith("reminder:")) {
    const dueAt = reminderTime(id);
    if (dueAt != null) ops.setReminders(ids, dueAt);
    return;
  }
  if (id.startsWith("folder-add:")) ops.addToFolder(id.slice("folder-add:".length), ids);
}
