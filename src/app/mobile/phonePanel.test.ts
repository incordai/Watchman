// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { orbitColumns, PhoneFooter } from "./PhoneFooter";

// The phone's floating panels (the owner, 2026-10-27: "I want the sidebar
// floating, rounded edge, transparent... I can't even read the text of the
// second menu nav"): `phone.css` .phone-panel, .phone-drawer, .phone-orbit.

const css = readFileSync(join(process.cwd(), "src/app/mobile/phone.css"), "utf8");
const theme = readFileSync(join(process.cwd(), "src/styles/index.css"), "utf8");

/** Each top-level rule of `phone.css`: its selectors and declarations. */
const RULES = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
  selectors: match[1]!.split(",").map((part) => part.trim()),
  body: match[2]!,
}));

/**
 * The declarations of the first rule naming `selector`, or of the rule that
 * names it alone (`alone`): the shared panel rule names several.
 */
function rule(selector: string, alone = false): string {
  const found = RULES.find(({ selectors }) =>
    alone ? selectors.length === 1 && selectors[0] === selector : selectors.includes(selector),
  );
  if (!found) throw new Error(`no rule for ${selector}`);
  return found.body;
}

const number = (source: string, pattern: RegExp) => {
  const match = pattern.exec(source);
  if (!match) throw new Error(`not found: ${pattern}`);
  return Number(match[1]);
};

// ---- WCAG contrast of the panel's text, from the theme's own tokens ----

type Rgb = [number, number, number];

function hslToRgb(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}

const mix = (top: Rgb, bottom: Rgb, alpha: number): Rgb =>
  top.map((channel, index) => channel * alpha + bottom[index]! * (1 - alpha)) as Rgb;

function luminance([r, g, b]: Rgb): number {
  const linear = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const hue = number(theme, /--theme-hue:\s*([\d.]+)/);
const saturation = number(theme, /--theme-saturation:\s*([\d.]+)%/) / 100;
const lightBlock = /html\.theme-light\s*\{([^}]*)\}/.exec(theme)![1]!;
const THEMES = {
  dark: {
    base: number(theme, /--theme-dark-lightness:\s*([\d.]+)%/) / 100,
    content: number(theme, /--content-lightness:\s*([\d.]+)%/) / 100,
  },
  light: {
    base: number(lightBlock, /--background-lightness:\s*([\d.]+)%/) / 100,
    content: number(lightBlock, /--content-lightness:\s*([\d.]+)%/) / 100,
  },
};
const panelAlpha = number(css, /--phone-panel-alpha:\s*([\d.]+)%/) / 100;
const dimInk = number(css, /--phone-dim-ink:\s*([\d.]+)%/) / 100;

/** The worst text contrast on the panel, over a pure black or pure white page behind it. */
function worstContrast(name: keyof typeof THEMES, ink: number): number {
  const base = hslToRgb(hue, saturation, THEMES[name].base);
  const content = hslToRgb(hue, saturation, THEMES[name].content);
  return Math.min(
    ...[[0, 0, 0] as Rgb, [255, 255, 255] as Rgb].map((behind) => {
      const panel = mix(base, behind, panelAlpha);
      return contrast(mix(content, panel, ink), panel);
    }),
  );
}

