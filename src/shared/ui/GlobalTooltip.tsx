// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { LAYER } from "../lib/layers";
import { Popover } from "./Popover";
import { useNativeTooltip } from "./useNativeTooltip";

/*
 * One tooltip for the whole app, in the same glass popup as the composer's
 * context meter (the owner, 2026-10-24: "make a global tooltip, the same
 * transparent rounded popup, and keep every tooltip inside the app"). The
 * browser's own `title` tooltip cannot be styled, and Windows draws it outside
 * the window. This takes over every element's `title`: on hover or focus the
 * text moves to `data-tooltip`, so the native one never shows, and `Popover`
 * shows it, flipping and clamping to stay inside the window.
 *
 * Mounted once in `app/App.tsx`. `ContextMeter.tsx` is where the design comes
 * from: it renders its own `Popover`, the same frame this uses.
 */

/** How long the pointer rests before a tooltip shows; focus shows it at once. */
export const SHOW_AFTER_MS = 400;

/** The nearest element at or above `target` that carries a tooltip. */
export function tooltipTarget(target: EventTarget | null): HTMLElement | null {
  let el: Element | null = target instanceof Element ? target : null;
  while (el) {
    if (el instanceof HTMLElement && (el.title || el.dataset.tooltip)) return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * `el`'s tooltip text, moved out of `title` into `data-tooltip` so the
 * browser's own tooltip never shows. A `title` set again later (a re-render)
 * replaces the text. An element whose only name was its tooltip keeps it as
 * its accessible name.
 */
export function takeTitle(el: HTMLElement): string {
  if (el.title) {
    el.dataset.tooltip = el.title;
    el.removeAttribute("title");
  }
  const text = el.dataset.tooltip ?? "";
  if (text && !el.getAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", text);
  return text;
}

export function GlobalTooltip() {
  const [tip, setTip] = useState<{ el: HTMLElement; text: string } | null>(null);
  const { surface, nativeUnavailable } = useNativeTooltip(tip);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    // Moving from a native child view may deliver a move before pointerover.
    // Track the target so movement inside a control keeps the hover deadline.
    let hovered: HTMLElement | null = null;
    const hide = () => {
      hovered = null;
      window.clearTimeout(timer.current);
      setTip(null);
    };
    const show = (event: Event) => {
      const el = tooltipTarget(event.target);
      if (event.type !== "focusin" && el === hovered) return;
      hovered = el;
      window.clearTimeout(timer.current);
      if (!el) {
        setTip(null);
        return;
      }
      const text = takeTitle(el);
      if (!text) return;
      const delay = event.type === "focusin" ? 0 : SHOW_AFTER_MS;
      timer.current = window.setTimeout(() => setTip({ el, text }), delay);
    };
    const leave = (event: Event) => {
      if (!(event as PointerEvent).relatedTarget) hide();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    document.addEventListener("pointerover", show, true);
    document.addEventListener("pointermove", show, true);
    document.addEventListener("pointerout", leave, true);
    document.addEventListener("focusin", show, true);
    document.addEventListener("focusout", hide, true);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener("pointerover", show, true);
      document.removeEventListener("pointermove", show, true);
      document.removeEventListener("pointerout", leave, true);
      document.removeEventListener("focusin", show, true);
      document.removeEventListener("focusout", hide, true);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
    };
  }, []);

  if (!tip || !tip.el.isConnected) return null;
  return (
    <Popover
      anchor={tip.el}
      side="top"
      align="center"
      layer={LAYER.tooltip}
      avoidNative={nativeUnavailable}
      ref={surface}
      className="pointer-events-none w-max max-w-[320px] px-2.5 py-1.5"
    >
      <div role="tooltip" className="whitespace-pre-line text-[12px] leading-4 text-content">
        {tip.text}
      </div>
    </Popover>
  );
}
