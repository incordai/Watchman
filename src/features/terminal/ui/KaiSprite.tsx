import { useEffect, useState } from "react";
import {
  KAI_ANIMATIONS,
  KAI_ATLAS,
  KAI_SHEET_URL,
  frameIndex,
  frameRect,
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
 * Shown by the break strip (`TerminalGridBackground.tsx`, the game bar and the
 * "take a rest" button, moods from `useKaiGameMood.ts`) and as the code
 * puzzle's buddy (`CodePuzzle.tsx`).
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
}: {
  animation: KaiAnimation;
  /** Display height in CSS pixels; the width follows the frame's shape. */
  size: number;
  className?: string;
}) {
  const still = useReducedMotion();
  const index = useFrame(animation, still);
  const { sx, sy, sw, sh } = frameRect(animation, index);
  const { columns, rows, frameWidth, frameHeight } = KAI_ATLAS;
  // A percentage position lines the sheet's p% up with the box's p%, so the
  // frame at column c of n sits at c / (n - 1).
  const x = (sx / (sw * (columns - 1))) * 100;
  const y = (sy / (sh * (rows - 1))) * 100;

  return (
    <span
      role="img"
      aria-label={`Kai, ${KAI_ANIMATIONS[animation].label}`}
      className={`inline-block shrink-0 bg-no-repeat ${className}`}
      style={{
        width: Math.round((size * frameWidth) / frameHeight),
        height: size,
        backgroundImage: `url(${KAI_SHEET_URL})`,
        backgroundSize: `${columns * 100}% ${rows * 100}%`,
        backgroundPosition: `${x}% ${y}%`,
        imageRendering: "pixelated",
      }}
    />
  );
}