describe("the phone's floating panels", () => {
  it("keep their text at WCAG AA (4.5:1) in both themes, whatever the page behind", () => {
    for (const name of ["dark", "light"] as const) {
      expect(worstContrast(name, 1), `${name}, full text`).toBeGreaterThanOrEqual(7);
      expect(worstContrast(name, dimInk), `${name}, dim ink`).toBeGreaterThanOrEqual(4.5);
    }
    // The footer's labels and the drawers' faint text both take the dim ink.
    expect(rule(".phone-tab")).toMatch(/var\(--color-content\) var\(--phone-dim-ink\)/);
    expect(css).toMatch(/\.phone-drawer :is\([^)]*\.text-content\\\/35[^)]*\)/);
  });

  it("float the side menu and a page's list: rounded, blurred, off the screen's edges and safe areas", () => {
    expect(rule(".phone-drawer")).toMatch(/background:\s*color-mix\(in srgb, var\(--color-background-base\) var\(--phone-panel-alpha\)/);
    expect(rule(".phone-drawer")).toMatch(/backdrop-filter:\s*blur\(var\(--phone-panel-blur\)\)/);
    expect(rule(".phone-drawer")).toMatch(/border-radius:\s*var\(--phone-panel-radius\)/);
    for (const selector of [".phone-drawer", ".phone-list-drawer"]) {
      const body = rule(selector, true);
      expect(rule(selector), selector).toMatch(/border-radius:\s*var\(--phone-panel-radius\)/);
      expect(body, selector).toMatch(/top:\s*calc\(env\(safe-area-inset-top\) \+ var\(--phone-panel-margin\)\)/);
      expect(body, selector).toMatch(/bottom:\s*calc\(env\(safe-area-inset-bottom\) \+ var\(--phone-panel-margin\)\)/);
      expect(body, selector).toMatch(/left:\s*calc\(env\(safe-area-inset-left\) \+ var\(--phone-panel-margin\)\)/);
      expect(body, selector).toMatch(/overflow:\s*hidden/);
    }
    expect(number(css, /--phone-panel-margin:\s*(\d+)px/)).toBeGreaterThan(0);
    // Narrow enough that the page shows beside it (the owner, 2026-10-27).
    expect(css).toMatch(/--phone-drawer-width:\s*min\(300px, 78vw\)/);
    expect(rule(".phone-drawer > nav")).toMatch(/width:\s*var\(--phone-drawer-width\) !important/);
    expect(rule(".phone-list-drawer", true)).toMatch(/width:\s*var\(--phone-drawer-width\) !important/);
  });

  it("lay a tab's menu on a grid that wraps onto a second line, names wrapping rather than cut", () => {
    expect(rule(".phone-orbit")).toMatch(/display:\s*grid/);
    expect(rule(".phone-orbit")).toMatch(/grid-template-columns:\s*repeat\(var\(--orbit-columns, 4\), minmax\(0, 1fr\)\)/);
    expect(rule(".phone-orbit-label")).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(".phone-orbit-label")).not.toMatch(/nowrap|text-overflow/);
    expect(rule(".phone-orbit-item")).toMatch(/min-height:\s*44px/);
    expect([1, 2, 3, 4, 5, 6].map(orbitColumns)).toEqual([1, 2, 3, 2, 3, 3]);
  });

  it("keeps mobile composer pills icon-only at rest and reveals their labels on hover or focus", () => {
    const collapsed = rule("html.is-phone [data-phone-pill-label]");
    expect(collapsed).toMatch(/max-width:\s*0/);
    expect(collapsed).toMatch(/opacity:\s*0/);
    const revealed = rule("html.is-phone [data-phone-pill]:hover [data-phone-pill-label]");
    expect(revealed).toMatch(/opacity:\s*1/);
    expect(revealed).toMatch(/max-width:\s*\d+px/);
    for (const file of [
      "src/features/sessions/ui/modeCommands.tsx",
      "src/features/sessions/ui/ModelPicker.tsx",
      "src/features/sessions/ui/AccessPicker.tsx",
    ]) {
      const src = readFileSync(join(process.cwd(), file), "utf8");
      expect(src, file).toContain("data-phone-pill");
      expect(src, file).toContain("data-phone-pill-label");
    }
  });

  it("gives phone popovers and settings menus the AA-verified panel backdrop", () => {
    const popoverBackdrop = rule("html.is-phone .popover-backdrop");
    expect(popoverBackdrop).toMatch(/background:\s*color-mix\(in srgb, var\(--color-background-base\) var\(--phone-panel-alpha\)/);
    expect(popoverBackdrop).toMatch(/backdrop-filter:\s*blur\(var\(--phone-panel-blur\)\)/);
  });
});

