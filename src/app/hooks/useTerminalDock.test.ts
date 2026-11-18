// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/*
 * The project's terminal panel (useTerminalDock.ts), driven as the owner
 * would: closing its last terminal closes it and the panel; with a program
 * running, only when the owner agrees. The terminal process and the dialog are
 * stand-ins.
 */

const pty = vi.hoisted(() => ({
  foreground: null as string | null,
  gone: false,
}));
const answer = vi.hoisted(() => ({ stop: true, asked: 0 }));
vi.mock("../../platform/tauri/pty", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/tauri/pty")>()),
  getPtyStatus: () =>
    pty.gone ? Promise.reject(new Error("no such terminal")) : Promise.resolve({ foreground: pty.foreground }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: () => {
    answer.asked += 1;
    return Promise.resolve(answer.stop);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));

const { newTerminalFile } = await import("../../features/workspace/model/layout");
const { addTerminalToDock, createProjectTerminal } = await import("../../features/projects/model/projectTerminal");
const { useTerminalDock } = await import("./useTerminalDock");
type Dock = import("../../features/projects/model/projectTerminal").ProjectTerminalDock;

const PROJECT = "/repo";
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  pty.foreground = null;
  pty.gone = false;
  answer.stop = true;
  answer.asked = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** Mounts the hook over `docks`; resolves to its close action and the live dock list. */
async function mount(docks: Dock[]) {
  const ref: MutableRefObject<Dock[]> = { current: docks };
  const focused = { current: true };
  const input = {
    sessionsRef: { current: [] },
    setSessions: () => undefined,
    lastPersisted: { current: new Map() },
    tabsRef: { current: [] },
    setTabs: () => undefined,
    activeTab: undefined,
    activeTabIdRef: { current: "" },
    setActiveTabId: () => undefined,
    appendTab: () => undefined,
    projectCwd: PROJECT,
    projectCwdRef: { current: PROJECT },
    sidebarCwd: PROJECT,
    gitCwd: PROJECT,
    projectTerminalsRef: ref,
    setProjectTerminals: (next: Dock[] | ((prev: Dock[]) => Dock[])) => {
      ref.current = typeof next === "function" ? next(ref.current) : next;
    },
    lastDockSideRef: { current: "right" },
    setLastDockSide: () => undefined,
    setProjectTerminalFocused: (value: boolean) => {
      focused.current = value;
    },
    setComposerFocused: () => undefined,
    setTerminalAgentDialogOpen: () => undefined,
  };
  let close: ((fileId: string) => void) | null = null;
  function Driver() {
    close = useTerminalDock(input as never).onCloseProjectTerminal;
    return null;
  }
  await act(async () => root.render(createElement(Driver)));
  return {
    close: async (fileId: string) => {
      await act(async () => close!(fileId));
      for (let i = 0; i < 3; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    },
    docks: () => ref.current,
    focused,
  };
}

// The owner, 2026-11-04: the X kept the terminal open "no matter what".
it("really closes its last terminal, and the panel goes with it", async () => {
  const shell = newTerminalFile(PROJECT);
  const panel = await mount([createProjectTerminal(PROJECT, shell, "right")]);
  await panel.close(shell.id);
  expect(panel.docks()).toEqual([]);
  expect(panel.focused.current).toBe(false);
  expect(answer.asked).toBe(0);
});

it("asks first with a program running, and leaves it open when told no", async () => {
  const shell = newTerminalFile(PROJECT, "dev");
  pty.foreground = "vite";
  answer.stop = false;
  const panel = await mount([createProjectTerminal(PROJECT, shell, "right")]);
  await panel.close(shell.id);
  expect(answer.asked).toBe(1);
  expect(panel.docks()).toHaveLength(1);
  expect(panel.focused.current).toBe(true);

  answer.stop = true;
  await panel.close(shell.id);
  expect(panel.docks()).toEqual([]);
});

it("still closes a terminal when others are left, and a last one whose shell is gone", async () => {
  const first = newTerminalFile(PROJECT, "one");
  const second = newTerminalFile(PROJECT, "two");
  const panel = await mount([addTerminalToDock(createProjectTerminal(PROJECT, first), second)]);
  await panel.close(second.id);
  expect(panel.docks()[0]!.pane.files.map((file) => file.id)).toEqual([first.id]);
  expect(panel.docks()[0]!.open).toBe(true);

  pty.gone = true;
  await panel.close(first.id);
  expect(panel.docks()).toEqual([]);
});
