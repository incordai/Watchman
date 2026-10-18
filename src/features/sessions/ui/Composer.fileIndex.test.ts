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

import { loadProjectFiles } from "../../files/model/fileIndex";
import { Composer } from "./Composer";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(loadProjectFiles).mockClear();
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
        focused: false,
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

it("does not hold the project listing while its tab is inactive", async () => {
  await render(false);
  expect(loadProjectFiles).not.toHaveBeenCalledWith("/repo", false);
  await render(true);
  expect(loadProjectFiles).toHaveBeenCalledWith("/repo", false);
});
