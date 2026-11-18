// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectRail } from "./ProjectRail";

vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(phone: boolean) {
  const props: ComponentProps<typeof ProjectRail> = {
    cwd: "",
    recents: [],
    onSelectProject: () => {},
    onOpenProject: () => {},
    onSearch: () => {},
    onOpenInbox: () => {},
    onOpenAutomations: () => {},
    onOpenMemory: () => {},
    onOpenNetwork: () => {},
    onOpenChat: () => {},
    onOpenSettings: () => {},
    phone,
  };
  act(() => root.render(createElement(ProjectRail, props)));
}

const labels = () =>
  [...host.querySelectorAll("button")].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent ?? "",
  );

/** The pages the phone footer (PhoneFooter.tsx) already opens. */
const FOOTER_PAGES = ["Inbox", "Automations", "Memory", "Network", "Chat"];

it("keeps the desktop page links on the desktop", () => {
  render(false);
  const shown = labels();
  for (const page of FOOTER_PAGES) expect(shown, page).toContain(page);
  expect(shown.some((label) => label.startsWith("Settings"))).toBe(true);
});

it("shows a phone only the projects, not the footer's pages again", () => {
  render(true);
  const shown = labels();
  for (const page of FOOTER_PAGES) expect(shown, page).not.toContain(page);
  expect(shown.some((label) => label.startsWith("Search"))).toBe(false);
  expect(shown.some((label) => label.startsWith("Settings"))).toBe(false);
  expect(host.textContent).toContain("Projects");
  expect(host.textContent).toContain("No projects yet");
});
