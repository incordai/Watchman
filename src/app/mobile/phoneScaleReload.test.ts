// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner, 2026-10-31: the phone app on an iPad was a black screen, the
// pairing page flashing and going. The page reloaded twice a second: the
// phone's 120% UI scale narrowed the viewport of an upright iPad (834px) to
// 695px, under the 768px tablet line, so `followLayoutChanges` reloaded; the
// page came back at 100%, docked, scaled, and crossed again. These cases load
// the layout modules afresh on a simulated screen and watch for reloads.
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => true }));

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

// The owner, 2026-10-31: when the layout really has to change, the app never
// blanks the screen and reloads by itself. It says so in a notice over the
// page as it is, and switches only when that notice is tapped.
describe("a real crossing asks before it switches layout (the owner, 2026-10-31)", () => {
  it("offers the tablet layout when a tablet is turned past the tablet line, and reloads only when tapped", async () => {
    // An iPad mini turned sideways: 744px upright is no tablet, 1133px is.
    screen = { width: 744, height: 1133, scale: 1.2, touch: true };
    expect(await load()).toMatchObject({ phone: true, tablet: false });
    become({ width: 1133, height: 744 });
    expect(reload).not.toHaveBeenCalled();
    expect(layoutNotice()).toBe("Your screen got wider. Tap to switch to the tablet layout.");

    tapLayoutNotice();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("says how to make a cramped tablet layout fit, and takes the notice away when turned back", async () => {
    screen = { width: 1133, height: 744, scale: 1.2, touch: true };
    expect(await load()).toMatchObject({ phone: true, tablet: true });
    become({ width: 744, height: 1133 });
    expect(layoutNotice()).toBe(
      "This screen is too narrow for the tablet layout. Turn your tablet sideways, or tap to switch to the phone layout.",
    );
    become({ width: 1133, height: 744 });
    expect(layoutNotice()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("asks a computer's browser window narrowed into a phone's width to widen or switch", async () => {
    screen = { width: 1440, height: 900, scale: 1, touch: false };
    expect(await load()).toMatchObject({ phone: false, tablet: false });
    become({ width: 1200 });
    expect(layoutNotice()).toBeNull();
    become({ width: 700 });
    expect(reload).not.toHaveBeenCalled();
    expect(layoutNotice()).toBe(
      "This window is too narrow for the desktop layout. Make the window wider, or tap to switch to the phone layout.",
    );
    tapLayoutNotice();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offers the desktop layout to a phone-sized window made wide", async () => {
    screen = { width: 700, height: 900, scale: 1, touch: false };
    expect(await load()).toMatchObject({ phone: true, tablet: false });
    become({ width: 1440 });
    expect(layoutNotice()).toBe("Your window got wider. Tap to switch to the desktop layout.");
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
