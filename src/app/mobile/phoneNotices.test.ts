// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissError,
  reportError,
  resetErrorNoticesForTests,
} from "../../features/notifications/model/errorNotices";
import { ErrorToasts } from "../../features/notifications/ui/ErrorToasts";

// Ravi, 2026-11-02: on the phone and the iPad, the notifications float over
// whatever page is open, as on the desktop, instead of waiting in a tray
// behind the footer's bell. Where they sit is measured in a real browser
// (`scripts/phone-cards.e2e.mjs`); here, that they are in the one stack.

let phone = true;
vi.mock("./phoneLayout", () => ({ isPhoneMode: () => phone }));

const { PhoneFooter } = await import("./PhoneFooter");
const { NoticeStack, PHONE_SPAN, DESKTOP_SPAN } = await import("../shell/NoticeStack");

let container: HTMLDivElement;
let root: Root;

const noop = () => {};
const footer = () =>
  createElement(PhoneFooter, {
    active: "workspace",
    inboxUnseen: false,
    notesEnabled: true,
    onShowSessions: noop,
    onShowProjects: noop,
    onNewSession: noop,
    onOpenChat: noop,
    onOpenInbox: noop,
    onOpenAutomations: noop,
    onShowFiles: noop,
    onShowChanges: noop,
    onToggleTerminal: noop,
    onOpenMemory: noop,
    onOpenNotes: noop,
    onOpenNetwork: noop,
    onOpenSearch: noop,
    onOpenSettings: noop,
    liveAgents: [],
    onSelectAgent: noop,
  });

const stack = () => document.querySelector<HTMLElement>("[data-notice-stack]")!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetErrorNoticesForTests();
  phone = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("phone notifications", () => {
  it("float over the page in the notice stack, with no tray or bell to open first", () => {
    act(() => root.render(createElement(Fragment, null, footer(), createElement(NoticeStack), createElement(ErrorToasts))));
    act(() => reportError("test:one", "Couldn't load reminders", "not in the web client"));

    const notice = document.querySelector("[data-notice]");
    expect(notice).not.toBeNull();
    expect(stack().contains(notice)).toBe(true);
    expect(notice!.closest("[hidden]")).toBeNull();
    // Over the page, in the app shell's layers (as App.tsx renders it), not in the footer.
    expect(container.contains(stack())).toBe(true);
    expect(container.querySelector("nav")!.contains(notice)).toBe(false);
    expect(document.querySelector('[aria-label^="Notifications"]')).toBeNull();
    expect(document.querySelector(".phone-tray")).toBeNull();
    expect([...container.querySelectorAll("nav button")].map((b) => b.textContent)).not.toContain("ALERTS");

    act(() => dismissError("test:one"));
    expect(document.querySelector("[data-notice]")).toBeNull();
  });

  it("span the screen's width inside its safe areas, and keep clear of the footer", () => {
    act(() => root.render(createElement(Fragment, null, footer(), createElement(NoticeStack))));
    expect(stack().className).toContain(PHONE_SPAN);
    expect(stack().className).not.toContain(DESKTOP_SPAN);
    expect(container.querySelector("nav[aria-label=Watchman]")!.hasAttribute("data-notice-floor")).toBe(true);
  });

  it("stay at the window's bottom right on the desktop", () => {
    phone = false;
    act(() => root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(ErrorToasts))));
    act(() => reportError("test:desk", "Couldn't save", "disk full"));
    expect(stack().className).toContain(DESKTOP_SPAN);
    // On the page's body, over the shell's own dialogs and menus.
    expect(stack().parentElement).toBe(document.body);
    expect(stack().contains(document.querySelector("[data-notice]"))).toBe(true);
  });
});
