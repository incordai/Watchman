// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ChatState } from "../chat/model/chatStore";
import { looksLikeProject } from "../projects/model/recents";
import type { Note } from "./notes";

/*
 * Where a note is kept in memory: where it was made (the owner, 2026-11-02).
 * A note made in a code session is kept in its project's memory, the way the
 * session keeps its turns there; one made from the Chat tab is kept in a chat
 * group's memory (Personal, Office, …, `chat/model/chatGroups.ts`). The
 * owner can move it in the note editor (`ui/NotePlacePicker.tsx`).
 *
 * The note's `chatGroup` names its group; without one it is kept in its
 * project (`sourceCwd`), and without that in Personal, which is also where
 * every note saved before places existed stays. A group that was removed
 * from the Chat window sends its notes to Personal, as it does its chats
 * (`chatStore.ts` removeWorkspace).
 *
 * Read by `noteMemory.ts` (where to save, and whether a note moved) and by
 * the note editor's place picker.
 */

export type NotePlace =
  | { kind: "personal" }
  | { kind: "group"; id: string }
  | { kind: "project"; cwd: string };

/** Where `note` is kept, given the Chat window's groups (`chat`). */
export function notePlace(
  note: Pick<Note, "chatGroup" | "sourceCwd">,
  chat: Pick<ChatState, "workspaces">,
): NotePlace {
  if (note.chatGroup) {
    const personal = chat.workspaces[0]?.id;
    const known = chat.workspaces.some((w) => w.id === note.chatGroup);
    return known && note.chatGroup !== personal ? { kind: "group", id: note.chatGroup } : { kind: "personal" };
  }
  if (note.sourceCwd && looksLikeProject(note.sourceCwd)) return { kind: "project", cwd: note.sourceCwd };
  return { kind: "personal" };
}

/** A place as one string, kept with each note memory holds, so a move is seen without asking the engine. */
export function placeKey(place: NotePlace): string {
  switch (place.kind) {
    case "personal":
      return "personal";
    case "group":
      return `group:${place.id}`;
    case "project":
      return `project:${place.cwd}`;
  }
}
