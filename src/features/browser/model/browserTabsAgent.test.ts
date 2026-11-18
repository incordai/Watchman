// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

import {
  AGENT_BROWSER_VIEW_EVENT,
  chosenBrowserTab,
  noteShownBrowserTab,
  rustTarget,
  setBrowserTabView,
  type AgentBrowserView,
} from "./browserTabs";

/*
 * What an agent's browser commands drive, and how its browser.view changes a tab
 * (the owner: a tab an agent names is never quietly another).
 */

describe("the tab an agent's command drives", () => {
  beforeEach(() => {
    noteShownBrowserTab("t-shown", false);
    noteShownBrowserTab("t-other", false);
  });

  it("is the tab it names, even when another is shown", () => {
    noteShownBrowserTab("t-shown", true);
    expect(chosenBrowserTab("t-named")).toBe("t-named");
  });

  it("is the tab the owner showed last when it names none", () => {
    noteShownBrowserTab("t-shown", true);
    expect(chosenBrowserTab(undefined)).toBe("t-shown");
    noteShownBrowserTab("t-other", true);
    expect(chosenBrowserTab(undefined)).toBe("t-other");
  });

  it("says so, and how to get one, when it names none and none is shown", () => {
    expect(() => chosenBrowserTab(undefined)).toThrow(/No browser tab is shown.*browser\.look.*browser\.tabs/);
    // A tab that closed is no longer the one shown.
    noteShownBrowserTab("t-shown", true);
    noteShownBrowserTab("t-shown", false);
    expect(() => chosenBrowserTab(undefined)).toThrow();
  });
});

describe("an element as the backend takes it", () => {
  it("puts the visible text where the backend looks for it, and nulls what is not given", () => {
    expect(rustTarget({ ref: 3, selector: "#a" }, undefined)).toEqual({
      ref: 3,
      selector: "#a",
      text: null,
      role: null,
      name: null,
      rect: null,
    });
    expect(rustTarget({ role: "button", name: "Save" }, "Save")).toMatchObject({ text: "Save", role: "button", name: "Save", ref: null });
  });
});

describe("browser.view", () => {
  beforeEach(() => mocks.invoke.mockReset());

  it("goes through the tab's own bar when it is mounted, so its buttons follow, and waits for the page", async () => {
    let seen: AgentBrowserView | null = null;
    const listen = (event: Event) => {
      const request = (event as CustomEvent<AgentBrowserView>).detail;
      if (request.id !== "t1") return;
      seen = { id: request.id, view: request.view };
      request.done = Promise.resolve();
    };
    window.addEventListener(AGENT_BROWSER_VIEW_EVENT, listen);
    try {
      await expect(setBrowserTabView("t1", "phone")).resolves.toBeUndefined();
    } finally {
      window.removeEventListener(AGENT_BROWSER_VIEW_EVENT, listen);
    }
    expect(seen).toEqual({ id: "t1", view: "phone" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("tells the agent why when the bar could not reopen the page", async () => {
    const listen = (event: Event) => {
      (event as CustomEvent<AgentBrowserView>).detail.done = Promise.reject(new Error("The tab's window is gone."));
    };
    window.addEventListener(AGENT_BROWSER_VIEW_EVENT, listen);
    try {
      await expect(setBrowserTabView("t1", "ipad")).rejects.toThrow("The tab's window is gone.");
    } finally {
      window.removeEventListener(AGENT_BROWSER_VIEW_EVENT, listen);
    }
  });

  it("changes the page alone when no bar answers, and keeps the view for the next tab", async () => {
    mocks.invoke.mockResolvedValue(undefined);
    await setBrowserTabView("t2", "ipad-landscape");
    expect(mocks.invoke).toHaveBeenCalledWith("browser_tab_view", { id: "t2", view: "ipad-landscape" });
  });
});
