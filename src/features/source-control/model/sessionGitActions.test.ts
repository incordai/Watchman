// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { GitChangedFile } from "../../../platform/tauri/fs";
import type { Block } from "../../sessions/model/session";
import {
  gitActionFromMessage,
  gitActionMessage,
  gitActionPrompt,
  gitOffers,
  sessionCommitted,
  sessionEditedPaths,
  sessionGitState,
} from "./sessionGitActions";

const CWD = "/repo";

function edit(path: string, extra: Partial<NonNullable<Block["tool"]>> = {}): Block {
  return {
    id: crypto.randomUUID(),
    role: "tool",
    text: "",
    tool: { kind: "edit", title: `Edit ${path}`, status: "completed", preview: { kind: "write", path }, ...extra },
  };
}

function changed(relative: string, staged: boolean, unstaged: boolean): GitChangedFile {
  return { path: `${CWD}/${relative}`, relative, status: "modified", additions: 1, deletions: 0, staged, unstaged };
}

const index = (files: GitChangedFile[], extra: { head?: string | null; remote?: string | null; headPushed?: boolean } = {}) => ({
  files,
  head: "abc123",
  remote: "origin",
  headPushed: true,
  ...extra,
});

describe("the session's own edits", () => {
  it("lists each edited file once, absolute, skipping reads, failures and other tools", () => {
    const blocks: Block[] = [
      edit("src/a.ts"),
      edit("/repo/src/a.ts"),
      edit("src/b.ts", { status: "failed" }),
      { id: "r", role: "tool", text: "", tool: { kind: "read", preview: { kind: "read", path: "src/c.ts" } } },
      { id: "u", role: "user", text: "fix it" },
      edit("/elsewhere/d.ts"),
    ];
    expect(sessionEditedPaths(blocks, CWD)).toEqual(["/repo/src/a.ts", "/elsewhere/d.ts"]);
  });

  it("matches Windows paths whatever their case or slashes", () => {
    const paths = sessionEditedPaths([edit("C:\\Repo\\src\\a.ts")], "C:/Repo");
    const state = sessionGitState(
      index([{ ...changed("src/a.ts", false, true), path: "c:/repo/src/a.ts" }]),
      paths,
      "C:/Repo",
      false,
    );
    expect(state.unstaged).toBe(true);
  });
});

describe("where the session's work stands", () => {
  const mine = ["/repo/src/a.ts"];

  it("counts only files the session edited, never another agent's", () => {
    expect(sessionGitState(index([changed("src/other.ts", true, true)]), mine, CWD, false)).toEqual({
      unstaged: false,
      staged: false,
      unpushed: false,
    });
    expect(sessionGitState(index([changed("src/a.ts", false, true)]), mine, CWD, false).unstaged).toBe(true);
    expect(sessionGitState(index([changed("src/a.ts", true, false)]), mine, CWD, false).staged).toBe(true);
  });

  it("offers Push only after this session committed and HEAD is not on the remote", () => {
    expect(sessionGitState(index([], { headPushed: false }), mine, CWD, true).unpushed).toBe(true);
    expect(sessionGitState(index([], { headPushed: false }), mine, CWD, false).unpushed).toBe(false);
    expect(sessionGitState(index([], { headPushed: true }), mine, CWD, true).unpushed).toBe(false);
    expect(sessionGitState(index([], { headPushed: false, remote: null }), mine, CWD, true).unpushed).toBe(false);
  });

  it("remembers a commit sent through the pill", () => {
    expect(sessionCommitted([{ id: "1", role: "user", text: gitActionMessage("commit") }])).toBe(true);
    expect(sessionCommitted([{ id: "1", role: "user", text: gitActionMessage("stage") }])).toBe(false);
    expect(gitActionFromMessage("  Commit and push your changes ")).toBe("commit-push");
    expect(gitActionFromMessage("Commit your changes please")).toBeNull();
  });
});

describe("the pill's next step", () => {
  it("puts the last pick first, skips Stage once staged, and offers only Push after a commit", () => {
    expect(gitOffers({ unstaged: true, staged: false, unpushed: false }, "stage")).toEqual(["stage", "commit", "commit-push"]);
    expect(gitOffers({ unstaged: true, staged: false, unpushed: false }, "commit-push")).toEqual(["commit-push", "stage", "commit"]);
    expect(gitOffers({ unstaged: false, staged: true, unpushed: false }, "stage")).toEqual(["commit", "commit-push"]);
    expect(gitOffers({ unstaged: false, staged: false, unpushed: true }, "commit")).toEqual(["push"]);
    expect(gitOffers({ unstaged: false, staged: false, unpushed: false }, "commit")).toEqual([]);
  });

  it("asks the agent for only its own files, by name, and never repository-wide", () => {
    const prompt = gitActionPrompt("commit", ["/repo/src/a.ts"]);
    expect(prompt).toContain("Commit the changes you made in this session");
    expect(prompt).toContain("- /repo/src/a.ts");
    expect(prompt).toContain("Never use `git add .`");
    expect(prompt).toContain("Do not push.");
    expect(gitActionPrompt("stage", [])).toContain("Do not commit.");
    expect(gitActionPrompt("commit-push", [])).toContain("Never force-push");
    expect(gitActionPrompt("push", [])).toContain("Do not stage, commit, amend");
  });
});
