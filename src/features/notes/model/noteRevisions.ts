// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Immutable Page / Note Revision History (PenEcho-style version snapshots)
 *
 * Stores deduplicated, bounded snapshots per note id in localStorage so users can
 * inspect line deltas and safely restore any prior version without ever losing work.
 */

export interface NoteRevision {
  id: string;
  title: string;
  body: string;
  savedAt: number;
  label?: string;
}

const STORAGE_PREFIX = "watchman.note.revisions.v1:";
const MAX_REVISIONS = 25;

type Kv = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): Kv | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function listNoteRevisions(noteId: string, storage: Kv | null = defaultStorage()): NoteRevision[] {
  if (!storage || !noteId) return [];
  try {
    const raw = storage.getItem(`${STORAGE_PREFIX}${noteId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is NoteRevision =>
        Boolean(r && typeof r === "object" && typeof r.id === "string" && typeof r.body === "string"),
    );
  } catch {
    return [];
  }
}

/**
 * Record an immutable snapshot when content differs from the most recent snapshot.
 * Keeps up to `MAX_REVISIONS` newest snapshots.
 */
export function recordNoteRevision(
  noteId: string,
  title: string,
  body: string,
  label?: string,
  storage: Kv | null = defaultStorage(),
  nowMs = Date.now(),
): NoteRevision[] {
  const existing = listNoteRevisions(noteId, storage);
  if (!body.trim() && !title.trim()) return existing;
  const latest = existing[0];
  if (latest && latest.title === title && latest.body === body) {
    return existing;
  }
  const snap: NoteRevision = {
    id: `rev-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    body,
    savedAt: nowMs,
    ...(label ? { label } : {}),
  };
  const next = [snap, ...existing].slice(0, MAX_REVISIONS);
  try {
    storage?.setItem(`${STORAGE_PREFIX}${noteId}`, JSON.stringify(next));
  } catch {
    // Quota full: keep the 5 most recent snapshots.
    try {
      storage?.setItem(`${STORAGE_PREFIX}${noteId}`, JSON.stringify(next.slice(0, 5)));
    } catch {
      // Storage unavailable
    }
  }
  return next;
}

/** Count added and removed lines between an older snapshot and the current body. */
export function revisionLineDelta(prevBody: string, nextBody: string): { added: number; removed: number } {
  const a = prevBody.split(/\r?\n/);
  const b = nextBody.split(/\r?\n/);
  const freqA = new Map<string, number>();
  for (const line of a) freqA.set(line, (freqA.get(line) ?? 0) + 1);
  let matched = 0;
  for (const line of b) {
    const c = freqA.get(line) ?? 0;
    if (c > 0) {
      matched++;
      freqA.set(line, c - 1);
    }
  }
  return {
    added: Math.max(0, b.length - matched),
    removed: Math.max(0, a.length - matched),
  };
}
