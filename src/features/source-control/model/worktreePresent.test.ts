// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { newSession } from "../../sessions/model/session";
import {
  detachSessionWorktree,
  worktreeGoneMessage,
  worktreePresent,
} from "./worktrees";

describe("a worktree removed outside Watchman", () => {
  it("is reported by the cheap folder check", async () => {
    invoke.mockResolvedValueOnce(false);
    await expect(worktreePresent("/repo-worktrees/gone")).resolves.toBe(false);
    expect(invoke).toHaveBeenCalledWith("worktree_present", {
      path: "/repo-worktrees/gone",
    });
  });

  it("counts as present when the check itself fails, so the turn runs as before", async () => {
    invoke.mockRejectedValueOnce(new Error("no route"));
    await expect(worktreePresent("/repo-worktrees/x")).resolves.toBe(true);
  });

  it("names the missing path and leaves the session ready for the working-copy picker", () => {
    const session = {
      ...newSession("claude", "/repo"),
      worktreeCwd: "/repo-worktrees/gone",
    };
    const detached = detachSessionWorktree(session, session.cwd, "/repo-worktrees/gone");
    expect(detached.worktreeRemoved).toBe(true);
    expect(detached.cwd).toBe("/repo");
    expect(detached.worktreeCwd).toBe("/repo-worktrees/gone");
    expect(worktreeGoneMessage("/repo-worktrees/gone")).toContain("/repo-worktrees/gone");
  });
});
