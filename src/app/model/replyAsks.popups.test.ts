// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../features/sessions/model/session";
import { createReplyAsks } from "./replyAsks";

/*
 * "Agent questions as popup cards" (Settings › Agents, the owner 2026-11-15): turned off, a question an
 * agent ends its reply with stays in its chat and raises no card, even after it is turned back on.
 */

const session = (id: string, text: string, lastId = `${id}-r1`) =>
  ({
    id,
    cwd: "D:/Projects/app",
    providerSessionId: `p-${id}`,
    blocks: [
      { id: `${id}-u`, role: "user", text: "go" },
      { id: lastId, role: "assistant", text },
    ],
  }) as unknown as Session;

describe("reply questions with popups off", () => {
  // Fails if the switch is ignored, or a question found while it was off pops up once it is back on.
  it("raise no card while off, and none later for a question found while off", async () => {
    let on = false;
    let sessions: Session[] = [];
    const raise = vi.fn(async () => "tok");
    const pass = createReplyAsks({ raise, fetchDecided: async () => [], sessions: () => sessions, submit: vi.fn(), popups: () => on });
    await pass(); // seeds
    sessions = [session("a", "Commit it now?")];
    await pass();
    expect(raise).not.toHaveBeenCalled();
    on = true;
    await pass();
    expect(raise).not.toHaveBeenCalled();
    sessions = [...sessions, session("b", "Deploy it now?")];
    await pass();
    expect(raise).toHaveBeenCalledTimes(1);
  });
});
