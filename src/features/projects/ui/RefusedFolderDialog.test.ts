// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RefusedFolderDialog } from "./NewProjectDialog";

/*
 * A folder that can never be added as a project (the owner, 2026-11-12): the
 * dialog says why and offers BOTH ways on: start a new project, or open a
 * project that is in a folder inside it (that folder becomes the project).
 */

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);

describe("RefusedFolderDialog", () => {
  // Fails if either way on is missing, or does not call its own action.
  it("says why and offers a new project and a project inside the folder", () => {
    const onStartHere = vi.fn();
    const onPickSubfolder = vi.fn();
    const onClose = vi.fn();
    act(() =>
      root?.render(
        createElement(RefusedFolderDialog, {
          folder: "/Users/me/Desktop",
          place: "your Desktop folder",
          onStartHere,
          onPickSubfolder,
          onClose,
        }),
      ),
    );
    expect(document.body.textContent).toContain("is your Desktop folder");
    expect(document.body.textContent).toContain("won't be added as a project");
    expect(button("Start a new project")).toBeDefined();
    expect(button("Open a project inside it")).toBeDefined();
    act(() => button("Open a project inside it")?.click());
    expect(onPickSubfolder).toHaveBeenCalledTimes(1);
    expect(onStartHere).not.toHaveBeenCalled();
    act(() => button("Start a new project")?.click());
    expect(onStartHere).toHaveBeenCalledTimes(1);
    act(() => button("Close")?.click());
    expect(onClose).toHaveBeenCalled();
  });
});
