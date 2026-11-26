// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// Keep this as .ts because the project test glob intentionally excludes .test.tsx.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const opener = vi.hoisted(() => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => opener);

import { SOCIAL_LINKS } from "../../shared/lib/socialLinks";
import { UsageFooter } from "./UsageFooter";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  opener.openUrl.mockReset();
  opener.openUrl.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderFooter() {
  await act(async () => root.render(createElement(UsageFooter, { providers: [] })));
  return container.querySelector("footer")!;
}

it("shows Incord's four accounts right after the report button, with their exact URLs", async () => {
  const footer = await renderFooter();
  const report = footer.querySelector('[aria-label="Report an issue"]')!;
  const row = footer.querySelector("[data-social-links]")!;
  expect(report).not.toBeNull();
  // The row is the report button's next sibling in the footer's left group.
  const reportItem = Array.from(footer.children).find((child) => child.contains(report))!;
  expect(reportItem.nextElementSibling).toBe(row);

  const links = Array.from(row.querySelectorAll<HTMLAnchorElement>("a"));
  expect(links.map((a) => [a.getAttribute("aria-label"), a.getAttribute("href")])).toEqual([
    ["Incord's website", "https://incord.ai"],
    ["Incord on GitHub", "https://github.com/incordai"],
    ["Incord on X", "https://x.com/incordai"],
    ["Incord on LinkedIn", "https://www.linkedin.com/company/incordai"],
    ["Incord on YouTube", "https://www.youtube.com/@incordai"],
  ]);
  expect(links.map((a) => a.title)).toEqual(SOCIAL_LINKS.map((link) => link.label));
  // The footer's size: the report button's 20px box, not the Settings row's.
  for (const a of links) expect(a.className).toContain("size-5");
});

it("opens a footer link in the system browser through the opener", async () => {
  const footer = await renderFooter();
  const link = footer.querySelector<HTMLAnchorElement>('[aria-label="Incord on YouTube"]')!;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => link.dispatchEvent(event));
  expect(opener.openUrl).toHaveBeenCalledTimes(1);
  expect(opener.openUrl).toHaveBeenCalledWith("https://www.youtube.com/@incordai");
  expect(event.defaultPrevented).toBe(true);
});
