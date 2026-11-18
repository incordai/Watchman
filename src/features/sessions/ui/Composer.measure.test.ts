// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({ branches: null, settled: true }),
}));
vi.mock("../../files/model/fileIndex", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../files/model/fileIndex")>();
  return {
    ...actual,
    loadProjectFiles: vi.fn(async () => []),
    subscribeProjectFiles: vi.fn(() => () => {}),
  };
});
vi.mock("../model/composerResize", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../model/composerResize")>();
  return { ...actual, restoreComposerSize: vi.fn() };
});

import { restoreComposerSize } from "../model/composerResize";
import { Composer } from "./Composer";

type Observer = {
  callback: ResizeObserverCallback;
  targets: Element[];
};

let container: HTMLDivElement;
let root: Root;
let observers: Observer[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  observers = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      targets: Element[] = [];
      constructor(readonly callback: ResizeObserverCallback) {
        observers.push(this);
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      unobserve() {}
      disconnect() {
        this.targets = [];
      }
    },
  );
  vi.mocked(restoreComposerSize).mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(enabled: boolean) {
  await act(async () =>
    root.render(
      createElement(Composer, {
        enabled,
        harness: "claude",
        model: "claude-sonnet",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        hideProjectPicker: true,
        hideBranchPicker: true,
        onFocus: () => {},
        onCwdChange: () => {},
        onModelChange: () => {},
        onRuntimeModeChange: () => {},
        onSubmit: () => {},
      }),
    ),
  );
}

it("measures an activated composer only once it has a laid-out box", async () => {
  await render(false);
  await render(true);
  // Reading layout during activation would force it before the pooled
  // transcript is attached, and again when that transcript restores.
  expect(restoreComposerSize).not.toHaveBeenCalled();
  const field = container.querySelector("textarea")!;
  const observer = observers.find((item) => item.targets.includes(field));
  expect(observer).toBeDefined();
  const report = (width: number) =>
    act(() =>
      observer!.callback(
        [{ target: field, contentRect: { width } } as ResizeObserverEntry],
        observer as unknown as ResizeObserver,
      ),
    );
  // An inbox pane portaled into place, or a hidden tab, has no box yet.
  report(0);
  expect(restoreComposerSize).not.toHaveBeenCalled();
  report(320);
  expect(restoreComposerSize).toHaveBeenCalledExactlyOnceWith(field);
});
