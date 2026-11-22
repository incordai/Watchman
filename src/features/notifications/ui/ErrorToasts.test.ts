// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../app/shell/noticeLayer", async (actual) => ({
  ...(await actual<typeof import("../../../app/shell/noticeLayer")>()),
  useNoticeLayer: () => document.body,
}));

const { ErrorToasts } = await import("./ErrorToasts");
const { clearError, reportError, reportInfo, resetErrorNoticesForTests } = await import("../model/errorNotices");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetErrorNoticesForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(ErrorToasts)));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const card = (title: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-notice]")].find((c) => c.textContent?.includes(title))!;

it("shows an info notice as a card of its own kind, not as an alert", () => {
  act(() => reportInfo("chat:model-start", "Starting Incord Mini on this PC", "About 20 seconds longer."));
  const info = card("Starting Incord Mini");
  expect(info.dataset.noticeTone).toBe("info");
  expect(info.getAttribute("role")).toBe("status");
});

it("offers a card's action as a button that runs it", () => {
  const run = vi.fn();
  act(() => reportError("chat:save-memory", "Couldn't save the chat to memory", "offline", { label: "Save again", run }));
  const failed = card("Couldn't save the chat");
  expect(failed.dataset.noticeTone).toBe("error");
  const button = [...failed.querySelectorAll("button")].find((b) => b.textContent === "Save again")!;
  act(() => button.click());
  expect(run).toHaveBeenCalledOnce();
});

// A repeated failure must neither extend nor restart a visible toast's deadline.
it("dismisses after five seconds and stays dismissed while the failure continues", () => {
  vi.useFakeTimers();
  act(() => reportError("repeat", "Repeated error", "offline"));
  act(() => vi.advanceTimersByTime(4_999));
  act(() => reportError("repeat", "Repeated error", "offline"));
  expect(card("Repeated error")).toBeDefined();
  act(() => vi.advanceTimersByTime(1));
  expect(card("Repeated error")).toBeUndefined();
  act(() => reportError("repeat", "Repeated error", "offline"));
  expect(card("Repeated error")).toBeUndefined();
});

// Time under a newer card must not consume the older card's display time.
it("resumes the remaining timer when a covered notice is revealed", async () => {
  vi.useFakeTimers();
  act(() => reportInfo("older", "Older notice"));
  act(() => vi.advanceTimersByTime(2_000));
  const notice = card("Older notice");
  await act(async () => { notice.hidden = true; });
  act(() => vi.advanceTimersByTime(10_000));
  expect(notice.isConnected).toBe(true);
  await act(async () => { notice.hidden = false; });
  act(() => vi.advanceTimersByTime(2_999));
  expect(notice.isConnected).toBe(true);
  act(() => vi.advanceTimersByTime(1));
  expect(notice.isConnected).toBe(false);
});

// The old timer cannot dismiss a fresh occurrence of the same notice.
it("closes immediately and starts a new timer after the issue clears", () => {
  vi.useFakeTimers();
  act(() => reportInfo("status", "Ready"));
  act(() => vi.advanceTimersByTime(2_000));
  act(() => card("Ready").querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
  expect(card("Ready")).toBeUndefined();
  act(() => {
    clearError("status");
    reportInfo("status", "Ready again");
  });
  act(() => vi.advanceTimersByTime(3_000));
  expect(card("Ready again")).toBeDefined();
  act(() => vi.advanceTimersByTime(2_000));
  expect(card("Ready again")).toBeUndefined();
});
