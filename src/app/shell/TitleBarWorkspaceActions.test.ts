// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TitleBar, type Tab } from "./TitleBar";

vi.mock("./WindowControls", () => ({ WindowControls: () => null }));

let container: HTMLDivElement;
let root: Root;

const tab: Tab = {
  id: "t",
  project: "project",
  title: "t",
  more: [],
  sessionCount: 1,
  harnesses: [],
  busyHarnesses: [],
  files: [],
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`);

describe("the workspace buttons with the project rail collapsed", () => {
  it("are the same five as the Workspace header's, each doing its job", () => {
    const handlers = {
      onOpenNotes: vi.fn(),
      onOpenBrowser: vi.fn(),
      onNewAgentTerminal: vi.fn(),
      onGoToFile: vi.fn(),
      onNew: vi.fn(),
    };
    act(() =>
      root.render(
        createElement(TitleBar, {
          tabs: [tab],
          activeId: "t",
          cwd: "/project",
          projectRailOpen: false,
          notesActive: true,
          onToggleSidebar: vi.fn(),
          onSelect: vi.fn(),
          onClose: vi.fn(),
          onCloseMany: vi.fn(),
          onReorder: vi.fn(),
          ...handlers,
        }),
      ),
    );
    const clicks: [string, () => void][] = [
      ["Notes", handlers.onOpenNotes],
      ["Open Browser", handlers.onOpenBrowser],
      ["New Agent Terminal", handlers.onNewAgentTerminal],
      ["Go to File", handlers.onGoToFile],
      ["New session", handlers.onNew],
    ];
    for (const [label, handler] of clicks) {
      const b = button(label);
      expect(b, `${label} is missing from the collapsed title bar`).not.toBeNull();
      act(() => b!.click());
      expect(handler).toHaveBeenCalledOnce();
    }
    expect(button("Notes")!.className).not.toBe(button("Open Browser")!.className);
  });

  it("are not drawn in the title bar while the rail shows them in the Workspace header", () => {
    act(() =>
      root.render(
        createElement(TitleBar, {
          tabs: [tab],
          activeId: "t",
          cwd: "/project",
          projectRailOpen: true,
          onToggleSidebar: vi.fn(),
          onSelect: vi.fn(),
          onClose: vi.fn(),
          onCloseMany: vi.fn(),
          onReorder: vi.fn(),
          onNew: vi.fn(),
          onOpenNotes: vi.fn(),
          onOpenBrowser: vi.fn(),
          onNewAgentTerminal: vi.fn(),
          onGoToFile: vi.fn(),
        }),
      ),
    );
    expect(button("Open Browser")).toBeNull();
    expect(button("New Agent Terminal")).toBeNull();
  });
});
