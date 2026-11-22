// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock("../../../shared/appLog", () => ({ appLog: (tag: string, line: string) => logged.push([tag, line]) }));

import {
  placeNotice,
  resetNoticePlacesForTests,
  retireNotice,
  setWindowFocus,
  setWindowOnBar,
  shownInWindow,
  subscribeNoticePlaces,
  windowInView,
} from "./noticePlace";

beforeEach(() => {
  resetNoticePlacesForTests();
  logged.length = 0;
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

const where = (id: string) => logged.filter(([, line]) => line.startsWith(`id=${id} `)).map(([, line]) => line.split("where=")[1]);

// THE OWNER'S RULE (2026-11-22): each notification appears in exactly one place.
describe("a notice is in one place: the window, or the popup, never both", () => {
  it("is in the window alone while the window is visible and focused, and no popup is raised", () => {
    setWindowFocus(true);
    expect(placeNotice("n1", { popupAllowed: true })).toBe("window");
    expect(shownInWindow("n1")).toBe(true);
    expect(where("n1")).toEqual(["window"]);
  });

  it("is the popup alone while the window is not focused, and its card waits", () => {
    setWindowFocus(false);
    expect(placeNotice("n2", { popupAllowed: true })).toBe("popup");
    expect(shownInWindow("n2")).toBe(false);
    expect(where("n2")).toEqual(["popup"]);
  });

  it("is the popup alone while the window is hidden or minimized", () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    setWindowFocus(true);
    expect(windowInView()).toBe(false);
    expect(placeNotice("n3", { popupAllowed: true })).toBe("popup");
  });

  it("stays in the window when the window is out of view but no popup can be raised", () => {
    setWindowFocus(false);
    expect(placeNotice("n4", { popupAllowed: false })).toBe("window");
    expect(shownInWindow("n4")).toBe(true);
  });

  it("is in the window on the floating bar, which shows it in full, with no popup beside it", () => {
    setWindowFocus(false);
    setWindowOnBar(true);
    expect(placeNotice("n5", { popupAllowed: true })).toBe("window");
  });

  it("decides once: raising the same notice again does not decide again or log again", () => {
    setWindowFocus(false);
    expect(placeNotice("n6", { popupAllowed: true })).toBe("popup");
    setWindowFocus(false);
    expect(placeNotice("n6", { popupAllowed: true })).toBe("popup");
    expect(where("n6")).toEqual(["popup"]);
  });

  it("moves a popup notice into the window when the owner comes back, once, and raises no popup again", () => {
    setWindowFocus(false);
    placeNotice("n7", { popupAllowed: true });
    setWindowFocus(true);
    expect(shownInWindow("n7")).toBe(true);
    expect(placeNotice("n7", { popupAllowed: true })).toBe("window");
    expect(where("n7")).toEqual(["popup", "window"]);
  });

  it("logs each decision as notify.place id=... where=...", () => {
    setWindowFocus(false);
    placeNotice("abc:question:3", { popupAllowed: true });
    expect(logged).toContainEqual(["notify.place", "id=abc:question:3 where=popup"]);
  });
});

describe("an answer in one place removes the notice from the other", () => {
  it("retires the notice: it is no longer placed, and a late raise of it is refused", () => {
    setWindowFocus(false);
    placeNotice("a1", { popupAllowed: true });
    retireNotice("a1");
    expect(placeNotice("a1", { popupAllowed: true })).toBe("gone");
    expect(logged.filter(([, line]) => line.startsWith("id=a1 "))).toHaveLength(1);
  });

  it("tells whoever shows the window's notices to look again", () => {
    const listener = vi.fn();
    const stop = subscribeNoticePlaces(listener);
    setWindowFocus(false);
    placeNotice("a2", { popupAllowed: true });
    const calls = listener.mock.calls.length;
    retireNotice("a2");
    expect(listener.mock.calls.length).toBeGreaterThan(calls);
    stop();
  });
});
