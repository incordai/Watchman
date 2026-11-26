// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { belowGames, EmptySession } from "./EmptySession";

describe("empty session background", () => {
  it("renders the arcade when no chat background is selected", () => {
    const markup = renderToStaticMarkup(
      createElement(EmptySession, { cwd: "/work/demo" }),
    );

    expect(markup).toContain("<canvas");
  });

  it("does not render the arcade over a selected chat background", () => {
    const markup = renderToStaticMarkup(
      createElement(EmptySession, {
        cwd: "/work/demo",
        hasChatBackground: true,
      }),
    );

    expect(markup).not.toContain("<canvas");
  });
});

describe("the empty session's game strip", () => {
  /** The strip's height in a pane `area` px tall, from its own clamp() class. */
  function stripHeight(area: number): number {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(createElement(EmptySession, { cwd: "/work/demo" }));
    // The strip is the arcade's root: the positioned box around its canvas.
    const strip = host.querySelector("canvas")!.closest<HTMLElement>('[class*="absolute inset-x-0 top-0"]')!;
    const clamp = /(?:^|\s)h-\[clamp\(([\d.]+)rem,([\d.]+)%,([\d.]+)rem\)\]/.exec(strip.className);
    if (clamp) {
      const [, min, share, max] = clamp;
      return Math.min(Math.max(Number(min) * 16, (Number(share) / 100) * area), Number(max) * 16);
    }
    // A fixed Tailwind height (h-48 was the old strip): 0.25rem a step.
    return Number(/(?:^|\s)h-(\d+)(?:\s|$)/.exec(strip.className)![1]) * 4;
  }

  it("is about 1.2x the old 12rem strip in a typical window, growing with it", () => {
    // A 900px window: the space above the docked input is about 720px.
    expect(stripHeight(720) / 192).toBeCloseTo(1.2, 1);
    expect(stripHeight(900)).toBeGreaterThan(stripHeight(720));
  });

  it("shrinks in a short window and leaves the greeting's middle clear", () => {
    for (const area of [220, 260, 320]) {
      // The greeting is centred, about 28px tall; the input is outside this area.
      expect(stripHeight(area)).toBeLessThanOrEqual(area / 2 - 14);
    }
  });
});

// The owner, 2026-11-26: the greeting and the intro fill the space from just below the games' slider down to the
// message box, so the slider stays playable while the intro plays.
describe("the greeting's column starts below the slider", () => {
  it("starts where the strip ends, below the note when the game is out, and at the top with no games", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(createElement(EmptySession, { cwd: "/work/demo" }));
    const strip = host.querySelector("canvas")!.closest<HTMLElement>('[class*="absolute inset-x-0 top-0"]')!;
    const height = /h-\[(clamp\([^\]]+\))\]/.exec(strip.className)![1];
    const column = host.querySelector<HTMLElement>("[data-empty-session-column]")!;
    expect(column.className).toContain(`top-[${height}]`);
    expect(column.className).toContain("bottom-0");
    expect(belowGames(true, true)).toBe("top-16");
    expect(belowGames(false, false)).toBe("top-0");
  });
});

describe("empty session layout", () => {
  it("shows the greeting in the empty area and never holds an input", () => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      createElement(EmptySession, { cwd: "/work/demo", hasChatBackground: true }),
    );
    expect(
      host.querySelector("[data-empty-session-greeting]")?.textContent,
    ).toContain("What should we work on");
    // The composer is docked by SessionPane, not placed here.
    expect(host.querySelector("textarea")).toBeNull();
  });
});
