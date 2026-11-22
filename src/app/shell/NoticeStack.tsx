// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useId, useLayoutEffect, useState, useSyncExternalStore } from "react";
import {
  noticePlacesVersion,
  shownInWindow,
  subscribeNoticePlaces,
} from "../../features/notifications/model/noticePlace";
import { createPortal } from "react-dom";
import { LAYER } from "../../shared/lib/layers";
import { isPhoneMode } from "../mobile/phoneLayout";
import { setNoticeStack } from "./noticeLayer";
import { useNativeNotices } from "./useNativeNotices";

/**
 * What the stack keeps clear of: only the phone's footer (`app/mobile/PhoneFooter.tsx` `data-notice-floor`), which
 * is the phone's navigation. On the desktop it keeps clear of nothing: the owner, 2026-11-22 (a screenshot), the
 * stack started above the message box, so the room beside and under the box was wasted and a big notice could not
 * show its content; it stands on the window's bottom edge and may run over the right end of the message box.
 */
export const NOTICE_FLOOR_SELECTOR = "[data-notice-floor]";

/** Space between the stack and the window's edge (and the phone's footer). */
export const NOTICE_GAP_PX = 12;
/** The stack's width on a desktop window. */
export const NOTICE_WIDTH_PX = 408;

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

/**
 * THE ONE PLACE every notice is put (the owner, 2026-11-22: every notice, card and toast at the app window's
 * bottom right, growing upward through the whole right side). `NoticeStack` is the only element that positions
 * a notice and this is the only rule for where: on the desktop, the window's bottom edge and a small margin,
 * whatever is under it (a message box included); on a phone, above its footer. Its height is the window's
 * (`noticeStackMaxHeight`: the window minus the title bar and margins), so a tall notice shows all of its
 * content and scrolls inside only when it is taller than that.
 */
export function noticeStackPlacement({
  phone,
  floors,
  viewport,
}: {
  phone: boolean;
  /** The phone's footer boxes (`NOTICE_FLOOR_SELECTOR`); not read on the desktop. */
  floors: readonly Box[];
  viewport: { width: number; height: number };
}): { bottom: number } {
  if (!phone) return { bottom: NOTICE_GAP_PX };
  return { bottom: noticeStackBottom(floors, { left: 0, right: viewport.width }, viewport.height) };
}

/** The desktop's column: the window's bottom right. */
export const DESKTOP_SPAN = "right-3 w-[min(408px,calc(100vw-24px))]";
/** A phone's or tablet's: the screen's width, inside its safe areas. */
export const PHONE_SPAN =
  "left-[calc(env(safe-area-inset-left)+12px)] right-[calc(env(safe-area-inset-right)+12px)]";

/**
 * The app's one stack of floating notices (`noticeLayer.ts`): approvals,
 * decision and proxy cards, errors, reminders and update notices, in one
 * column: on the window's bottom edge at its right on the desktop (over the
 * right end of a message box when it must, never above it), above the footer
 * across the bottom of the screen on a phone or tablet, over
 * whatever page is open, with nothing to open first. Mounted once by App.tsx.
 * The newest card fronts the pile. Expanding it makes every card available
 * in a scrollable list, with the newest card nearest the corner.
 *
 * Where it ends is measured (`noticeStackBottom`) whenever it holds a card:
 * from the floors' sizes (ResizeObserver), the window's, and the page
 * changing under it (a pane or page opening), read once per frame.
 */
