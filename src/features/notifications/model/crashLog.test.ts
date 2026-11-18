// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { reportPastCrashes, type CrashRecord } from "./crashLog";
import { loadErrorNotices, resetErrorNoticesForTests } from "./errorNotices";

const crash = (over: Partial<CrashRecord> = {}): CrashRecord => ({
  atMs: Date.UTC(2026, 8, 30, 12),
  version: "1.2.3",
  thread: "main",
  message: "called `Option::unwrap()` on a `None` value",
  location: "src/pty.rs:42",
  ...over,
});

beforeEach(() => resetErrorNoticesForTests());

describe("reportPastCrashes", () => {
  it("says each crash in a card of its own, with where it happened", async () => {
    await reportPastCrashes(async () => [crash(), crash({ atMs: 5, thread: "tokio-runtime-worker" })]);
    const cards = loadErrorNotices();
    expect(cards).toHaveLength(2);
    expect(cards.every((c) => c.title === "Watchman hit an internal error")).toBe(true);
    const first = cards.find((c) => c.key.endsWith(":main"))!;
    expect(first.detail).toContain("Option::unwrap()");
    expect(first.detail).toContain("at src/pty.rs:42");
    expect(first.detail).toContain("version 1.2.3");
    expect(first.detail).toContain("crash-log.json");
  });

  it("says nothing when there was no crash", async () => {
    await reportPastCrashes(async () => []);
    expect(loadErrorNotices()).toHaveLength(0);
  });

  it("says when the log can't be read", async () => {
    await reportPastCrashes(async () => {
      throw new Error("permission denied");
    });
    expect(loadErrorNotices()).toEqual([
      expect.objectContaining({ key: "crash-log", detail: "permission denied" }),
    ]);
  });
});
