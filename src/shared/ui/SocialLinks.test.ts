// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ openUrl: vi.fn(), web: false }));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => mocks.web }));

import { SOCIAL_LINKS } from "../lib/socialLinks";
import { SocialLinks } from "./SocialLinks";

const EXPECTED = [
  ["Incord's website", "https://incord.ai"],
  ["Incord on GitHub", "https://github.com/incordai"],
  ["Incord on X", "https://x.com/incordai"],
  ["Incord on LinkedIn", "https://www.linkedin.com/company/incordai"],
  ["Incord on YouTube", "https://www.youtube.com/@incordai"],
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.openUrl.mockReset();
  mocks.openUrl.mockResolvedValue(undefined);
  mocks.web = false;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderLinks() {
  await act(async () => root.render(createElement(SocialLinks)));
  return Array.from(container.querySelectorAll<HTMLAnchorElement>("a"));
}

it("keeps the website and the four @incordai accounts in one list, the website first", () => {
  expect(SOCIAL_LINKS.map((link) => [link.label, link.url])).toEqual(EXPECTED);
});

it("shows an icon link for each account, with its label, tooltip and exact URL", async () => {
  const links = await renderLinks();
  expect(links.map((a) => [a.getAttribute("aria-label"), a.getAttribute("href")])).toEqual(EXPECTED);
  for (const [index, a] of links.entries()) {
    expect(a.title).toBe(EXPECTED[index][0]);
    expect(a.querySelector("svg")).not.toBeNull();
  }
});

it("opens a clicked link in the system browser through the opener", async () => {
  const links = await renderLinks();
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => links[2].dispatchEvent(event));
  expect(mocks.openUrl).toHaveBeenCalledTimes(1);
  expect(mocks.openUrl).toHaveBeenCalledWith("https://x.com/incordai");
  expect(event.defaultPrevented).toBe(true);
});

it("lets the phone open a link in a new tab instead", async () => {
  mocks.web = true;
  const links = await renderLinks();
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  // Seen at the document, after React's own listener on the root: the app left
  // the click alone. Cancelled here only so happy-dom does not navigate.
  let leftToBrowser = false;
  const watch = (e: Event) => {
    leftToBrowser = !e.defaultPrevented;
    e.preventDefault();
  };
  document.addEventListener("click", watch);
  await act(async () => links[0].dispatchEvent(event));
  document.removeEventListener("click", watch);
  expect(leftToBrowser).toBe(true);
  expect(mocks.openUrl).not.toHaveBeenCalled();
  expect(links[0].target).toBe("_blank");
  expect(links[0].rel).toBe("noopener noreferrer");
});
