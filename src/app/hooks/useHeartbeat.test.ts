// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../features/sessions/model/session";

const notices = vi.hoisted(() => [] as string[][]);
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../features/notifications/model/errorNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/notifications/model/errorNotices")>()),
  reportInfo: (key: string, title: string, detail = "") => notices.push([key, title, detail]),
}));

const { carryOut } = await import("./useHeartbeat");
const { roadmapContinuedAt } = await import("../../features/projects/model/roadmapFlow");
const { newSession } = await import("../../features/sessions/model/session");
const { stallCard } = await import("../../features/sessions/model/heartbeat");

/*
 * The heartbeat's hand (`useHeartbeat.ts` carryOut): what one beat decided, carried out. Each case names
 * what breaks it.
 */

const idle = (extra: Partial<Session> = {}): Session => ({ ...newSession("cursor", "/work/shop"), providerSessionId: "agent-1", ...extra });

describe("carrying out a beat", () => {
  // Fails if the nudge is sent as the owner's words, sent into a session the owner just started a turn in,
  // or a roadmap nudge is not noted (the next turn end or beat would send a second continue right behind it).
  it("sends each nudge as Watchman's, only into a session still idle, and notes a roadmap continue", async () => {
    const free = idle();
    const typing = idle({ busy: true });
    const send = vi.fn();
    await carryOut(
      [
        { kind: "nudge", sessionId: free.id, prompt: "Roadmap not done: continue with milestone m3.", reasons: [{ kind: "roadmap", key: "roadmap:m3:x", prompt: "p", milestone: "m3" }] },
        { kind: "nudge", sessionId: typing.id, prompt: "job", reasons: [{ kind: "job-finished", key: "job:1:done", title: "t", failed: false }] },
        { kind: "nudge", sessionId: "gone", prompt: "x", reasons: [] },
      ],
      () => [free, typing],
      send,
    );
    expect(send.mock.calls).toEqual([[free.id, "Roadmap not done: continue with milestone m3.", [], { origin: "automated:heartbeat" }]]);
    expect(roadmapContinuedAt(free.id)).toBeTypeOf("number");
    expect(roadmapContinuedAt(typing.id)).toBeUndefined();
  });

  // Fails if a card the engine declines is lost: the owner must still be told on this desktop.
  it("raises each card on the engine, and says it here when the engine declines it", async () => {
    const stuck = idle({ title: "Shop" });
    const card = stallCard(stuck, [], 10, "m");
    const raise = vi.fn(async () => ({ token: "tok" }));
    await carryOut([{ kind: "card", sessionId: stuck.id, card }], () => [stuck], vi.fn(), raise);
    expect(raise).toHaveBeenCalledWith(card);
    expect(notices).toEqual([]);
    await carryOut([{ kind: "card", sessionId: stuck.id, card }], () => [stuck], vi.fn(), async () => ({ declined: "nobody watching" }));
    await carryOut([{ kind: "card", sessionId: stuck.id, card }], () => [stuck], vi.fn(), async () => {
      throw new Error("engine down");
    });
    expect(notices).toEqual([
      [`heartbeat:${stuck.id}`, card.title, card.detail],
      [`heartbeat:${stuck.id}`, card.title, card.detail],
    ]);
  });
});
