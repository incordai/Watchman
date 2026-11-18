// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Block, type Session } from "../model/session";
import { readSession, sanitizeSessionForPersist } from "./sessionStore";

/*
 * A question card answered by the owner's next message (Codex's async questions) is kept
 * with the transcript (`apply.ts` question.asked) and opens again when the session is read
 * back after a restart (`sessionStore.ts` recordToSession). Each case names what breaks it.
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

const prompt = {
  requestId: 4,
  title: "What kind of pool game would you like?",
  questions: [
    {
      id: "q1",
      prompt: "What kind of pool game would you like?",
      multiSelect: false,
      allowCustom: true,
      options: [
        { id: "Solo practice", label: "Solo practice" },
        { id: "Local two-player 8-ball", label: "Local two-player 8-ball" },
      ],
    },
  ],
  answerAsMessage: true,
};

const card = (closed?: "answered" | "skipped" | "cancelled"): Block => ({
  id: "card",
  role: "system",
  text: "What kind of pool game would you like? (Solo practice / Local two-player 8-ball)",
  askedQuestion: { prompt, ...(closed ? { closed } : {}) },
});

async function roundTrip(session: Session): Promise<Session | null> {
  const saved = sanitizeSessionForPersist(session);
  vi.mocked(invoke).mockResolvedValueOnce({
    id: session.id,
    cwd: "/tmp/pool",
    harness: "codex",
    model: session.model,
    modelSettings: {},
    runtimeMode: "supervised",
    title: "Pool",
    blocks: saved.blocks,
    createdAt: 1,
    updatedAt: 2,
  });
  return readSession(session.id);
}

describe("a card answered by message, across a restart", () => {
  // Fails if the card is not saved, or not opened again on read.
  it("is saved with the transcript and opens again when the session is read back", async () => {
    const session = newSession("codex", "/tmp/pool");
    session.blocks = [{ id: "u1", role: "user", text: "make a pool game" }, card()];
    expect(sanitizeSessionForPersist(session).blocks[1]?.askedQuestion).toEqual({ prompt });
    const restored = await roundTrip(session);
    expect(restored?.pendingQuestion).toEqual(prompt);
    expect(restored?.blocks[1]?.askedQuestion).toEqual({ prompt });
  });

  // Fails if an answered, skipped or stopped card comes back after a restart.
  it.each(["answered", "skipped", "cancelled"] as const)("stays closed once %s", async (closed) => {
    const session = newSession("codex", "/tmp/pool");
    session.blocks = [{ id: "u1", role: "user", text: "make a pool game" }, card(closed)];
    const restored = await roundTrip(session);
    expect(restored?.pendingQuestion).toBeUndefined();
    expect(restored?.blocks[1]?.askedQuestion?.closed).toBe(closed);
  });

  // Fails if a card is reopened after the owner already wrote back.
  it("is not opened again when a message follows it", async () => {
    const session = newSession("codex", "/tmp/pool");
    session.blocks = [card(), { id: "u2", role: "user", text: "two players" }];
    expect((await roundTrip(session))?.pendingQuestion).toBeUndefined();
  });

  // Fails if a broken record breaks the transcript or opens a card the UI cannot draw.
  it("keeps a malformed record as a plain row", async () => {
    const session = newSession("codex", "/tmp/pool");
    session.blocks = [
      { ...card(), askedQuestion: { prompt: { requestId: "x", questions: [] } } as never },
    ];
    const restored = await roundTrip(session);
    expect(restored?.pendingQuestion).toBeUndefined();
    expect(restored?.blocks[0]).toEqual({ id: "card", role: "system", text: card().text });
  });
});
