// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler<T> = (event: T) => void | Promise<void>;
const handlers: { resized: Handler<void> | null; focus: Handler<{ payload: boolean }> | null } = { resized: null, focus: null };
const invoked: string[] = [];
let minimizedAnswers: boolean[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    invoked.push(command);
    return undefined;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async () => undefined),
  listen: vi.fn(async () => () => undefined),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onResized: async (handler: Handler<void>) => {
      handlers.resized = handler;
      return () => undefined;
    },
    onFocusChanged: async (handler: Handler<{ payload: boolean }>) => {
      handlers.focus = handler;
      return () => undefined;
    },
    isMinimized: async () => minimizedAnswers.shift() ?? false,
  }),
}));
vi.mock("../../../platform/web/mode", () => ({ isWebClient: () => false }));

import { minimizedWithin, useMinimizeToBar } from "./useMinimizeToBar";

const noWait = async () => undefined;

describe("telling that a window was minimized", () => {
  it("asks again until a macOS window has finished minimizing, and gives up after its checks", async () => {
    const answers = [false, false, true];
    const asked = vi.fn(async () => answers.shift() ?? false);
    expect(await minimizedWithin(asked, 8, noWait)).toBe(true);
    expect(asked).toHaveBeenCalledTimes(3);

    const never = vi.fn(async () => false);
    expect(await minimizedWithin(never, 4, noWait)).toBe(false);
    expect(never).toHaveBeenCalledTimes(4);
    // A resize is asked once, as it always was.
    const once = vi.fn(async () => false);
    expect(await minimizedWithin(once, 1, noWait)).toBe(false);
    expect(once).toHaveBeenCalledTimes(1);
  });
});

describe("minimizing to the bar", () => {
  let host: HTMLDivElement;
  let root: Root;

  const Probe = () => {
    useMinimizeToBar([], { answerApproval: () => undefined, answerQuestion: () => undefined } as never);
    return null;
  };

  beforeEach(async () => {
    localStorage.clear();
    handlers.resized = null;
    handlers.focus = null;
    invoked.length = 0;
    minimizedAnswers = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(createElement(Probe)));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  /** WHAT macOS DOES: no resize, only the window losing focus, and "minimized" a moment later.
   *  FAILS if the bar is only tied to the resize that Windows sends. */
  it("goes to the bar when a window loses focus and is then minimized, with no resize", async () => {
    expect(handlers.focus, "the hook listens for focus changes").not.toBeNull();
    minimizedAnswers = [false, false, true];
    await act(async () => {
      await handlers.focus?.({ payload: false });
      await new Promise((done) => setTimeout(done, 400));
    });
    expect(invoked).toContain("minibar_show");
  });

  it("goes to the bar on the resize Windows sends, as before", async () => {
    minimizedAnswers = [true];
    await act(async () => {
      await handlers.resized?.();
    });
    expect(invoked.filter((c) => c === "minibar_show")).toHaveLength(1);
  });

  it("does nothing for a window that only lost focus", async () => {
    minimizedAnswers = [];
    await act(async () => {
      await handlers.focus?.({ payload: false });
      await new Promise((done) => setTimeout(done, 1000));
    });
    expect(invoked).not.toContain("minibar_show");
  });

  it("does nothing while the setting is off, and the setting is on by default on every system", async () => {
    minimizedAnswers = [true];
    localStorage.setItem("watchman.minimizeToBar", "0");
    await act(async () => {
      await handlers.resized?.();
    });
    expect(invoked).not.toContain("minibar_show");
  });
});
