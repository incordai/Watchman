// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { useColorScheme } from "../../../shared/hooks/useColorScheme";
import { usePrefersReducedMotion } from "../../../shared/hooks/usePrefersReducedMotion";
import { readCanvasTheme } from "../../memory/ui/network/themeColors";
import type { DnaEntry } from "../model/dna";
import type { HelixView } from "./helixView";

/**
 * The helix of one DNA (Settings › DNA, DnaPage.tsx): one base pair per template field, lit when the field is filled, dim when
 * it is not. Hovering a pair names it (`onHover`); the pair chosen in the list (`active`) is lit brightest. It spins slowly, and
 * stands still when the person asked their system for less motion (`data-dna-motion`). three.js is loaded only here, when the
 * page opens (helixView.ts); where the computer cannot draw WebGL the helix says so and the list beside it still holds everything.
 */
export function DnaHelix({
  entries,
  active,
  onHover,
  label,
}: {
  entries: readonly DnaEntry[];
  active: number | null;
  onHover: (index: number | null) => void;
  label: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const view = useRef<HelixView | null>(null);
  const hoverRef = useRef(onHover);
  hoverRef.current = onHover;
  const activeRef = useRef(active);
  activeRef.current = active;
  const still = usePrefersReducedMotion();
  const scheme = useColorScheme();
  const [failed, setFailed] = useState(false);
  // The helix is rebuilt only when which fields are filled changes, not when a value's text does.
  const filledKey = entries.map((entry) => (entry.value === null ? "0" : "1")).join("");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let live = true;
    setFailed(false);
    import("./helixView")
      .then(({ createHelixView }) => {
        if (!live) return;
        view.current = createHelixView(canvas, {
          filled: [...filledKey].map((bit) => bit === "1"),
          still,
          theme: readCanvasTheme(),
          onHover: (index) => hoverRef.current(index),
        });
        view.current.setActive(activeRef.current);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      view.current?.dispose();
      view.current = null;
    };
  }, [filledKey, still]);

  useEffect(() => {
    view.current?.setActive(active);
  }, [active]);

  // The light and dark themes, and an accent changed in Appearance (a class or style on the root), repaint the helix.
  useEffect(() => {
    view.current?.setTheme(readCanvasTheme());
    if (typeof MutationObserver === "undefined") return;
    const watch = new MutationObserver(() => view.current?.setTheme(readCanvasTheme()));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    return () => watch.disconnect();
  }, [scheme]);

  return (
    <div
      data-dna-helix
      data-dna-motion={still ? "still" : "spinning"}
      role="img"
      aria-label={label}
      className="relative h-[320px] w-full min-w-0 @min-[640px]/settings:h-[480px]"
    >
      <canvas ref={canvasRef} className={`block size-full ${failed ? "hidden" : ""}`} />
      {failed ? (
        <p data-dna-helix-failed className="absolute inset-0 flex items-center justify-center px-4 text-center text-[12px] text-content/45">
          This computer could not draw the helix. Every field is listed beside it.
        </p>
      ) : null}
    </div>
  );
}
