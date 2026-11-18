// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectRail } from "./ProjectRail";
import { loadPinnedProjects } from "../../features/projects/model/recents";

vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

// Windows paths, as the owner's projects are: the rail keys projects by
// `pathKey` (lower-case on Windows) while pins are saved as written, and an
// effect that compared the two dropped every pin on each load (2026-10-26).
const PATHS = ["D:/Projects/Alpha", "D:/Projects/Beta", "D:/Projects/Gamma"];

function render() {
  act(() =>
    root.render(
      createElement(ProjectRail, {
        cwd: "",
        recents: PATHS.map((path, i) => ({ path, openedAt: i + 1 })),
        onSelectProject: () => {},
        onOpenProject: () => {},
        onOpenSettings: () => {},
        phone: false,
      }),
    ),
  );
}

const pinButton = (path: string, label: "Pin project" | "Unpin project") =>
  host.querySelector<HTMLElement>(`[data-project-path="${path}"]`)?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

it("keeps every pinned project, with no limit, across a refresh", () => {
  render();
  for (const path of PATHS) {
    const button = pinButton(path, "Pin project");
    expect(button, `pin button for ${path}`).toBeTruthy();
    act(() => button!.click());
  }
  expect(loadPinnedProjects()).toEqual(PATHS);

  // A refresh: the rail mounts again from what was saved.
  act(() => root.unmount());
  root = createRoot(host);
  render();

  expect(loadPinnedProjects()).toEqual(PATHS);
  for (const path of PATHS) {
    expect(pinButton(path, "Unpin project"), `${path} is still pinned after the refresh`).toBeTruthy();
  }
});
