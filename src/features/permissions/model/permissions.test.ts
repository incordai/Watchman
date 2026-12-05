// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  allowLabel,
  enableAllPlan,
  enableRequiredPlan,
  hasMissingRequired,
  isRequiredPermission,
  mergeKnown,
  needsAttention,
  openPermissionSettings,
  permissionsStatus,
  relaunchWorthOffering,
  requestPermission,
  shouldOpenPermissionSetup,
  sortPermissions,
  stateLabel,
  type PermissionEntry,
  type PermissionKind,
  type PermissionState,
  type PermissionStep,
} from "./permissions";

function entry(kind: PermissionKind, state: PermissionState, next: PermissionStep): PermissionEntry {
  return { kind, state, next, note: null };
}

describe("the commands", () => {
  beforeEach(() => invoke.mockReset());

  it("reads the list, asks, and opens a page by the names the desktop takes", async () => {
    invoke.mockResolvedValue([]);
    await permissionsStatus();
    await requestPermission("screen_recording");
    await openPermissionSettings("microphone");
    expect(invoke.mock.calls).toEqual([
      ["permissions_status"],
      ["permission_request", { kind: "screen_recording" }],
      ["permission_open_settings", { kind: "microphone" }],
    ]);
  });
});

describe("what a row says and its button does", () => {
  it("labels a first ask Allow and a later one with the page it opens", () => {
    expect(allowLabel(entry("microphone", "not_determined", "prompt"))).toBe("Allow");
    expect(allowLabel(entry("microphone", "denied", "open_settings"))).toBe("Open Settings");
    expect(allowLabel(entry("microphone", "granted", "none"))).toBeNull();
    expect(allowLabel(entry("accessibility", "not_needed", "none"))).toBeNull();
  });

  it("names every state", () => {
    const states: PermissionState[] = ["granted", "denied", "not_determined", "not_needed", "unknown"];
    expect(states.map(stateLabel)).toEqual(["On", "Blocked", "Not asked yet", "Not needed here", "Unknown"]);
  });
});

describe("when the first-run sheet is worth showing", () => {
  it("shows for a permission never asked or refused", () => {
    expect(needsAttention([entry("microphone", "not_determined", "prompt")])).toBe(true);
    expect(needsAttention([entry("microphone", "granted", "none"), entry("automation", "denied", "open_settings")])).toBe(true);
  });

  it("stays away when all is on, not needed, or unreadable", () => {
    expect(needsAttention([])).toBe(false);
    expect(needsAttention([entry("microphone", "granted", "none"), entry("accessibility", "not_needed", "none")])).toBe(false);
    // Windows with no microphone switch written: nothing the person could fix from a sheet.
    expect(needsAttention([entry("microphone", "unknown", "open_settings")])).toBe(false);
  });
});

describe("Enable all", () => {
  it("asks every permission the system will still ask about, in list order", () => {
    const list = [
      entry("microphone", "not_determined", "prompt"),
      entry("accessibility", "granted", "none"),
      entry("screen_recording", "not_determined", "prompt"),
      entry("automation", "not_determined", "prompt"),
      entry("calendar", "not_determined", "prompt"),
      entry("location", "not_determined", "prompt"),
      entry("weather", "not_determined", "prompt"),
    ];
    expect(enableAllPlan(list)).toEqual([
      "microphone",
      "screen_recording",
      "automation",
      "calendar",
      "location",
      "weather",
    ]);
  });

  it("opens only the first refused page, so the rest are not buried behind it", () => {
    const list = [
      entry("microphone", "denied", "open_settings"),
      entry("accessibility", "denied", "open_settings"),
      entry("screen_recording", "not_determined", "prompt"),
    ];
    expect(enableAllPlan(list)).toEqual(["screen_recording", "microphone"]);
  });

  it("does nothing when nothing is left", () => {
    expect(enableAllPlan([entry("microphone", "granted", "none")])).toEqual([]);
    expect(enableAllPlan([entry("microphone", "unknown", "open_settings")])).toEqual([]);
  });
});

