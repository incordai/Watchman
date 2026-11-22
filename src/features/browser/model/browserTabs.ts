// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { IS_LINUX } from "../../../platform/tauri/platform";
import { isLightScheme } from "../../settings/model/appearance";
import type { WorkspaceTab } from "../../workspace/model/layout";
import { withBoardLook } from "./boardLook";

/**
 * Watchman Browser tabs, the UI side of `src-tauri/src/browser/tabs.rs`: each
 * tab's page is a child webview laid over the tab's box (Windows, macOS), or
 * on Linux the separate browser window, which the same commands drive.
 * Used by `ui/BrowserTabView.tsx`; `App.tsx` opens the tabs.
 */

/** Sent by the backend when a tab's page changes address or title. */
export const BROWSER_TAB_EVENT = "browser-tab-state";
/** The id of the native Browser tab where the owner pressed Alt–Shift–S. */
export const BROWSER_SCREENSHOT_SHORTCUT_EVENT = "browser-screenshot-shortcut";
/** Sent by `browser_open` (links, the agent's `browser.open`): open a tab. */
export const OPEN_BROWSER_TAB_EVENT = "browser-open-tab";
/** What that event carries (`browser.rs` OpenTab). */
export type OpenBrowserTab = {
  url: string;
  request: string | null;
  /**
   * The folder of whoever asked (an agent session's, or the agent's own for `browser.openLocal`): App.tsx places the
   * tab in that folder's project, else in the Chat page's tabs (boardLook.ts boardPlacement). Absent: as before.
   */
  cwd?: string | null;
};
/** `browser.rs` OPEN_TAB_KNOWN_WAIT, which `control_cli.rs` counts against the reply's timeout. */
export const OPEN_TAB_KNOWN_MS = 3000;

/** Asks a tab that is still waiting for an address to put the cursor in its Address box. */
export const FOCUS_BROWSER_ADDRESS_EVENT = "watchman:browser-focus-address";
export function focusBrowserAddress(id: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<string>(FOCUS_BROWSER_ADDRESS_EVENT, { detail: id }));
}

/** A browser tab that has no address yet: where it is, to go back to it. */
export type WaitingBrowserTab = { tabId: string; paneId: string; fileId: string };

/**
 * The empty browser tab already open, if any, so pressing Open Browser again goes
 * back to it instead of making another. Only one that is the shown file of its
 * pane counts; the active workspace tab is looked in first.
 */
export function findWaitingBrowserTab(
  tabs: readonly WorkspaceTab[],
  activeTabId: string | null | undefined,
): WaitingBrowserTab | null {
  const ordered = [...tabs.filter((tab) => tab.id === activeTabId), ...tabs.filter((tab) => tab.id !== activeTabId)];
  for (const tab of ordered) {
    for (const pane of tab.editorPanes) {
      const file = pane.files.find((entry) => entry.id === pane.activeFileId);
      if (file?.browser && !file.browser.url) return { tabId: tab.id, paneId: pane.id, fileId: file.id };
    }
  }
  return null;
}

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

/**
 * The tab an agent's command drives: the one it names, always, or else the one the
 * owner showed last. A tab it names is never swapped for another, and with neither
 * it is told so, rather than driving nothing. (`src-tauri/src/browser/tabs.rs`
 * missing_tab names the open tabs when the one named is gone.)
 */
export function chosenBrowserTab(tab: string | undefined): string {
  if (tab) return tab;
  const showing = shownBrowserTab();
  if (showing) return showing;
  throw new Error(
    'No browser tab is shown. Open one with browser.look {"url":"..."} or browser.open, or name a tab as "tab" (browser.tabs lists them).',
  );
}

/** What an element is, as the backend takes it (`browser/agent.rs` Target). */
export type BackendTarget = {
  ref: number | null;
  selector: string | null;
  text: string | null;
  role: string | null;
  name: string | null;
  rect: null;
};

/**
 * An agent's element as the backend takes it. `visibleText` is the element's own
 * visible text: for a click, pick or picture it is `text`; for a type it is `find`,
 * since `text` is what is typed.
 */
export function rustTarget(
  target: { ref?: number; selector?: string; role?: string; name?: string },
  visibleText: string | undefined,
): BackendTarget {
  return {
    ref: target.ref ?? null,
    selector: target.selector ?? null,
    text: visibleText ?? null,
    role: target.role ?? null,
    name: target.name ?? null,
    rect: null,
  };
}

