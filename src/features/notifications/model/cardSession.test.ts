// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Session } from "../../sessions/model/session";
import { cardOrigin } from "./cardSession";

const session = (id: string, providerSessionId: string, title: string) =>
  ({ id, providerSessionId, title, harness: "claude", cwd: `/p/${id}`, blocks: [] }) as unknown as Session;

describe("which Watchman session a decision card is from", () => {
  const sessions = [session("a", "cli-1", "Poll chat"), session("b", "cli-2", "Auth work"), session("c", "", "New chat")];

  it("is the session whose agent CLI session id the card carries, with the title the sidebar shows", () => {
    expect(cardOrigin({ sessionId: "cli-2" }, sessions)).toEqual({ sessionId: "b", title: "Auth work" });
    expect(cardOrigin({ sessionId: "cli-1" }, sessions)).toEqual({ sessionId: "a", title: "Poll chat" });
  });

  it("is none for a card with no session id, even beside a session that has none yet", () => {
    expect(cardOrigin({ sessionId: "" }, sessions)).toBeUndefined();
  });

  it("is none for an agent that is not a session here, such as one in a terminal", () => {
    expect(cardOrigin({ sessionId: "cli-9" }, sessions)).toBeUndefined();
  });
});
