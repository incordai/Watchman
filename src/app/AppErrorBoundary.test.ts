// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AppErrorBoundary } from "./AppErrorBoundary";
import { setWindowReap } from "./model/windowReap";

it("saves the window and stops its agents before Reload window reloads", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const order: string[] = [];
  setWindowReap(async () => {
    order.push("reap");
  });
  const reload = vi.fn(() => order.push("reload"));
  vi.stubGlobal("location", { reload });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const Crash = () => {
    throw new Error("boom");
  };
  try {
    act(() => root.render(createElement(AppErrorBoundary, null, createElement(Crash))));
    const button = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Reload window",
    )!;
    await act(async () => button.click());
    expect(order).toEqual(["reap", "reload"]);
  } finally {
    act(() => root.unmount());
    container.remove();
    quiet.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("reaps the window if it unloads while the error screen is up", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const reap = vi.fn(async () => {});
  setWindowReap(reap);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const Crash = () => {
    throw new Error("boom");
  };
  try {
    act(() => root.render(createElement(AppErrorBoundary, null, createElement(Crash))));
    window.dispatchEvent(new Event("pagehide"));
    expect(reap).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    quiet.mockRestore();
    vi.unstubAllGlobals();
  }
  // Once the boundary is gone, its listener is too.
  window.dispatchEvent(new Event("pagehide"));
  expect(reap).toHaveBeenCalledTimes(1);
});

it("shows the error and recovers on Try again instead of leaving a blank window", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let broken = true;
  const Child = () => {
    if (broken) throw new Error("transcript row exploded");
    return createElement("p", null, "app is back");
  };
  try {
    act(() => root.render(createElement(AppErrorBoundary, null, createElement(Child))));
    expect(container.querySelector("[role=alert]")?.textContent).toContain(
      "transcript row exploded",
    );

    broken = false;
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )!;
    act(() => retry.click());
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.textContent).toBe("app is back");
  } finally {
    act(() => root.unmount());
    container.remove();
    quiet.mockRestore();
    vi.unstubAllGlobals();
  }
});
