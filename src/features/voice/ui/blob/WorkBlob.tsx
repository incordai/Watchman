// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import "./blob.css";

/**
 * The agent's WORK state, as a shape — ported from the owner's Incord
 * dashboard (incord-dashboard/src/components/code/WorkBlob.tsx), itself from
 * the owner's reference sketch: the same six states, palettes, animation
 * tempos, eye shapes, readout symbols and pointer-tracking constants. Left
 * out here: the state-change sound cues, which need audio files Watchman does
 * not ship.
 *
 * Used by VoiceMode.tsx, the hands-free voice screen, where its state is the
 * conversation's (listening, thinking, speaking) and VoiceMode scales it with
 * the voice level.
 */

export type WorkState = "idle" | "thinking" | "writing" | "running" | "blocked" | "done";

/** A palette: light, mid and dark body colours, and the accent as "r, g, b". */
export type BlobColours = { c1: string; c2: string; c3: string; ac: string };

/** The symbol under the blob. Each state speaks in the idiom of its own work. */
const MARK: Record<WorkState, string> = {
  idle: ">_",
  thinking: "/* … */",
  writing: "</>",
  running: "$ ./",
  blocked: "[ ! ]",
  done: "<>",
};

/**
 * How the eyes follow the pointer, per state. `track` is the one that matters:
 * a thinking or writing agent looks at its work, not at you, so the gaze parks
 * at an offset (`bx`/`by`). `ease` is how quickly it gets there.
 */
const AIM: Record<WorkState, { ax: number; ay: number; ease: number; bx: number; by: number; track: boolean }> = {
  idle: { ax: 9, ay: 8, ease: 0.1, bx: 0, by: 0, track: true },
  thinking: { ax: 5, ay: 4, ease: 0.05, bx: -7, by: -7, track: false },
  writing: { ax: 4, ay: 3, ease: 0.12, bx: 0, by: 7, track: false },
  running: { ax: 7, ay: 6, ease: 0.16, bx: 0, by: 0, track: true },
  blocked: { ax: 11, ay: 8, ease: 0.3, bx: 0, by: 0, track: true },
  done: { ax: 6, ay: 5, ease: 0.1, bx: 0, by: 0, track: true },
};

