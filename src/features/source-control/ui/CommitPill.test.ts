// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitChangedFile, GitDiffIndex } from "../../../platform/tauri/fs";
import type { Block } from "../../sessions/model/session";

/*
 * The commit pill above a session's composer, against the working copy's
 * `git status` as the app reads it (`gitDiffIndex`, the one stand-in: it is
 * the Tauri command). The pill shows for the session's own uncommitted edits,
 * hides for anyone else's, moves on as Git changes, and sends the agent the
 * full instructions while the transcript gets the short message.
 */

let status: GitDiffIndex;
vi.mock("../../../platform/tauri/fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../platform/tauri/fs")>();
  return { ...real, gitDiffIndex: () => Promise.resolve(status) };
});

const { CommitPill } = await import("./CommitPill");
const { notifyGitChanged } = await import("../../../platform/tauri/fs");

const CWD = "/repo";

function changed(relative: string, staged: boolean, unstaged: boolean): GitChangedFile {
  return { path: `${CWD}/${relative}`, relative, status: "modified", additions: 3, deletions: 1, staged, unstaged };
}

function gitStatus(files: GitChangedFile[], headPushed = true): GitDiffIndex {
  return {
    branch: "feature",
    head: "abc123",
    files,
    additions: 0,
    deletions: 0,
    remote: "origin",
    upstream: "origin/feature",
    defaultBranch: "main",
    ahead: 0,
    behind: 0,
    aheadOfDefault: 0,
    headPushed,
  };
}

const edited: Block[] = [
  { id: "u", role: "user", text: "fix the login bug" },
  {
    id: "t",
    role: "tool",
    text: "",
    tool: { kind: "edit", title: "Edit src/auth.ts", status: "completed", preview: { kind: "write", path: "src/auth.ts" } },
  },
];

let container: HTMLDivElement;
let root: Root;
let runs: { message: string; prompt: string }[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  runs = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 3; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
};

async function renderPill(blocks: Block[], enabled = true) {
  await act(async () =>
    root.render(
      createElement(CommitPill, {
        blocks,
        cwd: CWD,
        enabled,
        onRun: (message: string, prompt: string) => {
          runs.push({ message, prompt });
        },
      }),
    ),
  );
  await settle();
}

const pill = () => container.querySelector("[data-commit-pill]");
const mainButton = () => pill()?.querySelector<HTMLButtonElement>("button");

describe("the commit pill", () => {
  it("offers Commit for the session's own uncommitted edit and sends the agent the full instructions", async () => {
    status = gitStatus([changed("src/auth.ts", false, true)]);
    await renderPill(edited);
    expect(mainButton()?.textContent).toBe("Commit");
    await act(async () => mainButton()!.click());
    expect(runs).toHaveLength(1);
    expect(runs[0]!.message).toBe("Commit your changes");
    expect(runs[0]!.prompt).toContain("Commit the changes you made in this session");
    expect(runs[0]!.prompt).toContain("/repo/src/auth.ts");
  });

  it("stays hidden for changes the session did not make", async () => {
    status = gitStatus([changed("src/someone-else.ts", false, true)]);
    await renderPill(edited);
    expect(pill()).toBeNull();
  });

  it("stays hidden while the session works or cannot take the turn", async () => {
    status = gitStatus([changed("src/auth.ts", false, true)]);
    await renderPill(edited, false);
    expect(pill()).toBeNull();
  });

  it("moves on as Git changes: staged work offers Commit without Stage, a commit offers Push, then it goes", async () => {
    status = gitStatus([changed("src/auth.ts", false, true)]);
    const committed: Block[] = [...edited, { id: "c", role: "user", text: "Commit your changes" }];
    await renderPill(committed);
    expect(mainButton()?.textContent).toBe("Commit");

    status = gitStatus([changed("src/auth.ts", true, false)]);
    await act(async () => notifyGitChanged());
    await settle();
    await act(async () => pill()!.querySelector<HTMLButtonElement>('[aria-label="More git actions"]')!.click());
    const menu = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent ?? "");
    expect(menu.some((text) => text.startsWith("Stage"))).toBe(false);
    expect(menu[0]).toContain("Commit");

    status = gitStatus([], false);
    await act(async () => notifyGitChanged());
    await settle();
    expect(mainButton()?.textContent).toBe("Push");

    status = gitStatus([], true);
    await act(async () => notifyGitChanged());
    await settle();
    expect(pill()).toBeNull();
  });

  it("remembers the action picked last", async () => {
    status = gitStatus([changed("src/auth.ts", false, true)]);
    await renderPill(edited);
    await act(async () => pill()!.querySelector<HTMLButtonElement>('[aria-label="More git actions"]')!.click());
    const stage = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.startsWith("Stage"),
    )!;
    await act(async () => stage.click());
    expect(runs[0]!.message).toBe("Stage your changes");
    expect(mainButton()?.textContent).toBe("Stage");
  });
});
