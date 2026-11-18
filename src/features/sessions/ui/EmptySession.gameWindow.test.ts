// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  handlers: new Map<string, () => void>(),
  gameWindow: null as { close: () => Promise<void> } | null,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: () => void) => {
    host.handlers.set(name, handler);
    return () => host.handlers.delete(name);
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  Window: { getByLabel: async () => host.gameWindow },
}));
// The strip itself is not under test, only whether it is there.
vi.mock("../../terminal/ui/TerminalGridBackground", () => ({
  TerminalGridBackground: () => createElement("div", { "data-strip": "" }),
}));

const { EmptySession } = await import("./EmptySession");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const strip = () => container.querySelector("[data-strip]");
const note = () => container.querySelector("[data-game-window-note]");

function emit(name: string) {
  act(() => host.handlers.get(name)!());
}

describe("the strip while the game window is open", () => {
  it("steps aside while the window is open and comes back once it closes", async () => {
    await act(async () => root.render(createElement(EmptySession, { cwd: "/work/demo", sessionId: "s1" })));
    expect(strip()).not.toBeNull();
    expect(note()).toBeNull();

    emit("game-window:open");
    expect(strip()).toBeNull();
    expect(note()?.textContent).toContain("playing in its own window");

    emit("game-window:closed");
    expect(strip()).not.toBeNull();
    expect(note()).toBeNull();
  });

  it("brings the game back by closing its window", async () => {
    const close = vi.fn(async () => undefined);
    host.gameWindow = { close };
    await act(async () => root.render(createElement(EmptySession, { cwd: "/work/demo", sessionId: "s1" })));
    emit("game-window:open");

    const back = [...container.querySelectorAll("button")].find((b) => b.textContent === "bring it back")!;
    await act(async () => back.click());
    expect(close).toHaveBeenCalledTimes(1);

    emit("game-window:closed");
    expect(strip()).not.toBeNull();
  });
});
