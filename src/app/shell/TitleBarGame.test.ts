// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPlayingGame } from "../../features/terminal/arcade/arcadePlaying";
import { TitleBar, type Tab } from "./TitleBar";

vi.mock("./WindowControls", () => ({ WindowControls: () => null }));

let container: HTMLDivElement;
let root: Root;

const blank: Tab = {
  id: "t1",
  project: "project",
  title: "",
  more: [],
  sessionCount: 1,
  sessionIds: ["s1"],
  harnesses: ["codex"],
  busyHarnesses: [],
  doneHarnesses: [],
  files: [],
  blank: true,
};

function render(tabs: Tab[]) {
  act(() =>
    root.render(
      createElement(TitleBar, {
        tabs,
        activeId: "t1",
        cwd: "/project",
        onToggleSidebar: vi.fn(),
        onNew: vi.fn(),
        onSelect: vi.fn(),
        onClose: vi.fn(),
        onCloseMany: vi.fn(),
        onReorder: vi.fn(),
      }),
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => setPlayingGame("s1", null));
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const tabButton = () => container.querySelector<HTMLButtonElement>('[data-title-tab-id="t1"] button')!;

describe("a tab whose empty session is playing a game", () => {
  it("names the game with a game icon while it is played, then goes back", () => {
    render([blank]);
    expect(tabButton().textContent).toContain("New session");
    expect(tabButton().querySelector("[data-tab-game]")).toBeNull();
    expect(tabButton().querySelector('[data-harness-status="idle"]')).not.toBeNull();

    act(() => setPlayingGame("s1", { id: "snake", label: "snake" }));
    expect(tabButton().textContent).toContain("snake");
    expect(tabButton().textContent).not.toContain("New session");
    expect(tabButton().querySelector('[data-tab-game="snake"]')).not.toBeNull();
    expect(tabButton().querySelector("[data-harness-status]")).toBeNull();
    expect(tabButton().getAttribute("aria-label")).toContain("Playing snake");

    act(() => setPlayingGame("s1", null));
    expect(tabButton().textContent).toContain("New session");
    expect(tabButton().querySelector("[data-tab-game]")).toBeNull();
  });

  it("leaves a tab alone when another session is the one playing", () => {
    render([blank]);
    act(() => setPlayingGame("other", { id: "chess", label: "chess" }));
    expect(tabButton().textContent).toContain("New session");
    act(() => setPlayingGame("other", null));
  });
});
