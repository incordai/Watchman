// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoticeStack } from "../../../app/shell/NoticeStack";
import type { SessionReminder } from "../model/sessionReminders";
import { ReminderNotices } from "./ReminderNotices";

let host: HTMLDivElement;
let root: Root;
let onRetry: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  onRetry = vi.fn();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const reminder = (sessionId: string, dueAt: number) =>
  ({
    sessionId,
    dueAt,
    title: `Session ${sessionId}`,
    harness: "claude",
    cwd: "/work/demo",
  }) as unknown as SessionReminder;

function render(reminders: SessionReminder[], error: string | null) {
  act(() =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(NoticeStack),
        createElement(ReminderNotices, {
          reminders,
          error,
          onOpen: () => {},
          onSnooze: () => {},
          onDismiss: () => {},
          onRetry,
          onOpenSettings: () => {},
        }),
      ),
    ),
  );
}

// The card portals into the app's notice stack (`app/shell/NoticeStack.tsx`), as App.tsx mounts them.
const card = () => document.querySelector('section[aria-label="Due reminders"]');
const close = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss due reminders"]');
const click = (button: HTMLButtonElement | null) => act(() => button!.click());

it("closes a load error with the X, and it stays closed while the same failure goes on", () => {
  render([], "offline");
  expect(card()?.textContent).toContain("Your reminders did not load.");
  // The reason is behind "Show details", closed until clicked.
  expect(card()?.textContent).not.toContain("offline");
  expect(close()?.tagName).toBe("BUTTON");

  click(close());
  expect(card()).toBeNull();
  // The 30-second poll fails the same way: still closed.
  render([], "offline");
  expect(card()).toBeNull();

  // A different failure comes back.
  render([], "engine stopped");
  expect(card()?.textContent).toContain("Your reminders did not load.");
  click(close());
  expect(card()).toBeNull();

  // A load that worked, then a new failure (even with the same text): back.
  render([], null);
  render([], "engine stopped");
  expect(card()).not.toBeNull();
});

it("still retries from the error", () => {
  render([], "offline");
  const retry = [...document.querySelectorAll("button")].find((b) => b.textContent === "Retry");
  click(retry!);
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(card()).not.toBeNull();
});

it("closes due reminders with the X until another one comes due", () => {
  const first = reminder("a", 1000);
  render([first], null);
  expect(card()?.textContent).toContain("Session a");

  click(close());
  expect(card()).toBeNull();
  render([first], null);
  expect(card()).toBeNull();

  // Another reminder came due: the card is back, with both.
  render([first, reminder("b", 2000)], null);
  expect(card()?.textContent).toContain("Session a");
  expect(card()?.textContent).toContain("Session b");
  click(close());
  expect(card()).toBeNull();

  // The first one snoozed and due again is a new reminder.
  render([reminder("a", 5000), reminder("b", 2000)], null);
  expect(card()).not.toBeNull();
});
