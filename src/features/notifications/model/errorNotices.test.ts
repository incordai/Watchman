// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearError,
  dismissError,
  loadErrorNotices,
  reportError,
  reportInfo,
  resetErrorNoticesForTests,
  subscribeErrorNotices,
} from "./errorNotices";

describe("error notices", () => {
  beforeEach(() => resetErrorNoticesForTests());

  it("keeps one card per failing thing, counting repeats", () => {
    reportError("memory:graph", "Couldn't read the memory graph", "Failed to fetch");
    reportError("memory:graph", "Couldn't read the memory graph", "timed out");
    const cards = loadErrorNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ count: 2, detail: "timed out" });
  });

  it("carries a notice that is not a failure as an info card, cleared like any other", () => {
    reportInfo("chat:model-start", "Starting Incord Mini on this PC", "About 20 seconds longer.");
    expect(loadErrorNotices()[0]).toMatchObject({ key: "chat:model-start", tone: "info" });
    clearError("chat:model-start");
    expect(loadErrorNotices()).toEqual([]);
  });

  it("keeps a card's action, and a repeat replaces the card's kind and action whole", () => {
    const run = vi.fn();
    reportError("chat:save-memory", "Couldn't save the chat to memory", "offline", { label: "Save again", run });
    const card = loadErrorNotices()[0]!;
    expect(card.action?.label).toBe("Save again");
    card.action!.run();
    expect(run).toHaveBeenCalledOnce();
    reportInfo("chat:save-memory", "Saving later", "");
    expect(loadErrorNotices()[0]).toMatchObject({ tone: "info", count: 2 });
    expect(loadErrorNotices()[0]!.action).toBeUndefined();
  });

  it("shows the newest failure first", () => {
    reportError("a", "A", "");
    reportError("b", "B", "");
    expect(loadErrorNotices().map((n) => n.key)).toEqual(["b", "a"]);
  });

  it("drops the card once the same thing works again", () => {
    reportError("team:list", "Couldn't read your teams", "401");
    clearError("team:list");
    expect(loadErrorNotices()).toEqual([]);
  });

  it("keeps a closed card closed while the failure goes on, and raises it again after a recovery", () => {
    reportError("net:peers", "Couldn't read the machines", "Failed to fetch");
    dismissError("net:peers");
    reportError("net:peers", "Couldn't read the machines", "Failed to fetch");
    expect(loadErrorNotices()).toEqual([]);

    clearError("net:peers");
    reportError("net:peers", "Couldn't read the machines", "Failed to fetch");
    expect(loadErrorNotices()).toHaveLength(1);
  });

  it("tells subscribers, and hands back the same list when nothing changed", () => {
    const listener = vi.fn();
    const stop = subscribeErrorNotices(listener);
    reportError("x", "X", "");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(loadErrorNotices()).toBe(loadErrorNotices());
    clearError("not-reported");
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });
});
