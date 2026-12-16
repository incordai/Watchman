// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * What the system makes a person allow before Watchman can use the microphone,
 * work other apps, or see the screen: the window's side of
 * `src-tauri/src/permissions.rs`. That file reads each state and does the ask
 * (the system's own prompt the first time, the exact Settings page after);
 * this one names them for the person, and decides what "Enable all" does and
 * when a relaunch is worth offering.
 *
 * Shown in Settings › Permissions (`ui/PermissionsPage.tsx`) and, once, in the
 * first-run sheet (`ui/PermissionSetup.tsx`). Both poll about once a second
 * while open (`ui/usePermissions.ts`), so a switch flipped in System Settings
 * shows at once.
 */

/** The names `permissions.rs` sends and takes (its `Kind`, snake_case). */
export type PermissionKind =
  | "accessibility"
  | "screen_recording"
  | "microphone"
  | "camera"
  | "automation"
  | "calendar"
  | "contacts"
  | "photos"
  | "documents"
  | "location"
  | "weather";

/** Its `State`. "not_needed" is a permission this system has no switch for. */
export type PermissionState = "granted" | "denied" | "not_determined" | "not_needed" | "unknown";

/** Its `Step`: what the button does now. */
export type PermissionStep = "prompt" | "open_settings" | "none";

export type PermissionEntry = {
  kind: PermissionKind;
  state: PermissionState;
  next: PermissionStep;
  /** A fact about this system worth showing under the row (Windows: administrator windows). */
  note: string | null;
};

export type PermissionOutcome = { did: PermissionStep; entry: PermissionEntry };

export function permissionsStatus(): Promise<PermissionEntry[]> {
  return invoke<PermissionEntry[]>("permissions_status");
}

export function requestPermission(kind: PermissionKind): Promise<PermissionOutcome> {
  return invoke<PermissionOutcome>("permission_request", { kind });
}

export function openPermissionSettings(kind: PermissionKind): Promise<void> {
  return invoke<void>("permission_open_settings", { kind });
}

/** Permissions required before starting chat, coding, or Orchestrator so the OS never interrupts mid-session. */
export const REQUIRED_PERMISSION_KINDS: readonly PermissionKind[] = ["documents", "microphone"];

/** Whether a permission is tagged Required (vs Optional). */
export function isRequiredPermission(kind: PermissionKind): boolean {
  return REQUIRED_PERMISSION_KINDS.includes(kind);
}

/** Order Required permissions first, then Optional, preserving each group's relative order. */
export function sortPermissions(entries: readonly PermissionEntry[]): PermissionEntry[] {
  const required = entries.filter((e) => isRequiredPermission(e.kind));
  const optional = entries.filter((e) => !isRequiredPermission(e.kind));
  return [...required, ...optional];
}

/** What each row is called, and what it is for. */
export const PERMISSION_COPY: Record<PermissionKind, { title: string; why: string }> = {
  documents: {
    title: "Project Folders & Files",
    why: "Needed for coding, Orchestrator, and memory across Desktop, Documents, and Downloads.",
  },
  microphone: {
    title: "Microphone",
    why: "Needed for voice chat and dictation so the OS does not prompt you mid-conversation.",
  },
  camera: {
    title: "Camera",
    why: "Lets you turn on video during Team Live and Uma Live calls.",
  },
  accessibility: {
    title: "Accessibility",
    why: "Lets an agent read and click the controls of other apps for you.",
  },
  screen_recording: {
    title: "Screen Recording",
    why: "Lets an agent see your screen (not needed for coding or Orchestrator). Takes effect after Watchman relaunches.",
  },
  automation: {
    title: "Automation (System Events)",
    why: "Lets an agent control apps such as Finder through System Events.",
  },
  calendar: {
    title: "Calendar",
    why: "Lets the assistant check your schedule and book events you approve (Apple Calendar on Mac, Windows Calendar on Windows).",
  },
  contacts: {
    title: "Contacts",
    why: "Lets the assistant recognize known people and addresses locally without exposing raw details to cloud AI.",
  },
  photos: {
    title: "Gallery & Photos",
    why: "Lets the assistant attach or edit images from your gallery when you ask to post or design.",
  },
  location: {
    title: "Location (Geo)",
    why: "Lets Watchman use your local region for timezone and local context (not needed for coding or Orchestrator).",
  },
  weather: {
    title: "Weather & Local Context",
    why: "Lets the assistant include live local weather and time updates in your daily brief and chat.",
  },
};

/** The row's button text, or nothing where nothing is left to do. */
export function allowLabel(entry: PermissionEntry): string | null {
  if (entry.next === "prompt") return "Allow";
  if (entry.next === "open_settings") return "Open Settings";
  return null;
}

/** How the row's state reads. */
export function stateLabel(state: PermissionState): string {
  switch (state) {
    case "granted":
      return "On";
    case "denied":
      return "Blocked";
    case "not_determined":
      return "Not asked yet";
    case "not_needed":
      return "Not needed here";
    case "unknown":
      return "Unknown";
  }
}

/**
 * Something is still for the person to decide: asked and refused, or never
 * asked. "unknown" is not counted: a state the system would not report is not
 * a reason to open a sheet, and a refusal that cannot be read cannot be fixed.
 */
export function needsAttention(entries: readonly PermissionEntry[]): boolean {
  return entries.some((e) => e.state === "not_determined" || e.state === "denied");
}

/** Required permissions still waiting on approval (`not_determined` or `denied`). */
export function missingRequiredPermissions(entries: readonly PermissionEntry[]): PermissionEntry[] {
  return entries.filter(
    (e) => isRequiredPermission(e.kind) && (e.state === "not_determined" || e.state === "denied"),
  );
}

/** True when any Required permission still needs approval before chat/coding begins. */
export function hasMissingRequired(entries: readonly PermissionEntry[]): boolean {
  return missingRequiredPermissions(entries).length > 0;
}

/**
 * Whether the unified startup Permissions gate should open:
 * - ALWAYS when any Required permission is missing (even if previously closed),
 * - On first launch after install whenever any permission still needs attention.
 */
export function shouldOpenPermissionSetup(
  entries: readonly PermissionEntry[],
  closedBefore: boolean,
): boolean {
  if (hasMissingRequired(entries)) return true;
  return !closedBefore && needsAttention(entries);
}

/**
 * The permissions "Enable all" acts on, in list order: every one the system
 * will still ask about (each shows its own prompt), then at most one that is
 * refused (its Settings page). Several pages opened one after another would
 * leave only the last in front, so the rest wait for the next click.
 */
export function enableAllPlan(entries: readonly PermissionEntry[]): PermissionKind[] {
  const ordered = sortPermissions(entries);
  const prompts = ordered.filter((e) => e.next === "prompt").map((e) => e.kind);
  const refused = ordered.find((e) => e.next === "open_settings" && e.state === "denied");
  return refused ? [...prompts, refused.kind] : prompts;
}

/** Only the Required permissions still waiting for approval. */
export function enableRequiredPlan(entries: readonly PermissionEntry[]): PermissionKind[] {
  return enableAllPlan(entries.filter((e) => isRequiredPermission(e.kind)));
}

/**
 * A fresh read, with a state the system would not report this time ("unknown":
 * a probe that timed out, or one still waiting on a prompt) replaced by what
 * was known before, so a row does not flicker while a prompt is up.
 */
export function mergeKnown(
  previous: readonly PermissionEntry[] | null,
  fresh: readonly PermissionEntry[],
): PermissionEntry[] {
  if (!Array.isArray(fresh)) return previous ? [...previous] : [];
  return fresh.map((entry) => {
    if (entry.state !== "unknown") return entry;
    const before = previous?.find((p) => p.kind === entry.kind);
    return before && before.state !== "unknown" ? before : entry;
  });
}

/**
 * Screen Recording was off when the list first opened and is on now: macOS
 * applies that grant only to a program started after it, so a relaunch is
 * offered. A grant that was already there needs none.
 */
export function relaunchWorthOffering(
  first: readonly PermissionEntry[] | null,
  now: readonly PermissionEntry[],
): boolean {
  const at = (list: readonly PermissionEntry[] | null) =>
    list?.find((e) => e.kind === "screen_recording")?.state;
  const before = at(first);
  return before !== undefined && before !== "granted" && before !== "not_needed" && at(now) === "granted";
}
