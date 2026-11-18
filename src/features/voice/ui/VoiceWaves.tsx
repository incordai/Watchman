// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/** Bar heights, in a 24-unit box, from left to right. */
const BARS = [6, 12, 18, 10, 16, 8] as const;

/**
 * The hands-free mark: separate vertical bars, as Claude's composer draws it.
 * A stock waveform glyph is too dense to read at 16 px, so this one is drawn
 * here. The bars move while `moving`, and on hover of a `group` ancestor.
 */
export function VoiceWaves({ moving = false, className = "" }: { moving?: boolean; className?: string }) {
  const step = 24 / (BARS.length + 1);
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      aria-hidden="true"
      className={`voice-waves ${moving ? "voice-waves-moving" : ""} ${className}`}
    >
      {BARS.map((height, i) => (
        <line
          key={i}
          x1={step * (i + 1)}
          x2={step * (i + 1)}
          y1={12 - height / 2}
          y2={12 + height / 2}
          style={{ animationDelay: `${i * -120}ms` }}
        />
      ))}
    </svg>
  );
}
