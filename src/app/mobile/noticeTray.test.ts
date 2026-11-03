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

let phone = true;
vi.mock("./phoneLayout", () => ({ isPhoneMode: () => phone }));

const { PhoneFooter } = await import("./PhoneFooter");
const { NoticeStack } = await import("../shell/NoticeStack");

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

// The tray counts what lands in it with a MutationObserver, which reports
// after the DOM change, not inside React's act.
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const bell = () => document.querySelector<HTMLButtonElement>("button[aria-label^='Notifications']")!;
const tray = () => document.querySelector(".phone-tray")!;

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

describe("phone notifications tray", () => {
  it("holds the notices a phone would otherwise see over the page, and counts them", async () => {
    act(() => root.render(createElement(Fragment, null, footer(), createElement(ErrorToasts))));
    await settle();
    expect(bell().getAttribute("aria-label")).toBe("Notifications");

    act(() => reportError("test:one", "Couldn't load reminders", "not in the web client"));
    await settle();

    const notice = [...document.querySelectorAll("[data-notice]")];
    expect(notice).toHaveLength(1);
    // In the tray, not floating over the page.
    expect(tray().contains(notice[0]!)).toBe(true);
    expect(tray().closest("section")!.hidden).toBe(true);
    expect(bell().getAttribute("aria-label")).toBe("Notifications (1)");

    act(() => bell().click());
    expect(tray().closest("section")!.hidden).toBe(false);

    act(() => dismissError("test:one"));
    await settle();
    expect(bell().getAttribute("aria-label")).toBe("Notifications");
    expect(tray().closest("section")!.textContent).toContain("Nothing new.");
  });

  it("leaves notices over the page on the desktop, in its notice stack", async () => {
    phone = false;
    act(() => root.render(createElement(Fragment, null, createElement(NoticeStack), createElement(ErrorToasts))));
    act(() => reportError("test:desk", "Couldn't save", "disk full"));
    await settle();

    const notice = document.querySelector("[data-notice]");
    expect(notice).not.toBeNull();
    expect(document.querySelector(".phone-tray")).toBeNull();
    expect(container.contains(notice)).toBe(false);
    expect(notice!.closest("[data-notice-stack]")).not.toBeNull();
  });
});