export function NoticeStack() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  // Sources portal into one list. The outer box also holds the disclosure button.
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const [cards, setCards] = useState<HTMLElement[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [bottom, setBottom] = useState(NOTICE_GAP_PX);
  const [scrolls, setScrolls] = useState(false);
  const listId = useId();

  useEffect(() => {
    setNoticeStack(list);
    return () => setNoticeStack(null);
  }, [list]);

  // Track arrivals across all sources while preserving the rank of updated cards.
  useLayoutEffect(() => {
    if (!list) return;
    const collect = () => {
      const mounted = new Set(list.querySelectorAll<HTMLElement>(":scope > [data-notice-group] > [data-notice]"));
      setCards((previous) => {
        const known = new Set(previous);
        const current = [
          ...previous.filter((card) => mounted.has(card)),
          ...[...mounted].filter((card) => !known.has(card)),
        ];
        return current.length === previous.length && current.every((card, index) => card === previous[index])
          ? previous
          : current;
      });
    };
    const observer = new MutationObserver(collect);
    observer.observe(list, { childList: true, subtree: true });
    collect();
    return () => observer.disconnect();
  }, [list]);

  // Keep an older card available while the owner is typing or choosing an answer.
  // Hidden cards keep their React state and leave the keyboard and accessibility order.
  // A notice that is the popup while the window is out of view waits, hidden, and is not counted
  // (`noticePlace.ts`: each notification appears in exactly one place).
  const placed = useSyncExternalStore(subscribeNoticePlaces, noticePlacesVersion, noticePlacesVersion);
  const waiting = (card: HTMLElement) => !shownInWindow(card.dataset.noticeId);
  const inWindow = cards.filter((card) => !waiting(card));
  useLayoutEffect(() => {
    const newest = inWindow[inWindow.length - 1];
    const focused = inWindow.find((card) => card.contains(document.activeElement));
    const keepOpen = inWindow.length > 1 && (expanded || (focused !== undefined && focused !== newest));
    if (keepOpen !== expanded) setExpanded(keepOpen);
    cards.forEach((card, index) => {
      card.style.order = String(index);
      const hidden = waiting(card) || (!keepOpen && card !== newest);
      if (card.hidden !== hidden) card.hidden = hidden;
    });
    if (list && (!focused || focused === newest)) list.scrollTop = list.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, expanded, list, placed]);

  // The outer box clears the footer, and the inner list owns the scrollbar.
  useLayoutEffect(() => {
    if (!element || !list) return;
    let frame = 0;
    let settle = 0;
    let watching: Element[] = [];
    let lastBottom = -1;
    const sizes = new ResizeObserver(() => schedule());
    const measure = () => {
      frame = 0;
      const floors = isPhoneMode() ? [...document.querySelectorAll(NOTICE_FLOOR_SELECTOR)] : [];
      if (floors.length !== watching.length || floors.some((floor, i) => floor !== watching[i])) {
        sizes.disconnect();
        for (const floor of floors) sizes.observe(floor);
        // Its own box too: whether it scrolls changes when its height does.
        sizes.observe(element);
        watching = floors;
      }
      const { bottom: next } = noticeStackPlacement({
        phone: isPhoneMode(),
        floors: floors.map((floor) => floor.getBoundingClientRect()),
        viewport: { width: window.innerWidth, height: window.innerHeight },
      });
      if (next !== lastBottom) {
        // After React has drawn the new bottom edge.
        cancelAnimationFrame(settle);
        settle = requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
      }
      lastBottom = next;
      setBottom(next);
      setScrolls(list.scrollHeight > list.clientHeight + 1);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // The page under the stack only matters while it holds a card.
    const page = new MutationObserver(() => {
      if (list.childElementCount > 0) schedule();
    });
    page.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settle);
      sizes.disconnect();
      page.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [element, list]);

  const phone = isPhoneMode();
  useNativeNotices(phone ? null : element);
  const older = inWindow.length - 1;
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
      className={`notice-stack pointer-events-none fixed flex flex-col data-[native-notices=shown]:opacity-0 ${
        phone ? PHONE_SPAN : DESKTOP_SPAN
      }`}
    >
      <div
        ref={setList}
        id={listId}
        data-notice-list
        className={`flex min-h-0 flex-col overflow-y-auto overscroll-contain p-1 ${
          expanded ? "gap-2" : ""
        } ${scrolls ? "pointer-events-auto" : ""}`}
      >
        {/* Two glass edges show depth without drawing covered text or controls. */}
        {!expanded && older > 1 ? <div aria-hidden className="liquid-glass-edge -order-2 mx-5 h-1.5 shrink-0 rounded-t-2xl border-b-0" /> : null}
        {!expanded && older > 0 ? <div aria-hidden className="liquid-glass-edge -order-1 mx-2.5 h-1.5 shrink-0 rounded-t-2xl border-b-0" /> : null}
      </div>
      {older > 0 ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          className="liquid-glass pointer-events-auto m-1 mt-0 shrink-0 self-end rounded-md px-2.5 py-1 text-xs text-content hover:bg-content/15"
          onClick={(event) => {
            // Safari does not focus buttons on click. Move focus before hiding a card.
            event.currentTarget.focus();
            setExpanded(!expanded);
          }}
        >
          {expanded ? "Collapse notices" : `Show ${older} older ${older === 1 ? "notice" : "notices"}`}
        </button>
      ) : null}
    </div>
  );
  // On a phone, in place, in the app shell's stacking context: over the page
  // and its footer, under what the owner opens over them (a footer menu,
  // Workers, a drawer), which would otherwise sit under the cards. On the
  // desktop, on the page's body as each notice was before: over the shell's
  // own layers (dialogs, menus), on the toast layer.
  return phone ? stack : createPortal(stack, document.body);
}
