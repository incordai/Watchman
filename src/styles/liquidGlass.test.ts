// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The owner, 2026-10-29: popups and notifications in the Liquid-Glass.md
// style, on the desktop and the phone, since the see-through dashed cards
// were hard to read on some platforms.
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const css = read("src/styles/index.css");
const rule = (selector: string) =>
  new RegExp(`(^|\\n)${selector.replace(/[.]/g, "\\.").replace(/,\s*/g, ",\\s*")}\\s*\\{([^}]*)\\}`).exec(css)?.[2] ?? "";

describe("the liquid glass of popups and notifications", () => {
  it("blurs and saturates what is behind, over a base layer, with one thin solid border", () => {
    const glass = rule(".liquid-glass, .liquid-glass-edge");
    expect(glass).toContain("backdrop-filter: blur(40px) saturate(180%)");
    // Glass, not a solid card (owner 2026-10-29: "they look solid"): a light base under the tint.
    expect(glass).toMatch(/color-mix\(in srgb, var\(--color-background-base\) 30%/);
    expect(glass).toContain("border: 1px solid rgb(255 255 255 / 0.18)");
    expect(rule(".liquid-glass")).toContain("inset 0 1px 0 rgb(255 255 255 / 0.2)");
  });

  it("has a sheen drifting behind the content, still under reduced motion", () => {
    expect(css).toMatch(/\.liquid-glass::before\s*\{[^}]*z-index: -1;[^}]*animation: glass-sheen 9s/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.liquid-glass::before\s*\{\s*animation: none;/);
  });

  it("has its own light-theme glass and a nearly solid card where blur is not supported", () => {
    expect(rule("html.theme-light .liquid-glass, html.theme-light .liquid-glass-edge")).toContain("border-color: rgb(0 0 0 / 0.1)");
    expect(css).toMatch(/@supports not \(\(backdrop-filter: blur\(1px\)\)[^{]*\{\s*\.liquid-glass,\s*\.liquid-glass-edge\s*\{\s*background: color-mix\(in srgb, var\(--color-background-base\) 96%/);
  });

  // The owner, 2026-10-29: buttons everywhere and the minibar, with a light running the edge.
  it("gives buttons the glass edge and a light that runs around it on hover, still under reduced motion", () => {
    expect(css).toMatch(/@property --edge-angle\s*\{[^}]*syntax: "<angle>"/);
    expect(css).toMatch(/@keyframes edge-run\s*\{\s*to\s*\{\s*--edge-angle: 360deg;/);
    expect(css).toMatch(/\.edge-light:hover::after\s*\{\s*opacity: 1;\s*animation: edge-run/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.btn::after,[^}]*\.edge-light::after\s*\{\s*animation: none !important;/);
    expect(css).toMatch(/html\.theme-light \.btn,[^{]*\{\s*--glass-edge: rgb\(0 0 0 \/ 0\.22\)/);
    expect(css).toMatch(/\.btn-ghost,\s*html\.theme-light \.btn-ghost\s*\{\s*box-shadow: none;/);
    expect(read("src/features/minibar/ui/MiniBar.tsx")).toMatch(/className="liquid-glass edge-light /);
  });

  // The owner, 2026-10-29: the shadow of the minibar and of the popups showed as a
  // grey box past their rounded edges, cut by the box each sits in.
  it("keeps the glass's shadow inside the 4px the minibar window and the notification stack leave", () => {
    const reach = (shadow: string) =>
      shadow
        .split(/,\s*(?![^(]*\))/)
        .filter((layer) => !layer.trim().startsWith("inset"))
        .map((layer) => {
          const [, , y, blur] = layer.trim().match(/^(-?\d+)(?:px)? (-?\d+)(?:px)? (\d+)(?:px)?/)!.map(Number);
          return Math.abs(y!) + blur!;
        });
    expect(read("src/features/minibar/ui/MiniBar.tsx")).toMatch(/className="fixed inset-x-0 bottom-0 [^"]*\bp-1\b/);
    // The list scrolls independently so the stack's disclosure stays visible.
    expect(read("src/app/shell/NoticeStack.tsx")).toMatch(/data-notice-list\s+className=\{`[^`]*overflow-y-auto overscroll-contain p-1\b/);
    for (const selector of [".liquid-glass", "html.theme-light .liquid-glass"]) {
      const shadow = /box-shadow:([^;]*);/.exec(rule(selector))![1]!;
      expect(Math.max(...reach(shadow)), selector).toBeLessThanOrEqual(4);
    }
  });

  // The owner, 2026-10-29: opened notifications on the phone were washed by a dark, blurred overlay.
  // Since 2026-11-02 they float in the notice stack with nothing behind them at all.
  it("shows the phone's notifications over the page with no dimming or blur", () => {
    const stack = /className=\{`notice-stack ([^`$]*)/.exec(read("src/app/shell/NoticeStack.tsx"))?.[1];
    expect(stack).toBeDefined();
    expect(stack).not.toMatch(/\bbg-|backdrop-/);
    // The footer's overlay is for its own menus and Workers, never for the notifications.
    expect(read("src/app/mobile/PhoneFooter.tsx")).toContain("{shown || workersOpen ? (");
  });

  it.each([
    "src/features/notifications/ui/DecisionCard.tsx",
    "src/features/notifications/ui/IncordCardToasts.tsx",
    "src/features/sessions/ui/ApprovalToasts.tsx",
    "src/app/web/WebUnsupportedNotice.tsx",
  ])("is what %s draws, with no dashed see-through card left", (file) => {
    const source = read(file);
    expect(source).toMatch(/liquid-glass/);
    // The old card: a dashed border over a 10% tint. A dashed outline on a row inside
    // (DecisionCard's "Something else" option) is not a card and stays.
    expect(source).not.toMatch(/border-content\/20 border-dashed bg-content\/10|bg-content\/10 shadow-xl backdrop-blur/);
  });
});
