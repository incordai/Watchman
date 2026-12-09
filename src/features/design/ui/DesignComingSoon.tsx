// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, type CSSProperties } from "react";
import { Sparkles, X } from "../../../shared/ui/icons";
import "./DesignComingSoon.css";

interface FallingWordSpec {
  text: string;
  left: string;
  delay: string;
  duration: string;
  drift: string;
  rotStart: string;
  rotEnd: string;
  opacity: number;
  accent?: boolean;
  staticTop: string;
}

const FALLING_WORDS: readonly FallingWordSpec[] = [
  { text: "Coming Soon", left: "7%", delay: "0s", duration: "4.4s", drift: "12px", rotStart: "-7deg", rotEnd: "6deg", opacity: 0.62, accent: true, staticTop: "14%" },
  { text: "Create Image", left: "19%", delay: "0.7s", duration: "5.1s", drift: "-10px", rotStart: "5deg", rotEnd: "-6deg", opacity: 0.38, staticTop: "28%" },
  { text: "Cinematic", left: "32%", delay: "1.4s", duration: "4.8s", drift: "16px", rotStart: "-4deg", rotEnd: "8deg", opacity: 0.34, staticTop: "18%" },
  { text: "3D Studio", left: "46%", delay: "0.35s", duration: "5.4s", drift: "-14px", rotStart: "6deg", rotEnd: "-5deg", opacity: 0.4, staticTop: "74%" },
  { text: "Style Lock", left: "61%", delay: "1.9s", duration: "4.6s", drift: "10px", rotStart: "-8deg", rotEnd: "4deg", opacity: 0.36, staticTop: "20%" },
  { text: "Watchman", left: "74%", delay: "0.95s", duration: "5.2s", drift: "-12px", rotStart: "4deg", rotEnd: "-7deg", opacity: 0.56, accent: true, staticTop: "70%" },
  { text: "Inpainting", left: "84%", delay: "2.3s", duration: "4.7s", drift: "-8px", rotStart: "-5deg", rotEnd: "7deg", opacity: 0.34, staticTop: "32%" },
  { text: "Lighting", left: "13%", delay: "2.6s", duration: "5.0s", drift: "8px", rotStart: "7deg", rotEnd: "-4deg", opacity: 0.3, staticTop: "68%" },
  { text: "Storyboards", left: "27%", delay: "3.1s", duration: "4.9s", drift: "-15px", rotStart: "-6deg", rotEnd: "5deg", opacity: 0.32, staticTop: "78%" },
  { text: "Coming Soon", left: "53%", delay: "2.1s", duration: "4.5s", drift: "14px", rotStart: "5deg", rotEnd: "-6deg", opacity: 0.54, accent: true, staticTop: "12%" },
  { text: "4K Render", left: "68%", delay: "3.4s", duration: "5.3s", drift: "10px", rotStart: "-4deg", rotEnd: "6deg", opacity: 0.3, staticTop: "62%" },
  { text: "Motion", left: "88%", delay: "1.15s", duration: "4.3s", drift: "-18px", rotStart: "6deg", rotEnd: "-8deg", opacity: 0.34, staticTop: "56%" },
];

/**
 * Playful falling-words "Coming Soon" centerpiece displayed inside the Design
 * stage when Generate is clicked while Design generation is still being tested.
 */
export function DesignComingSoon({
  studioLabel,
  onDismiss,
}: {
  studioLabel: string;
  onDismiss: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      role="status"
      aria-live="polite"
      data-design-coming-soon
      className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden px-4 py-6"
    >
      {/* Falling animated studio words */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        {FALLING_WORDS.map((w, idx) => (
          <span
            key={`${w.text}-${idx}`}
            data-falling-word
            className={`design-falling-word rounded-full border px-2.5 py-0.5 font-mono text-[11px] tracking-wide ${
              w.accent
                ? "border-accent/35 bg-accent/10 text-accent"
                : "border-content/10 bg-content/[0.04] text-content/55"
            }`}
            style={
              {
                left: w.left,
                "--fall-delay": w.delay,
                "--fall-duration": w.duration,
                "--fall-drift": w.drift,
                "--fall-rot-start": w.rotStart,
                "--fall-rot-end": w.rotEnd,
                "--fall-opacity": w.opacity,
                "--fall-static-top": w.staticTop,
              } as CSSProperties
            }
          >
            {w.text}
          </span>
        ))}
      </div>

      {/* Centered Coming Soon card */}
      <div className="design-coming-card relative z-10 flex w-full max-w-sm flex-col items-center rounded-2xl border border-content/15 bg-background-base/85 px-6 py-5 text-center shadow-lg backdrop-blur-md">
        <button
          type="button"
          aria-label="Close Coming Soon notice"
          title="Dismiss"
          onClick={onDismiss}
          className="absolute top-2.5 right-2.5 grid size-7 place-items-center rounded-md text-content/50 transition-colors hover:bg-content/8 hover:text-content"
        >
          <X className="size-3.5" />
        </button>

        <div className="mb-2.5 inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-3 py-1 text-[11px] font-medium tracking-wider text-accent uppercase">
          <Sparkles className="size-3.5" />
          <span>Design Studio Preview</span>
        </div>

        <h3 className="text-[22px] font-semibold tracking-tight text-content">
          Coming Soon
        </h3>

        <p className="mt-1.5 text-[12.5px] leading-relaxed text-content/60">
          {studioLabel} generation is currently in testing and polish. It will unlock here soon.
        </p>

        <button
          type="button"
          onClick={onDismiss}
          className="mt-4 inline-flex h-8 items-center rounded-lg bg-content/10 px-4 text-[12px] font-medium text-content transition-colors hover:bg-content/15"
        >
          Got it
        </button>
      </div>
    </div>
  );
}
