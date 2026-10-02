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

  it("shows a Git project's main checkout on its own, and nothing outside Git", async () => {
    worktrees = [tree("/repo", "main", true)];
    await act(async () => root.render(createElement(WorktreesSection, { cwd: "/repo", enabled: true, agents: [] })));
    expect(container.querySelectorAll("[data-worktree-row]")).toHaveLength(1);
    expect(container.textContent).toContain("main checkout");

    worktrees = [];
    await act(async () => root.render(createElement(WorktreesSection, { cwd: "/notes", enabled: true, agents: [] })));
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
            {
              sessionId: "s1",
              workCwd: "/repo-worktrees/login",
              projectCwd: "/repo",
              title: "Fix login",
              harness: "claude",
              state: "running",
              files: ["/repo-worktrees/login/src/login.ts", "/repo-worktrees/login/src/auth.ts"],
              editing: "/repo-worktrees/login/src/auth.ts",
            },
            { sessionId: "s2", workCwd: "/repo", projectCwd: "/repo", title: "Docs pass", harness: "claude", state: "waiting", files: [] },
          ],
        }),
      ),
    );
    const rows = [...container.querySelectorAll("[data-worktree-row]")];
    // The main checkout first.
    expect(rows.map((row) => row.getAttribute("data-worktree-row"))).toEqual(["/repo", "/repo-worktrees/login"]);
    expect(rows[0]!.textContent).toContain("main checkout");
    expect(rows[0]!.textContent).toContain("Needs you: Docs pass");
    expect(rows[1]!.textContent).toContain("login");
    expect(rows[1]!.textContent).toContain("mc/login");
    expect(rows[1]!.textContent).toContain("+120");
    expect(rows[1]!.textContent).toContain("−8");
    expect(rows[1]!.textContent).toContain("1 agent");
    expect(rows[1]!.querySelector('[aria-label="Working"]')).not.toBeNull();
    expect(rows[1]!.textContent).toContain("Fix login");
    // Each file it wrote, with a moving cursor on the one it is writing now.
    const files = [...rows[1]!.querySelectorAll("[data-agent-file]")];
    expect(files.map((f) => f.textContent)).toEqual(["src/login.ts", "src/auth.ts"]);
    expect(files.map((f) => f.hasAttribute("data-editing"))).toEqual([false, true]);
    expect(container.textContent).toContain("2 working");

    await act(async () =>
      rows[1]!.querySelector<HTMLButtonElement>('[data-worktree-agent="s1"]')!.click(),
    );
    expect(onSelectAgent).toHaveBeenCalledWith("s1");
  });
});
