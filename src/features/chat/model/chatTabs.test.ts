// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { START_TABS, closeTab, openBeside, showInTabs, withNewTab } from "./chatTabs";

describe("the chat page's tabs", () => {
  it("starts on the new chat, which becomes the chat its first message made", () => {
    expect(START_TABS).toEqual([null]);
    expect(showInTabs(START_TABS, null, "c1")).toEqual(["c1"]);
  });

  it("opens a chat beside the tab it was opened from, and only once", () => {
    expect(showInTabs(["a", "b"], "a", "c")).toEqual(["a", "c", "b"]);
    expect(showInTabs(["a", "b"], "a", "b")).toEqual(["a", "b"]);
  });

  it("keeps one new-chat tab at a time", () => {
    expect(withNewTab(["a"])).toEqual(["a", null]);
    expect(withNewTab(["a", null])).toEqual(["a", null]);
    // A chat opened from the new chat replaces it only when it is the chat it became.
    expect(showInTabs(["a", null], null, "b")).toEqual(["a", "b"]);
  });

  it("opens a tab beside the shown one without taking the new chat's place", () => {
    expect(openBeside(["a", null], null, "talk:team")).toEqual(["a", null, "talk:team"]);
    expect(openBeside(["a", "b"], "a", "talk:team")).toEqual(["a", "talk:team", "b"]);
    expect(openBeside(["a", "talk:team"], "a", "talk:team")).toEqual(["a", "talk:team"]);
  });

  it("closes a tab and shows its neighbour, and leaves a new chat when none is left", () => {
    expect(closeTab(["a", "b", "c"], "b", "b")).toEqual({ tabs: ["a", "c"], shown: "c" });
    expect(closeTab(["a", "b", "c"], "c", "c")).toEqual({ tabs: ["a", "b"], shown: "b" });
    expect(closeTab(["a", "b"], "a", "b")).toEqual({ tabs: ["b"], shown: "b" });
    expect(closeTab(["a"], "a", "a")).toEqual({ tabs: [null], shown: null });
  });
});
