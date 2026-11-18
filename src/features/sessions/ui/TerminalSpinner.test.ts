// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// Keep this as .ts because the project test glob intentionally excludes .test.tsx.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TerminalSpinner } from "./TerminalSpinner";

// The working mark is Incord's turbine turning, not braille dots, and it keeps
// the caller's classes (size and colour come from the caller's text classes).
it("shows the Incord mark turning, in the caller's colour", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(TerminalSpinner, { className: "w-3 text-accent" })));

  const mark = host.querySelector("[data-working-mark]");
  expect(mark?.className).toBe("w-3 text-accent");
  const svg = mark?.querySelector("svg");
  expect(svg?.querySelector("path")?.getAttribute("d")?.startsWith("M20.27,4.74")).toBe(true);
  expect(svg?.getAttribute("class")).toContain("motion-safe:animate-[spin_1.4s_linear_infinite]");
  expect(host.textContent).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);

  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
