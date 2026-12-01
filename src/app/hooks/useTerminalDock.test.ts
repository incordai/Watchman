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

const { newTerminalFile, newTab, isTerminalTab } = await import("../../features/workspace/model/layout");
const { addTerminalToDock, createProjectTerminal } = await import("../../features/projects/model/projectTerminal");
const { useTerminalDock } = await import("./useTerminalDock");
type Dock = import("../../features/projects/model/projectTerminal").ProjectTerminalDock;
type WorkspaceTab = import("../../features/workspace/model/layout").WorkspaceTab;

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

/** Mounts the hook over `docks`; resolves to dock actions and live dock/tab state. */
async function mount(docks: Dock[], initialTabs: WorkspaceTab[] = []) {
  const ref: MutableRefObject<Dock[]> = { current: docks };
  const tabsRef: MutableRefObject<WorkspaceTab[]> = { current: initialTabs };
  const activeTabIdRef = { current: initialTabs[0]?.id ?? "" };
  const focused = { current: true };
  const revealed = { count: 0 };
  const input = {
    sessionsRef: { current: [] },
    setSessions: () => undefined,
    lastPersisted: { current: new Map() },
    tabsRef,
    setTabs: (next: WorkspaceTab[] | ((prev: WorkspaceTab[]) => WorkspaceTab[])) => {
      tabsRef.current = typeof next === "function" ? next(tabsRef.current) : next;
    },
    activeTab: initialTabs[0],
    activeTabIdRef,
    setActiveTabId: (id: string) => {
      activeTabIdRef.current = id;
    },
    appendTab: (tab: WorkspaceTab) => {
      tabsRef.current = [...tabsRef.current, tab];
    },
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
    onRevealWorkspace: () => {
      revealed.count += 1;
    },
  };
  let hook!: ReturnType<typeof useTerminalDock>;
  function Driver() {
    hook = useTerminalDock(input as never);
    return null;
  }
  await act(async () => root.render(createElement(Driver)));
  return {
    close: async (fileId: string) => {
      await act(async () => hook.onCloseProjectTerminal(fileId));
      for (let i = 0; i < 3; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    },
    openInTopBar: async (fileId?: string) => {
      await act(async () => hook.onOpenTerminalInTopBar(fileId));
    },
    openBesideSession: async (fileId?: string) => {
      await act(async () => hook.onOpenTerminalBesideSession(fileId));
    },
    newTerminalTab: async () => {
      await act(async () => hook.onNewTerminalTab());
    },
    newAgentTerminal: async (agent: { id: string; label: string; accountId?: string }) => {
      await act(async () => hook.onNewAgentTerminal(agent));
    },
    docks: () => ref.current,
    tabs: () => tabsRef.current,
    activeTabId: () => activeTabIdRef.current,
    revealed: () => revealed.count,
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

it("moves a dock terminal to a top bar tab keeping its id, and opens beside the active session", async () => {
  const sessionTab = newTab("s-1");
  const shell = newTerminalFile(PROJECT, "shell");
  const panel = await mount([createProjectTerminal(PROJECT, shell, "bottom")], [sessionTab]);

  await panel.openInTopBar(shell.id);
  expect(panel.docks()).toEqual([]);
  expect(panel.tabs()).toHaveLength(2);
  const topTab = panel.tabs()[1]!;
  expect(panel.activeTabId()).toBe(topTab.id);
  expect(topTab.terminalPanes?.[0]?.files[0]?.id).toBe(shell.id);
  expect(isTerminalTab(topTab.terminalPanes![0]!.files[0]!)).toBe(true);

  await panel.openBesideSession();
  const updated = panel.tabs().find((t) => t.id === sessionTab.id)!;
  expect(updated.terminalPanes).toHaveLength(1);
  expect(updated.layout.type).toBe("split");
  if (updated.layout.type === "split") {
    expect(updated.layout.dir).toBe("right");
  }

  await panel.newTerminalTab();
  expect(panel.tabs()).toHaveLength(3);
});

it("always opens AI login terminals (Antigravity, etc.) in the top bar and redirects to workspace", async () => {
  const sessionTab = newTab("s-1");
  const panel = await mount([], [sessionTab]);

  await panel.newAgentTerminal({ id: "antigravity", label: "Antigravity (work)", accountId: "acc-1" });
  expect(panel.docks()).toEqual([]);
  expect(panel.tabs()).toHaveLength(2);
  const topTab = panel.tabs()[1]!;
  expect(panel.activeTabId()).toBe(topTab.id);
  expect(topTab.terminalPanes?.[0]?.files[0]?.terminalAgent).toBe("antigravity");
  expect(topTab.terminalPanes?.[0]?.files[0]?.terminalAccountId).toBe("acc-1");
  expect(panel.revealed()).toBe(1);
});
