// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { applyHarnessEvent } from "../../integrations/harness/core/apply";
import type { HarnessEvent } from "../../integrations/harness/core/types";
import { newSession, type Session } from "../../features/sessions/model/session";
import {
  persistFingerprint,
  sanitizeSessionForPersist,
} from "../../features/sessions/data/sessionStore";
import { BUSY_PERSIST_MS, busySessionsToSave } from "./busyPersist";

function running(): Session {
  return {
    ...newSession("claude", "/repo"),
    busy: true,
    blocks: [{ id: "u1", role: "user", text: "run the checks" }],
  };
}

/** What the stream gives for one finished call: it starts, then its result lands. */
function call(n: number): HarnessEvent[] {
  return [
    {
      type: "tool.started",
      callId: `toolu_${n}`,
      title: `Run check ${n}`,
      kind: "execute",
      status: "pending",
    },
    {
      type: "tool.updated",
      callId: `toolu_${n}`,
      title: `Run check ${n}`,
      kind: "execute",
      status: "completed",
      detail: `check ${n} passed`,
    },
  ];
}

describe("saving a chat while its turn runs", () => {
  it("picks the chats that are busy and worth saving, and no others", () => {
    const busy = running();
    const idle = { ...running(), busy: false };
    const empty = { ...newSession("claude", "/repo"), busy: true };
    expect(busySessionsToSave([busy, idle, empty])).toEqual([busy]);
  });

  /**
   * A live chat's row was 27 minutes behind its turn: the save waited for the turn to end,
   * so none of the calls made meanwhile were in it. The timer's save holds the turn as it
   * stands, every call so far and whole, and has changed since the one before.
   * FAILS if a save taken mid-turn lacks the calls made so far, or reads as unchanged.
   */
  it("holds the calls made so far at every save", () => {
    let session = running();
    const fingerprints: string[] = [persistFingerprint(session)];
    for (let n = 1; n <= 13; n += 1) {
      for (const event of call(n)) session = applyHarnessEvent(session, event);
      expect(busySessionsToSave([session])).toEqual([session]);
      const saved = sanitizeSessionForPersist(session).blocks;
      expect(saved.filter((block) => block.role === "tool")).toHaveLength(n);
      fingerprints.push(persistFingerprint(session));
    }
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
    expect(persistFingerprint(session)).toBe(fingerprints[fingerprints.length - 1]);
  });

  it("saves often enough to matter and not so often as to stall a long chat", () => {
    expect(BUSY_PERSIST_MS).toBeGreaterThanOrEqual(5_000);
    expect(BUSY_PERSIST_MS).toBeLessThanOrEqual(30_000);
  });
});
