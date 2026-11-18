// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Note } from "../notes";

// Keep pending saves ordered across editor unmounts and reopened notes.
const noteSaveQueues = new Map<
  string,
  { pending: Promise<void>; saved?: Note }
>();

/**
 * Runs `save` for note `id` after every save already queued for it, handing it
 * the note the last queued save returned (a reopened editor's note may be
 * older). The queue is dropped once its last save settles.
 * Called by `useNoteSave` (saveNow and the Delete button's remove); calls `save`.
 */
export function enqueueNoteSave(
  id: string,
  save: (latest?: Note) => void | Promise<Note | void>,
) {
  const queue = noteSaveQueues.get(id) ?? { pending: Promise.resolve() };
  const persist = async () => {
    const saved = await save(queue.saved);
    if (saved) queue.saved = saved;
  };
  const pending = queue.pending.then(persist, persist).finally(() => {
    if (queue.pending === pending) noteSaveQueues.delete(id);
  });
  queue.pending = pending;
  noteSaveQueues.set(id, queue);
  return pending;
}
