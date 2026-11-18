// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { Attachment, Session } from "./session";

/**
 * Keep the files pasted into a turn in the conversation's own folder
 * (`session_files.rs`), so they outlive a restart and go when the
 * conversation is deleted. An image pasted from the clipboard, held only in
 * memory, is written there (`session_attachment_write`); a pasted file
 * staged in the temp folder by `write_attachment` is moved there
 * (`session_attachment_adopt`, which hands back any other path, such as a
 * file attached from disk, as it is). Called by `useSubmitSession` before a
 * turn's attachments go to the agent. A file that cannot be kept (the phone,
 * which has no such command, or a full disk) is sent as it was. Resolves to
 * `files` itself when nothing moved.
 */
export async function keepSessionAttachments(
  sessionId: string,
  files: Attachment[],
): Promise<Attachment[]> {
  let changed = false;
  const kept = await Promise.all(
    files.map(async (file) => {
      const path = await keptPath(sessionId, file);
      if (!path || path === file.path) return file;
      changed = true;
      return { ...file, path };
    }),
  );
  return changed ? kept : files;
}

/** Where `file` is kept, or null when it stays as it is. Called by `keepSessionAttachments`. */
async function keptPath(sessionId: string, file: Attachment): Promise<string | null> {
  try {
    if (file.path) {
      return await invoke<string>("session_attachment_adopt", {
        sessionId,
        path: file.path,
      });
    }
    if (file.data) {
      return await invoke<string>("session_attachment_write", {
        sessionId,
        name: file.name,
        data: file.data,
      });
    }
  } catch (error) {
    console.debug("[watchman] keep pasted file", error);
  }
  return null;
}

/**
 * The session with its transcript's attachments pointing at where they are
 * now kept (matched by attachment id), so the saved transcript keeps them.
 * Called by `useSubmitSession` with `keepSessionAttachments`' result; the
 * same session when nothing changed.
 */
export function withKeptAttachments(
  session: Session,
  kept: readonly Attachment[],
): Session {
  const paths = new Map(
    kept.flatMap((file) => (file.path ? [[file.id, file.path] as const] : [])),
  );
  let changed = false;
  const blocks = session.blocks.map((block) => {
    if (!block.attachments?.some((file) => paths.has(file.id) && file.path !== paths.get(file.id)))
      return block;
    changed = true;
    return {
      ...block,
      attachments: block.attachments.map((file) => {
        const path = paths.get(file.id);
        return path && path !== file.path ? { ...file, path } : file;
      }),
    };
  });
  return changed ? { ...session, blocks } : session;
}

/**
 * Keep a turn's pasted files (`keepSessionAttachments`) and point the
 * session's transcript at them (`withKeptAttachments`); resolves to the
 * attachments to send. Called by `useSubmitSession` for a new turn and for a
 * message steered into a running one.
 */
export async function keepTurnAttachments(
  sessionId: string,
  files: Attachment[],
  setSessions: (update: (prev: Session[]) => Session[]) => void,
): Promise<Attachment[]> {
  const kept = await keepSessionAttachments(sessionId, files);
  if (kept !== files) {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId ? withKeptAttachments(session, kept) : session,
      ),
    );
  }
  return kept;
}
