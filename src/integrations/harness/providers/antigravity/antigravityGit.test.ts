// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PARITY ROW 5 (2026-11-17): Antigravity writes a session's title, a commit message, PR text and a branch name
 * through its `agy` CLI text runner, as Grok does through its own, so an agy-only machine has every background
 * text job. The runner is a stand-in that records each prompt and answers what a model would.
 */

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  staged: vi.fn(),
  range: vi.fn(),
}));
vi.mock("./antigravityText", () => ({ runAntigravityTextPrompt: mocks.run, stopAntigravityTextPrompt: vi.fn() }));
vi.mock("../../../../platform/tauri/fs", () => ({ gitStagedContext: mocks.staged, gitRangeContext: mocks.range }));

const {
  generateAntigravityBranchName,
  generateAntigravityCommitMessage,
  generateAntigravityPrContent,
  generateAntigravitySessionTitle,
} = await import("./antigravityGit");

beforeEach(() => {
  mocks.run.mockReset();
  mocks.staged.mockReset().mockResolvedValue({ branch: "main", summary: "M src/a.ts", patch: "+x" });
  mocks.range.mockReset().mockResolvedValue({ base: "main", head: "mc/fix", commitSummary: "Fix the login redirect", diffSummary: "", diffPatch: "" });
});

describe("Antigravity's background text", () => {
  // Fails if a job does not reach agy's text runner with the cwd and the background model, or its answer is not parsed.
  it("writes a title, a commit message, PR text and a branch name through agy's text runner", async () => {
    mocks.run.mockResolvedValueOnce('{"title":"Fix the login redirect"}');
    const title = await generateAntigravitySessionTitle({ sessionId: "s", cwd: "/w/p", message: "the login redirect loops", model: "gemini-flash" });
    expect(title?.title).toBeTruthy();
    expect(mocks.run.mock.calls[0][0]).toMatchObject({ cwd: "/w/p", model: "gemini-flash" });

    mocks.run.mockResolvedValueOnce('{"subject":"Fix the login redirect","body":"Stop the loop on an expired session."}');
    const message = await generateAntigravityCommitMessage("/w/p", undefined, "gemini-flash");
    expect(message).toContain("Fix the login redirect");
    expect(mocks.run.mock.calls[1][0]).toMatchObject({ cwd: "/w/p", model: "gemini-flash" });

    mocks.run.mockResolvedValueOnce('{"title":"Fix the login redirect","body":"Stops the loop."}');
    const pr = await generateAntigravityPrContent("/w/p");
    expect(pr).toMatchObject({ base: "main", head: "mc/fix" });
    expect(pr?.title).toBeTruthy();

    mocks.run.mockResolvedValueOnce("fix-login-redirect");
    expect(await generateAntigravityBranchName("/w/p", "the login redirect loops")).toBeTruthy();
    expect(mocks.run).toHaveBeenCalledTimes(4);
  });

  // Fails if a failed run breaks the caller: a title or branch name is simply none, a PR falls back to the commits.
  it("answers none, or the commits, when agy fails", async () => {
    mocks.run.mockRejectedValue(new Error("agy is not signed in"));
    expect(await generateAntigravitySessionTitle({ sessionId: "s", cwd: "/w/p", message: "x" })).toBeNull();
    expect(await generateAntigravityBranchName("/w/p", "x")).toBeNull();
    expect(await generateAntigravityPrContent("/w/p")).toMatchObject({ title: "Fix the login redirect", base: "main" });
    await expect(generateAntigravityCommitMessage("/w/p")).rejects.toThrow();
  });
});