/** The 5x7 letterforms the intro spells out, one column at a time. */
const GLYPHS: Record<string, string[]> = {
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  N: ["10001", "11001", "11001", "10101", "10011", "10011", "10001"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
};
const WORD = "INCORD";
/** When the intro's letters have faded and the readout takes their place. */
const INTRO_MS = 3050;

export function WorkBlob({
  state,
  status,
  size = 190,
  intro = false,
  readout = true,
  calm = false,
  track = false,
  colours,
  steady = false,
  clip = true,
  glow = true,
}: {
  state: WorkState;
  /** An agent's own palette, worn while idle (blob.css `.incord-blob-agent`). */
  colours?: BlobColours;
  /** Wear `colours` in every state, not only idle: the state shows in the motion and eyes alone. */
  steady?: boolean;
  /** Without a readout, cut the glow at the blob's own box; off to let its holder cut it. */
  clip?: boolean;
  /** The soft light around the blob; off where it floats over the desktop (the floating bar). */
  glow?: boolean;
  /** The line under the blob; the caller owns it. */
  status: string;
  size?: number;
  /** Play the letter-by-letter intro before settling into `state`. */
  intro?: boolean;
  /** Draw the symbol, the typing lines and the status line (the big blob only). */
  readout?: boolean;
  /** Idle motion, whatever the state (small blobs). */
  calm?: boolean;
  /** Follow the pointer regardless of state. */
  track?: boolean;
}) {
  const stage = useRef<HTMLDivElement | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const face = useRef<HTMLDivElement | null>(null);
  /** Read inside the animation frame, so a state change never restarts the loop (the eyes would jump). */
  const live = useRef(state);
  live.current = state;
  const opts = useRef({ calm, track });
  opts.current = { calm, track };

  const [introPlaying, setIntroPlaying] = useState(intro);
  useEffect(() => {
    if (!intro) return;
    setIntroPlaying(true);
    const t = setTimeout(() => setIntroPlaying(false), INTRO_MS);
    return () => clearTimeout(t);
  }, [intro]);

  useEffect(() => {
    const s = stage.current;
    const b = body.current;
    const f = face.current;
    if (!s || !b || !f) return;
    // The eyes move by a few pixels and never carry the blob anywhere, so they
    // keep looking around with motion reduced too (blob.css drops only the
    // bouncing): a still face read on the owner's phone as a broken blob.
    // No loop for a calm blob that does not track: nothing to see move.
    if (calm && !track) return;

    let nx = 0;
    let ny = 0;
    let ex = 0;
    let ey = 0;
    let last = -9999;
    let frame = 0;

    const onMove = (e: PointerEvent) => {
      const sr = s.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      let dx = (e.clientX - (br.left + br.width / 2)) / (sr.width * 0.4);
      let dy = (e.clientY - (br.top + br.height / 2)) / (sr.height * 0.4);
      // Clamped to the unit circle: the gaze stays on the face.
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        dx /= len;
        dy /= len;
      }
      nx = dx;
      ny = dy;
      last = performance.now();
    };

    let lastPaint = 0;
    let paintedX = Number.NaN;
    let paintedY = Number.NaN;
    const loop = (t: number) => {
      if (document.hidden) {
        frame = 0;
        return;
      }
      if (t - lastPaint >= 45) {
        lastPaint = t;
        const base = opts.current.calm ? AIM.idle : AIM[live.current];
        const c = opts.current.track ? { ...base, track: true, bx: 0, by: 0 } : base;
        let ux = nx;
        let uy = ny;
        if (!c.track) {
          ux = 0;
          uy = 0;
        } else if (t - last > 2400) {
          // Nobody has moved for a while: drift gently on its own rather than staring.
          const p = t / 1600;
          ux = Math.sin(p) * 0.5;
          uy = Math.cos(p * 0.63) * 0.4;
        }
        ex += (ux * c.ax + c.bx - ex) * c.ease;
        ey += (uy * c.ay + c.by - ey) * c.ease;
        if (Math.abs(ex - paintedX) >= 0.15 || Math.abs(ey - paintedY) >= 0.15) {
          paintedX = ex;
          paintedY = ey;
          f.style.transform = `translate3d(calc(-50% + ${ex.toFixed(1)}px), ${ey.toFixed(1)}px, 0)`;
        }
      }
      frame = requestAnimationFrame(loop);
    };
    const onVis = () => {
      if (!document.hidden && !frame) frame = requestAnimationFrame(loop);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", onVis);
    frame = requestAnimationFrame(loop);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVis);
      cancelAnimationFrame(frame);
    };
  }, [calm, track]);

  return (
    <div
      ref={stage}
      className={
        `incord-blob-stage incord-blob-${state}` +
        (calm ? " incord-blob-calm" : "") +
        (readout ? "" : " incord-blob-bare") +
        (clip ? "" : " incord-blob-unclipped") +
        (colours ? " incord-blob-agent" : "") +
        (colours && steady ? " incord-blob-steady" : "")
      }
      style={
        {
          "--size": `${size}px`,
          "--aura": `${Math.round(size * 1.32)}px`,
          ...(colours
            ? {
                "--agent-c1": colours.c1,
                "--agent-c2": colours.c2,
                "--agent-c3": colours.c3,
                "--agent-ac": colours.ac,
              }
            : {}),
        } as CSSProperties
      }
    >
      {glow ? <div className="incord-blob-aura" /> : null}
      <div className="incord-blob-body" ref={body}>
        <div className="incord-blob-face" ref={face}>
          <span className="incord-blob-eye incord-blob-eye-l" />
          <span className="incord-blob-eye incord-blob-eye-r" />
        </div>
        <div className="incord-blob-dots" aria-hidden>
          <i />
          <i />
          <i />
        </div>
      </div>

      {intro && <Intro />}

      {readout && (
        <>
          <div className={introPlaying ? "incord-blob-term incord-blob-hidden" : "incord-blob-term"}>
            <div className="incord-blob-sym">{MARK[state]}</div>
            <div className="incord-blob-lines">
              <span className="incord-blob-ln" />
              <span className="incord-blob-ln" />
              <span className="incord-blob-ln" />
              <span className="incord-blob-ln" />
              <span className="incord-blob-caret" />
            </div>
          </div>
          {/* The one part a screen reader needs: the shape says nothing to it. */}
          <div className="incord-blob-status" role="status">
            {status}
          </div>
        </>
      )}
    </div>
  );
}

/** The boot animation: INCORD lit column by column, then faded out. One timer, staggered by CSS. */
function Intro() {
  const [lit, setLit] = useState(false);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    // A frame first, so the transition has an un-lit state to run from.
    const start = requestAnimationFrame(() => setLit(true));
    const fade = setTimeout(() => setGone(true), 2600);
    return () => {
      cancelAnimationFrame(start);
      clearTimeout(fade);
    };
  }, []);

  const cells: ReactNode[] = [];
  for (let r = 0; r < 7; r++) {
    for (let w = 0; w < WORD.length; w++) {
      const row = GLYPHS[WORD[w]!]![r]!;
      for (let c = 0; c < 5; c++) {
        const on = row[c] === "1";
        const col = w * 6 + c;
        cells.push(
          <span
            key={`${r}-${w}-${c}`}
            style={{
              borderRadius: 1,
              // Column order, so the word arrives left to right.
              transitionDelay: `${col * 26 + (r % 3) * 30}ms`,
              opacity: on && lit ? 1 : 0,
              transform: on && lit ? "scale(1)" : "scale(.4)",
              transition: "opacity .18s ease, transform .18s ease",
              background: on ? "rgb(var(--ac))" : undefined,
            }}
          />,
        );
      }
      if (w < WORD.length - 1) cells.push(<span key={`${r}-${w}-gap`} style={{ opacity: 0 }} />);
    }
  }

  return (
    <div
      aria-hidden
      style={{
        position: "absolute",
        bottom: "16%",
        left: "50%",
        transform: "translateX(-50%)",
        display: "grid",
        gridTemplateColumns: "repeat(35, 4px)",
        gridAutoRows: "4px",
        gap: 1,
        zIndex: 18,
        opacity: gone ? 0 : 1,
        transition: "opacity .5s ease",
      }}
    >
      {cells}
    </div>
  );
}
