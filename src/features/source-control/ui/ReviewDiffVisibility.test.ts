// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildUnifiedFile } from "../model/unifiedDiff";
import type { UnifiedDiffFileModel } from "./UnifiedDiffView";

const native = vi.hoisted(() => ({
  commits: vi.fn(),
  commitFile: vi.fn(),
  diffFiles: vi.fn(),
  fileDiff: vi.fn(),
  status: vi.fn(),
  sessionFile: vi.fn(),
  gitListeners: new Set<() => void>(),
  reviewListeners: new Set<(id: string) => void>(),
  models: null as UnifiedDiffFileModel[] | null,
}));
vi.mock("../../../platform/tauri/fs", () => ({
  gitCommitFiles: native.commits,
  gitCommitFileDiff: native.commitFile,
  gitDiffFiles: native.diffFiles,
  gitFileDiff: native.fileDiff,
  gitStageFile: vi.fn(),
  gitDiscardFile: vi.fn(),
  gitStageContents: vi.fn(),
  notifyGitChanged: vi.fn(),
  subscribeGitChanged: (listener: () => void) => {
    native.gitListeners.add(listener);
    return () => native.gitListeners.delete(listener);
  },
}));
vi.mock("../../sessions/model/checkpoint", () => ({
  sessionCheckpointStatus: native.status,
  sessionCheckpointFileDiff: native.sessionFile,
  subscribeReviewChanged: (listener: (id: string) => void) => {
    native.reviewListeners.add(listener);
    return () => native.reviewListeners.delete(listener);
  },
}));
vi.mock("../model/diffWorker", () => ({ prepareUnifiedDiff: vi.fn() }));
vi.mock("../../files/editor/editorGit", () => ({ stageChunkText: vi.fn() }));
vi.mock("./UnifiedDiffView", () => ({
  UnifiedDiffView: ({ files }: { files: UnifiedDiffFileModel[] }) => {
    native.models = files;
    return null;
  },
}));
import { prepareUnifiedDiff } from "../model/diffWorker";
import { CommitDiff } from "./CommitDiff";
import { SessionChangesDiff } from "./SessionChangesDiff";
import { WorkingTreeDiff } from "./WorkingTreeDiff";

let root: Root;
let host: HTMLDivElement;
const file = {
  path: "/repo/a.ts",
  relative: "a.ts",
  status: "modified",
  additions: 1,
  deletions: 1,
  staged: false,
  unstaged: true,
};
const snapshot = {
  original: "old\n",
  current: "new\n",
  binary: false,
  tooLarge: false,
};
function never<T>() {
  return new Promise<T>(() => {});
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  native.gitListeners.clear();
  native.reviewListeners.clear();
  native.models = null;
  native.commits.mockResolvedValue([file]);
  native.commitFile.mockResolvedValue(snapshot);
  native.diffFiles.mockResolvedValue({ files: [file] });
  native.fileDiff.mockResolvedValue(snapshot);
  native.status.mockResolvedValue({ files: [file] });
  native.sessionFile.mockResolvedValue(snapshot);
  vi.mocked(prepareUnifiedDiff).mockImplementation(async (old, next) =>
    buildUnifiedFile(old, next),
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

const commit = (visible: boolean) =>
  act(async () =>
    root.render(createElement(CommitDiff, { cwd: "/repo", sha: "abc", visible })),
  );

it("does not load a background commit review until its tab is shown", async () => {
  await commit(false);
  expect(native.commits).not.toHaveBeenCalled();
  expect(native.models).toBeNull();
  await commit(true);
  expect(native.commits).toHaveBeenCalledOnce();
  expect(prepareUnifiedDiff).toHaveBeenCalledOnce();
  expect(native.models?.[0].blocks.length).toBeGreaterThan(0);
});

it("keeps a commit review on screen while it is checked again after returning", async () => {
  // A file that failed to load leaves the review incomplete, so returning to
  // the tab checks the commit again (a complete one is not re-read at all).
  native.commitFile.mockRejectedValueOnce(new Error("busy"));
  await commit(true);
  const shown = native.models;
  await commit(false);
  native.commits.mockReturnValueOnce(never());
  native.models = null;
  await commit(true);
  expect(native.commits).toHaveBeenCalledTimes(2);
  // Still rendering the loaded review rather than a blank loading spinner.
  expect(host.querySelector(".animate-spin")).toBeNull();
  expect(native.models).toEqual(shown);
});

it("refreshes a session review in place when a new checkpoint lands", async () => {
  await act(async () =>
    root.render(
      createElement(SessionChangesDiff, { cwd: "/repo", sessionId: "s1" }),
    ),
  );
  expect(native.models?.[0].emptyMessage).toBeUndefined();
  native.status.mockReturnValueOnce(never());
  await act(async () => {
    for (const listener of native.reviewListeners) listener("s1");
  });
  expect(native.status).toHaveBeenCalledTimes(2);
  // The loaded review stays up instead of dropping back to the spinner.
  expect(host.querySelector(".animate-spin")).toBeNull();
  expect(native.models?.[0].emptyMessage).toBeUndefined();
});

it("keeps loaded working-tree diffs while a Git refresh reloads them", async () => {
  vi.useFakeTimers();
  try {
    await act(async () =>
      root.render(
        createElement(WorkingTreeDiff, { cwd: "/repo", focusPath: file.path }),
      ),
    );
    expect(native.models?.[0].emptyMessage).toBeUndefined();
    native.fileDiff.mockReturnValueOnce(never());
    await act(async () => {
      for (const listener of native.gitListeners) listener();
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(native.diffFiles).toHaveBeenCalledTimes(2);
    expect(native.models?.[0].emptyMessage).toBeUndefined();
    expect(native.models?.[0].blocks.length).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});
