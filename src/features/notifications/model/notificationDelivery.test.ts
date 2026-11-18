// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import {
  announceSessionFinished,
  announceSessionInput,
  notifySession,
  saveNotificationsEnabled,
  setWindowFocused,
} from "./notifications";
import { updateNotificationPreferences } from "./notificationPreferences";
import { newSession } from "../../sessions/model/session";

const { invoke, play } = vi.hoisted(() => ({ invoke: vi.fn(), play: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("cuelume", () => ({ play, setEnabled: vi.fn(), setVolume: vi.fn() }));
beforeEach(() => {
  localStorage.clear();
  invoke.mockReset();
  play.mockClear();
  invoke.mockResolvedValue(undefined);
  saveNotificationsEnabled(true);
  setWindowFocused(false);
});

it("returns false without a banner or sound for a non-project path", async () => {
  const sent = await notifySession(
    newSession("claude", "/"),
    "finished",
    false,
  );

  expect(sent).toBe(false);
  expect(
    invoke.mock.calls.filter(([command]) => command === "show_notification"),
  ).toEqual([]);
  expect(play).not.toHaveBeenCalled();
});

it("finishes without a banner or sound for a non-project path", async () => {
  await expect(
    announceSessionFinished(
      newSession("claude", "/"),
      false,
    ),
  ).resolves.toBeUndefined();

  expect(
    invoke.mock.calls.filter(([command]) => command === "show_notification"),
  ).toEqual([]);
  expect(play).not.toHaveBeenCalled();
});

it("blocks every project banner, including approvals and questions, while muted", async () => {
  updateNotificationPreferences(["local:/private"], {
    mutedUntil: null,
  });
  const session = newSession("claude", "/private");
  expect(await notifySession(session, "finished", false)).toBe(false);
  expect(
    await notifySession(session, { kind: "approval", requestId: 1 }, false),
  ).toBe(false);
  expect(
    await notifySession(session, { kind: "question", requestId: 2 }, false),
  ).toBe(false);
  expect(
    invoke.mock.calls.filter(([command]) => command === "show_notification"),
  ).toEqual([]);
});

it("does not deliver an input event observed during a mute after expiry", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  try {
    updateNotificationPreferences(["local:/private"], {
      mutedUntil: 2000,
    });
    const sent = notifySession(
      newSession("claude", "/private"),
      { kind: "question", requestId: 1 },
      false,
    );
    vi.setSystemTime(3000);
    expect(await sent).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

// The owner, 2026-11-04: approvals made no sound. A banner's own sound is the OS's to
// play, so a waiting agent always makes Watchman's, and the banner stays silent.
it("plays the input cue with or without a banner, and a muted project stays silent", async () => {
  const session = newSession("claude", "/work");
  const event = { kind: "question" as const, requestId: 1 };
  await announceSessionInput(session, event, false);
  expect(play.mock.calls).toEqual([["arrival"]]);
  const banner = invoke.mock.calls.find(([command]) => command === "show_notification");
  expect(banner?.[1]).toMatchObject({ sound: false });

  invoke.mockRejectedValue(new Error("No native bridge"));
  await announceSessionInput(session, event, false);
  expect(play).toHaveBeenCalledTimes(2);

  updateNotificationPreferences(["local:/work"], { mutedUntil: null });
  await announceSessionInput(session, event, false);
  expect(play).toHaveBeenCalledTimes(2);
});

it("leaves a finished turn's banner its own sound, with no cue over it", async () => {
  await announceSessionFinished(newSession("claude", "/work"), false);
  const banner = invoke.mock.calls.find(([command]) => command === "show_notification");
  expect(banner?.[1]).toMatchObject({ sound: true });
  expect(play).not.toHaveBeenCalled();
});
