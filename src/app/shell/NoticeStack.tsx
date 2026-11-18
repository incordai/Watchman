// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../../shared/lib/layers";
import { isPhoneMode } from "../mobile/phoneLayout";
import { setNoticeStack } from "./noticeLayer";

/**
 * What the stack keeps clear of: the message boxes (`sessions/ui/Composer.tsx`
 * `data-composer`, every pane's), the desktop's footer
 * (`app/shell/UsageFooter.tsx` `data-usage-footer`) and the phone's
 * (`app/mobile/PhoneFooter.tsx` `data-notice-floor`).
 */
export const NOTICE_FLOOR_SELECTOR = "[data-composer], [data-usage-footer], [data-notice-floor]";

/** Space between the stack and what it keeps clear of, and the window's edge. */
export const NOTICE_GAP_PX = 12;

/**
 * What the stack leaves above itself: the top bar, 40px tall on the desktop and the
 * phone, its buttons in reach (the owner, 2026-11-04: in a short window the cards
 * ran over the window's buttons, and over the phone's menu), and a gap.
 */
export const NOTICE_TOP_PX = 40 + 8;

/** How tall the stack may be: from where it ends up to what it leaves above. */
export function noticeStackMaxHeight(bottom: number): string {
  return `calc(100dvh - ${bottom + NOTICE_TOP_PX}px - env(safe-area-inset-top))`;
}

type Box = { top: number; bottom: number; left: number; right: number };

/**
 * How far above the window's bottom edge the stack ends: over the highest of
 * `floors` that shares the stack's columns (`span`), so a message box's send
 * and stop buttons and the footer stay uncovered. A floor not drawn (no
 * height) or beside the stack does not count.
 */
export function noticeStackBottom(
  floors: readonly Box[],
  span: { left: number; right: number },
  viewportHeight: number,
): number {
  let bottom = NOTICE_GAP_PX;
  for (const floor of floors) {
    if (floor.bottom <= floor.top) continue;
    if (floor.right <= span.left || floor.left >= span.right) continue;
    bottom = Math.max(bottom, viewportHeight - floor.top + NOTICE_GAP_PX);
  }
  return Math.round(bottom);
}

/** The desktop's column: the window's bottom right. */
export const DESKTOP_SPAN = "right-3 w-[min(408px,calc(100vw-24px))]";
/** A phone's or tablet's: the screen's width, inside its safe areas. */
export const PHONE_SPAN =
  "left-[calc(env(safe-area-inset-left)+12px)] right-[calc(env(safe-area-inset-right)+12px)]";

/**
 * The app's one stack of floating notices (`noticeLayer.ts`): approvals,
 * decision and proxy cards, errors, reminders and update notices, in one
 * column above the message box and the footer: at the window's bottom right on
 * the desktop, across the bottom of the screen on a phone or tablet, over
 * whatever page is open, with nothing to open first. Mounted once by App.tsx.
 * Its own box never takes the pointer, only the cards in it; it scrolls when
 * they outgrow the window.
 *
 * Where it ends is measured (`noticeStackBottom`) whenever it holds a card:
 * from the floors' sizes (ResizeObserver), the window's, and the page
 * changing under it (a pane or page opening), read once per frame.
 */
export function NoticeStack() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [bottom, setBottom] = useState(NOTICE_GAP_PX);
  // Takes the pointer only while it scrolls, so its slider can be dragged and the
  // wheel works in the gaps between cards; otherwise clicks pass through it.
  const [scrolls, setScrolls] = useState(false);

  useEffect(() => {
    setNoticeStack(element);
    return () => setNoticeStack(null);
  }, [element]);

  useLayoutEffect(() => {
    if (!element) return;
    let frame = 0;
    let settle = 0;
    let watching: Element[] = [];
    // A card that arrived is shown whole, its answers included: when the stack
    // holds more than the room above the message box, it scrolls to its end,
    // nearest the corner, where the cards an agent waits on are
    // (`noticeLayer.ts` NOTICE_ORDER). On a phone held upright the room is
    // often one card, and its Allow and Approve sat out of view below. The
    // same when the room changes (another page, a taller message box).
    let toEnd = false;
    let lastBottom = -1;
    const sizes = new ResizeObserver(() => schedule());
    const measure = () => {
      frame = 0;
      const floors = [...document.querySelectorAll(NOTICE_FLOOR_SELECTOR)];
      if (floors.length !== watching.length || floors.some((floor, i) => floor !== watching[i])) {
        sizes.disconnect();
        for (const floor of floors) sizes.observe(floor);
        // Its own box too: whether it scrolls changes when its height does.
        sizes.observe(element);
        watching = floors;
      }
      const span = element.getBoundingClientRect();
      const next = noticeStackBottom(
        floors.map((floor) => floor.getBoundingClientRect()),
        span,
        window.innerHeight,
      );
      if (toEnd || next !== lastBottom) {
        toEnd = false;
        // After React has drawn the new bottom edge.
        cancelAnimationFrame(settle);
        settle = requestAnimationFrame(() => element.scrollTo({ top: element.scrollHeight }));
      }
      lastBottom = next;
      setBottom(next);
      setScrolls(element.scrollHeight > element.clientHeight + 1);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // The page under the stack only matters while it holds a card.
    const page = new MutationObserver(() => {
      if (element.childElementCount > 0) schedule();
    });
    const cards = new MutationObserver(() => {
      toEnd = true;
      schedule();
    });
    page.observe(document.body, { childList: true, subtree: true });
    // A card added or taken away anywhere in it, not only a whole group.
    cards.observe(element, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settle);
      sizes.disconnect();
      page.disconnect();
      cards.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [element]);

  const phone = isPhoneMode();
  const stack = (
    <div
      ref={setElement}
      data-notice-stack
      aria-live="polite"
      style={{
        // A phone's layer comes from `phone.css` .notice-stack.
        zIndex: phone ? undefined : LAYER.toast,
        bottom,
        maxHeight: noticeStackMaxHeight(bottom),
      }}
      // The empty ::before takes the room above the cards, so they sit at the
      // bottom yet all of them scroll into view when they outgrow the window
      // (justify-end would leave the top ones out of reach). p-1: room for the
      // cards' shadow inside the scroller (`index.css` .liquid-glass).
      className={`notice-stack ${
        scrolls ? "pointer-events-auto" : "pointer-events-none"
      } fixed flex flex-col gap-2 overflow-y-auto overscroll-contain p-1 empty:hidden before:mt-auto before:content-[''] ${
        phone ? PHONE_SPAN : DESKTOP_SPAN
      }`}
    />
  );
  // On a phone, in place, in the app shell's stacking context: over the page
  // and its footer, under what the owner opens over them (a footer menu,
  // Workers, a drawer), which would otherwise sit under the cards. On the
  // desktop, on the page's body as each notice was before: over the shell's
  // own layers (dialogs, menus), on the toast layer.
  return phone ? stack : createPortal(stack, document.body);
}
