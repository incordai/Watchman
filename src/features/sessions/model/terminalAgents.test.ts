// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { MAX_ITEMS, combine, folderName, mergeItem, parseItem, parseSessions, type TerminalSession } from "./terminalAgents";

const live = (session: string, atMs: number, text: string, kind: "prompt" | "tool" | "reply" = "tool") => ({
  session,
  cwd: "D:/Projects/watchman",
  atMs,
  kind,
  text,
});

describe("terminal agents, live", () => {
  it("reads the engine's kept feed and refuses what is not an item", () => {
    const sessions = parseSessions({
      sessions: [
        {
          session: "s1",
          cwd: "D:/Projects/watchman",
          last_ms: 20,
          items: [
            { at_ms: 10, session: "s1", cwd: "D:/Projects/watchman", kind: "prompt", text: "check the relay" },
            { at_ms: 20, session: "s1", kind: "shell", text: "not a kind" },
          ],
        },
        { cwd: "no session" },
      ],
    });
    expect(sessions).toEqual([
      { session: "s1", cwd: "D:/Projects/watchman", lastMs: 20, items: [{ atMs: 10, kind: "prompt", text: "check the relay" }] },
    ]);
    expect(parseItem({ session: "s1", kind: "tool" })).toBeNull();
  });

  it("puts the session a live item belongs to on top, in time order, without repeats", () => {
    let sessions: TerminalSession[] = [];
    sessions = mergeItem(sessions, live("a", 1, "Read · x.rs"));
    sessions = mergeItem(sessions, live("b", 2, "Grep · relay"));
    sessions = mergeItem(sessions, live("a", 3, "done", "reply"));
    expect(sessions.map((s) => s.session)).toEqual(["a", "b"]);
    expect(sessions[0]!.items.map((i) => i.text)).toEqual(["Read · x.rs", "done"]);
    expect(mergeItem(sessions, live("a", 3, "done", "reply"))).toBe(sessions);
  });

  it("keeps only the newest items of a session", () => {
    let sessions: TerminalSession[] = [];
    for (let i = 0; i < MAX_ITEMS + 5; i++) sessions = mergeItem(sessions, live("a", i, `step ${i}`));
    expect(sessions[0]!.items).toHaveLength(MAX_ITEMS);
    expect(sessions[0]!.items[0]!.text).toBe("step 5");
  });

  it("keeps what arrived live while the kept feed was being read", () => {
    const read = parseSessions({ sessions: [{ session: "a", cwd: "d", last_ms: 1, items: [{ at_ms: 1, session: "a", kind: "tool", text: "one" }] }] });
    const seen = mergeItem([], live("a", 2, "two"));
    const both = combine(read, seen);
    expect(both[0]!.items.map((i) => i.text)).toEqual(["one", "two"]);
  });

  it("names a session by its folder", () => {
    expect(folderName("D:\\Projects\\watchman")).toBe("watchman");
    expect(folderName("/home/ravi/incord-code/")).toBe("incord-code");
  });
});
