// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
const terminalOptions = vi.hoisted(() => [] as Array<{ scrollback?: number }>);
const pty = vi.hoisted(() => ({
  spawnPty: vi.fn(),
  killPty: vi.fn(),
  resizePty: vi.fn(async () => {}),
  writePty: vi.fn(async () => {}),
  subscribePty: vi.fn(),
  getPtyStatus: vi.fn(async () => ({ foreground: null })),
}));
vi.mock("../../../platform/tauri/pty", () => pty);
vi.mock("../model/terminalHistory", () => ({
  loadTerminalHistory: async () => null,
  restoredHistory: () => null,
  serializeHistory: () => "",
  trackTerminalHistory: () => ({ touched() {}, close() {} }),
}));
vi.mock("../model/terminalLayout", () => ({
  fitTerminal: () => null,
  applyTerminalChrome: () => {},
  resetGridStretch: () => {},
}));
vi.mock("../../settings/model/appearance", () => ({
  isLightScheme: () => false,
  SCHEME_CHANGE_EVENT: "scheme-change",
}));
vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class {
    serialize() {
      return "";
    }
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor(options: { scrollback?: number }) {
      terminalOptions.push(options);
    }
    cols = 80;
    rows = 24;
    options = {};
    element = undefined;
    parser = { registerOscHandler: () => ({ dispose() {} }) };
    buffer = {
      active: { type: "normal" },
      onBufferChange: () => ({ dispose() {} }),
    };
    loadAddon() {}
    open() {}
    focus() {}
    dispose() {}
    write() {}
    writeln() {}
    onData() {
      return { dispose() {} };
    }
    onRender() {
      return { dispose() {} };
    }
    attachCustomKeyEventHandler() {}
    attachCustomWheelEventHandler() {}
  },
}));

import { TerminalView } from "./TerminalView";

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  calls.length = 0;
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

it("waits for the previous view's kill before a remount of the same id subscribes and spawns", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const firstSpawn = deferred();
  pty.subscribePty.mockImplementation(() => {
    calls.push("subscribe");
    return () => {};
  });
  pty.spawnPty
    .mockImplementationOnce(() => {
      calls.push("spawn");
      return firstSpawn.promise;
    })
    .mockImplementation(async () => {
      calls.push("spawn");
    });
  pty.killPty.mockImplementation(async () => {
    calls.push("kill");
  });

  const host = document.createElement("div");
  document.body.appendChild(host);
  const first = createRoot(host);
  const view = createElement(TerminalView, { id: "same-id", cwd: "/tmp", active: true });
  await act(async () => first.render(view));
  // The first view asked for its shell, which has not started yet.
  expect(calls).toEqual(["subscribe", "spawn"]);

  // It goes away (a pane moved to another tab) and the next view of the same
  // id mounts while that start is still in flight.
  await act(async () => first.unmount());
  const second = createRoot(host);
  await act(async () => second.render(view));
  expect(calls).toEqual(["subscribe", "spawn"]);

  // The first start finishes, its teardown kills that shell, and only then
  // does the new view take the id over.
  await act(async () => firstSpawn.resolve());
  await act(async () => {});
  expect(calls).toEqual(["subscribe", "spawn", "kill", "subscribe", "spawn"]);

  await act(async () => second.unmount());
  host.remove();
});

it("keeps 2000 rows of scrollback per open terminal", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  pty.subscribePty.mockImplementation(() => () => {});
  pty.spawnPty.mockImplementation(async () => {});
  pty.killPty.mockImplementation(async () => {});
  terminalOptions.length = 0;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(TerminalView, { id: "rows", cwd: "/tmp", active: true }),
    ),
  );
  expect(terminalOptions.at(-1)?.scrollback).toBe(2000);
  await act(async () => root.unmount());
  host.remove();
});
