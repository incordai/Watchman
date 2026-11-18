// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUpApprovedWorktree, setupFailure } from "./worktreeSetup";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const config = (approved: boolean, setup: string | null = "pnpm install") => ({
  setup,
  sharedDirectories: [],
  hash: "abc",
  approved,
});

beforeEach(() => invokeMock.mockReset());

describe("setupFailure", () => {
  it("is null for success or for no command, and carries the output tail otherwise", () => {
    expect(setupFailure({ linked: [], exitCode: 0, outputTail: "" })).toBeNull();
    expect(setupFailure({ linked: ["node_modules"], exitCode: null, outputTail: "" })).toBeNull();
    expect(setupFailure({ linked: [], exitCode: 1, outputTail: "ERR_PNPM" })).toBe(
      "The setup command exited with code 1.\nERR_PNPM",
    );
  });
});

describe("setUpApprovedWorktree", () => {
  it("does nothing when the repo has no setup", async () => {
    invokeMock.mockResolvedValueOnce(null);
    await expect(setUpApprovedWorktree("D:/repo", "D:/repo-worktrees/w")).resolves.toBeNull();
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("never runs an unapproved setup for a worker, and says why", async () => {
    invokeMock.mockResolvedValueOnce(config(false));
    const skipped = await setUpApprovedWorktree("D:/repo", "D:/repo-worktrees/w");
    expect(skipped).toContain("isn't approved");
    expect(invokeMock).not.toHaveBeenCalledWith("worktree_setup_run", expect.anything());
  });

  it("reads the worktree's own config and runs an approved setup there", async () => {
    invokeMock
      .mockResolvedValueOnce(config(true))
      .mockResolvedValueOnce({ linked: [], exitCode: 0, outputTail: "" });
    await expect(setUpApprovedWorktree("D:/repo", "D:/repo-worktrees/w")).resolves.toBeNull();
    expect(invokeMock).toHaveBeenNthCalledWith(1, "worktree_setup_config", { cwd: "D:/repo-worktrees/w" });
    expect(invokeMock).toHaveBeenNthCalledWith(2, "worktree_setup_run", {
      cwd: "D:/repo",
      worktree: "D:/repo-worktrees/w",
    });
  });

  it("fails the worker when its setup fails", async () => {
    invokeMock
      .mockResolvedValueOnce(config(true))
      .mockResolvedValueOnce({ linked: [], exitCode: 2, outputTail: "lockfile out of date" });
    await expect(setUpApprovedWorktree("D:/repo", "D:/repo-worktrees/w")).rejects.toThrow(
      "Setting up the worker's checkout failed. The setup command exited with code 2.\nlockfile out of date",
    );
  });
});
