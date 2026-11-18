// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const view = vi.hoisted(() => ({ answer: {} as unknown }));
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: async () => view.answer,
}));

const { RoadmapProgress } = await import("./RoadmapProgress");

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
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const show = async () => {
  await act(async () => root.render(createElement(RoadmapProgress, { cwd: "/work/shop", busy: false })));
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 10)));
};

describe("the roadmap line above the message box", () => {
  // Fails if the owner cannot see where the roadmap is, or the milestones are missing from the hover.
  it("shows how far the roadmap is and the milestones on hover", async () => {
    view.answer = {
      registered: true,
      setup_done: true,
      milestones: [
        { id: "m1", title: "Scaffold", status: "committed", body: "" },
        { id: "m2", title: "Home", status: "in progress", body: "" },
      ],
      next: "m2",
      finished: false,
      stopped: false,
    };
    await show();
    const line = host.querySelector("[data-roadmap-progress]");
    expect(line?.textContent).toBe("Roadmap: 1 of 2 done, next m2 Home");
    expect(line?.getAttribute("title")).toContain("m2 Home: in progress");
  });

  // Fails if a folder with no roadmap shows a line.
  it("shows nothing for a folder with no roadmap", async () => {
    view.answer = { registered: false, setup_done: false, milestones: [], next: null, finished: false, stopped: false };
    await show();
    expect(host.querySelector("[data-roadmap-progress]")).toBeNull();
  });
});
