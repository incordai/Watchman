// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { petSheetStyle, type Pet } from "../arcade/pets";
import { usePet } from "./usePet";
import {
  KAI_ANIMATIONS,
  frameIndex,
  frameRect,
  kaiBackgroundPosition,
  kaiWidth,
  type KaiAnimation,
} from "../arcade/spritePet";

/**
 * Kai, playing one of his animations (`arcade/spritePet.ts`) as a CSS sprite:
 * the whole sheet is the element's background, scaled so one frame fills it,
 * and the background position steps from frame to frame.
 *
 * Frames are driven by requestAnimationFrame, which stops while the window is
 * hidden and on unmount. Under `prefers-reduced-motion` Kai holds the first
 * frame of the animation, still.
 *
 * Shown on the break strip's "take a rest" button (`TerminalGridBackground.tsx`)
 * and as the code puzzle's buddy (`CodePuzzle.tsx`). The composer's runner
 * (`sessions/ui/ComposerRunner.tsx`) draws Kai with the same sheet style but
 * steps his frames from its own animation loop.
 */

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/** Whether the system asks for less motion, kept up to date as it changes. */
function useReducedMotion() {
  const [reduce, setReduce] = useState(
    () => typeof window !== "undefined" && (window.matchMedia?.(REDUCED_MOTION).matches ?? false),
  );
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED_MOTION);
    if (!query) return;
    const onChange = () => setReduce(query.matches);
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);
  return reduce;
}

/** Steps through `animation`'s frames from the moment it is shown; frame 0 while `still`. */
function useFrame(animation: KaiAnimation, still: boolean) {
  const [frame, setFrame] = useState({ animation, index: 0 });

  useEffect(() => {
    // Same frame, same state object: React skips the render.
    const show = (index: number) =>
      setFrame((current) =>
        current.animation === animation && current.index === index ? current : { animation, index },
      );
    show(0);
    if (still) return;

    let raf = 0;
    let start: number | null = null;
    const tick = (now: number) => {
      if (document.hidden) {
        raf = 0;
        return;
      }
      start ??= now;
      show(frameIndex(animation, now - start));
      raf = requestAnimationFrame(tick);
    };
    const onVisible = () => {
      if (!document.hidden && !raf) raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [animation, still]);

  // A new animation shows its own first frame at once, not the old one's index.
  return frame.animation === animation ? frame.index : 0;
}

export function KaiSprite({
  animation,
  size,
  className = "",
  decorative = false,
  pet: shown,
}: {
  animation: KaiAnimation;
  /** This pet instead of the picked one: the picker's previews (`settings/ui/PetPicker.tsx`). */
  pet?: Pet;
  /** Display height in CSS pixels; the width follows the frame's shape. */
  size: number;
  className?: string;
  /** Hidden from screen readers, where the text beside him already says what it is. */
  decorative?: boolean;
}) {
  const still = useReducedMotion();
  const index = useFrame(animation, still);
  // The pet the owner picked (Settings › Appearance › Pet); Ravi by default.
  const picked = usePet();
  const pet = shown ?? picked;

  return (
    <span
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": `${pet.name}, ${KAI_ANIMATIONS[animation].label}` })}
      data-kai-animation={animation}
      data-pet={pet.id}
      className={`inline-block shrink-0 ${className}`}
      style={{
        ...petSheetStyle(pet),
        width: kaiWidth(size),
        height: size,
        backgroundPosition: kaiBackgroundPosition(frameRect(animation, index)),
      }}
    />
  );
}
