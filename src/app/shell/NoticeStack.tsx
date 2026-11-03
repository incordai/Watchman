import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../../shared/lib/layers";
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
 * The app's one stack of floating notices (`noticeLayer.ts`): approvals,
 * decision and proxy cards, errors, reminders and update notices, in one
 * column at the window's bottom right, above the message box. Mounted once by
 * App.tsx. Its own box never takes the pointer, only the cards in it; it
 * scrolls when they outgrow the window.
 *
 * Where it ends is measured (`noticeStackBottom`) whenever it holds a card:
 * from the floors' sizes (ResizeObserver), the window's, and the page
 * changing under it (a pane or page opening), read once per frame.
 */
export function NoticeStack() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [bottom, setBottom] = useState(NOTICE_GAP_PX);

  useEffect(() => {
    setNoticeStack(element);
    return () => setNoticeStack(null);
  }, [element]);

  useLayoutEffect(() => {
    if (!element) return;
    let frame = 0;
    let watching: Element[] = [];
    const sizes = new ResizeObserver(() => schedule());
    const measure = () => {
      frame = 0;
      const floors = [...document.querySelectorAll(NOTICE_FLOOR_SELECTOR)];
      if (floors.length !== watching.length || floors.some((floor, i) => floor !== watching[i])) {
        sizes.disconnect();
        for (const floor of floors) sizes.observe(floor);
        watching = floors;
      }
      const span = element.getBoundingClientRect();
      setBottom(
        noticeStackBottom(
          floors.map((floor) => floor.getBoundingClientRect()),
          span,
          window.innerHeight,
        ),
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // The page under the stack only matters while it holds a card.
    const page = new MutationObserver(() => {
      if (element.childElementCount > 0) schedule();
    });
    const cards = new MutationObserver(schedule);
    page.observe(document.body, { childList: true, subtree: true });
    cards.observe(element, { childList: true });
    window.addEventListener("resize", schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      page.disconnect();
      cards.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [element]);

  // On the page's body, as each notice was before: over the app shell's own
  // layers (dialogs, drawers, menus), on the toast layer.
  return createPortal(
    <div
      ref={setElement}
      data-notice-stack
      aria-live="polite"
      style={{ zIndex: LAYER.toast, bottom, maxHeight: `calc(100dvh - ${bottom + NOTICE_GAP_PX}px)` }}
      // The empty ::before takes the room above the cards, so they sit at the
      // bottom yet all of them scroll into view when they outgrow the window
      // (justify-end would leave the top ones out of reach). p-1: room for the
      // cards' shadow inside the scroller (`index.css` .liquid-glass).
      className="notice-stack pointer-events-none fixed right-3 flex w-[min(408px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto overscroll-contain p-1 empty:hidden before:mt-auto before:content-['']"
    />,
    document.body,
  );
}
