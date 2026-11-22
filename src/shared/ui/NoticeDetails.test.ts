// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoticeDetails } from "./NoticeDetails";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const toggle = () => host.querySelector<HTMLButtonElement>("[data-notice-details] button")!;

// Fails if the technical text is in the page before the owner asks for it, or does not open on a click.
it("is closed by default, with the text not in the page, and opens and closes on a click", () => {
  act(() => root.render(createElement(NoticeDetails, { text: "ENOENT: no such file, open 'C:\\a\\b.json'" })));
  expect(toggle().textContent).toBe("Show details");
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  expect(host.textContent).not.toContain("ENOENT");
  expect(host.querySelector("[data-notice-details-text]")).toBeNull();

  act(() => toggle().click());
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
  expect(toggle().textContent).toBe("Hide details");
  expect(host.querySelector("[data-notice-details-text]")!.textContent).toContain("ENOENT");

  act(() => toggle().click());
  expect(host.querySelector("[data-notice-details-text]")).toBeNull();
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
});

it("shows nothing when there is nothing technical to say", () => {
  act(() => root.render(createElement(NoticeDetails, { text: "  \n" })));
  expect(host.querySelector("[data-notice-details]")).toBeNull();
});

it("slides without motion when the owner asked for less of it", () => {
  act(() => root.render(createElement(NoticeDetails, { text: "x" })));
  act(() => toggle().click());
  expect(host.querySelector("#" + CSS.escape(toggle().getAttribute("aria-controls")!))!.className).toContain("motion-reduce:transition-none");
});
