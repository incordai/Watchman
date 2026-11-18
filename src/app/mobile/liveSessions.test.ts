// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Session } from "../../features/sessions/model/session";
import { liveSessionIds, readLiveIds, withDesktopLive } from "./liveSessions";

const session = (id: string, busy: boolean) => ({ id, busy }) as unknown as Session;

describe("a turn the desktop runs, shown on the phone", () => {
  it("the window reports exactly its running sessions, sorted", () => {
    expect(liveSessionIds([session("b", true), session("a", false), session("c", true)])).toEqual(["b", "c"]);
    expect(liveSessionIds([session("a", false)])).toEqual([]);
  });

  it("a session the desktop runs is drawn busy, and the stored state is untouched", () => {
    const stored = [session("a", false), session("b", false)];
    const shown = withDesktopLive(stored, new Set(["b"]));
    expect(shown.map((s) => s.busy)).toEqual([false, true]);
    expect(stored[1].busy).toBe(false);
    expect(shown[0]).toBe(stored[0]);
  });

  it("nothing running keeps the same array, so the panes do not redraw", () => {
    const stored = [session("a", false)];
    expect(withDesktopLive(stored, new Set())).toBe(stored);
    expect(withDesktopLive(stored, new Set(["not-open-here"]))).toBe(stored);
  });

  it("reads only string ids from an announcement", () => {
    expect(readLiveIds({ ids: ["a", 3, "b"] })).toEqual(["a", "b"]);
    expect(readLiveIds(null)).toEqual([]);
    expect(readLiveIds({ ids: "a" })).toEqual([]);
  });
});
