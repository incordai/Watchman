// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { type StateEffect, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stateWithGitOriginal } from "./editorGit";

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
});

function mount(doc: string, original: string) {
  const parent = document.createElement("div");
  document.body.append(parent);
  view = new EditorView({ state: stateWithGitOriginal(doc, original), parent });
  return view.dom;
}

describe("change overview", () => {
  it("scrolls to a clicked tick's change, not the line under the pointer", async () => {
    const dom = mount(
      "alpha\nbeta\nGAMMA\ndelta\n",
      "alpha\nbeta\ngamma\ndelta\n",
    );
    const editor = view!;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const tick = dom.querySelector<HTMLElement>(".cm-gitOverviewTick");
    expect(tick).not.toBeNull();

    // Ticks are at least 3px tall, so a click near a tick's bottom edge can
    // sit over a later line on the rail's scale.
    const rail = dom.querySelector<HTMLElement>(".cm-gitOverview")!;
    rail.getBoundingClientRect = () => new DOMRect(0, 0, 18, 100);
    const dispatch = vi.spyOn(editor, "dispatch");
    tick!.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, clientY: 99 }),
    );
    // Dragging on from the tick follows the pointer down the rail.
    window.dispatchEvent(new MouseEvent("mousemove", { clientY: 99 }));
    window.dispatchEvent(new MouseEvent("mouseup"));

    const targets = dispatch.mock.calls.map(([spec]) => {
      const effect = (spec as TransactionSpec).effects as StateEffect<{
        range: { head: number };
      }>;
      return effect.value.range.head;
    });
    const { doc } = editor.state;
    expect(targets).toEqual([doc.line(3).from, doc.line(doc.lines).from]);
  });
});
