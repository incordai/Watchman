// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const git = vi.hoisted(() => ({
  listWorktrees: vi.fn(async () => ({ worktrees: [], defaultRoot: "/repo-worktrees" })),
  worktreesStamp: vi.fn(async () => 100),
}));
vi.mock("../model/worktrees", () => git);

import { STAMP_POLL_MS, useProjectWorktrees } from "./useProjectWorktrees";

function Probe({ cwd }: { cwd: string }) {
  useProjectWorktrees(cwd);
  return null;
}

describe("useProjectWorktrees", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    git.listWorktrees.mockClear();
    git.worktreesStamp.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("reloads the list when a worktree appears or goes without Watchman knowing, and only then", async () => {
    git.worktreesStamp.mockResolvedValue(100);
    await act(async () => root.render(createElement(Probe, { cwd: "/repo-stamp" })));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const first = git.listWorktrees.mock.calls.length;
    expect(first).toBe(1);

    // Nothing changed: polling does not reload.
    await act(async () => vi.advanceTimersByTimeAsync(STAMP_POLL_MS * 2));
    expect(git.listWorktrees).toHaveBeenCalledTimes(first);

    // An agent ran `git worktree add`: the next check reloads, once.
    git.worktreesStamp.mockResolvedValue(200);
    await act(async () => vi.advanceTimersByTimeAsync(STAMP_POLL_MS));
    expect(git.listWorktrees).toHaveBeenCalledTimes(first + 1);
    await act(async () => vi.advanceTimersByTimeAsync(STAMP_POLL_MS));
    expect(git.listWorktrees).toHaveBeenCalledTimes(first + 1);
  });

  it("stops polling once nothing shows the list", async () => {
    git.worktreesStamp.mockResolvedValue(1);
    await act(async () => root.render(createElement(Probe, { cwd: "/repo-unmount" })));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => root.render(null));
    const checks = git.worktreesStamp.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(STAMP_POLL_MS * 3));
    expect(git.worktreesStamp).toHaveBeenCalledTimes(checks);
  });
});
