// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const plugins = vi.hoisted(() => vi.fn());
const news = vi.hoisted(() => vi.fn());
const web = vi.hoisted(() => ({ client: false }));
vi.mock("../../features/plugins/model/pluginLibrary", () => ({ maintainPluginsWhenDue: plugins }));
vi.mock("../../features/plugins/model/mcpSources", () => ({ refreshNewsWhenDue: news }));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => web.client }));

import { BACKGROUND_TICK_MS, useBackgroundTick } from "./useBackgroundTick";

/*
 * What stayed of the automations scheduler when the user-made automations were removed (2026-11-20): the
 * plugin repair and the MCP news checks still run on the desktop's 30 s tick.
 */

let root: Root;
let host: HTMLDivElement;

function Probe() {
  useBackgroundTick();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  plugins.mockReset();
  news.mockReset();
  web.client = false;
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the background tick", () => {
  // Fails if the plugin repair or the news check stopped running when the automations scheduler went.
  it("asks about plugins and news at once and every tick, and when the window shows again", () => {
    act(() => root.render(createElement(Probe)));
    expect(plugins).toHaveBeenCalledTimes(1);
    expect(news).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(BACKGROUND_TICK_MS);
    });
    expect(plugins).toHaveBeenCalledTimes(2);
    expect(news).toHaveBeenCalledTimes(2);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(plugins).toHaveBeenCalledTimes(3);
  });

  // Fails if a browser on the bridge starts the desktop's jobs a second time.
  it("does nothing in a browser on the bridge", () => {
    web.client = true;
    act(() => root.render(createElement(Probe)));
    act(() => {
      vi.advanceTimersByTime(BACKGROUND_TICK_MS * 2);
    });
    expect(plugins).not.toHaveBeenCalled();
    expect(news).not.toHaveBeenCalled();
  });

  // Fails if the timer outlives the window's tree.
  it("stops when it is unmounted", () => {
    act(() => root.render(createElement(Probe)));
    act(() => root.unmount());
    plugins.mockClear();
    act(() => {
      vi.advanceTimersByTime(BACKGROUND_TICK_MS * 3);
    });
    expect(plugins).not.toHaveBeenCalled();
    root = createRoot(host);
  });
});