describe("a read that could not say", () => {
  it("keeps what a row showed before while a prompt is up", () => {
    const before = [entry("automation", "not_determined", "prompt")];
    const fresh = [entry("automation", "unknown", "open_settings")];
    expect(mergeKnown(before, fresh)).toEqual(before);
  });

  it("takes an unknown as it comes when nothing was known", () => {
    const fresh = [entry("automation", "unknown", "open_settings")];
    expect(mergeKnown(null, fresh)).toEqual(fresh);
    expect(mergeKnown([entry("automation", "unknown", "open_settings")], fresh)).toEqual(fresh);
  });

  it("takes a known state over the old one", () => {
    const before = [entry("microphone", "not_determined", "prompt")];
    const fresh = [entry("microphone", "granted", "none")];
    expect(mergeKnown(before, fresh)).toEqual(fresh);
  });
});

describe("the relaunch after Screen Recording", () => {
  const off = [entry("screen_recording", "not_determined", "prompt")];
  const denied = [entry("screen_recording", "denied", "open_settings")];
  const on = [entry("screen_recording", "granted", "none")];

  it("is offered once the grant came after the list opened", () => {
    expect(relaunchWorthOffering(off, on)).toBe(true);
    expect(relaunchWorthOffering(denied, on)).toBe(true);
  });

  it("is not offered for a grant that was already there, or none yet", () => {
    expect(relaunchWorthOffering(on, on)).toBe(false);
    expect(relaunchWorthOffering(off, off)).toBe(false);
    expect(relaunchWorthOffering(null, on)).toBe(false);
  });

  it("is not offered where there is no such permission", () => {
    expect(relaunchWorthOffering([entry("microphone", "granted", "none")], on)).toBe(false);
    expect(relaunchWorthOffering([entry("screen_recording", "not_needed", "none")], on)).toBe(false);
  });
});

describe("Required vs Optional permissions gate", () => {
  it("tags project folders and microphone as Required and geo/screen as Optional", () => {
    expect(isRequiredPermission("documents")).toBe(true);
    expect(isRequiredPermission("microphone")).toBe(true);
    expect(isRequiredPermission("location")).toBe(false);
    expect(isRequiredPermission("screen_recording")).toBe(false);
    expect(isRequiredPermission("photos")).toBe(false);
  });

  it("orders Required permissions ahead of Optional permissions", () => {
    const ordered = sortPermissions([
      entry("location", "not_determined", "prompt"),
      entry("screen_recording", "not_determined", "prompt"),
      entry("documents", "not_determined", "prompt"),
      entry("microphone", "granted", "none"),
    ]);
    expect(ordered.map((e) => e.kind)).toEqual(["documents", "microphone", "location", "screen_recording"]);
  });

  it("re-opens setup even if closed before whenever a Required permission is missing", () => {
    const missingFolder = [
      entry("documents", "not_determined", "prompt"),
      entry("microphone", "granted", "none"),
      entry("location", "not_determined", "prompt"),
    ];
    expect(hasMissingRequired(missingFolder)).toBe(true);
    expect(shouldOpenPermissionSetup(missingFolder, true)).toBe(true);
    expect(enableRequiredPlan(missingFolder)).toEqual(["documents"]);

    const allRequiredOn = [
      entry("documents", "granted", "none"),
      entry("microphone", "granted", "none"),
      entry("location", "not_determined", "prompt"),
      entry("screen_recording", "not_determined", "prompt"),
    ];
    expect(hasMissingRequired(allRequiredOn)).toBe(false);
    expect(shouldOpenPermissionSetup(allRequiredOn, false)).toBe(true);
    expect(shouldOpenPermissionSetup(allRequiredOn, true)).toBe(false);
  });

  it("never blocks on unknown or not_needed states", () => {
    const winUnknown = [
      entry("documents", "unknown", "open_settings"),
      entry("microphone", "granted", "none"),
    ];
    expect(hasMissingRequired(winUnknown)).toBe(false);
    expect(shouldOpenPermissionSetup(winUnknown, true)).toBe(false);
  });
});
