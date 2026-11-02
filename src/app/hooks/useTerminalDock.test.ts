// @vitest-environment happy-dom
import { act, createElement, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/*
 * The project's terminal panel (useTerminalDock.ts), driven as the owner
 * would: closing its last terminal hides the panel and keeps that terminal's
 * shell; with a program running, it is stopped first if the owner agrees.
 * The terminal process and the dialog are stand-ins.
 */

const pty = vi.hoisted(() => ({
  foreground: null as string | null,
  gone: false,
  writes: [] as { id: string; data: string }[],
}));
const answer = vi.hoisted(() => ({ stop: true, asked: 0 }));
vi.mock("../../platform/tauri/pty", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/tauri/pty")>()),
  getPtyStatus: () =>
    pty.gone ? Promise.reject(new Error("no such terminal")) : Promise.resolve({ foreground: pty.foreground }),
  writePty: (id: string, data: string) => {
    pty.writes.push({ id, data });
    return Promise.resolve();
  },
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
  pty.writes.length = 0;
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

it("hides the panel and keeps the shell when its last terminal is closed", async () => {
  const shell = newTerminalFile(PROJECT);
  const panel = await mount([createProjectTerminal(PROJECT, shell, "right")]);
  await panel.close(shell.id);
  expect(panel.docks()).toHaveLength(1);
  expect(panel.docks()[0]).toMatchObject({ open: false, side: "right" });
  expect(panel.docks()[0]!.pane.files.map((file) => file.id)).toEqual([shell.id]);
  expect(panel.focused.current).toBe(false);
  expect(answer.asked).toBe(0);
  expect(pty.writes).toEqual([]);
});

it("stops a running program before hiding, only when the owner agrees", async () => {
  const shell = newTerminalFile(PROJECT, "dev");
  pty.foreground = "vite";
  answer.stop = false;
  const panel = await mount([createProjectTerminal(PROJECT, shell, "right")]);
  await panel.close(shell.id);
  expect(panel.docks()[0]!.open).toBe(true);
  expect(pty.writes).toEqual([]);

  answer.stop = true;
  await panel.close(shell.id);
  expect(pty.writes).toEqual([{ id: shell.id, data: "\u0003" }]);
  expect(panel.docks()[0]).toMatchObject({ open: false });
  expect(panel.docks()[0]!.pane.files).toHaveLength(1);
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