/**
 * Where a pointer action happens, as the backend takes it (`browser/agent.rs` Spot): an element,
 * or a point `x`, `y` of the page's view in CSS px.
 */
export function rustSpot(
  spot: { ref?: number; selector?: string; text?: string; role?: string; name?: string; x?: number; y?: number },
): BackendTarget & { x: number | null; y: number | null } {
  return { ...rustTarget(spot, spot.text), x: spot.x ?? null, y: spot.y ?? null };
}

/** Sent on `window` by an agent's browser.view; the tab's bar changes its view and says whether it worked. */
export const AGENT_BROWSER_VIEW_EVENT = "watchman:browser-agent-view";
/** What that event carries: the bar of tab `id` sets `done` to the change, when it has one. */
export type AgentBrowserView = { id: string; view: DeviceView; done?: Promise<void> };

/**
 * Shows tab `id` as `view` for an agent: through the tab's own bar when it is mounted,
 * so its buttons follow and the next tab starts in this view; else the page alone.
 * Resolves once the page has reopened (a phone or iPad is another user agent), or
 * rejects with why not.
 */
export function setBrowserTabView(id: string, view: DeviceView): Promise<void> {
  const request: AgentBrowserView = { id, view };
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<AgentBrowserView>(AGENT_BROWSER_VIEW_EVENT, { detail: request }));
  }
  if (request.done) return request.done;
  rememberDeviceView(view);
  return browserTab.view(id, view);
}

const openings = new Map<string, (id: string | null) => void>();

/** Called by `App.tsx` openBrowserTab: the opening `request` went to tab `id`. */
export function noteOpenedBrowserTab(request: string, id: string): void {
  openings.get(request)?.(id);
}

/**
 * Opens `url` in a browser tab and answers which one, from the same place that
 * made it (the owner, 2026-11-04: an agent must never get a picture of another
 * page labelled as this one, and the tab shown last says nothing until the new
 * one mounts). Null when it opened elsewhere (Linux's browser window) or that
 * window did not say in `OPEN_TAB_KNOWN_MS`. Called by `useOrchestrationHost.ts`
 * for the agent's `browser.open`.
 */
export async function openInBrowserTab(url: string, cwd?: string): Promise<string | null> {
  const opening = await askForBrowserTab(url, "agent", cwd);
  return opening.how === "tab" ? opening.id : null;
}

/**
 * Who asked for a tab: `link` is the owner clicking a link in a chat or a session,
 * `agent` is the agent's `browser.open`. A link opens where the owner is looking (the
 * Chat page's browser while the Chat page is shown); an agent's page belongs to its
 * session's workspace.
 */
export type OpenOrigin = "link" | "agent";
const origins = new Map<string, OpenOrigin>();

/** Who asked for the opening `request` names; null once it is answered, or for a request that is none of these. */
export function openingOrigin(request: string | null | undefined): OpenOrigin | null {
  return request ? (origins.get(request) ?? null) : null;
}

/**
 * What asking for a browser tab came to: the window made `id` (`tab`), the page
 * went to the separate browser window (`window`: Linux, which has no tabs), or
 * the backend sent the request to a Watchman window and none answered within
 * `OPEN_TAB_KNOWN_MS` (`unconfirmed`: the window never got it, or could not make
 * the tab). A link then goes to the system browser instead of to nothing.
 */
export type TabOpening = { how: "tab"; id: string } | { how: "window" } | { how: "unconfirmed" };

/** [`openInBrowserTab`]'s asking, with the answer told apart; throws what `browser_open` refuses. */
export async function askForBrowserTab(url: string, origin: OpenOrigin = "agent", cwd?: string): Promise<TabOpening> {
  const request = crypto.randomUUID();
  origins.set(request, origin);
  // Before asking: the event can arrive before `browser_open` answers.
  const opened = new Promise<string | null>((resolve) => {
    const answer = (id: string | null) => {
      clearTimeout(timer);
      openings.delete(request);
      origins.delete(request);
      resolve(id);
    };
    const timer = setTimeout(() => answer(null), OPEN_TAB_KNOWN_MS);
    openings.set(request, answer);
  });
  const stop = () => openings.get(request)?.(null);
  let toTab = false;
  try {
    toTab = await invoke<boolean>("browser_open", { url, request, ...(cwd ? { cwd } : {}) });
    if (!toTab) stop();
  } catch (reason) {
    stop();
    throw reason;
  }
  const id = await opened;
  if (id) return { how: "tab", id };
  return toTab ? { how: "unconfirmed" } : { how: "window" };
}

