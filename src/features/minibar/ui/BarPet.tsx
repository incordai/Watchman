import { useEffect, useRef, useState } from "react";
import { COMPOSER_RUNNER_CHANGE_EVENT, loadComposerRunner } from "../../settings/model/settings";
import { petSheetStyle } from "../../terminal/arcade/pets";
import { frameIndex, frameRect, kaiBackgroundPosition, kaiWidth, type KaiAnimation } from "../../terminal/arcade/spritePet";
import { usePet, usePetSize } from "../../terminal/ui/usePet";
import {
  barPetAction,
  barPetAnimation,
  barPetJumpY,
  startBarPet,
  stepBarPet,
  type MinibarPetAction,
} from "../model/barPet";

/** The pet's frame height on the bar at scale 1, px; the owner's pet size (Settings › Pet) scales it. */
const BASE_PX = 24;
/** A jump's peak, as a share of the pet's height. */
const JUMP_SHARE = 0.45;
/** Kept from either end of the bar, beyond half the pet's width, so it turns before the rounded corners. */
const END_GAP = 4;
/** The longest step one frame takes: after a stall the pet carries on, it does not leap. */
const MAX_STEP_MS = 100;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const reducedMotion = () =>
  typeof window !== "undefined" && (window.matchMedia?.(REDUCED_MOTION).matches ?? false);

/**
 * The composer runner's setting (Settings, `loadComposerRunner`), which turns
 * the pet off here too. Also read again on `storage`: the bar is its own window,
 * so a change made in a workspace window reaches it only through storage —
 * which also re-renders the pet (`usePet`) for a pet picked meanwhile.
 */
function useRunnerSetting(): boolean {
  const [on, setOn] = useState(loadComposerRunner);
  const [, setSeen] = useState(0);
  useEffect(() => {
    const refresh = () => {
      setOn(loadComposerRunner());
      setSeen((n) => n + 1);
    };
    window.addEventListener(COMPOSER_RUNNER_CHANGE_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(COMPOSER_RUNNER_CHANGE_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return on;
}

/** Whether the system asks for less motion, kept up to date as it changes. */
function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(reducedMotion);
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED_MOTION);
    if (!query) return;
    const onChange = () => setReduce(query.matches);
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, []);
  return reduce;
}

type Props = {
  /** The bar's pill width, px: the track the pet runs. */
  width: number;
  /** Something waits on the owner (`MinibarStatus.attention`). */
  attention: boolean;
  /** The gap between this and the pill below it in the bar's column, px, taken back so the pet stands on the pill. */
  gap: number;
};

/**
 * The owner's pet (`terminal/arcade/pets.ts`) running back and forth along the
 * floating bar's top edge and jumping now and then (`model/barPet.ts`); it
 * stands waiting while something waits on the owner, and meditating under
 * reduced motion. Shown by `ui/MiniBar.tsx` above the pill, as a strip as tall
 * as the pet and its jump, so the bar's window (sized to its content,
 * `fitBar`) grows to hold it; nothing at all while the composer's runner is
 * off in Settings.
 *
 * The frames and the position are written straight to the sprite from one
 * animation loop, as the composer's runner does (`sessions/ui/ComposerRunner.tsx`);
 * the loop stops on unmount (the bar's window is destroyed when Watchman comes
 * back) and while the window is hidden, and does not run under reduced motion.
 */
export function BarPet({ width, attention, gap }: Props) {
  const enabled = useRunnerSetting();
  const still = useReducedMotion();
  const pet = usePet();
  const size = usePetSize();
  const spriteRef = useRef<HTMLDivElement>(null);
  const actionRef = useRef<MinibarPetAction>("run");
  actionRef.current = barPetAction({ attention, still });

  const height = Math.round(BASE_PX * size.scale);
  const petWidth = kaiWidth(height);
  const peak = Math.round(height * JUMP_SHARE);
  // The pet's feet stop 10 of its frame's 208 px above the frame's bottom edge.
  const foot = Math.round((10 * height) / 208);
  const inset = Math.ceil(petWidth / 2) + END_GAP;
  const track = Math.max(0, width - inset * 2);

  useEffect(() => {
    const el = spriteRef.current;
    if (!el) return;
    let motion = startBarPet();
    let animation: KaiAnimation | null = null;
    let since = 0;
    let position = "";

    const place = (now: number) => {
      const action: MinibarPetAction = motion.jumping != null ? "jump" : actionRef.current;
      const next = barPetAnimation(action, motion.facing);
      if (next !== animation) {
        animation = next;
        since = now;
        el.dataset.barPetAction = action;
      }
      const shown = kaiBackgroundPosition(frameRect(next, frameIndex(next, now - since)));
      if (shown !== position) {
        position = shown;
        el.style.backgroundPosition = shown;
      }
      const x = Math.round(inset + motion.along - petWidth / 2);
      const y = Math.round(barPetJumpY(motion.jumping, peak));
      el.style.transform = `translate3d(${x}px, ${-y}px, 0)`;
    };

    place(performance.now());
    if (still) return;

    let raf = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      if (document.hidden) {
        raf = 0;
        last = null;
        return;
      }
      const dt = last == null ? 0 : Math.min(MAX_STEP_MS, Math.max(0, now - last));
      last = now;
      motion = stepBarPet(motion, dt, track, actionRef.current === "run");
      place(now);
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
  }, [enabled, still, inset, petWidth, peak, track]);

  if (!enabled) return null;
  return (
    <div
      aria-hidden
      data-bar-pet=""
      className="pointer-events-none relative shrink-0"
      style={{ width, height: height + peak, marginBottom: -(gap + foot) }}
    >
      <div
        ref={spriteRef}
        className="absolute bottom-0 left-0 drop-shadow-[0_1px_0_rgba(0,0,0,0.45)] will-change-transform"
        style={{ ...petSheetStyle(pet), width: petWidth, height }}
      />
    </div>
  );
}
