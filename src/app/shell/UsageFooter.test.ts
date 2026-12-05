// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsageFooter } from "./UsageFooter";

// The footer also always carries Report an issue (`features/feedback`) and the
// global privacy Hide/Show toggle; these tests are about the terminal control.
const TERMINAL_BUTTON =
  'button:not([aria-label="Report an issue"]):not([data-privacy-mask-toggle])';
const TERMINAL_BUTTONS =
  /<button(?![^>]*aria-label="Report an issue")(?![^>]*data-privacy-mask-toggle)/g;

let container: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  container.remove();
  vi.unstubAllGlobals();
});

describe("UsageFooter terminal control", () => {
  it("replaces the generic terminal button with the live process control", () => {
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, {
        providers: [],
        terminals: [
          {
            id: "terminal-1",
            process: "npm",
            cwd: "/repo",
            label: "repo",
          },
        ],
        terminalOpen: true,
        onToggleTerminal: vi.fn(),
        onNewTerminal: vi.fn(),
        onToggleProjectTerminal: vi.fn(),
        projectTerminalActive: true,
      }),
    );

    expect(markup).toContain(">npm</span>");
    expect(markup).not.toContain(">Terminal</span>");
    expect(markup.match(TERMINAL_BUTTONS)).toHaveLength(1);
  });

  it("keeps the generic terminal button when no process is running", () => {
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, {
        providers: [],
        onNewTerminal: vi.fn(),
      }),
    );

    expect(markup).toContain(">Terminal</span>");
    expect(markup.match(TERMINAL_BUTTONS)).toHaveLength(1);
  });

  it("marks the terminal button pressed only while the dock is open", () => {
    const render = (projectTerminalOpen: boolean) =>
      renderToStaticMarkup(
        createElement(UsageFooter, {
          providers: [],
          onNewTerminal: vi.fn(),
          onToggleProjectTerminal: vi.fn(),
          projectTerminalActive: true,
          projectTerminalOpen,
        }),
      );
    const open = render(true);
    const collapsed = render(false);

    // The label says the project has terminals in both states.
    expect(open).toContain('aria-label="Terminal"');
    expect(collapsed).toContain('aria-label="Terminal"');
    expect(open).toContain('aria-pressed="true"');
    expect(collapsed).toContain('aria-pressed="false"');
  });

  it("toggles the dock instead of only showing it", () => {
    const onToggleProjectTerminal = vi.fn();
    const onNewTerminal = vi.fn();
    root = createRoot(container);
    act(() =>
      root!.render(
        createElement(UsageFooter, {
          providers: [],
          onNewTerminal,
          onToggleProjectTerminal,
          projectTerminalActive: true,
          projectTerminalOpen: true,
        }),
      ),
    );

    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Terminal"]',
    );
    expect(button).not.toBeNull();
    act(() => button!.click());
    expect(onToggleProjectTerminal).toHaveBeenCalledTimes(1);
    expect(onNewTerminal).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "handles a toggle-only caller when projectTerminalActive is %s",
    (projectTerminalActive) => {
      const onToggleProjectTerminal = vi.fn();
      root = createRoot(container);
      act(() =>
        root!.render(
          createElement(UsageFooter, {
            providers: [],
            onToggleProjectTerminal,
            projectTerminalActive,
          }),
        ),
      );

      const button = container.querySelector(TERMINAL_BUTTON);
      expect(button).not.toBeNull();
      act(() => button!.click());
      expect(onToggleProjectTerminal).toHaveBeenCalledTimes(1);
    },
  );

  it("prefers creating a terminal when no project terminal is active", () => {
    const onNewTerminal = vi.fn();
    const onToggleProjectTerminal = vi.fn();
    root = createRoot(container);
    act(() =>
      root!.render(
        createElement(UsageFooter, {
          providers: [],
          onNewTerminal,
          onToggleProjectTerminal,
          projectTerminalActive: false,
        }),
      ),
    );

    const button = container.querySelector(TERMINAL_BUTTON);
    expect(button).not.toBeNull();
    act(() => button!.click());
    expect(onNewTerminal).toHaveBeenCalledTimes(1);
    expect(onToggleProjectTerminal).not.toHaveBeenCalled();
  });

  it("renders a footer Hide/Show privacy toggle masked by default and toggles on click", () => {
    localStorage.clear();
    root = createRoot(container);
    act(() =>
      root!.render(
        createElement(UsageFooter, {
          providers: [],
        }),
      ),
    );
    const toggle = container.querySelector<HTMLButtonElement>("[data-privacy-mask-toggle]");
    expect(toggle).not.toBeNull();
    expect(toggle?.textContent).toContain("Hide");
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");

    act(() => toggle!.click());
    expect(toggle?.textContent).toContain("Show");
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
  });
});
