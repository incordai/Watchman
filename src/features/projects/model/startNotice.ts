// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { projectFolderKind, type FolderKind } from "../../../platform/tauri/fs";
import { projectName } from "../../../shared/lib/paths";
import { reportInfo } from "../../notifications/model/errorNotices";
import { refusedPlace } from "./projectPlaces";

/*
 * TELLING THE OWNER WHAT IS HAPPENING (the owner, 2026-11-12), so they know
 * whether what they are doing is right: when they add a folder as a project, and
 * in the notice stack (bottom right, never in the chat) when a session starts.
 * Watchman tells the agent nothing about it: the engine's guard does. Plain
 * words, never a blocking
 * dialog (a refused folder is the one place a choice is needed:
 * `NewProjectDialog.tsx`).
 *
 *   - A drive's top, the home folder, Desktop, Downloads, Documents and the like
 *     are never ADDED as a project; a session may still start there, as a new
 *     project's start that confirms where to work first.
 *   - A folder with no code of its own is a new project (docs and a layout before
 *     any code, the engine's gate); one with code is an existing project.
 */

export type { FolderKind };

/**
 * What `folder` is: refused (by the text of its path, else as the disk has it),
 * new, or existing. Null where the app's own side can't be asked (a test, a
 * phone) and the text of the path says nothing: no notice then.
 */
export async function folderKind(folder: string): Promise<FolderKind | null> {
  const why = refusedPlace(folder);
  if (why) return { kind: "refused", why };
  try {
    return await projectFolderKind(folder);
  } catch {
    return null;
  }
}

const NEW_PROJECT_STEPS =
  "the agent will ask you about it, write the docs and propose a folder layout before any code";

/** The one short notice when a session starts in `folder`. */
export function startNoticeText(kind: FolderKind, folder: string): string {
  switch (kind.kind) {
    case "new":
      return `Starting a new project here: ${NEW_PROJECT_STEPS}.`;
    case "existing":
      return `Working in the existing project ${projectName(folder)}.`;
    case "refused":
      return `Starting in ${kind.why}: the agent will confirm where to work first.`;
  }
}

/** The card shown when `folder` is added as a project, or null for a folder that is not added. */
export function addNotice(kind: FolderKind, folder: string): { title: string; detail: string } | null {
  const name = projectName(folder);
  switch (kind.kind) {
    case "new":
      return {
        title: `${name} starts as a new project`,
        detail: `It has no code yet: ${NEW_PROJECT_STEPS}.`,
      };
    case "existing":
      return {
        title: `${name} added`,
        detail: "It already has code, so it is added as an existing project.",
      };
    case "refused":
      return null;
  }
}

/** Why a refused folder won't be added, and the way on. */
export function refusedText(folder: string, why: string): string {
  return `${folder} is ${why}, so it won't be added as a project: everything in it would become one. A project needs a folder of its own. You can start a new project here (the agent asks about it and confirms where to work first), or open a project that is in a folder inside it.`;
}

export type PickedFolders = {
  /** Folders that can be projects, each with what it is (null: unknown). */
  accepted: { folder: string; kind: FolderKind | null }[];
  /** Folders that never can, with why. */
  refused: { folder: string; why: string }[];
};

/** Sorts the folders the owner picked: which are added, and which are refused with why. */
export async function sortPicked(
  folders: readonly string[],
  kindOf: (folder: string) => Promise<FolderKind | null> = folderKind,
): Promise<PickedFolders> {
  const sorted: PickedFolders = { accepted: [], refused: [] };
  for (const folder of folders) {
    const kind = await kindOf(folder);
    if (kind?.kind === "refused") sorted.refused.push({ folder, why: kind.why });
    else sorted.accepted.push({ folder, kind });
  }
  return sorted;
}

/** Sessions that already showed their start line: once per session, and never for a conversation under way. */
const shown = new Set<string>();

/** True once per session, and only while the agent has not answered yet. */
export function startLineDue(sessionId: string, hasAgentAnswered: boolean): boolean {
  if (hasAgentAnswered || shown.has(sessionId)) return false;
  shown.add(sessionId);
  return true;
}

/**
 * Says what the session's start is, once, as a card in the notice stack at the
 * bottom right (`reportInfo`, like every other notice), never as a line in the
 * chat (the owner, 2026-11-12). True when the card was raised. `current` is
 * asked after the folder is read, so a turn replaced meanwhile raises none.
 */
export async function announceStart(
  sessionId: string,
  folder: string,
  hasAgentAnswered: boolean,
  kindOf: (folder: string) => Promise<FolderKind | null> = folderKind,
  current: () => boolean = () => true,
): Promise<boolean> {
  if (!startLineDue(sessionId, hasAgentAnswered)) return false;
  const kind = await kindOf(folder);
  if (!kind || !current()) return false;
  reportInfo(`session-start:${sessionId}`, startNoticeText(kind, folder));
  return true;
}

/** For tests only. */
export function resetStartLinesForTests(): void {
  shown.clear();
}
