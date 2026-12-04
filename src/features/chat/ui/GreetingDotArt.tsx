// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "../../../shared/ui/icons";
import { fetchAiKbJoke } from "../../dna/model/dnaEngine";
import { agentFace, DIM, HOT } from "../../explain/art/dotArt";
import { createField, FULL_VIEW, type FieldScene } from "../../explain/ui/dotField";
import type { GreetingSlot } from "../model/assistantModes";

/*
 * Interactive dotted-art greeting banner for the 4 fixed daily greeting slots
 * (Morning, Afternoon, Evening, Night). Reuses Watchman's built-in dot-field
 * renderer (`features/explain/ui/dotField.ts` + `art/dotArt.ts`) with a crisp
 * SVG dot-matrix fallback for headless/no-canvas environments, paired with a
 * daily rotating motivational quote or light developer joke.
 */

export interface GreetingSpark {
  kind: "quote" | "joke";
  text: string;
}

const SLOT_META: Record<
  GreetingSlot,
  {
    label: string;
    subtitle: string;
    sparks: readonly GreetingSpark[];
  }
> = {
  morning: {
    label: "Good Morning",
    subtitle: "Fresh start · Overnight watch",
    sparks: [
      { kind: "quote", text: "Small consistent commits beat rare heroic rewrites." },
      { kind: "joke", text: "Why do developers prefer dark mode? Because light attracts bugs." },
      { kind: "quote", text: "Focus is saying no to a hundred good ideas so the best one ships." },
      { kind: "joke", text: "Coffee: turning caffeine into clean code since forever. Ready for today?" },
      { kind: "quote", text: "Every expert was once staring at a blank terminal wondering where to start." },
    ],
  },
  afternoon: {
    label: "Good Afternoon",
    subtitle: "Midday pulse · Keep momentum",
    sparks: [
      { kind: "quote", text: "Progress is still progress, even one clean test at a time." },
      { kind: "joke", text: "There are 10 types of people: those who read binary, and those who need afternoon coffee." },
      { kind: "quote", text: "Done and shipped teaches you ten times more than perfect and local." },
      { kind: "joke", text: "A clean fix before sunset is worth two midnight hotfixes." },
      { kind: "quote", text: "Hydrate, roll your shoulders back, and finish the one thing that moves the needle." },
    ],
  },
  evening: {
    label: "Good Evening",
    subtitle: "Golden hour · Daily recap",
    sparks: [
      { kind: "quote", text: "Rest is part of the build pipeline — even the best servers need a cool-down." },
      { kind: "joke", text: "Fun fact: the best debugging breakthrough arrives 5 minutes after stepping away from the keyboard." },
      { kind: "quote", text: "Quiet evenings turn today's scattered notes into tomorrow's clarity." },
      { kind: "joke", text: "Golden rule: never deploy to production on an empty stomach." },
      { kind: "quote", text: "Celebrate what moved forward today and park the noise for tomorrow." },
    ],
  },
  night: {
    label: "Good Night",
    subtitle: "Night wrap-up · Watchers on duty",
    sparks: [
      { kind: "quote", text: "Consistency compounds quietly while you sleep." },
      { kind: "joke", text: "99 little bugs in the code... sleep on it and half of them solve themselves by morning." },
      { kind: "quote", text: "Close the tabs, keep the peace — I'll watch the inbox and research radar overnight." },
      { kind: "quote", text: "Your brain compiles its sharpest ideas during deep rest. Good night!" },
      { kind: "joke", text: "Good news: tomorrow's morning briefing already has the night shift covered." },
    ],
  },
};

/** Pick a deterministic daily spark (quote or light joke) for the given slot + date. */
export function pickGreetingSpark(slot: GreetingSlot, dateKey: string, offset = 0): GreetingSpark {
  const pool = SLOT_META[slot].sparks;
  let hash = 0;
  const seed = `${dateKey}:${slot}`;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return pool[(hash + Math.max(0, offset)) % pool.length]!;
}

/** Parse `"briefing:morning"` / `"briefing:afternoon"` / `"briefing:evening"` / `"briefing:night"`. */
export function parseBriefingSlot(connector: string, title?: string): GreetingSlot | null {
  const norm = connector.trim().toLowerCase();
  if (norm === "briefing:morning") return "morning";
  if (norm === "briefing:afternoon") return "afternoon";
  if (norm === "briefing:evening") return "evening";
  if (norm === "briefing:night") return "night";
  if (norm === "briefing") {
    const t = (title ?? "").toLowerCase();
    if (t.includes("afternoon")) return "afternoon";
    if (t.includes("evening")) return "evening";
    if (t.includes("night")) return "night";
    return "morning";
  }
  return null;
}

