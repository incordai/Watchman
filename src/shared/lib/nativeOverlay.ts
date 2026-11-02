import { useEffect, useState, type RefObject } from "react";

/**
 * Whether one of Watchman's own overlays covers a native view, which the app's
 * HTML can never draw over: a child webview sits above the whole app
 * (Watchman Browser's page, `features/browser/ui/BrowserTabView.tsx`, the one
 * user today). The native view is hidden while this is true and shown again
 * after.
 *
 * One query finds every open overlay, by what each kind already carries:
 * `Modal.tsx` (`role="dialog"`, `aria-modal`), `Popover.tsx` frames
 * (`data-popover-side`), `ExplorerMenu.tsx` and other menus (`role="menu"`),
 * listboxes, toasts (`ErrorToasts.tsx` `role="alert"`/`"status"` with
 * `data-notice-tone`) and tooltips (`role="tooltip"`). An overlay counts only
 * where it overlaps the view's box, and nothing inside the view's own host
 * (its bar's status text, say) counts.
 */
export const OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tooltip"]',
  "[data-popover-side]",
  "[data-notice-tone]",
].join(",");

type Box = { left: number; top: number; right: number; bottom: number };

/** True when the two boxes share any area (touching edges do not). */
export function boxesOverlap(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** Whether an open overlay in `doc`, outside `host`, overlaps `box`. */
export function overlayCovers(doc: Document, host: Element, box: Box): boolean {
  for (const element of doc.querySelectorAll(OVERLAY_SELECTOR)) {
    if (host.contains(element)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (boxesOverlap(rect, box)) return true;
  }
  return false;
}

/**
 * Tracks `overlayCovers` for the element `ref` points at: checked when the DOM
 * changes (an overlay opens, moves or closes) and when the window resizes.
 */
export function useCoveredByOverlay(ref: RefObject<Element | null>, enabled = true): boolean {
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    const host = ref.current;
    if (!enabled || !host || typeof MutationObserver === "undefined") {
      setCovered(false);
      return;
    }
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setCovered(overlayCovers(document, host, host.getBoundingClientRect()));
      });
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "role", "aria-modal", "data-popover-side", "hidden"],
    });
    window.addEventListener("resize", check);
    check();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", check);
    };
  }, [ref, enabled]);
  return covered;
}
