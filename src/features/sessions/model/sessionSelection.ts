// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

export function toggleSessionSelection(
  selected: ReadonlySet<string>,
  sessionId: string,
): Set<string> {
  const next = new Set(selected);
  if (next.has(sessionId)) next.delete(sessionId);
  else next.add(sessionId);
  return next;
}

export function orderedSessionActionIds(
  clickedSessionId: string,
  selected: ReadonlySet<string>,
  orderedSessionIds: readonly string[],
): string[] {
  if (!selected.has(clickedSessionId) || selected.size <= 1) {
    return [clickedSessionId];
  }
  const ordered = orderedSessionIds.filter((id) => selected.has(id));
  return ordered.length > 0 ? ordered : [clickedSessionId];
}

export function pruneSessionSelection(
  selected: ReadonlySet<string>,
  availableSessionIds: ReadonlySet<string>,
): Set<string> {
  const next = new Set(
    [...selected].filter((sessionId) => availableSessionIds.has(sessionId)),
  );
  if (next.size !== selected.size) return next;
  for (const sessionId of next) {
    if (!selected.has(sessionId)) return next;
  }
  return selected as Set<string>;
}
