// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Worktree } from "../model/worktrees";

const tree = (path: string, branch: string, isMain = false): Worktree => ({
  path,
  branch,
  head: "0123456789abcdef",
  isMain,
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  sessionIds: [],
});

let worktrees: Worktree[] = [];
vi.mock("../hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ data: { worktrees, defaultRoot: "/repo-worktrees" }, error: undefined, refresh: vi.fn() }),
}));
vi.mock("../hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: (cwd: string) =>
    cwd === "/repo-worktrees/login" ? { files: 3, additions: 120, deletions: 8 } : null,
}));

import { WorktreesSection } from "./WorktreesSection";

describe("WorktreesSection", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is hidden while the project has only its main checkout", async () => {
    worktrees = [tree("/repo", "main", true)];
    await act(async () => root.render(createElement(WorktreesSection, { cwd: "/repo", enabled: true, agents: [] })));
    expect(container.textContent).toBe("");
  });

  it("shows each worktree's branch, changes and agents live, and opens an agent on click", async () => {
    worktrees = [tree("/repo-worktrees/login", "mc/login"), tree("/repo", "main", true)];
    const onSelectAgent = vi.fn();
    await act(async () =>
      root.render(
        createElement(WorktreesSection, {
          cwd: "/repo",
          enabled: true,
          onSelectAgent,
          agents: [
            { sessionId: "s1", workCwd: "/repo-worktrees/login", title: "Fix login", harness: "claude", state: "running" },
            { sessionId: "s2", workCwd: "/repo", title: "Docs pass", harness: "claude", state: "waiting" },
          ],
        }),
      ),
    );
    const rows = [...container.querySelectorAll("[data-worktree-row]")];
    // The main checkout first.
    expect(rows.map((row) => row.getAttribute("data-worktree-row"))).toEqual(["/repo", "/repo-worktrees/login"]);
    expect(rows[0]!.textContent).toContain("main checkout");
    expect(rows[0]!.textContent).toContain("Needs you");
    expect(rows[1]!.textContent).toContain("+120");
    expect(rows[1]!.textContent).toContain("−8");
    expect(rows[1]!.textContent).toContain("Working");
    expect(container.textContent).toContain("2 working");

    await act(async () => rows[1]!.querySelector("button")!.click());
    expect(onSelectAgent).toHaveBeenCalledWith("s1");
  });
});
