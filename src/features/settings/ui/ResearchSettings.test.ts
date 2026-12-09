// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHarnessModelOverlays, setHarnessModels, type ModelSetting } from "../../sessions/model/models";
import { HARNESSES } from "../../sessions/model/session";
import { setHarnessAvailability, type HarnessAvailability } from "../../../integrations/harness/core/availabilityState";

vi.mock("./ResearchConnectors", () => ({ ResearchConnectors: () => null }));
vi.mock("./ResearchKeys", () => ({ ResearchKeys: () => null }));
vi.mock("./ResearchWebSearch", () => ({ ResearchWebSearch: () => null, syncResearch: () => undefined, webWindowNote: () => null }));

const { ResearchSettingsPage } = await import("./ResearchSettings");

/*
 * SPEC CHANGED (owner 2026-11-20: EVERY model setting is the orchestrator's: a tab per source and, on each, a model AND an
 * effort picker; a background job defaults to the LOWEST effort): Research's model setting has the same tabs as the job
 * models page, an effort beside each model, low unless one is picked.
 */

const effort: ModelSetting = {
  id: "effort",
  label: "Effort",
  kind: "select",
  value: "high",
  options: ["low", "medium", "high"].map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) })),
};

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setHarnessAvailability({ ...Object.fromEntries(HARNESSES.map((id) => [id, false])), claude: true } as HarnessAvailability);
  setHarnessModels("claude", [{ id: "claude:haiku", nativeId: "haiku", name: "Haiku", harness: "claude", settings: [effort] }]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(ResearchSettingsPage)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  resetHarnessModelOverlays();
});

describe("Settings › Research › Research model", () => {
  it("has the same tabs as every model setting, and an effort on the installed CLI's tab, low by default", () => {
    const agentTabs = container.querySelector('[role=tablist][aria-label="Provider"]')!;
    const tabNodes = [...agentTabs.querySelectorAll("[role=tab]")];
    expect(tabNodes.map((tab) => tab.textContent)).toEqual([
      "Claude",
      "Codex",
      "Antigravity",
      "Copilot",
      "Incode",
      "Local",
      "Manthan",
    ]);
    expect(tabNodes.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Claude",
      "Codex (not available)",
      "Antigravity (not available)",
      "Copilot (not available)",
      "Incode (not available)",
      "Local (not available)",
      "Manthan",
    ]);
    const labels = [...container.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
    expect(labels).toContain("Claude research effort: Low");
  });
});
