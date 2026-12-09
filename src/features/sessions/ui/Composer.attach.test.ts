// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markWebClient, resetWebMode } from "../../../platform/web/mode";

// The owner, 2026-10-28: a file added to a session's box stays there until
// Send, and Send sends it even with no words. Only the computer's file dialog
// and the app's path lookup are stood in for; the composer is real.
const FILE = { path: "C:/repo/notes.txt", name: "notes.txt", size: 12, isDir: false };
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => [FILE.path]) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    if (command === "inspect_paths") return [FILE];
    if (command === "list_project_files") return [];
    return null;
  }),
  isTauri: () => false,
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

const { Composer } = await import("./Composer");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  resetWebMode();
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.startsWith(label),
  );

describe("a file in a session's box", () => {
  it("stays in the box until Send, and Send sends it with no words", async () => {
    const onSubmit = vi.fn();
    act(() =>
      root.render(
        createElement(Composer, {
          focused: true,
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
          onSubmit,
        }),
      ),
    );
    act(() => button("Upload media or scan PDF")!.click());
    await settle();
    act(() => button("Upload file")!.click());
    for (let i = 0; i < 4; i++) await settle();

    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector("[data-composer]")?.textContent).toContain("notes.txt");

    act(() => button("Send")!.click());
    await settle();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [text, files] = onSubmit.mock.calls[0]!;
    expect(text).toBe("");
    expect(files.map((f: { name: string }) => f.name)).toEqual(["notes.txt"]);
  });

  it("exposes a dedicated top-left upload menu with Video, Audio, Image (no OCR), and PDF scan (OCR)", async () => {
    act(() =>
      root.render(
        createElement(Composer, {
          focused: true,
          hideTopBar: true,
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
          onSubmit: vi.fn(),
        }),
      ),
    );
    const trigger = button("Upload media or scan PDF");
    expect(trigger).toBeTruthy();
    act(() => trigger!.click());
    await settle();
    const menuText = document.querySelector("[data-composer-upload-menu]")?.textContent ?? "";
    expect(menuText).toContain("Upload video");
    expect(menuText).toContain("Upload audio");
    expect(menuText).toContain("Upload image");
    expect(menuText).toContain("Direct image (no OCR)");
    expect(menuText).toContain("PDF scan (OCR)");
  });

  it("shows the same top-left upload menu on the phone app in both Session and Chat composers", async () => {
    markWebClient();
    for (const hideTopBar of [false, true]) {
      act(() =>
        root.render(
          createElement(Composer, {
            focused: true,
            hideTopBar,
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
            onSubmit: vi.fn(),
          }),
        ),
      );
      const trigger = button("Upload media or scan PDF");
      expect(trigger, `hideTopBar=${String(hideTopBar)}`).toBeTruthy();
    }
  });
});
