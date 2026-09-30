import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearError,
  dismissError,
  loadErrorNotices,
  reportError,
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
