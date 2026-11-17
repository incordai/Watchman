import type { SendLight } from "../model/sendLight";

/**
 * The ring over a voice button that says whether a spoken "send"/"go" sends now
 * (model/sendLight.ts): the app's green (its sage emerald) when it does, its red while the AI
 * speaks, pulsing slowly unless the owner asked for reduced motion (`motion-safe:`), with a dot
 * once a send word waits to go. Laid over its button, which must be positioned, in the button's
 * own corners, so its size and layout do not change. Nothing when off.
 */
export function SendLightMark({ light }: { light: SendLight }) {
  if (light === "off") return null;
  const colour =
    light === "ready" ? "ring-emerald-600 dark:ring-emerald-500" : "ring-red-600 dark:ring-red-500 motion-safe:animate-pulse";
  return (
    <span
      aria-hidden
      data-send-light={light}
      className={`pointer-events-none absolute inset-0 rounded-[inherit] ring-2 ring-inset ${colour}`}
    >
      {light === "queued" ? (
        <span data-send-queued="" className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-red-600 dark:bg-red-500" />
      ) : null}
    </span>
  );
}
