// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: () => true,
  probeHarnessAvailability: () => Promise.resolve(),
  subscribeHarnessAvailability: () => () => undefined,
}));
vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogs: () => Promise.resolve(),
}));

import { ModelPicker } from "./ModelPicker";
import { resetHarnessModelOverlays, setHarnessModels } from "../model/models";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetHarnessModelOverlays();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  resetHarnessModelOverlays();
  container.remove();
  vi.unstubAllGlobals();
});

// The real Popover places the list (shared/ui/Popover.tsx with
// shared/lib/popover.ts); this checks what the two produce together.
it("keeps the whole model list reachable in a short or zoomed window", () => {
  vi.stubGlobal("innerHeight", 200);
  setHarnessModels("cursor", [
    {
      id: "cursor:composer-2.5",
      harness: "cursor",
      name: "Composer 2.5",
      nativeId: "composer-2.5",
      settings: [],
    },
  ]);
  act(() =>
    root.render(
      createElement(ModelPicker, {
        harness: "cursor",
        model: "cursor:composer-2.5",
        values: {},
        hideSettings: true,
        onChange: vi.fn(),
        onSettingsChange: vi.fn(),
      }),
    ),
  );
  act(() =>
    container
      .querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
      .click(),
  );
  const list = document.body.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Models"]',
  )!;
  expect(list).not.toBeNull();
  // The visible box is the window less the popover's 8px margins and frame.
  const reachable = 200 - 8 * 2;
  const frame = list.parentElement!;
  expect(parseFloat(frame.style.maxHeight)).toBeLessThanOrEqual(reachable);
  expect(parseFloat(list.style.maxHeight)).toBeLessThanOrEqual(reachable);
  expect(parseFloat(list.style.minHeight || "0")).toBeLessThanOrEqual(
    reachable,
  );
});
