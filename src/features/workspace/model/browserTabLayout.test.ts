// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  editorTabKey,
  isFilesystemTab,
  isPreviewableTab,
  newBrowserFile,
  newEditorWorkspaceTab,
  newTab,
  updateBrowserTab,
} from "./layout";
import { collectWorkspaceSnapshot } from "./workspaceSnapshot";

describe("a Watchman Browser tab", () => {
  it("is its own tab: never a preview, never a file on disk, one per open", () => {
    const a = newBrowserFile("https://example.com/", "/repo");
    const b = newBrowserFile("https://example.com/", "/repo");
    expect(isPreviewableTab(a)).toBe(false);
    expect(isFilesystemTab(a)).toBe(false);
    expect(editorTabKey(a)).not.toBe(editorTabKey(b));
  });

  it("takes its page's title and address", () => {
    const file = newBrowserFile("", "/repo");
    const tab = newEditorWorkspaceTab(file);
    const titled = updateBrowserTab(tab, file.id, { title: "Docs" });
    const moved = updateBrowserTab(titled, file.id, { url: "https://example.com/docs" });
    const shown = moved.editorPanes[0].files[0];
    expect(shown.path).toBe("Docs");
    expect(shown.browser).toEqual({ url: "https://example.com/docs" });
    // Nothing changed, nothing new: React keeps the old tab.
    expect(updateBrowserTab(moved, file.id, { title: "Docs" })).toBe(moved);
    expect(updateBrowserTab(moved, "other", { title: "x" })).toBe(moved);
  });

  it("is not saved: its page is live, so the restored workspace has no browser pane", () => {
    const browser = newEditorWorkspaceTab(newBrowserFile("https://example.com/", "/repo"));
    const session = newTab("s1");
    const snapshot = collectWorkspaceSnapshot([session, browser], [], session.id, "/repo", new Map());
    const saved = JSON.stringify(snapshot);
    expect(saved).not.toContain("example.com");
    expect(saved).not.toContain('"browser"');
    // Not even as an empty file tab: the save would bring back a bogus editor.
    expect(snapshot.tabs.map((tab) => tab.id)).toEqual([session.id]);
  });
});
