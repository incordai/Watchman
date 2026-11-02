import { invoke } from "@tauri-apps/api/core";

/**
 * Watchman Browser tabs, the UI side of `src-tauri/src/browser/tabs.rs`: each
 * tab's page is a child webview laid over the tab's box (Windows, macOS), or
 * on Linux the separate browser window, which the same commands drive.
 * Used by `ui/BrowserTabView.tsx`; `App.tsx` opens the tabs.
 */

/** Sent by the backend when a tab's page changes address or title. */
export const BROWSER_TAB_EVENT = "browser-tab-state";
/** Sent by `browser_open` (links, the agent's `browser.open`): open a tab. */
export const OPEN_BROWSER_TAB_EVENT = "browser-open-tab";

export type DeviceView = "desktop" | "phone" | "ipad" | "ipad-landscape";
export const DEVICE_VIEWS: readonly DeviceView[] = ["desktop", "phone", "ipad", "ipad-landscape"];

/** A page's viewport in CSS px; `null` is the tab's own box. Mirrors tabs.rs `DeviceView::size`. */
export function deviceSize(view: DeviceView): { width: number; height: number } | null {
  switch (view) {
    case "phone":
      return { width: 390, height: 844 };
    case "ipad":
      return { width: 820, height: 1180 };
    case "ipad-landscape":
      return { width: 1180, height: 820 };
    default:
      return null;
  }
}

/** The iPad turned the other way; any other view stays. */
export function turned(view: DeviceView): DeviceView {
  if (view === "ipad") return "ipad-landscape";
  if (view === "ipad-landscape") return "ipad";
  return view;
}

const VIEW_KEY = "watchman.browser.view";

/** The view the last browser tab used, so a new one starts there. */
export function lastDeviceView(): DeviceView {
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    return DEVICE_VIEWS.includes(saved as DeviceView) ? (saved as DeviceView) : "desktop";
  } catch {
    return "desktop";
  }
}

export function rememberDeviceView(view: DeviceView): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Only a convenience: the next tab starts on Desktop.
  }
}

export type BrowserCapability = { tabs: boolean; note: string | null };

let capability: Promise<BrowserCapability> | null = null;

/** Whether tabs hold their page here, or (Linux) drive the browser window. */
export function browserCapability(): Promise<BrowserCapability> {
  capability ??= invoke<BrowserCapability>("browser_capability").catch(() => ({
    tabs: false,
    note: null,
  }));
  return capability;
}

/** A box in logical px, relative to the window's content. */
export type Area = { x: number; y: number; width: number; height: number };

/**
 * `rect` (CSS px of this page) in the window's logical px: the app's own zoom
 * (`devicePixelRatio` over the screen's `scale`) is taken out.
 */
export function toLogical(rect: { left: number; top: number; width: number; height: number }, scale: number): Area {
  const ratio = (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1) / (scale || 1);
  return {
    x: rect.left * ratio,
    y: rect.top * ratio,
    width: rect.width * ratio,
    height: rect.height * ratio,
  };
}

export type BrowserAction = "back" | "forward" | "reload" | "pick" | "picker-open";

/**
 * Sent by the backend when a tab's element picker is minimised, shown again
 * or starts or stops picking (tabs.rs `PICKER_EVENT`, polled from the page).
 */
export const BROWSER_PICKER_EVENT = "browser-picker-state";
export type PickerState = { minimised: boolean; picking: boolean };

/**
 * What the bar's picker icon does: a minimised picker is shown again, a
 * shown one starts (or stops) picking. Its label says which.
 */
export function pickerAction(picker: PickerState): { action: BrowserAction; label: string } {
  if (picker.minimised) return { action: "picker-open", label: "Show the element picker" };
  if (picker.picking) return { action: "pick", label: "Stop picking" };
  return { action: "pick", label: "Pick element: send it to the chat" };
}

let shown: string | null = null;

/** Called by `BrowserTabView` when its tab is shown (`id`) or closed (`null` for that id). */
export function noteShownBrowserTab(id: string, open: boolean): void {
  if (open) shown = id;
  else if (shown === id) shown = null;
}

/** The browser tab the owner showed last: the one an agent's browser.read drives (`useOrchestrationHost.ts`). */
export function shownBrowserTab(): string | null {
  return shown;
}

export const browserTab = {
  open: (id: string, url: string, area: Area, visible: boolean, view: DeviceView) =>
    invoke<void>("browser_tab_open", { id, url, area, visible, view }),
  place: (id: string, area: Area, visible: boolean) =>
    invoke<void>("browser_tab_place", { id, area, visible }),
  view: (id: string, view: DeviceView) => invoke<void>("browser_tab_view", { id, view }),
  go: (id: string, action: BrowserAction) => invoke<void>("browser_tab_go", { id, action }),
  close: (id: string) => invoke<void>("browser_tab_close", { id }),
};
