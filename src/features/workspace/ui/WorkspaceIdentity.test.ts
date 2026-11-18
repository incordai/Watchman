// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkspaceIdentity } from "./WorkspacePicker";

function identity(worktree: boolean): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    createElement(WorkspaceIdentity, { worktree }),
  );
  return host.firstElementChild as HTMLElement;
}

describe("WorkspaceIdentity", () => {
  it.each([
    [false, "Current checkout"],
    [true, "Worktree"],
  ])("labels a started conversation's checkout quietly (worktree: %s)", (worktree, label) => {
    const element = identity(worktree);
    expect(element.getAttribute("aria-label")).toBe(`Workspace ${label}`);
    expect(element.textContent).toBe(label);
    // A read-only label beside the branch picker, dimmer than the controls.
    const classes = element.className.split(/\s+/);
    expect(classes).toContain("opacity-40");
    expect(classes).toContain("text-content/55");
    expect(classes).not.toContain("text-content/45");
  });
});
