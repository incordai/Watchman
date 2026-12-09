// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The deck itself (canvas drawing, voice) is not what is tested here: a stand-in that renders a marker.
vi.mock("./SpokenDeck", () => ({
  SpokenDeck: () => createElement("div", { "data-deck": "" }),
}));

import { markIntroDone, resetIntroSessions } from "../model/orchestratorIntro";
import { deckWidthFor, OrchestratorIntro } from "./OrchestratorIntro";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetIntroSessions();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const card = () => container.querySelector("[data-orchestrator-intro]");

// The owner, 2026-11-26: "below that slider and till the top of the text input box, so no scroll needed".
describe("the intro's size", () => {
  it("is as wide as the space's height allows, controls and all, never wider than the space", () => {
    // A tall space: the width limits it.
    expect(deckWidthFor(400, 900)).toBe(400);
    // A short space: the height does, so the whole deck and its controls fit with no scroll.
    expect(deckWidthFor(1200, 348)).toBeCloseTo(300 * 1.4545, 1);
    expect(deckWidthFor(1200, 20)).toBe(0);
  });
});

// The owner, 2026-11-26 (replacing the corner card of 2026-11-25): the intro is part of the page, between the games'
// slider and the message box, with no box of its own, sized to that space so nothing scrolls; an icon-only skip; and
// closing the orchestrator (in the composer) makes it go away for that session, leaving the normal greeting.
describe("the orchestrator intro", () => {
  it("is part of the page, no box or corner of its own, with an icon-only skip that ends it for the session", async () => {
    await act(async () => root.render(createElement(OrchestratorIntro, { sessionId: "s1" })));
    const shown = card();
    expect(shown).not.toBeNull();
    for (const boxed of ["absolute", "bottom-3", "right-3", "border", "shadow", "rounded-xl", "backdrop-blur"]) {
      expect(shown?.className ?? "").not.toContain(boxed);
    }
    expect(container.querySelector("[data-orchestrator-intro-space]")?.className).toContain("flex-1");
    const skip = shown?.querySelector<HTMLButtonElement>("button[aria-label='Skip']");
    expect(skip?.textContent).toBe("");
    await act(async () => skip?.click());
    expect(card()).toBeNull();
    // It never comes back in that session.
    await act(async () => root.render(createElement(OrchestratorIntro, { sessionId: "s1" })));
    expect(card()).toBeNull();
  });

  it("goes away when the orchestrator is closed elsewhere (the composer marks the session done)", async () => {
    await act(async () => root.render(createElement(OrchestratorIntro, { sessionId: "s2" })));
    expect(card()).not.toBeNull();
    await act(async () => markIntroDone("s2"));
    expect(card()).toBeNull();
  });

  it("once dismissed in one session, stays dismissed across new sessions and windows", async () => {
    await act(async () => root.render(createElement(OrchestratorIntro, { sessionId: "s3" })));
    await act(async () => markIntroDone("other"));
    expect(card()).toBeNull();
  });
});
