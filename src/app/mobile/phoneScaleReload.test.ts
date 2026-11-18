// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner, 2026-10-31: the phone app on an iPad was a black screen, the
// pairing page flashing and going. The page reloaded twice a second: the
// phone's 120% UI scale narrowed the viewport of an upright iPad (834px) to
// 695px, under the 768px tablet line, so `followLayoutChanges` reloaded; the
// page came back at 100%, docked, scaled, and crossed again. These cases load
// the layout modules afresh on a simulated screen and watch for reloads.
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => true }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The simulated window: its own size, the scale the viewport lays it out at, and its pointer. */
let screen: { width: number; height: number; scale: number; touch: boolean };
let lists: { query: string; last: boolean; listeners: (() => void)[] }[];
let reload: ReturnType<typeof vi.fn>;
/** Each load's `resize` listeners, taken off `window` after the case: every case is a fresh page. */
let added: [string, EventListenerOrEventListenerObject][];
const addListener = window.addEventListener.bind(window);

/** The page's viewport: the window's size divided by the scale, as `meta viewport` makes it. */
const css = () => ({ width: screen.width / screen.scale, height: screen.height / screen.scale });

/** Evaluates the media queries the layout uses against the page's viewport, as a browser does. */
function evaluate(query: string): boolean {
  const { width, height } = css();
  return query.split(",").some((part) =>
    part
      .trim()
      .split(" and ")
      .every((feature) => {
        const [name, value] = feature.replace(/[()]/g, "").split(":").map((s) => s.trim());
        const px = parseFloat(value ?? "");
        switch (name) {
          case "max-width":
            return width <= px;
          case "min-width":
            return width >= px;
          case "max-height":
            return height <= px;
          case "pointer":
            return (value === "coarse") === screen.touch;
          case "hover":
            return (value === "none") === screen.touch;
          default:
            throw new Error(`unknown media feature ${feature}`);
        }
      }),
  );
}

/** Changes the window or its scale, firing what a browser fires: media `change`, then `resize`. */
function become(next: Partial<typeof screen>) {
  screen = { ...screen, ...next };
  for (const list of lists) {
    const now = evaluate(list.query);
    if (now !== list.last) {
      list.last = now;
      list.listeners.forEach((fn) => fn());
    }
  }
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  vi.resetModules();
  lists = [];
  added = [];
  vi.spyOn(window, "addEventListener").mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      added.push([type, listener]);
      addListener(type, listener);
    },
  );
  reload = vi.fn();
  vi.stubGlobal("location", { search: "", reload });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal("matchMedia", (query: string) => {
    const list = { query, last: evaluate(query), listeners: [] as (() => void)[] };
    lists.push(list);
    return {
      get matches() {
        return evaluate(query);
      },
      addEventListener: (_: string, fn: () => void) => list.listeners.push(fn),
    };
  });
  vi.stubGlobal("visualViewport", {
    get width() {
      return css().width;
    },
    get scale() {
      return screen.scale;
    },
  });
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    get: () => css().width,
  });
});

/** The layout notice on screen (`platform/web/pageNotice.ts`), or null. */
function layoutNotice(): string | null {
  return document.querySelector('[data-page-notice="layout"]')?.textContent ?? null;
}

function tapLayoutNotice() {
  document.querySelector<HTMLButtonElement>('[data-page-notice="layout"]')!.click();
}

