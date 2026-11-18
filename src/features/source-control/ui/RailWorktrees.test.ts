// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeAgent } from "../model/worktreeActivity";

vi.mock("../hooks/useProjectDiffStats", () => ({ useProjectDiffStats: () => null }));

import { RailProjectWorktrees, RailWorktreeContext } from "./RailWorktrees";

const agent = (extra: Partial<WorktreeAgent>): WorktreeAgent => ({
  sessionId: "s",
  workCwd: "D:/game-worktrees/pause",
  projectCwd: "D:/game",
  branch: "mc/pause",
  title: "Pause key",
  harness: "claude",
  state: "running",
  files: [],
  ...extra,
});

describe("RailProjectWorktrees", () => {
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

  const render = (agents: WorktreeAgent[], projectPath = "D:/game") =>
    act(async () =>
      root.render(
        createElement(
          RailWorktreeContext.Provider,
          { value: { agents } },
          createElement(RailProjectWorktrees, { projectPath, enabled: true }),
        ),
      ),
    );

  it("shows a card per worktree with an agent at work, under its own project only", async () => {
    await render([
      agent({ sessionId: "a", files: ["D:/game-worktrees/pause/game.js"], editing: "D:/game-worktrees/pause/game.js" }),
      agent({ sessionId: "b", workCwd: "D:/game", branch: "main", state: "waiting", title: "Docs" }),
      agent({ sessionId: "c", projectCwd: "D:/other", workCwd: "D:/other" }),
    ]);
    const cards = [...container.querySelectorAll("[data-worktree-row]")];
    expect(cards.map((card) => card.getAttribute("data-worktree-row"))).toEqual(["D:/game-worktrees/pause", "D:/game"]);
    expect(cards[0]!.textContent).toContain("mc/pause");
    expect(cards[0]!.querySelector("[data-editing]")?.textContent).toBe("game.js");
    expect(cards[1]!.textContent).toContain("main checkout");
    expect(container.textContent).not.toContain("D:/other");
  });

  it("shows nothing while every agent of the project is idle", async () => {
    await render([agent({ state: "idle" })]);
    expect(container.textContent).toBe("");
  });
});
