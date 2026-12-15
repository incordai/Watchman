// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isWebClient } from "../../../platform/web/mode";
import { permissionsStatus, type PermissionEntry, type PermissionKind } from "../../permissions/model/permissions";

/**
 * Permissions strictly required before Watchman Live (Uma Live or Team Live)
 * can start on Desktop. Live will NEVER start while either is missing.
 */
export const REQUIRED_LIVE_PERMISSIONS: readonly PermissionKind[] = ["accessibility", "screen_recording"];

/** All permissions surfaced in the pre-Live permission gate (required first, media helpers below). */
export const LIVE_GATE_PERMISSION_KINDS: readonly PermissionKind[] = [
  "accessibility",
  "screen_recording",
  "camera",
  "microphone",
];

/** True when a permission is granted or not enforced by the current OS (e.g. Windows/Linux). */
export function isLivePermissionSatisfied(entry: PermissionEntry | undefined): boolean {
  if (!entry) return false;
  return entry.state === "granted" || entry.state === "not_needed";
}

/** Returns required Live permissions (`accessibility`, `screen_recording`) that are still missing. */
export function missingRequiredLivePermissions(entries: readonly PermissionEntry[]): PermissionEntry[] {
  const byKind = new Map(entries.map((e) => [e.kind, e]));
  const missing: PermissionEntry[] = [];
  for (const kind of REQUIRED_LIVE_PERMISSIONS) {
    const entry = byKind.get(kind);
    if (!entry) {
      missing.push({ kind, state: "not_determined", next: "prompt", note: null });
    } else if (!isLivePermissionSatisfied(entry)) {
      missing.push(entry);
    }
  }
  return missing;
}

/** True only when both Accessibility and Screen Recording are granted (or not needed on this OS). */
export function canStartLiveSession(entries: readonly PermissionEntry[]): boolean {
  return missingRequiredLivePermissions(entries).length === 0;
}

/** Filters OS permission entries down to the Live gate rows in display order. */
export function selectLiveGateEntries(entries: readonly PermissionEntry[]): PermissionEntry[] {
  const byKind = new Map(entries.map((e) => [e.kind, e]));
  const ordered: PermissionEntry[] = [];
  for (const kind of LIVE_GATE_PERMISSION_KINDS) {
    const found = byKind.get(kind);
    if (found) ordered.push(found);
  }
  return ordered;
}

export interface LivePermissionCheck {
  allowed: boolean;
  entries: PermissionEntry[];
  missing: PermissionEntry[];
}

/** Checks OS permissions before starting Watchman Live. On Mobile PWA, browser media prompts apply instead. */
export async function checkLivePermissions(): Promise<LivePermissionCheck> {
  if (isWebClient()) {
    return { allowed: true, entries: [], missing: [] };
  }
  try {
    const entries = await permissionsStatus();
    const missing = missingRequiredLivePermissions(entries);
    return {
      allowed: missing.length === 0,
      entries,
      missing,
    };
  } catch {
    const fallback: PermissionEntry[] = REQUIRED_LIVE_PERMISSIONS.map((kind) => ({
      kind,
      state: "unknown",
      next: "open_settings",
      note: null,
    }));
    return { allowed: false, entries: fallback, missing: fallback };
  }
}