function drawStar(c: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) {
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(cx, cy - r);
  c.lineTo(cx + r * 0.3, cy - r * 0.3);
  c.lineTo(cx + r, cy);
  c.lineTo(cx + r * 0.3, cy + r * 0.3);
  c.lineTo(cx, cy + r);
  c.lineTo(cx - r * 0.3, cy + r * 0.3);
  c.lineTo(cx - r, cy);
  c.lineTo(cx - r * 0.3, cy - r * 0.3);
  c.closePath();
  c.fill();
}

function greetingFieldScene(slot: GreetingSlot): FieldScene {
  return {
    id: `greeting-${slot}`,
    paint: (c) => {
      c.clearRect(0, 0, FULL_VIEW.w, FULL_VIEW.h);
      if (slot === "morning") {
        // Rising sun over horizon + rays on left, awake assistant on right
        c.fillStyle = HOT;
        c.beginPath();
        c.arc(200, 295, 76, Math.PI, 0);
        c.fill();
        c.strokeStyle = HOT;
        c.lineWidth = 10;
        c.lineCap = "round";
        for (let i = 0; i < 7; i++) {
          const ang = Math.PI + (i * Math.PI) / 6;
          c.beginPath();
          c.moveTo(200 + Math.cos(ang) * 96, 295 + Math.sin(ang) * 96);
          c.lineTo(200 + Math.cos(ang) * 136, 295 + Math.sin(ang) * 136);
          c.stroke();
        }
        c.fillStyle = DIM;
        c.fillRect(50, 305, 540, 12);
        c.fillRect(95, 336, 450, 8);
        agentFace(c, 455, 225, 0.82, "awake");
      } else if (slot === "afternoon") {
        // Bright high midday sun + awake assistant + hot coffee cup
        c.fillStyle = HOT;
        c.beginPath();
        c.arc(175, 165, 62, 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = HOT;
        c.lineWidth = 9;
        c.lineCap = "round";
        for (let i = 0; i < 8; i++) {
          const ang = (i * Math.PI) / 4;
          c.beginPath();
          c.moveTo(175 + Math.cos(ang) * 80, 165 + Math.sin(ang) * 80);
          c.lineTo(175 + Math.cos(ang) * 112, 165 + Math.sin(ang) * 112);
          c.stroke();
        }
        // Coffee mug below sun
        c.fillStyle = DIM;
        c.beginPath();
        c.roundRect(128, 286, 86, 76, 16);
        c.fill();
        c.strokeStyle = DIM;
        c.lineWidth = 10;
        c.beginPath();
        c.arc(218, 322, 20, -Math.PI / 2, Math.PI / 2);
        c.stroke();
        agentFace(c, 445, 225, 0.86, "awake");
      } else if (slot === "evening") {
        // Setting sunset half-orb with horizontal dusk bands + warm assistant
        c.fillStyle = HOT;
        c.beginPath();
        c.arc(205, 265, 86, Math.PI, 0);
        c.fill();
        c.fillStyle = DIM;
        c.fillRect(55, 278, 530, 12);
        c.fillRect(90, 308, 250, 9);
        c.fillRect(125, 334, 180, 8);
        drawStar(c, 108, 122, 18, HOT);
        drawStar(c, 305, 106, 14, HOT);
        agentFace(c, 455, 215, 0.82, "awake");
      } else {
        // Crescent moon + twinkling stars + sleeping assistant ("asleep" with z Z)
        c.fillStyle = HOT;
        c.beginPath();
        c.arc(178, 195, 76, 0, Math.PI * 2);
        c.fill();
        c.globalCompositeOperation = "destination-out";
        c.fillStyle = "#000";
        c.beginPath();
        c.arc(212, 174, 66, 0, Math.PI * 2);
        c.fill();
        c.globalCompositeOperation = "source-over";
        drawStar(c, 96, 102, 18, HOT);
        drawStar(c, 266, 98, 14, HOT);
        drawStar(c, 118, 318, 16, HOT);
        drawStar(c, 282, 304, 12, DIM);
        agentFace(c, 450, 235, 0.8, "asleep");
      }
    },
    pulses:
      slot === "morning"
        ? [[200, 295, 455, 225]]
        : slot === "afternoon"
          ? [[175, 165, 445, 225]]
          : slot === "evening"
            ? [[205, 265, 455, 215]]
            : [[178, 195, 450, 235]],
  };
}

/** Pure SVG dot-matrix fallback when 2D canvas is unavailable (e.g. happy-dom tests). */
function FallbackDotMatrixSvg({ slot }: { slot: GreetingSlot }) {
  const dots: Array<{ x: number; y: number; hot: boolean }> = [];
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 15; col++) {
      const dx = col - 4;
      const dy = row - 4;
      const dist = Math.hypot(dx, dy);
      let on = false;
      let hot = false;
      if (slot === "morning") {
        if (row === 6) on = true;
        if (row <= 6 && dist <= 3.1) {
          on = true;
          hot = true;
        }
      } else if (slot === "afternoon") {
        if (dist <= 2.7 || (Math.abs(dx) <= 4 && dy === 0) || (Math.abs(dy) <= 4 && dx === 0)) {
          on = true;
          hot = true;
        }
      } else if (slot === "evening") {
        if (row >= 6 && (row === 6 || (col >= 2 && col <= 12))) on = true;
        if (row <= 5 && dist <= 3.1) {
          on = true;
          hot = true;
        }
      } else {
        const inner = Math.hypot(col - 5.4, row - 3.3);
        if (dist <= 3.2 && inner > 2.6) {
          on = true;
          hot = true;
        } else if ((col === 11 && row === 2) || (col === 13 && row === 5) || (col === 9 && row === 7)) {
          on = true;
          hot = true;
        }
      }
      if (col >= 9 && col <= 13 && row >= 2 && row <= 6 && (row === 2 || row === 6 || col === 9 || col === 13)) {
        on = true;
      }
      if ((col === 10 || col === 12) && row === 4) {
        on = true;
        hot = true;
      }
      if (on) dots.push({ x: col * 8 + 4, y: row * 8 + 4, hot });
    }
  }
  return (
    <svg
      viewBox="0 0 120 72"
      aria-hidden="true"
      className="h-full w-full"
    >
      {dots.map((d, idx) => (
        <circle
          key={idx}
          cx={d.x}
          cy={d.y}
          r={2.1}
          className={d.hot ? "fill-accent" : "fill-content/45"}
        />
      ))}
    </svg>
  );
}

