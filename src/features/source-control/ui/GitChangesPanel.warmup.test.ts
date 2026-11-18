// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../platform/tauri/fs", () => ({
  gitDiffIndex: vi.fn(() => new Promise(() => {})),
  gitHistory: vi.fn(() => new Promise(() => {})),
  gitPrStatus: vi.fn(async () => null),
  notifyGitChanged: vi.fn(),
  subscribeGitChanged: () => () => {},
  basename: (path: string) => path.split("/").pop() ?? path,
}));
vi.mock("../../../integrations/harness", () => ({
  generateCommitMessage: vi.fn(async () => ""),
  generatePrContent: vi.fn(async () => null),
}));
vi.mock("../../files/model/fileWatch", () => ({
  invalidateWatchedFiles: vi.fn(),
  nudgeWatchedFiles: vi.fn(),
}));
vi.mock("../../inbox/model/inboxSelfActivity", () => ({
  recordInboxSelfActivity: vi.fn(),
}));
vi.mock("./WorkingTreeDiff", () => ({
  WorkingTreeDiff: () => createElement("main", null, "Working tree review"),
}));

// Each test re-imports the panel so the surface starts cold; transform the
// large module graph once up front, the way a static import would at collection.
beforeAll(async () => {
  await import("./GitChangesPanel");
}, 60_000);

let panelHost: HTMLDivElement;
let panelRoot: Root;
let reviewHost: HTMLDivElement;
let reviewRoot: Root;

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  panelHost = document.createElement("div");
  reviewHost = document.createElement("div");
  document.body.append(panelHost, reviewHost);
  panelRoot = createRoot(panelHost);
  reviewRoot = createRoot(reviewHost);
});

afterEach(async () => {
  await act(async () => {
    panelRoot.unmount();
    reviewRoot.unmount();
  });
  panelHost.remove();
  reviewHost.remove();
  vi.unstubAllGlobals();
});

/** Opens Changes, then shows the first review the way FilePane would. */
async function openChangesThenReview(enabled: boolean) {
  const { GitChangesPanel } = await import("./GitChangesPanel");
  const { WorkingTreeDiffSurface } = await import("./workingTreeDiffSurface");
  await act(async () =>
    panelRoot.render(
      createElement(GitChangesPanel, {
        cwd: "/repo",
        enabled,
        onOpenFile: vi.fn(),
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    ),
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  // A synchronous commit: only an already-loaded surface can paint here.
  act(() =>
    reviewRoot.render(
      createElement(WorkingTreeDiffSurface, { cwd: "/repo", visible: true }),
    ),
  );
}

it("warms the review while Changes is open, so the first file renders at once", async () => {
  await openChangesThenReview(true);
  expect(reviewHost.textContent).toBe("Working tree review");
});

it("does not load the review while the Changes panel is hidden", async () => {
  await openChangesThenReview(false);
  expect(reviewHost.textContent).toBe("");
});
