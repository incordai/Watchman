// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckpointFile } from "../model/checkpoint";

const status = vi.hoisted(() => ({ files: [] as CheckpointFile[] }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));
vi.mock("../model/checkpoint", () => ({
  sessionCheckpointStatus: vi.fn(async () => ({ files: status.files })),
  subscribeReviewChanged: () => () => undefined,
  keepSessionChanges: vi.fn(),
  undoSessionChanges: vi.fn(),
}));

import { SessionReview } from "./SessionReview";

function changed(name: string): CheckpointFile {
  return {
    path: `/work/app/${name}`,
    relative: name,
    status: "modified",
    additions: 2,
    deletions: 1,
    exact: true,
    undoable: true,
  };
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const classes = (element: Element | null | undefined) =>
  (element?.getAttribute("class") ?? "").split(/\s+/);

describe("session review card", () => {
  it("draws its frame, dividers and Review button softly", async () => {
    status.files = ["a.ts", "b.ts", "c.ts", "d.ts"].map(changed);
    await act(async () =>
      root.render(
        createElement(SessionReview, {
          sessionId: "session-1",
          cwd: "/work/app",
          onOpenDiff: vi.fn(),
        }),
      ),
    );

    const card = container.querySelector("[data-session-review]");
    expect(card?.textContent).toContain("Changed 4 files");
    expect(classes(card)).toContain("border-content/6");
    expect(classes(card)).not.toContain("border-content/12");

    const review = container.querySelector('button[title="Review changes"]');
    expect(classes(review)).not.toContain("border");

    const list = card?.querySelector("ul");
    expect(list?.querySelectorAll("li")).toHaveLength(3);
    expect(classes(list)).toContain("border-content/5");
    expect(classes(list)).not.toContain("border-stroke");

    const more = container.querySelector("button[aria-expanded]");
    expect(more?.textContent).toBe("Show 1 more file");
    expect(classes(more)).toContain("border-content/5");
    expect(classes(more)).not.toContain("border-stroke");
  });
});
