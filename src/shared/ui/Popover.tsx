// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { NativePopupHost } from "./NativePopupHost";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { GlassBackdrop } from "../../app/shell/GlassBackdrop";
import { LAYER } from "../lib/layers";
import { nativeViewBoxes } from "../lib/nativeOverlay";
import {
  placeAvoiding,
  placePopover,
  type AnchorRect,
  type PopoverAlign,
  type PopoverPosition,
  type PopoverSide,
} from "../lib/popover";

/**
 * A trigger element, a live ref to one, a rect already in viewport
 * coordinates, or a bare point for context menus.
 */
export type PopoverAnchor =
  | HTMLElement
  | { current: HTMLElement | null }
  | DOMRect
  | { x: number; y: number }
  | null;

export type PopoverDismissReason = "outside" | "escape";

type Props = Omit<ComponentPropsWithoutRef<"div">, "style"> & {
  anchor: PopoverAnchor;
  side?: PopoverSide;
  align?: PopoverAlign;
  gap?: number;
  padding?: number;
  width?: number;
  minHeight?: number;
  maxHeight?: number;
  /** Defaults to true. Disable for intrinsic-height surfaces like context menus. */
  constrainHeight?: boolean;
  /** Defaults to `LAYER.popover`; a flyout off an open popover wants higher. */
  layer?: number;
  /** Drops the glass frame and keeps only placement and the content animation. */
  bare?: boolean;
  /**
   * Keep clear of the native views shown (Watchman Browser's page), which sit above every HTML overlay: a tooltip laid
   * over one is hidden behind the page, so it goes to a side that is clear (`placeAvoiding`).
   */
  avoidNative?: boolean;
  style?: CSSProperties;
  autoFocus?: boolean;
  /** Wiring this in hands Popover the outside-click and Escape handling. */
  onDismiss?: (reason: PopoverDismissReason) => void;
  dismissOnEscape?: boolean;
  /** A pointer landing inside anything matching this selector is not outside. */
  ignore?: string;
  ref?: Ref<HTMLDivElement>;
};

const FRAME =
  "isolate overflow-hidden rounded-xl border border-content/10 shadow-xl";

/** Which corner the open animation grows from, so it reads as anchored. */
function origin(side: PopoverSide, align: PopoverAlign): string {
  const near = align === "start" ? "0%" : align === "end" ? "100%" : "50%";
  if (side === "bottom") return `${near} 0%`;
  if (side === "top") return `${near} 100%`;
  return side === "right" ? `0% ${near}` : `100% ${near}`;
}

function anchorElement(anchor: PopoverAnchor): HTMLElement | null {
  if (!anchor) return null;
  if (anchor instanceof HTMLElement) return anchor;
  return "current" in anchor ? anchor.current : null;
}