/**
 * A link as the log names it: scheme and host, never the path or the query, which can
 * carry a token or the page's title (the news a reply links to).
 */
export function linkPlace(link: string): string {
  try {
    const parsed = new URL(link.trim());
    return parsed.protocol === "mailto:" ? "mailto:" : `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "(not an address)";
  }
}

/**
 * The system browser, through the opener plugin's own command (`opener:default` allows
 * http, https, mailto and tel): what a tab that could not show its page offers.
 */
export function openInSystemBrowser(url: string): Promise<void> {
  return invoke<void>("plugin:opener|open_url", { url });
}

/**
 * A link as a tab opens it: Watchman Whiteboard's link gets Watchman's theme, and whether the page shows the app
 * behind it (every tab page is see-through on Windows and macOS, `tabs.rs` build; Linux shows pages in a separate
 * window), so the board looks like the app (`boardLook.ts`). Any other link as it is.
 */
export function tabAddress(url: string): string {
  return withBoardLook(url, isLightScheme() ? "light" : "dark", !IS_LINUX);
}

export const browserTab = {
  open: (id: string, url: string, area: Area, visible: boolean, view: DeviceView) =>
    invoke<void>("browser_tab_open", { id, url: tabAddress(url), area, visible, view }),
  place: (id: string, area: Area, visible: boolean) =>
    invoke<void>("browser_tab_place", { id, area, visible }),
  view: (id: string, view: DeviceView) => invoke<void>("browser_tab_view", { id, view }),
  go: (id: string, action: BrowserAction) => invoke<void>("browser_tab_go", { id, action }),
  close: (id: string) => invoke<void>("browser_tab_close", { id }),
  /**
   * The page as it is drawn now, a PNG's base64 (`snapshot.rs` frozen_picture): what the tab's box shows while an overlay
   * the page cannot share the box with hides it, so the box is never blank (`BrowserTabView.tsx`).
   */
  picture: (id: string) => invoke<string>("browser_tab_picture", { id }),
};

/** A native PNG and the pointer hotspot as fractions of the visible page. */
type BrowserScreenshot = { data: string; pointer: { x: number; y: number } | null };

/**
 * Draws a standard mouse arrow at the hotspot. Native screenshots omit the
 * hardware cursor, and normalized coordinates preserve its position at Retina scale.
 * Topic: browser screenshots
 */
async function screenshotWithPointer({ data, pointer }: BrowserScreenshot): Promise<string> {
  if (!pointer) return data;
  const image = new Image();
  image.src = `data:image/png;base64,${data}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The screenshot pointer could not be drawn.");
  context.drawImage(image, 0, 0);

  const scale = Math.max(1, Math.min(2.5, image.naturalWidth / 820));
  context.translate(pointer.x * canvas.width, pointer.y * canvas.height);
  context.scale(scale, scale);
  context.lineWidth = 1.5;
  context.lineJoin = "round";
  const theme = getComputedStyle(document.documentElement);
  context.fillStyle = theme.getPropertyValue("--capture-pointer-fill").trim();
  context.strokeStyle = theme.getPropertyValue("--capture-pointer-outline").trim();
  const arrow = new Path2D("M0 0 L0 18 L4.5 13.5 L8 20 L10.5 18.5 L7 12.5 L13.5 12.5 Z");
  context.fill(arrow);
  context.stroke(arrow);
  const encoded = canvas.toDataURL("image/png").split(",")[1];
  if (!encoded) throw new Error("The screenshot could not be encoded.");
  return encoded;
}

/**
 * Stages the page picture like a pasted file, so its draft can survive
 * closing the Browser tab and the next capture cannot overwrite it.
 * Topic: browser screenshots
 */
export async function captureBrowserScreenshot(id: string): Promise<string> {
  const screenshot = await invoke<BrowserScreenshot>("browser_tab_capture", { id });
  const data = await screenshotWithPointer(screenshot);
  return invoke<string>("write_attachment", { name: "Browser screenshot.png", data });
}
