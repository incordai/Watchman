// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

const SCRIPT = readFileSync(new URL("../../../../src-tauri/src/browser/design.js", import.meta.url), "utf8");

type Design = {
  click(ref: number | null, selector: string | null): string;
  leaving(): boolean;
};

function inject() {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    location: win.location,
    history: win.history,
    CSS: (win as unknown as { CSS?: unknown }).CSS,
    CSSStyleSheet: win.CSSStyleSheet,
    __WATCHMAN_DESIGN_TEST__: {},
  };
  new Function(...Object.keys(globals), SCRIPT)(...Object.values(globals));
  win.document.body.innerHTML = `<button id="go">Go</button>`;
  return { win, design: (win as unknown as { __watchmanDesign: Design }).__watchmanDesign };
}

/*
 * Finding 4: the old document answers "complete" until the new one commits, so
 * the picture after a click asks whether that click started leaving it
 * (`snapshot.rs` wait_for_action).
 */
describe("whether a click is leaving the page", () => {
  it("starts no, and says yes once the page starts to unload", () => {
    const { win, design } = inject();
    expect(design.leaving()).toBe(false);
    expect(design.click(null, "#go")).toBe("ok");
    expect(design.leaving()).toBe(false);
    win.dispatchEvent(new win.Event("beforeunload"));
    expect(design.leaving()).toBe(true);
  });

  it("is asked afresh by each click, so a cancelled navigation doesn't stay", () => {
    const { win, design } = inject();
    design.click(null, "#go");
    win.dispatchEvent(new win.Event("beforeunload"));
    design.click(null, "#go");
    expect(design.leaving()).toBe(false);
  });

  it("isn't watched without an agent's click", () => {
    const { win, design } = inject();
    win.dispatchEvent(new win.Event("beforeunload"));
    expect(design.leaving()).toBe(false);
  });
});
