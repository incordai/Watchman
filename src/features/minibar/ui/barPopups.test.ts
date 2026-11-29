// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { OwnerCard } from "../../memory/model/ownerConsole";
import type { BarAsk, MinibarStatus } from "../model/minibar";
import { applyBarCardAnswer, barCards, publishBarCards, setBarCardHandlers, subscribeBarCards } from "../model/barCards";
import { barPopups } from "./BarPopups";

vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

const ask = (key: string): BarAsk => ({ key, sessionId: "s", requestId: 1, kind: "approval", session: "Fix the build", text: "Run tests" });
const card = (token: string) => ({ card: { token } as OwnerCard, proxyWatching: false });
const status = (patch: Partial<MinibarStatus> = {}): MinibarStatus => ({
  working: 0,
  agents: [],
  attention: false,
  asks: [],
  cards: [],
  replies: [],
  ...patch,
});
const none = new Set<string>();

describe("the popups above the bar", () => {
  it("shows the front ask and the front card, and counts the rest as waiting in Watchman", () => {
    const shown = barPopups(status({ asks: [ask("a"), ask("b")], cards: [card("x"), card("y"), card("z")] }), none, none);
    expect(shown.ask?.key).toBe("a");
    expect(shown.card?.card.token).toBe("x");
    expect(shown.more).toBe(3);
  });

  it("drops what was answered on the bar at once, and the next one takes its place", () => {
    const shown = barPopups(status({ asks: [ask("a"), ask("b")] }), new Set(["a"]), none);
    expect(shown.ask?.key).toBe("b");
    expect(shown.more).toBe(0);
  });

  it("keeps what was set aside counted among the ones waiting", () => {
    const shown = barPopups(status({ asks: [ask("a")], cards: [card("x")] }), none, new Set(["a", "x"]));
    expect(shown.ask).toBeUndefined();
    expect(shown.card).toBeUndefined();
    expect(shown.more).toBe(2);
  });

  it("shows only the proxy's latest two replies and hides replies set aside via Minimize", () => {
    const replies = ["1", "2", "3"].map((id) => ({ id, title: `Reply ${id}`, body: "" }));
    expect(barPopups(status({ replies }), none, none).replies.map((reply) => reply.id)).toEqual(["2", "3"]);
    const tucked = barPopups(status({ replies }), none, new Set(["3"]));
    expect(tucked.replies.map((reply) => reply.id)).toEqual(["1", "2"]);
    expect(tucked.more).toBe(1);
  });
});

describe("the cards kept for the bar", () => {
  it("tells its listeners only of a real change", () => {
    const heard = vi.fn();
    const stop = subscribeBarCards(heard);
    publishBarCards({ cards: [card("x")], replies: [] });
    publishBarCards({ cards: [card("x")], replies: [] });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(barCards().cards[0]?.card.token).toBe("x");
    stop();
    publishBarCards({ cards: [], replies: [] });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("hands the bar's answers to the cards' owner while it is there", () => {
    const owner = { onCardDone: vi.fn(), onReplyDismissed: vi.fn() };
    setBarCardHandlers(owner);
    applyBarCardAnswer({ kind: "card-done", token: "x" });
    applyBarCardAnswer({ kind: "reply-dismissed", id: "r" });
    expect(owner.onCardDone).toHaveBeenCalledWith("x");
    expect(owner.onReplyDismissed).toHaveBeenCalledWith("r");
    setBarCardHandlers(null);
    applyBarCardAnswer({ kind: "card-done", token: "y" });
    expect(owner.onCardDone).toHaveBeenCalledTimes(1);
  });
});
