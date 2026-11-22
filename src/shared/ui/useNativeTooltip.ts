// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { boxesOverlap, nativeViewBoxes } from "../lib/nativeOverlay";

// The global and rail hints share one native popup per workspace.
let queue: Promise<unknown> = Promise.resolve();
let current: symbol | null = null;

/**
 * Shows the regular tooltip in a pointer-transparent native window if its
 * HTML frame would be covered by a Browser webview.
 * Topic: browser overlay layering
 */
export function useNativeTooltip(tip: object | null) {
  const surface = useRef<HTMLDivElement>(null);
  // A failed presentation only affects this hover. A new tooltip can retry.
  const [failedTip, setFailedTip] = useState<object | null>(null);
  const nativeUnavailable = tip !== null && failedTip === tip;

  useEffect(() => {
    const content = surface.current;
    const frame = content?.parentElement;
    if (!tip || !frame || !content || nativeUnavailable) return;
    frame.style.pointerEvents = "none";
    const owner = Symbol();
    let live = true;
    let lastPlacement = "";

    // Both tooltip variants use Popover's measured frame. Preserve separately
    // styled pieces such as shortcut labels and added/removed line counts.
    const update = () => {
      const rect = frame.getBoundingClientRect();
      const label = content.matches('[role="tooltip"]') ? content : content.querySelector('[role="tooltip"]');
      if (!label || !rect.width || !rect.height) return;
      const overlap = nativeViewBoxes().some((box) => boxesOverlap(rect, box));
      if (!overlap && current !== owner) return;
      const placement = [rect.left, rect.top, rect.width, rect.height, label.textContent, overlap].join(",");
      if (placement === lastPlacement) return;
      lastPlacement = placement;
      queue = queue.then(async () => {
        if (!live) return;
        if (!overlap) {
          if (current === owner) {
            current = null;
            frame.style.removeProperty("opacity");
            await invoke("browser_tooltip", { tooltip: null }).catch(() => undefined);
          }
          return;
        }
        try {
          const scale = await getCurrentWindow().scaleFactor();
          if (!live) return;
          const ratio = window.devicePixelRatio || 1;
          const frameStyle = getComputedStyle(frame);
          const style = getComputedStyle(label);
          // The native window has no DOM backdrop to blur. Use the same
          // composited glass token as Watchman's other surfaces without
          // window material, keeping the regular Popover tint on top.
          const base = frameStyle.getPropertyValue("--glass-composite").trim()
            || frameStyle.getPropertyValue("--color-background-base").trim();
          const glass = frame.querySelector(".popover-backdrop");
          const tint = glass ? getComputedStyle(glass).backgroundColor : "transparent";
          const pieces = (label.children.length ? [...label.children] : [label]).map((node) => {
            const measured = getComputedStyle(node);
            return {
              text: node.textContent ?? "",
              color: measured.color,
              weight: measured.fontWeight,
              marginLeft: node === label ? "0px" : measured.marginLeft,
            };
          });
          current = owner;
          await invoke("browser_tooltip", { tooltip: {
            x: Math.round(rect.left * ratio),
            y: Math.round(rect.top * ratio),
            width: Math.ceil(rect.width * ratio),
            height: Math.ceil(rect.height * ratio),
            zoom: ratio / scale,
            pieces,
            fontSize: style.fontSize,
            lineHeight: style.lineHeight,
            fontFamily: style.fontFamily,
            background: `linear-gradient(${tint}, ${tint}), color-mix(in srgb, ${base} 86%, transparent)`,
            borderColor: frameStyle.borderTopColor,
          } });
          if (live) frame.style.opacity = "0";
        } catch (error) {
          console.warn("[watchman] Native Browser tooltip could not be displayed", error);
          if (live) setFailedTip(tip);
        }
      });
    };
    // The covered application webview can have paused animation frames.
    const measure = window.setTimeout(update, 0);
    const size = new ResizeObserver(update);
    size.observe(frame);
    return () => {
      live = false;
      frame.style.removeProperty("opacity");
      window.clearTimeout(measure);
      size.disconnect();
      queue = queue.then(async () => {
        if (current !== owner) return;
        current = null;
        await invoke("browser_tooltip", { tooltip: null }).catch(() => undefined);
      });
    };
  }, [tip, nativeUnavailable]);

  return { surface, nativeUnavailable };
}
