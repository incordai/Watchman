import { useState } from "react";
import { TerminalGridBackground } from "../features/terminal/ui/TerminalGridBackground";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/** Reduced motion asks for no game playing itself behind the startup screen. */
export function splashGameAllowed(): boolean {
  return !(typeof window !== "undefined" && (window.matchMedia?.(REDUCED_MOTION).matches ?? false));
}

/**
 * The startup screen's moving background. `index.html` draws the screen
 * itself (`#boot-splash`, the spinning wheel); `main.tsx` mounts this into its
 * `#boot-splash-game` layer, behind the wheel, while the app loads, and
 * unmounts it when the screen is removed. It is the empty session's arcade
 * strip (`TerminalGridBackground`) in attract mode, filling the window.
 *
 * Inert, so it takes no pointer, focus or keys; attract mode never takes
 * control, so no game is started or saved. It paints no background of its
 * own: the screen's (the window glass in the dark theme) shows through.
 */
export function BootSplashGame() {
  const [allowed] = useState(splashGameAllowed);
  if (!allowed) return null;
  return (
    <div data-boot-splash-game inert aria-hidden className="pointer-events-none absolute inset-0">
      <TerminalGridBackground backdrop />
    </div>
  );
}
