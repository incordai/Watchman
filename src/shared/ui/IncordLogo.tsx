import { useId } from "react";

/**
 * Incord's turbine mark, the same path the Incord dashboard draws (its
 * `components/Logo.tsx`), so the apps read as one product. In the text colour
 * of wherever it sits. Shown at the top of the project rail
 * (app/shell/ProjectRail.tsx).
 */
const MARK =
  "M20.27,4.74a4.93,4.93,0,0,1,1.52,4.61,5.32,5.32,0,0,1-4.1,4.51,5.12,5.12,0,0,1-5.2-1.5,5.53,5.53,0,0,0,6.13-1.48A5.66,5.66,0,0,0,20.27,4.74ZM12.32,11.53a5.49,5.49,0,0,0-1.47-6.2A5.57,5.57,0,0,0,4.71,3.72,5.17,5.17,0,0,1,9.53,2.2,5.52,5.52,0,0,1,13.9,6.45,5.28,5.28,0,0,1,12.32,11.53ZM19.2,20.29a4.92,4.92,0,0,1-4.72,1.49,5.32,5.32,0,0,1-4.34-4.05A5.2,5.2,0,0,1,11.6,12.5a5.6,5.6,0,0,0,1.51,6.13A5.63,5.63,0,0,0,19.2,20.29ZM3.79,19.38A5.18,5.18,0,0,1,2.32,14a5.3,5.3,0,0,1,4.59-4,5,5,0,0,1,4.58,1.61,5.55,5.55,0,0,0-6.32,1.69A5.46,5.46,0,0,0,3.79,19.38ZM12.23,12a5.11,5.11,0,0,0,3.66-5,5.75,5.75,0,0,0-3.18-6,5,5,0,0,1,4.42,2.3,5.21,5.21,0,0,1,.24,5.92A5.4,5.4,0,0,1,12.23,12ZM11.76,12a5.18,5.18,0,0,0-3.68,5.09,5.58,5.58,0,0,0,3.19,5.79c-1,.35-2.9-.46-4-1.68A5.51,5.51,0,0,1,11.76,12ZM23,12.63a5.07,5.07,0,0,1-2.35,4.52,5.23,5.23,0,0,1-5.91.2,5.24,5.24,0,0,1-2.67-4.77,5.51,5.51,0,0,0,5.45,3.33A5.52,5.52,0,0,0,23,12.63ZM1,11.23a5,5,0,0,1,2.49-4.5,5.23,5.23,0,0,1,5.81-.06,5.3,5.3,0,0,1,2.61,4.74A5.56,5.56,0,0,0,6.56,8.06,5.71,5.71,0,0,0,1,11.23Z";

export function IncordMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d={MARK} />
    </svg>
  );
}

/** The wordmark's letters, I N C O R D, each 100 units tall, from the owner's "Incord Wordmark" design. */
const LETTERS: ReadonlyArray<readonly [x: number, d: string]> = [
  [0, "M6,0 H24 V94 L18,100 H0 V6 Z"],
  [40, "M0,8 L8,0 H26 L74,64 V0 H100 V92 L92,100 H74 L26,36 V100 H0 Z"],
  [156, "M14,0 H100 L88,24 H26 V76 H88 L100,100 H14 L0,86 V14 Z"],
  [272, "M14,0 H86 L100,14 V86 L86,100 H14 L0,86 V14 Z M26,24 V76 H74 V24 Z"],
  [388, "M0,8 L8,0 H86 L100,14 V48 L90,58 L100,100 H74 L66,62 H26 V100 H0 Z M26,24 V40 H74 V24 Z"],
  [504, "M0,8 L8,0 H80 L100,20 V80 L80,100 H0 Z M26,24 V76 H66 L74,68 V32 L66,24 Z"],
];

/** Incord's orange, whatever accent the owner picked for the rest of the app. */
const ORANGE = "hsl(24 94% 58%)";

/**
 * "INCORD" as the owner's wordmark design draws it: slanted 12°, a slice cut
 * through the middle of every letter. The slice is a real gap (a mask), so
 * whatever is behind shows through it, and an orange line lies in it with a
 * glowing light running along (`incord-wordmark-beam` in styles/index.css;
 * still with reduced motion), both kept within the word: the owner asked for
 * no line outside the letters, so the design's side ticks are left out. The
 * slice is 9 units, not the design's 5, so the line still shows at sidebar
 * size, where the wordmark is 19px tall. Letters in the text colour of
 * wherever it sits.
 */
export function IncordWordmark({ className = "" }: { className?: string }) {
  // React's ids carry ":" or "«»", which do not survive inside url(#…).
  const id = `incord-wordmark-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const slice = `${id}-slice`;
  const beam = `${id}-beam`;
  const glow = `${id}-glow`;
  const word = `${id}-word`;
  return (
    <svg viewBox="-24 -10 640 120" role="img" aria-label="Incord" className={className}>
      <defs>
        <mask id={slice} maskUnits="userSpaceOnUse" x="-80" y="-20" width="780" height="140">
          <rect x="-80" y="-20" width="780" height="140" fill="white" />
          <rect x="-4" y="44" width="612" height="9" fill="black" />
        </mask>
        {/* The word's own width, I to D: the line and its light never leave it. */}
        <clipPath id={word}>
          <rect x="0" y="-20" width="604" height="140" />
        </clipPath>
        <linearGradient id={beam}>
          <stop offset="0" stopColor={ORANGE} stopOpacity="0" />
          <stop offset="0.45" stopColor={ORANGE} />
          <stop offset="0.5" stopColor="#ffe2c4" />
          <stop offset="0.55" stopColor={ORANGE} />
          <stop offset="1" stopColor={ORANGE} stopOpacity="0" />
        </linearGradient>
        <filter id={glow} x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
      </defs>
      <g transform="skewX(-12)">
        <g fill="currentColor" fillRule="evenodd" mask={`url(#${slice})`}>
          {LETTERS.map(([x, d]) => (
            <path key={x} transform={`translate(${x},0)`} d={d} />
          ))}
        </g>
        {/* The centre line through the slice, and the light running along it, within the word. */}
        <g clipPath={`url(#${word})`}>
          <rect x="0" y="46.5" width="604" height="4" fill={ORANGE} opacity="0.4" />
          <g className="incord-wordmark-beam">
            <rect x="-180" y="40" width="180" height="17" fill={`url(#${beam})`} opacity="0.7" filter={`url(#${glow})`} />
            <rect x="-180" y="45.5" width="180" height="6" fill={`url(#${beam})`} />
          </g>
        </g>
      </g>
    </svg>
  );
}
