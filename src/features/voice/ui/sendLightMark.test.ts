// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SendQueuedDot, sendLightIconClass } from "./SendLightMark";

const dot = (light: "off" | "ready" | "wait" | "queued") => renderToStaticMarkup(createElement(SendQueuedDot, { light }));

/*
 * THE ICON ITSELF TAKES THE SEND LIGHT'S COLOUR (the owner, 2026-11-17: "why did you create a box
 * around the mic; I asked for the colour of the icon"). The class goes on the mic glyph and the
 * hands-free waves, whose strokes are `currentColor`, as the listening colour already does: the
 * app's green and red in each theme (`dark:` is the dark theme), and no ring, box or overlay.
 */
describe("the send light on a voice icon", () => {
  it("leaves the icon its own colour when off", () => {
    expect(sendLightIconClass("off")).toBe("");
  });

  it("colours the icon green when a send word sends now", () => {
    expect(sendLightIconClass("ready")).toBe("text-emerald-600 dark:text-emerald-500");
  });

  it("colours the icon red while the AI speaks, and while a send word waits", () => {
    for (const light of ["wait", "queued"] as const) {
      expect(sendLightIconClass(light)).toBe("text-red-600 dark:text-red-500");
    }
  });

  it("is a colour only: never a ring, an outline or an animation of its own", () => {
    for (const light of ["off", "ready", "wait", "queued"] as const) {
      expect(sendLightIconClass(light)).not.toMatch(/ring|outline|border|animate|absolute/);
    }
  });

  it("puts a small red dot on the icon's corner only while a send word waits", () => {
    expect(dot("off")).toBe("");
    expect(dot("ready")).toBe("");
    expect(dot("wait")).toBe("");
    const queued = dot("queued");
    expect(queued).toContain("data-send-queued");
    expect(queued).toContain("bg-red-600");
    expect(queued).toContain("dark:bg-red-500");
    expect(queued).toContain("rounded-full");
    expect(queued).toContain("pointer-events-none");
    expect(queued).not.toMatch(/ring|inset-0/);
  });

  // The hands-free waves keep moving while red; for reduced motion they stand still, colour only.
  it("stills the waves for reduced motion", () => {
    const css = readFileSync("src/styles/index.css", "utf8");
    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\.group:hover \.voice-waves line,\s*\.voice-waves-moving line \{\s*animation: none;/);
    expect(reduced, "the waves' reduced-motion rule").not.toBeNull();
  });
});
