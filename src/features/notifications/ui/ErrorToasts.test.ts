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
const { reportError, reportInfo, resetErrorNoticesForTests } = await import("../model/errorNotices");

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
