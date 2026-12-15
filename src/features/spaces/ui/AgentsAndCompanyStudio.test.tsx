// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentsStudioView } from "./AgentsStudioView";
import { CompaniesPage } from "./CompaniesPage";
import { CompanyStudioView } from "./CompanyStudioView";
import { SpacesView } from "./SpacesView";

vi.mock("../../../app/shell/WindowControls", () => ({
  WindowControls: () => null,
}));

vi.mock("../../voice/ui/blob/WorkBlob", () => ({
  WorkBlob: ({ state, colours }: { state: string; colours?: { c2: string } }) =>
    createElement("div", { "data-work-blob": state, "data-blob-color": colours?.c2 ?? "" }),
}));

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

describe("AgentsStudioView", () => {
  it("renders all 6 multi-color agent blobs with settings buttons and Coming Soon trigger", () => {
    act(() => root.render(createElement(AgentsStudioView, { onClose: () => {} })));
    const text = host.textContent ?? "";
    for (const name of ["Planner", "Trader", "Marketer", "Researcher", "Builder", "Wellness"]) {
      expect(text).toContain(name);
    }

    const blobs = [...host.querySelectorAll<HTMLElement>("[data-work-blob]")];
    expect(blobs.length).toBeGreaterThanOrEqual(6);
    const colors = new Set(blobs.map((b) => b.dataset.blobColor).filter(Boolean));
    expect(colors.size).toBeGreaterThanOrEqual(6);

    // Every bot exposes a settings icon button that triggers Coming Soon.
    const plannerSettings = host.querySelector<HTMLButtonElement>('button[aria-label="Planner settings"]');
    expect(plannerSettings).not.toBeNull();
    act(() => plannerSettings!.click());
    expect(host.querySelector("[data-studio-coming-soon]")).not.toBeNull();
    expect(host.textContent).toContain("Coming Soon");
    expect(host.textContent).toContain("Configure Planner's model");

    // Dismiss via Got it button.
    const gotIt = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Got it"));
    expect(gotIt).not.toBeUndefined();
    act(() => gotIt!.click());
    expect(host.querySelector("[data-studio-coming-soon]")).toBeNull();
  });

  it("opens AgentsStudioView through SpacesView when selection is agents-studio", () => {
    act(() =>
      root.render(
        createElement(SpacesView, {
          selection: { kind: "agents-studio" },
          onClose: () => {},
        }),
      ),
    );
    expect(host.querySelector("[data-app-agents-studio]")).not.toBeNull();
  });
});

describe("CompanyStudioView", () => {
  it("renders 5 department blobs, shared boardroom group chat, and daily Finance/Marketing/HR widgets", () => {
    act(() => root.render(createElement(CompanyStudioView, { onClose: () => {} })));
    const text = host.textContent ?? "";
    for (const dept of ["Finance", "Marketing", "HR & People", "Engineering & Ops", "Sales & Growth"]) {
      expect(text).toContain(dept);
    }
    expect(text).toContain("Boardroom Group Chat");
    expect(text).toContain("Finance · Daily Report");
    expect(text).toContain("Marketing · Ready to Post");
    expect(text).toContain("HR · Hiring & Team Pulse");

    const blobs = [...host.querySelectorAll<HTMLElement>("[data-work-blob]")];
    expect(blobs.length).toBeGreaterThanOrEqual(5);

    const financeSettings = host.querySelector<HTMLButtonElement>('button[aria-label="Finance settings"]');
    expect(financeSettings).not.toBeNull();
    act(() => financeSettings!.click());
    expect(host.querySelector("[data-studio-coming-soon]")).not.toBeNull();
    expect(host.textContent).toContain("Coming Soon");
    expect(host.textContent).toContain("CFO Bot");
  });

  it("opens CompanyStudioView through SpacesView when selection is company-studio", () => {
    act(() =>
      root.render(
        createElement(SpacesView, {
          selection: { kind: "company-studio" },
          onClose: () => {},
        }),
      ),
    );
    expect(host.querySelector("[data-app-company-studio]")).not.toBeNull();
  });
});

describe("CompaniesPage (Settings)", () => {
  it("shows Coming Soon and does not allow creating a company in Settings", () => {
    act(() => root.render(createElement(CompaniesPage, {})));
    expect(host.querySelector("[data-settings-companies-coming-soon]")).not.toBeNull();
    expect(host.textContent).toContain("Coming Soon");
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector("input")).toBeNull();
    expect(host.textContent).not.toContain("New company");
    expect(host.textContent).not.toContain("Create company");
  });
});
