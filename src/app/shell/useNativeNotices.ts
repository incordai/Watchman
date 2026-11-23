// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import { boxesOverlap } from "../../shared/lib/nativeOverlay";
import { subscribeNoticePlaces, windowInView } from "../../features/notifications/model/noticePlace";
import { projectNotices } from "./nativeNoticeContent";

let revision = 0;
let queue: Promise<void> = Promise.resolve();

/** A control the overlay cannot type into: the stack stays in the workspace while one shows. */
const FIELDS = "input:not([type=hidden]), textarea, select, [contenteditable=''], [contenteditable='true']";

/** Whether a card of `stack` shows a field to type in, so the stack must stay where typing works. Exported for tests. */
export function showsField(stack: ParentNode): boolean {
  return [...stack.querySelectorAll<HTMLElement>(FIELDS)].some((field) => !field.closest("[hidden]") && !field.hidden);
}

/**
 * Present Watchman's notices above the native macOS Browser, keeping the original stack responsible for its timers and
 * actions: EVERY card, the decision cards (yes, no, the proxy's cards) as well as the error toasts (the owner's Mac,
 * 2026-11-22: a card moved the web page aside, every time; their buttons are relayed from the overlay like a toast's).
 * Only while a card shows a field to type in (an answer in your own words, a PIN, a revision) does the stack stay in the
 * workspace, where typing works, and the page moves aside for that time (`nativeOverlay.ts` pageRoom).
 * Topic: watchman notices
 */
export function useNativeNotices(stack: HTMLElement | null) {
  useEffect(() => {
    if (!stack || !isTauri() || !/Mac/.test(navigator.platform)) return;
    const workspace = getCurrentWindow();
    let live = true;
    let current = 0;
    let buttons: HTMLButtonElement[] = [];
    let last = "";
    let fallback: number | undefined;

    const hide = () => {
      stack.removeAttribute("data-native-notices");
      window.clearTimeout(fallback);
      if (!current) return;
      current = 0;
      buttons = [];
      queue = queue.then(() => invoke<void>("browser_notices", { notices: null }).catch(() => undefined));
    };
    const update = () => {
      if (!live) return;
      const cards = [...stack.querySelectorAll("[data-notice]:not([hidden])")];
      const rect = stack.getBoundingClientRect();
      const covered = rect.width > 0 && rect.height > 0 && [...document.querySelectorAll("[data-native-browser-page]")]
        .some((page) => !page.closest("[inert], [hidden]") && boxesOverlap(rect, page.getBoundingClientRect()));
      // The overlay is the window's own presentation of its stack, so it shows only while the window is in view:
      // out of view, a notice is the popup alone (`noticePlace.ts`), never this beside it.
      if (!windowInView() || !covered || !cards.length || showsField(stack)) {
        last = "";
        hide();
        return;
      }

      const projection = projectNotices(stack);
      const theme = document.documentElement.className;
      const style = document.documentElement.style;
      const colors = Array.from(style).filter((name) => name.startsWith("--")).map((name) => [name, style.getPropertyValue(name)]);
      const ratio = window.devicePixelRatio || 1;
      const bounds = {
        x: Math.floor(rect.left * ratio), y: Math.floor(rect.top * ratio),
        width: Math.ceil(rect.right * ratio) - Math.floor(rect.left * ratio),
        height: Math.ceil(rect.bottom * ratio) - Math.floor(rect.top * ratio),
      };
      const signature = JSON.stringify([bounds, projection.markup, theme, colors]);
      buttons = projection.buttons;
      if (signature === last) return;
      last = signature;
      const request = ++revision;
      current = request;
      if (!stack.hasAttribute("data-native-notices")) stack.setAttribute("data-native-notices", "pending");
      window.clearTimeout(fallback);
      fallback = window.setTimeout(hide, 1500);
      queue = queue.then(async () => {
        if (!live || current !== request) return;
        try {
          const scale = await workspace.scaleFactor();
          if (!live || current !== request) return;
          await invoke("browser_notices", {
            notices: { ...bounds, revision: request, zoom: ratio / scale, markup: projection.markup, theme, colors },
          });
        } catch {
          if (live && current === request) hide();
        }
      });
    };

    const ready = listen<number>("browser-notices-ready", ({ payload }) => {
      if (!live || current !== payload) return;
      window.clearTimeout(fallback);
      stack.setAttribute("data-native-notices", "shown");
    }, { target: workspace.label });
    const action = listen<[number, number]>("browser-notice-action", ({ payload: [request, index] }) => {
      const button = buttons[index];
      if (live && current === request && button && stack.contains(button) && !button.closest("[hidden]")) button.click();
    }, { target: workspace.label });
    const content = new MutationObserver(update);
    const pages = new MutationObserver(update);
    const size = new ResizeObserver(update);
    void Promise.all([ready, action]).then(() => {
      if (!live) return;
      content.observe(stack, { subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ["style", "class", "hidden", "disabled", "aria-expanded"] });
      pages.observe(document.body, { subtree: true, childList: true, attributes: true,
        attributeFilter: ["data-native-browser-page", "inert", "hidden"] });
      content.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
      size.observe(stack);
      update();
    }).catch(() => undefined);
    window.addEventListener("resize", update);
    const places = subscribeNoticePlaces(update);
    stack.addEventListener("focusin", update);
    stack.addEventListener("focusout", update);
    return () => {
      live = false;
      hide();
      content.disconnect();
      pages.disconnect();
      size.disconnect();
      window.removeEventListener("resize", update);
      places();
      stack.removeEventListener("focusin", update);
      stack.removeEventListener("focusout", update);
      void ready.then((stop) => stop()).catch(() => undefined);
      void action.then((stop) => stop()).catch(() => undefined);
    };
  }, [stack]);
}
