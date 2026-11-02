import type { ClipRole, ScoredClip } from "../../model/avatar";
import { FALLBACK_LOOPS, GESTURE_CLIPS, MOMENT_CLIPS, clipsByName } from "../../model/gestures";

/**
 * The owner's clips loaded so far, with how much each moves: what the
 * rotation chooses from. His named gesture clips (model/gestures.ts) stay
 * out of it, but for the thinking ones, which loop while it works, and the
 * calm ones, which loop when he has no other clips.
 */
export type ClipPools = {
  general: ScoredClip[];
  working: ScoredClip[];
  fallback: ScoredClip[];
};

/**
 * Empty pools.
 * Called by `mountStage` (VrmAvatar.tsx); calls nothing.
 */
export function newClipPools(): ClipPools {
  return { general: [], working: [], fallback: [] };
}

/**
 * Puts a loaded clip in the pools its name belongs to.
 * Called by `loadClips` (VrmAvatar.tsx); calls `clipsByName`.
 */
export function poolLoadedClip(pools: ClipPools, path: string, motion: number) {
  const name = clipsByName([path]).keys().next().value ?? "";
  const clip = { path, motion };
  if (MOMENT_CLIPS.working.includes(name)) pools.working.push(clip);
  if (FALLBACK_LOOPS.includes(name)) pools.fallback.push(clip);
  if (!GESTURE_CLIPS.has(name)) pools.general.push(clip);
}

/**
 * What the rotation plays from now: the thinking clips while it thinks (when
 * there are any), else the owner's general clips, else the calm fallbacks.
 * Called by the rotation in `mountStage` (VrmAvatar.tsx); calls nothing.
 */
export function rotationPool(role: ClipRole, pools: ClipPools): ScoredClip[] {
  if (role === "thinking" && pools.working.length) return pools.working;
  return pools.general.length ? pools.general : pools.fallback;
}

/**
 * Empties the pools.
 * Called by `disposeStage` (VrmAvatar.tsx); calls nothing.
 */
export function clearClipPools(pools: ClipPools) {
  pools.general.length = 0;
  pools.working.length = 0;
  pools.fallback.length = 0;
}

/**
 * Whether a started clip makes its sound: a gesture always, a loop only the
 * first after the pose changed; never when `sound` is off (a reply's gesture).
 * Called by `createClipPlayer`'s play (VrmAvatar.tsx); calls nothing.
 */
export function clipSoundDue(sound: boolean, once: boolean, loopSoundDue: boolean): boolean {
  return sound && (once || loopSoundDue);
}

/**
 * Whether an idle stage may play now: a character is up, no gesture is
 * playing, and it is listening or idle.
 * Called by `mountStage`'s idle watch (VrmAvatar.tsx); calls nothing.
 */
export function idleAllowed(hasModel: boolean, busy: boolean, role: ClipRole): boolean {
  return hasModel && !busy && (role === "listening" || role === "idle");
}
