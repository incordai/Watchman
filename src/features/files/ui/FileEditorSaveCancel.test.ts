// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileEditor } from "./FileEditor";

const fsState = vi.hoisted(() => ({
  files: new Map<string, string>(),
  written: [] as { path: string; contents: string }[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: { path?: string; content?: string }) => {
    if (command === "read_text_file" && args?.path) {
      return fsState.files.get(args.path) ?? "";
    }
    if (command === "write_text_file" && args?.path && args.content !== undefined) {
      fsState.files.set(args.path, args.content);
      fsState.written.push({ path: args.path, contents: args.content });
      return undefined;
    }
    if (command === "stat_files") return [];
    if (command === "git_diff_files") return { files: [] };
    if (command === "watch_file") return undefined;
    return undefined;
  }),
}));

describe("FileEditor Source editing Save & Cancel", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    fsState.files.clear();
    fsState.written.length = 0;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function findButton(label: string): HTMLButtonElement | undefined {
    return Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.trim() === label,
    );
  }

  async function renderEditor(path: string, initialContent: string) {
    fsState.files.set(path, initialContent);
    const onDirty = vi.fn();
    await act(async () =>
      root.render(
        createElement(FileEditor, {
          path,
          cwd: "/repo",
          active: true,
          onDirtyChange: onDirty,
        }),
      ),
    );
    await vi.waitFor(() => {
      expect(container.querySelector(".cm-editor")).not.toBeNull();
    });
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
    return { view, onDirty };
  }

  it("shows Save and Cancel buttons on regular files when edited, reverting on Cancel and writing on Save", async () => {
    const filePath = "/repo/notes.txt";
    const { view, onDirty } = await renderEditor(filePath, "hello");

    expect(findButton("Save")).toBeUndefined();
    expect(findButton("Cancel")).toBeUndefined();

    await act(async () => {
      view.dispatch({ changes: { from: 5, insert: " world" } });
    });

    expect(findButton("Save")).toBeDefined();
    expect(findButton("Cancel")).toBeDefined();
    expect(onDirty).toHaveBeenLastCalledWith(filePath, true);

    await act(async () => {
      findButton("Cancel")!.click();
    });

    expect(view.state.doc.toString()).toBe("hello");
    expect(findButton("Save")).toBeUndefined();
    expect(findButton("Cancel")).toBeUndefined();
    expect(fsState.written).toHaveLength(0);

    await act(async () => {
      view.dispatch({ changes: { from: 5, insert: "!" } });
    });
    expect(findButton("Save")).toBeDefined();

    await act(async () => {
      findButton("Save")!.click();
    });
    await vi.waitFor(() => {
      expect(findButton("Save")).toBeUndefined();
    });
    expect(fsState.files.get(filePath)).toBe("hello!");
    expect(fsState.written.at(-1)).toEqual({ path: filePath, contents: "hello!" });
  });

  it("shows Save and Cancel buttons in Markdown Source tab when edited", async () => {
    const filePath = "/repo/README.md";
    const { view } = await renderEditor(filePath, "# Title\n");

    const sourceTab = findButton("Source");
    expect(sourceTab).toBeDefined();
    await act(async () => {
      sourceTab!.click();
    });

    expect(findButton("Save")).toBeUndefined();
    expect(findButton("Cancel")).toBeUndefined();

    await act(async () => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: "Body\n" } });
    });

    expect(findButton("Save")).toBeDefined();
    expect(findButton("Cancel")).toBeDefined();

    await act(async () => {
      findButton("Save")!.click();
    });
    await vi.waitFor(() => {
      expect(findButton("Save")).toBeUndefined();
    });
    expect(fsState.files.get(filePath)).toBe("# Title\n\nBody\n");
  });
});