describe("the footer's tab menu", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  // Ravi, 2026-11-02: the notifications float over the page on their own
  // (`app/shell/NoticeStack.tsx`), so no tab opens them and no overlay washes them.
  it("opens a tab's menu over the dimmed overlay, with no notifications tab left", () => {
    const noop = () => undefined;
    act(() =>
      root.render(
        createElement(PhoneFooter, {
          active: "workspace",
          inboxUnseen: false,
          notesEnabled: true,
          onShowSessions: noop,
          onShowProjects: noop,
          onNewSession: noop,
          onOpenChat: noop,
          onOpenInbox: noop,
          onOpenAutomations: noop,
          onShowFiles: noop,
          onShowChanges: noop,
          onToggleTerminal: noop,
          onOpenMemory: noop,
          onOpenNotes: noop,
          onOpenNetwork: noop,
          onOpenSearch: noop,
          onOpenSettings: noop,
          liveAgents: [],
          onSelectAgent: noop,
        }),
      ),
    );
    const tab = (name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name)!;
    const scrim = () => container.querySelector<HTMLElement>('button[aria-label="Close menu"]');
    expect(tab("ALERTS")).toBeUndefined();
    expect(container.querySelector('[aria-label^="Notifications"]')).toBeNull();
    expect(scrim()).toBeNull();
    act(() => tab("MORE").click());
    expect(scrim()?.className).toBe("phone-scrim");
    act(() => scrim()!.click());
    expect(scrim()).toBeNull();
  });

  it("renders Station, Chat, Design, Settings, More tabs and opens the Station & More glass orbits", () => {
    const noop = () => undefined;
    const onOpenChat = vi.fn();
    const onOpenDesign = vi.fn();
    const onOpenSettings = vi.fn();
    act(() =>
      root.render(
        createElement(PhoneFooter, {
          active: "workspace",
          inboxUnseen: false,
          notesEnabled: true,
          onShowSessions: noop,
          onShowProjects: noop,
          onNewSession: noop,
          onOpenChat,
          onOpenDesign,
          onOpenInbox: noop,
          onOpenAutomations: noop,
          onShowFiles: noop,
          onShowChanges: noop,
          onToggleTerminal: noop,
          onOpenMemory: noop,
          onOpenNotes: noop,
          onOpenNetwork: noop,
          onOpenSearch: noop,
          onOpenSettings,
          liveAgents: [],
          onSelectAgent: noop,
        }),
      ),
    );
    const navTabs = [...container.querySelectorAll("nav.phone-footer button")].map((b) => b.textContent);
    expect(navTabs).toEqual(["STATION", "CHAT", "DESIGN", "SETTINGS", "MORE"]);

    const findTab = (name: string) => [...container.querySelectorAll("nav.phone-footer button")].find((b) => b.textContent === name)!;
    // Direct 1-tap primary tabs
    act(() => findTab("CHAT").click());
    expect(onOpenChat).toHaveBeenCalledTimes(1);
    act(() => findTab("DESIGN").click());
    expect(onOpenDesign).toHaveBeenCalledTimes(1);
    act(() => findTab("SETTINGS").click());
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Tapping STATION while already on workspace opens the Station quick orbit
    act(() => findTab("STATION").click());
    const stationMenu = container.querySelector<HTMLElement>('[role="menu"]')!;
    expect(stationMenu.getAttribute("aria-label")).toBe("Station");
    expect(stationMenu.classList.contains("phone-orbit")).toBe(true);
    expect(stationMenu.classList.contains("phone-panel")).toBe(true);
    expect(stationMenu.style.getPropertyValue("--orbit-columns")).toBe("3");
    expect([...stationMenu.querySelectorAll(".phone-orbit-label")].map((label) => label.textContent)).toEqual([
      "Sessions",
      "New session",
      "Projects",
      "Explorer",
      "Changes",
      "Workers",
    ]);

    // Tapping MORE opens the More glass orbit with secondary surfaces
    act(() => findTab("MORE").click());
    const moreMenu = container.querySelector<HTMLElement>('[role="menu"]')!;
    expect(moreMenu.getAttribute("aria-label")).toBe("More");
    expect(moreMenu.classList.contains("phone-orbit")).toBe(true);
    expect(moreMenu.classList.contains("phone-panel")).toBe(true);
    expect([...moreMenu.querySelectorAll(".phone-orbit-label")].map((label) => label.textContent)).toEqual(
      expect.arrayContaining(["Inbox", "Automations", "Workers", "Memory", "Notes", "Network"]),
    );
    expect(container.querySelector("nav.phone-footer")?.classList.contains("phone-panel")).toBe(true);
  });
});
