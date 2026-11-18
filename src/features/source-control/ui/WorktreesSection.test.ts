// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Worktree } from "../model/worktrees";
import type { MergeUi } from "../model/worktreeActivity";
import { projectKey } from "../../../shared/lib/paths";
import { saveTabGroupMascot } from "../../workspace/model/tabGroups";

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

  it("shows the main checkout's running agent, and nothing for an idle main-only project or outside Git", async () => {
    // The Sessions bar is where running agents are looked for, and the project
    // rail no longer lists them (the owner, 2026-10-22): one agent at work in
    // the main checkout is shown here.
    worktrees = [tree("/repo", "main", true)];
    await act(async () =>
      root.render(
        createElement(WorktreesSection, {
          cwd: "/repo",
          enabled: true,
          agents: [{ sessionId: "s1", workCwd: "/repo", projectCwd: "/repo", title: "Fix", harness: "claude", state: "running", files: [] }],
        }),
      ),
    );
    expect(container.querySelector('section[aria-label="Worktrees"]')).not.toBeNull();

    // Nobody at work and no second worktree: nothing to show.
    await act(async () => root.render(createElement(WorktreesSection, { cwd: "/repo", enabled: true, agents: [] })));
    expect(container.textContent).toBe("");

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

  // SPEC CHANGED (the owner, 2026-11-15): the worktree tab shows no AI icon and no
  // Incord icon, only mascots: the project's own (from its project settings) for an
  // agent, and each subagent's own. It used to turn the provider's icon.
  it("counts and lists every subagent under its agent, each with a hopping mascot and no AI icon", async () => {
    worktrees = [tree("/repo", "main", true)];
    const onSelectAgent = vi.fn();
    const sub = (callId: string, name: string) => ({ callId, name, brief: name });
    await act(async () =>
      root.render(
        createElement(WorktreesSection, {
          cwd: "/repo",
          enabled: true,
          onSelectAgent,
          agents: [
            {
              sessionId: "s1",
              workCwd: "/repo",
              projectCwd: "/repo",
              title: "Triage",
              harness: "claude",
              state: "running",
              files: [],
              subagents: [sub("t1", "Fix forms"), sub("t2", "Fix extraction"), sub("t3", "Fix media")],
            },
          ],
        }),
      ),
    );
    const row = container.querySelector('[data-worktree-row="/repo"]')!;
    expect(row.textContent).toContain("4 agents");
    expect(container.textContent).toContain("4 working");
    // The main agent first, then its subagents in the order they started.
    const agentRows = [...row.querySelectorAll("[data-worktree-agent], [data-worktree-subagent]")];
    expect(agentRows.map((r) => r.getAttribute("data-worktree-agent") ?? r.getAttribute("data-worktree-subagent"))).toEqual([
      "s1",
      "t1",
      "t2",
      "t3",
    ]);
    expect(agentRows.slice(1).map((r) => r.textContent)).toEqual(["Fix forms", "Fix extraction", "Fix media"]);
    // No AI icon and no Incord mark: working is a mascot that hops.
    expect(row.querySelector("[data-harness-icon]")).toBeNull();
    expect(row.querySelector("[data-working-mark]")).toBeNull();
    for (const r of agentRows) {
      const working = r.querySelector('[aria-label="Working"]')!;
      expect(working.querySelector("svg.mascot-active")).not.toBeNull();
    }
    // The agent wears the project's own mascot; each subagent its own.
    expect(agentRows[0]!.querySelector("[data-project-icon]")).not.toBeNull();
    expect(agentRows.slice(1).every((r) => r.querySelector("[data-project-icon]") === null)).toBe(true);
    // A subagent's row opens the conversation it works for.
    await act(async () => row.querySelector<HTMLButtonElement>('[data-worktree-subagent="t2"]')!.click());
    expect(onSelectAgent).toHaveBeenCalledWith("s1");
  });

  it("heads each card with the project's mascot from its project settings, never the AI's icon", async () => {
    saveTabGroupMascot(projectKey("/repo"), "ghost");
    worktrees = [tree("/repo", "main", true), tree("/repo-worktrees/login", "mc/login")];
    await act(async () =>
      root.render(
        createElement(WorktreesSection, {
          cwd: "/repo",
          enabled: true,
          agents: [
            { sessionId: "s1", workCwd: "/repo-worktrees/login", projectCwd: "/repo", title: "Fix", harness: "codex", state: "running", files: [] },
          ],
        }),
      ),
    );
    for (const row of container.querySelectorAll("[data-worktree-row]")) {
      const head = row.firstElementChild!;
      const icon = head.querySelector("[data-project-icon]");
      expect(icon?.getAttribute("data-mascot")).toBe("ghost");
      expect(row.querySelector("[data-harness-icon]")).toBeNull();
    }
  });

  it("merges or discards a worktree from its card, never the main checkout or one an agent is at work in", async () => {
    worktrees = [
      tree("/repo", "main", true),
      tree("/repo-worktrees/login", "mc/login"),
      tree("/repo-worktrees/busy", "mc/busy"),
    ];
    const actions = {
      merge: vi.fn(async (_cwd: string, _path: string, _ui: MergeUi) => {}),
      discard: vi.fn(async () => {}),
    };
    await act(async () =>
      root.render(
        createElement(WorktreesSection, {
          cwd: "/repo",
          enabled: true,
          actions,
          agents: [
            { sessionId: "s1", workCwd: "/repo-worktrees/busy", projectCwd: "/repo", title: "Busy", harness: "claude", state: "running", files: [] },
          ],
        }),
      ),
    );
    const row = (path: string) => container.querySelector(`[data-worktree-row="${path}"]`)!;
    const button = (path: string, label: RegExp) =>
      [...row(path).querySelectorAll<HTMLButtonElement>("button[aria-label]")].find((b) => label.test(b.getAttribute("aria-label")!));

    expect(button("/repo", /^Merge|^Discard/)).toBeUndefined();
    expect(button("/repo-worktrees/busy", /^Merge/)!.disabled).toBe(true);
    expect(button("/repo-worktrees/busy", /^Discard/)!.disabled).toBe(true);

    const dialogButton = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);

    // Merge goes to the proxy; its no comes back with the reason, and the owner may overrule it.
    const reviewed = {
      branch: "mc/login",
      target: "main",
      head: "abc",
      conflicts: [],
      changed: ["src/login.ts"],
      overlaps: [],
      stat: "",
      diff: "",
      diffTruncated: false,
    };
    let answer: Promise<boolean> | undefined;
    actions.merge.mockImplementation(async (_cwd: string, _path: string, ui: MergeUi) => {
      if (!ui.overrule) {
        ui.onProgress({ kind: "reviewing" });
        ui.onProgress({ kind: "declined", by: "proxy", reason: "Nothing shows the login still works." });
        return;
      }
      answer = ui.confirm(reviewed);
      await answer;
    });
    await act(async () => button("/repo-worktrees/login", /^Merge mc\/login/)!.click());
    expect(actions.merge).toHaveBeenCalledWith("/repo", "/repo-worktrees/login", expect.objectContaining({ overrule: false }));
    const status = row("/repo-worktrees/login").querySelector('[data-merge-status="declined"]')!;
    expect(status.textContent).toContain("The proxy said not yet: Nothing shows the login still works.");

    await act(async () => dialogButton("Merge anyway")!.click());
    expect(actions.merge).toHaveBeenLastCalledWith("/repo", "/repo-worktrees/login", expect.objectContaining({ overrule: true }));
    expect(document.body.textContent).toContain("Merge mc/login into main anyway?");
    expect(document.body.textContent).toContain("It changes 1 file and merges cleanly into main.");
    await act(async () => dialogButton("Merge anyway")!.click());
    await expect(answer).resolves.toBe(true);

    // Discard asks in the app first.
    await act(async () => button("/repo-worktrees/login", /^Discard/)!.click());
    expect(document.body.textContent).toContain("Discard the worktree login?");
    await act(async () => dialogButton("Discard")!.click());
    expect(actions.discard).toHaveBeenCalledWith("/repo", "/repo-worktrees/login");
  });
});
