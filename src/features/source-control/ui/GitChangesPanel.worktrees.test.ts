// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
// A project with an agent's worktree beside its main checkout.
vi.mock("../hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({
    data: {
      worktrees: [
        { path: "/repo", branch: "main", head: "0123456", isMain: true, locked: false, prunable: false, missing: false, dirty: false, unpushed: 0, sessionIds: [] },
        { path: "/repo-worktrees/login", branch: "mc/login", head: "89abcde", isMain: false, locked: false, prunable: false, missing: false, dirty: true, unpushed: 0, sessionIds: [] },
      ],
      defaultRoot: "/repo-worktrees",
    },
    error: undefined,
    refresh: vi.fn(),
  }),
}));
vi.mock("../hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: () => null,
  applyProjectDiffStats: vi.fn(),
}));

const { GitChangesPanel } = await import("./GitChangesPanel");

let host: HTMLDivElement;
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
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("lists only the edited files: a project's worktrees are shown in the Sessions tab, not in Changes", async () => {
  await act(async () =>
    root.render(
      createElement(GitChangesPanel, {
        cwd: "/repo",
        enabled: true,
        onOpenFile: vi.fn(),
        onOpenAllChanges: vi.fn(),
        onOpenCommit: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector('section[aria-label="Worktrees"]')).toBeNull();
  expect(host.querySelector("[data-worktree-row]")).toBeNull();
});