function toRect(rect: DOMRect | AnchorRect): AnchorRect {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

function anchorRect(anchor: PopoverAnchor): AnchorRect | null {
  if (!anchor) return null;
  if (anchor instanceof HTMLElement) {
    return toRect(anchor.getBoundingClientRect());
  }
  if ("current" in anchor) {
    const el = anchor.current;
    return el ? toRect(el.getBoundingClientRect()) : null;
  }
  if ("width" in anchor) return toRect(anchor);
  const { x, y } = anchor;
  return { left: x, top: y, right: x, bottom: y, width: 0, height: 0 };
}

/** Points and rects are fresh objects every render; elements keep identity. */
function anchorKey(anchor: PopoverAnchor): unknown {
  if (!anchor || anchor instanceof HTMLElement || "current" in anchor) {
    return anchor;
  }
  if ("width" in anchor) {
    return `${anchor.left}:${anchor.top}:${anchor.width}:${anchor.height}`;
  }
  return `${anchor.x}:${anchor.y}`;
}

function samePosition(a: PopoverPosition | null, b: PopoverPosition): boolean {
  return (
    a != null &&
    a.side === b.side &&
    a.left === b.left &&
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.width === b.width &&
    a.maxHeight === b.maxHeight
  );
}

/**
 * A menu, dropdown, or flyout that escapes its pane: portalled to the body so
 * no local stacking context can paint over it, placed against its anchor with
 * viewport flipping, and animated in from the anchored edge.
 */
export function Popover(props: Props) {
  const host = useContext(NativePopupHost);
  return host ? (
    <NativePopover {...props} host={host} />
  ) : (
    <WebPopover {...props} />
  );
}

function NativePopover({
  host,
  children,
  className,
  maxHeight,
  onDismiss,
  ignore,
  ref,
  style,
  autoFocus,
  dismissOnEscape = true,
  ...props
}: Props & { host: HTMLElement }) {
  const surface = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (autoFocus) surface.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  useEffect(() => {
    if (!onDismiss) return;
    const key = (event: KeyboardEvent) => {
      if (!dismissOnEscape || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss("escape");
    };
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        surface.current?.contains(target) ||
        (ignore && target.closest(ignore))
      )
        return;
      onDismiss("outside");
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", outside);
    };
  }, [onDismiss, dismissOnEscape, ignore]);
  // These position the ordinary web popover; the OS positions this surface.
  const {
    anchor: _anchor,
    side: _side,
    align: _align,
    gap: _gap,
    padding: _padding,
    width: _width,
    minHeight: _minHeight,
    constrainHeight: _constrainHeight,
    layer: _layer,
    bare: _bare,
    avoidNative: _avoidNative,
    ...rest
  } = props;
  return createPortal(
    <div
      {...rest}
      ref={(el) => {
        surface.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      style={{ maxHeight: maxHeight ?? 400, ...style }}
      className={`relative w-full outline-none ${className ?? ""}`}
    >
      {children}
    </div>,
    host,
  );
}

function usePopoverOutsideDismiss(
  frame: { current: HTMLDivElement | null },
  anchorRef: { current: Props["anchor"] },
  dismissRef: { current: Props["onDismiss"] },
  hasOnDismiss: boolean,
  dismissOnEscape: boolean,
  ignore?: string,
) {
  useEffect(() => {
    if (!hasOnDismiss) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (frame.current?.contains(target)) return;
      if (anchorElement(anchorRef.current)?.contains(target)) return;
      const el = target instanceof Element ? target : (target.parentElement ?? null);
      if (ignore && el?.closest(ignore)) return;
      dismissRef.current?.("outside");
    };
    const onKey = (event: KeyboardEvent) => {
      if (!dismissOnEscape || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismissRef.current?.("escape");
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [frame, anchorRef, dismissRef, hasOnDismiss, dismissOnEscape, ignore]);
}

function computeWebPopoverLayout(
  position: PopoverPosition | null,
  width: Props["width"],
  maxHeight: Props["maxHeight"],
  constrainHeight: boolean,
  bare: boolean,
): { placed: CSSProperties; contentMaxHeight: number | string | undefined } {
  const placed: CSSProperties = position
    ? {
        position: "fixed",
        left: position.left,
        top: position.top,
        bottom: position.bottom,
        width: position.width,
        ...(constrainHeight ? { maxHeight: position.maxHeight } : {}),
      }
    : {
        position: "fixed",
        left: 0,
        top: 0,
        width,
        ...(constrainHeight ? { maxHeight: maxHeight ?? "calc(100vh - 16px)" } : {}),
        visibility: "hidden",
      };

  const frameInset = bare ? 0 : 2;
  const contentMaxHeight = constrainHeight
    ? position
      ? Math.max(0, position.maxHeight - frameInset)
      : maxHeight != null
        ? Math.max(0, maxHeight - frameInset)
        : `calc(100vh - ${16 + frameInset}px)`
    : undefined;
  return { placed, contentMaxHeight };
}

function WebPopover({
  anchor,
  side = "bottom",
  align = "start",
  gap,
  padding,
  width,
  minHeight,
  maxHeight,
  constrainHeight = true,
  layer = LAYER.popover,
  bare = false,
  avoidNative = false,
  className,
  style,
  autoFocus = false,
  onDismiss,
  dismissOnEscape = true,
  ignore,
  ref,
  children,
  ...rest
}: Props) {
  const frame = useRef<HTMLDivElement | null>(null);
  const surface = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const key = anchorKey(anchor);

  const place = useCallback(() => {
    const el = frame.current;
    const rect = anchorRect(anchorRef.current);
    if (!el || !rect) return;
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const options = { side, align, gap, padding, width, minHeight, maxHeight };
    const next = avoidNative
      ? placeAvoiding(rect, size, viewport, options, nativeViewBoxes())
      : placePopover(rect, size, viewport, options);
    setPosition((prev) => (samePosition(prev, next) ? prev : next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, side, align, gap, padding, width, minHeight, maxHeight, avoidNative]);

  useLayoutEffect(() => {
    place();
    const observer = new ResizeObserver(place);
    if (frame.current) observer.observe(frame.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [place]);

  useEffect(() => {
    if (autoFocus) surface.current?.focus();
  }, [autoFocus]);

  usePopoverOutsideDismiss(frame, anchorRef, dismissRef, Boolean(onDismiss), dismissOnEscape, ignore);
  const { placed, contentMaxHeight } = computeWebPopoverLayout(position, width, maxHeight, constrainHeight, bare);
  const effectiveSide = position?.side ?? side;

  return createPortal(
    <div
      ref={frame}
      data-popover-side={effectiveSide}
      style={{ ...placed, zIndex: layer }}
      className={bare ? undefined : FRAME}
    >
      {bare ? null : <GlassBackdrop />}
      <div
        {...rest}
        ref={(el) => {
          surface.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        data-popover-side={effectiveSide}
        style={{
          ...(contentMaxHeight != null ? { maxHeight: contentMaxHeight } : {}),
          transformOrigin: origin(effectiveSide, align),
          ...style,
        }}
        className={`${position ? "popover-open " : ""}relative z-[1] outline-none ${className ?? ""}`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
