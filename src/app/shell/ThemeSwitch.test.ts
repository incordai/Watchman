// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const saved: string[] = [];
vi.mock("../../features/settings/model/appearance", () => ({
  applyThemePreference: (value: string) => {
    document.documentElement.classList.toggle("theme-light", value === "light");
    return value;
  },
  saveThemePreference: (value: string) => saved.push(value),
}));

import { ThemeSwitch } from "./ThemeSwitch";

// The owner, 2026-10-26: light or dark in one click, beside the full logo.
it("switches between dark and light, applying and saving the choice", async () => {
  document.documentElement.classList.remove("theme-light");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(ThemeSwitch)));
  const button = host.querySelector<HTMLButtonElement>("[data-theme-switch]")!;
  expect(button.getAttribute("aria-label")).toBe("Switch to light");

  await act(async () => button.click());
  expect(document.documentElement.classList.contains("theme-light")).toBe(true);
  expect(button.getAttribute("aria-label")).toBe("Switch to dark");

  await act(async () => button.click());
  expect(document.documentElement.classList.contains("theme-light")).toBe(false);
  expect(saved).toEqual(["light", "dark"]);
  await act(async () => root.unmount());
});
