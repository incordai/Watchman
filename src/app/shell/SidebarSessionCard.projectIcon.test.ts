// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectKey } from "../../shared/lib/paths";
import { saveTabGroupMascot } from "../../features/workspace/model/tabGroups";
import { formatSessionTitle } from "../../features/sessions/model/session";

// Keep native reads out of this rendering test.
vi.mock("../../features/sessions/ui/AgentMemoryFigure", () => ({ AgentMemoryFigure: () => null }));

import { SessionCard } from "./SidebarSessionCard";

/*
 * THE SESSION TAB'S ICONS (the owner, 2026-11-15): the card carries the project's own
 * mascot or icon from its project settings, the same one the worktree tab shows; the
 * AI's icon appears only beside the AI's name, and never moves; while it works, the
 * card shows Watchman's own spinning mark, as it already did, and nothing hops.
 */
describe("session card icons", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
      clear: () => stored.clear(),
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const render = async (busy: boolean) =>
    act(async () =>
      root.render(
        createElement(SessionCard, {
          session: {
            id: "s1",
            cwd: "/workspace/pool",
            harness: "claude",
            model: "",
            runtimeMode: "supervised",
            title: formatSessionTitle("claude", "Build the pool table"),
            createdAt: 1,
            updatedAt: 2,
          },
          isActive: false,
          isSelected: false,
          busy,
          done: false,
          linkedUpdate: false,
          needsApproval: false,
          now: 10,
          onSelect: () => {},
        }),
      ),
    );

  it("shows the project's mascot from project settings, still, beside the title", async () => {
    saveTabGroupMascot(projectKey("/workspace/pool"), "ghost");
    await render(false);
    const card = container.querySelector('[data-session-card="s1"]')!;
    const icon = card.querySelector("[data-project-icon]");
    expect(icon).not.toBeNull();
    expect(icon!.getAttribute("data-mascot")).toBe("ghost");
    // On the session tab the mascot never hops.
    expect(card.querySelector(".mascot-active")).toBeNull();
  });

  it("shows the AI's icon only beside its name, never moving, and Watchman's spinning mark while it works", async () => {
    await render(true);
    const card = container.querySelector('[data-session-card="s1"]')!;
    const ai = [...card.querySelectorAll("[data-harness-icon]")];
    expect(ai).toHaveLength(1);
    expect(ai[0]!.getAttribute("class") ?? "").not.toContain("animate");
    // It sits in the line that names the AI's model.
    expect(ai[0]!.closest("[data-ai-name]")).not.toBeNull();
    // Working: Watchman's own mark turns, and no mascot hops.
    expect(card.querySelector("[data-working-mark]")).not.toBeNull();
    expect(card.querySelector(".mascot-active")).toBeNull();
  });
});