afterEach(() => {
  for (const [type, listener] of added) window.removeEventListener(type, listener);
  document.querySelector(".page-notices")?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Loads the page on the window as it is now, as `main.tsx` does. */
async function load() {
  const layout = await import("./phoneLayout");
  const phone = layout.isPhoneMode();
  layout.followLayoutChanges(phone);
  return { phone, tablet: layout.isTabletMode(), layout };
}

describe("the UI scale never reloads the layout (the owner, 2026-10-31)", () => {
  it("keeps an upright iPad open when the phone's 120% scale narrows its viewport under the tablet line", async () => {
    screen = { width: 834, height: 1194, scale: 1, touch: true };
    const page = await load();
    expect(page).toMatchObject({ phone: true, tablet: true });

    become({ scale: 1.2 }); // uiScale.ts applyPhoneScale: width=695, initial-scale=1.2
    expect(css().width).toBeLessThan(768);
    expect(reload).not.toHaveBeenCalled();
    expect(page.layout.isTabletMode()).toBe(true);
  });

  it("keeps an iPad Pro held sideways in the phone app when a smaller scale widens its viewport past 1366px", async () => {
    screen = { width: 1194, height: 834, scale: 1, touch: true };
    expect(await load()).toMatchObject({ phone: true, tablet: true });
    become({ scale: 0.8 });
    expect(css().width).toBeGreaterThan(1366);
    expect(reload).not.toHaveBeenCalled();
  });

  it("judges a page loaded with its scale already on at the window's own size", async () => {
    screen = { width: 834, height: 1194, scale: 1.2, touch: true };
    expect(await load()).toMatchObject({ phone: true, tablet: true });
  });

  it("never shows a layout notice for the UI scale", async () => {
    screen = { width: 834, height: 1194, scale: 1, touch: true };
    await load();
    become({ scale: 1.2 });
    become({ scale: 0.8 });
    expect(layoutNotice()).toBeNull();
  });
});

/**
 * A page with a list beside its detail (Chat, Inbox, Notes...), as
 * `phoneSplit.tsx` lays it out: what its list is on screen now.
 */
async function pageWithList() {
  const { usePhoneSplit, usePhoneListOpener } = await import("./phoneSplit");
  let listClass = "";
  let menu: (() => void) | null = null;
  function Page() {
    listClass = usePhoneSplit().listClass;
    // What the top bar's menu button calls (TitleBarControls.tsx).
    menu = usePhoneListOpener();
    return null;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(createElement(Page)));
  return {
    list: () => listClass,
    /** The menu button is there, and pressing it opens the list. */
    tapMenu: () => {
      expect(menu).not.toBeNull();
      act(() => menu!());
    },
    unmount: () => act(() => root.unmount()),
  };
}

/** The screen turned or resized, with React given the chance to re-render. */
const turn = (next: Partial<typeof screen>) => act(() => become(next));

// The owner, 2026-10-31: every orientation of a phone and a tablet gets a
// working layout, switched in place: no reload, no blank screen, no notice
// asking to turn the screen.
describe("turning a phone or a tablet switches its layout in place (the owner, 2026-10-31)", () => {
  it("keeps a page's list behind the menu button on an iPad mini both ways (the owner, 2026-11-01)", async () => {
    // 744px upright is narrower than the tablet line, 1133px sideways is wider.
    screen = { width: 744, height: 1133, scale: 1.2, touch: true };
    expect(await load()).toMatchObject({ phone: true, tablet: false });
    const page = await pageWithList();
    expect(page.list()).toBe("hidden");

    turn({ width: 1133, height: 744 });
    expect(page.list()).toBe("hidden");
    page.tapMenu();
    expect(page.list()).toBe("phone-list-drawer");
    turn({ width: 744, height: 1133 });
    expect(page.list()).toBe("phone-list-drawer");

    expect(reload).not.toHaveBeenCalled();
    expect(layoutNotice()).toBeNull();
    page.unmount();
  });

  it("keeps an iPad Pro 11 the phone app both ways, with no reload and no notice", async () => {
    screen = { width: 834, height: 1194, scale: 1.2, touch: true };
    const { layout } = await load();
    for (const size of [{ width: 1194, height: 834 }, { width: 834, height: 1194 }]) {
      turn(size);
      expect(layout.isPhoneMode()).toBe(true);
      expect(layout.isTabletMode()).toBe(true);
    }
    expect(reload).not.toHaveBeenCalled();
    expect(layoutNotice()).toBeNull();
  });

  it("keeps an iPhone the phone app both ways, its lists switching in place", async () => {
    screen = { width: 393, height: 852, scale: 1.2, touch: true };
    expect(await load()).toMatchObject({ phone: true, tablet: false });
    const page = await pageWithList();
    turn({ width: 852, height: 393 });
    expect(page.list()).toBe("hidden");
    turn({ width: 393, height: 852 });
    expect(page.list()).toBe("hidden");
    page.tapMenu();
    expect(page.list()).toBe("phone-list-drawer");
    expect(reload).not.toHaveBeenCalled();
    expect(layoutNotice()).toBeNull();
    page.unmount();
  });
});

// Between the phone app and the desktop layout (a computer's browser window
// resized) the page is a different app, so that one switch is a reload; it
// waits for a tap on a notice, and the layout on screen keeps working.
describe("a computer's window crossing to the other app asks first (the owner, 2026-10-31)", () => {
  it("offers the phone layout to a window narrowed into a phone's width, and reloads only when tapped", async () => {
    screen = { width: 1440, height: 900, scale: 1, touch: false };
    expect(await load()).toMatchObject({ phone: false, tablet: false });
    become({ width: 1200 });
    expect(layoutNotice()).toBeNull();
    become({ width: 700 });
    expect(reload).not.toHaveBeenCalled();
    expect(layoutNotice()).toBe("Your window got narrower. Tap to switch to the phone layout.");
    tapLayoutNotice();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offers the desktop layout to a phone-sized window made wide, and takes it away when narrowed again", async () => {
    screen = { width: 700, height: 900, scale: 1, touch: false };
    expect(await load()).toMatchObject({ phone: true, tablet: false });
    become({ width: 1440 });
    expect(layoutNotice()).toBe("Your window got wider. Tap to switch to the desktop layout.");
    become({ width: 700 });
    expect(layoutNotice()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("the layout's scale", () => {

  it("reads pixel sizes at a scale", async () => {
    const { atScale, TABLET_QUERY } = await import("./phoneLayout");
    expect(atScale(TABLET_QUERY, 1)).toBe(TABLET_QUERY);
    expect(atScale(TABLET_QUERY, 1.2)).toBe("(min-width: 640px)");
    expect(atScale("(max-width: 767px), (pointer: coarse)", 2)).toBe("(max-width: 383.5px), (pointer: coarse)");
  });
});
