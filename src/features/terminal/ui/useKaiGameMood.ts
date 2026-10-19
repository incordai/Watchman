import { useEffect, useRef, useState } from "react";
import type { KaiAnimation } from "../arcade/spritePet";

/** How long, in ms, Kai jumps for joy when the score goes up. */
export const KAI_CHEER_MS = 1200;
/** How long, in ms, Kai is sad when a life is lost (the last one is game over). */
export const KAI_SAD_MS = 2000;

type Reaction = { animation: "jump" | "failed"; ms: number; id: number };

/**
 * What Kai does beside a canvas game (`TerminalGridBackground.tsx`, which
 * renders `KaiSprite.tsx` from it): meditates while nobody plays, spins the
 * Watchwheel while you play, jumps when the score goes up and is sad when a
 * life goes.
 *
 * `score` and `lives` are the strip's HUD values. Taking a game up loads the
 * board's own (a resumed save, a fresh restart) in the same update as
 * `playing` turning on: that is the baseline, not a move, so it never cheers.
 */
export function useKaiGameMood(playing: boolean, score: number, lives: number): KaiAnimation {
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const seen = useRef({ playing, score, lives });

  useEffect(() => {
    const before = seen.current;
    seen.current = { playing, score, lives };
    if (!playing) {
      setReaction(null);
      return;
    }
    if (!before.playing) return;
    // A life lost outweighs points scored in the same moment.
    if (lives < before.lives) {
      setReaction((last) => ({ animation: "failed", ms: KAI_SAD_MS, id: (last?.id ?? 0) + 1 }));
    } else if (score > before.score) {
      setReaction((last) => ({ animation: "jump", ms: KAI_CHEER_MS, id: (last?.id ?? 0) + 1 }));
    }
  }, [playing, score, lives]);

  useEffect(() => {
    if (!reaction) return;
    // Each new reaction (a fresh id) restarts its own clock.
    const done = window.setTimeout(() => setReaction(null), reaction.ms);
    return () => window.clearTimeout(done);
  }, [reaction]);

  if (!playing) return "idle";
  return reaction?.animation ?? "working";
}
