// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
type LinkHandler = { activate: (event: unknown, uri: string) => void };
type LinkProvider = {
  provideLinks: (
    row: number,
    callback: (
      links:
        | Array<{
            text: string;
            range: { start: { x: number; y: number }; end: { x: number; y: number } };
            activate: (event: unknown, uri: string) => void;
          }>
        | undefined,
    ) => void,
  ) => void;
};
const terminalOptions = vi.hoisted(
  () => [] as Array<{ scrollback?: number; linkHandler?: LinkHandler }>,
);
const linkProviders = vi.hoisted(() => [] as LinkProvider[]);
/** The rows the mocked buffer holds, by 0-based line. */
const bufferRows = vi.hoisted(() => [] as string[]);
// Terminal links go through the shared openLink (Watchman Browser or the system's).
const opener = vi.hoisted(() => ({ openUrl: vi.fn(async (_url: string) => "watchman-browser" as const) }));
vi.mock("../../browser/model/openLink", () => ({ openLink: opener.openUrl }));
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
      active: {
        type: "normal",
        getLine: (y: number) => {
          const text = bufferRows[y];
          if (text === undefined) return undefined;
          return {
            length: text.length,
            getCell: (x: number) => ({
              getChars: () => text[x] ?? "",
              getWidth: () => 1,
            }),
          };
        },
      },
      onBufferChange: () => ({ dispose() {} }),
    };
    registerLinkProvider(provider: LinkProvider) {
      linkProviders.push(provider);
      return { dispose() {} };
    }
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

it("opens http(s) links the terminal shows, plain or OSC 8, and nothing else", async () => {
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
  linkProviders.length = 0;
  bufferRows.length = 0;
  bufferRows.push("$ npm run dev", "  Local: http://localhost:1420/.", "done");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(TerminalView, { id: "links", cwd: "/tmp", active: true }),
    ),
  );
  const provider = linkProviders.at(-1)!;
  const found = await new Promise<Parameters<Parameters<LinkProvider["provideLinks"]>[1]>[0]>(
    (resolve) => provider.provideLinks(2, resolve),
  );
  expect(found?.map((link) => [link.text, link.range])).toEqual([
    ["http://localhost:1420/", { start: { x: 10, y: 2 }, end: { x: 31, y: 2 } }],
  ]);
  found![0]!.activate(new MouseEvent("click"), found![0]!.text);
  expect(opener.openUrl).toHaveBeenCalledWith("http://localhost:1420/");
  // A row with no address offers none.
  const none = await new Promise((resolve) => provider.provideLinks(1, resolve));
  expect(none).toBeUndefined();

  // OSC 8 hyperlinks go through xterm's linkHandler: only http(s) opens.
  opener.openUrl.mockClear();
  const handler = terminalOptions.at(-1)!.linkHandler!;
  handler.activate(new MouseEvent("click"), "https://example.com/docs");
  handler.activate(new MouseEvent("click"), "file:///etc/passwd");
  handler.activate(new MouseEvent("click"), "javascript:alert(1)");
  expect(opener.openUrl.mock.calls).toEqual([["https://example.com/docs"]]);
  await act(async () => root.unmount());
  host.remove();
});