export interface GreetingDotArtProps {
  slot: GreetingSlot;
  dateKey?: string;
  assistantName?: string | null;
  ownerName?: string | null;
  sparkOverride?: string | null;
  compact?: boolean;
}

export function GreetingDotArt({
  slot,
  dateKey,
  assistantName,
  ownerName,
  sparkOverride,
  compact = false,
}: GreetingDotArtProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [canvasReady, setCanvasReady] = useState(false);
  const [sparkOffset, setSparkOffset] = useState(0);
  const [kbJokeText, setKbJokeText] = useState<string | null>(null);

  const effectiveDate = useMemo(() => {
    if (dateKey) return dateKey;
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, [dateKey]);

  const meta = SLOT_META[slot];
  const spark = useMemo(
    () => pickGreetingSpark(slot, effectiveDate, sparkOffset),
    [slot, effectiveDate, sparkOffset],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;
    const field = createField(canvas, host);
    if (!field) {
      setCanvasReady(false);
      return;
    }
    setCanvasReady(true);
    field.show(greetingFieldScene(slot));
    return () => {
      field.destroy();
    };
  }, [slot]);

  const displaySpark =
    kbJokeText ?? (sparkOffset === 0 && sparkOverride?.trim() ? sparkOverride.trim() : spark.text);
  const heading = ownerName?.trim() ? `${meta.label}, ${ownerName.trim()}` : meta.label;

  const handleNextSpark = () => {
    const next = sparkOffset + 1;
    setSparkOffset(next);
    setKbJokeText(null);
    if (next % 2 === 0) {
      void fetchAiKbJoke(`${effectiveDate}:${slot}:${next}`).then((res) => {
        if (res.ok && res.data?.example_reply?.trim()) {
          setKbJokeText(res.data.example_reply.trim());
        }
      });
    }
  };

  return (
    <div
      data-greeting-dot-art={slot}
      className={`flex items-center gap-3 rounded-lg border border-stroke/80 bg-content/[0.025] ${
        compact ? "px-2.5 py-2" : "px-3 py-2.5"
      }`}
    >
      <div
        ref={hostRef}
        className={`relative shrink-0 overflow-hidden rounded-md border border-stroke/60 bg-content/[0.03] ${
          compact ? "h-[64px] w-[96px]" : "h-[78px] w-[116px]"
        }`}
      >
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className={`h-full w-full ${canvasReady ? "block" : "hidden"}`}
        />
        {!canvasReady ? <FallbackDotMatrixSvg slot={slot} /> : null}
      </div>

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12.5px] font-semibold text-content">{heading}</span>
            {assistantName?.trim() ? (
              <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                {assistantName.trim()}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            data-greeting-next-spark
            onClick={handleNextSpark}
            title="Show another quote or joke"
            aria-label="Show another quote or joke"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-content/50 hover:bg-content/10 hover:text-content"
          >
            <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
            <span>{spark.kind === "joke" ? "Smile" : "Quote"}</span>
          </button>
        </div>
        <p data-greeting-spark className="text-[11.5px] leading-snug text-content/80">
          {displaySpark}
        </p>
        <div className="text-[10px] text-content/45">{meta.subtitle}</div>
      </div>
    </div>
  );
}
