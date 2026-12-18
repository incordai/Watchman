// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Standalone entry for Watchman's Click-Through On-Screen Visual Guidance Overlay (`visual-guidance.html`).
 * Renders pulsing target rings, Option A/B/C badges, and step hints over any macOS/Windows app
 * without ever capturing mouse clicks or stealing keyboard focus.
 */

import "../../app/styles/index.css";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { VisualGuidancePayload } from "../chat/model/visualGuidance";

function VisualGuidanceOverlay() {
  const [payload, setPayload] = useState<VisualGuidancePayload | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.style.pointerEvents = "none";

    const scheduleExpire = (ttlMs: number) => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setPayload(null);
        void invoke("spatial_guidance_clear").catch(() => undefined);
      }, Math.max(600, Math.min(30_000, ttlMs)));
    };

    let unUpdate: (() => void) | null = null;
    let unClear: (() => void) | null = null;
    let alive = true;

    void listen<VisualGuidancePayload>("visual-guidance:update", ({ payload: next }) => {
      if (!alive) return;
      setPayload(next);
      scheduleExpire(next.ttlMs ?? 10_000);
    }).then((fn) => {
      if (alive) unUpdate = fn;
      else fn();
    });

    void listen("visual-guidance:clear", () => {
      if (!alive) return;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setPayload(null);
    }).then((fn) => {
      if (alive) unClear = fn;
      else fn();
    });

    return () => {
      alive = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      unUpdate?.();
      unClear?.();
    };
  }, []);

  if (!payload || payload.cues.length === 0) return null;

  return (
    <div className="pointer-events-none fixed inset-0 select-none overflow-hidden">
      {payload.headline ? (
        <div className="absolute left-1/2 top-4 -translate-x-1/2 rounded-full border border-cyan-400/40 bg-zinc-950/85 px-4 py-1.5 text-[12.5px] font-semibold tracking-tight text-white shadow-[0_12px_32px_rgba(0,0,0,0.55)] backdrop-blur-xl">
          {payload.headline}
        </div>
      ) : null}

      {payload.cues.map((cue, idx) => {
        const leftPct = `${(cue.nx * 100).toFixed(2)}%`;
        const topPct = `${(cue.ny * 100).toFixed(2)}%`;
        const hasBox = cue.nw !== undefined && cue.nh !== undefined;
        return (
          <div
            key={`${cue.badge}-${idx}`}
            style={{
              left: leftPct,
              top: topPct,
              ...(hasBox
                ? {
                    width: `${(cue.nw! * 100).toFixed(2)}%`,
                    height: `${(cue.nh! * 100).toFixed(2)}%`,
                  }
                : {}),
            }}
            className="absolute -translate-x-1/2 -translate-y-1/2"
          >
            {hasBox ? (
              <div
                style={{
                  borderColor: cue.color,
                  boxShadow: `0 0 28px ${cue.color}66, inset 0 0 14px ${cue.color}26`,
                }}
                className="h-full w-full rounded-2xl border-2 animate-pulse"
              />
            ) : (
              <div className="relative flex items-center justify-center">
                <span
                  style={{ borderColor: cue.color }}
                  className="absolute size-14 rounded-full border-2 opacity-60 animate-ping"
                />
                <span
                  style={{
                    borderColor: cue.color,
                    boxShadow: `0 0 24px ${cue.color}99`,
                  }}
                  className="size-11 rounded-full border-[3px] bg-zinc-950/20"
                />
              </div>
            )}

            <div
              style={{ borderColor: `${cue.color}88` }}
              className="absolute left-1/2 top-full mt-2 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border bg-zinc-950/90 px-2.5 py-1 text-[12px] font-bold text-white shadow-[0_8px_24px_rgba(0,0,0,0.6)] backdrop-blur-md"
            >
              <span
                style={{ backgroundColor: cue.color }}
                className="flex size-5 items-center justify-center rounded-full text-[11px] font-black text-zinc-950"
              >
                {cue.badge}
              </span>
              {cue.label ? <span>{cue.label}</span> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const el = document.getElementById("root");
if (el) {
  createRoot(el).render(<VisualGuidanceOverlay />);
}
