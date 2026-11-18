// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import type { SelfNode, TeamPeer } from "../../../team/model/teamEngine";
import { shortNode } from "../../../team/model/teamEngine";
import { addrHost, reachLabel } from "./networkModel";

const LIVE = "var(--color-emerald-500, #10b981)";
const WARN = "var(--color-amber-500, #f59e0b)";

/**
 * The team as a map of machines: this one in the centre, teammates on a ring.
 * Ported from the Incord dashboard's `viz/TeamMap.tsx`. It maps REACHABILITY,
 * not geography, so it is the one view where a LAN or VPN machine — which has
 * no country — still has a place.
 *
 * SOLID spoke — a direct peer, dialled at its address. DASHED spoke with a
 * diamond — relay-only: behind NAT, reached by a sealed blob in its relay
 * mailbox. A working topology, drawn as a different KIND of link rather than a
 * missing one. A teammate that is not connected is ringed, not filled, so the
 * state never rests on colour alone.
 */
export function TeamMap({
  self,
  peers,
  size = 380,
}: {
  self: SelfNode;
  peers: readonly TeamPeer[];
  size?: number;
}) {
  const [hi, setHi] = useState<string | null>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setOn(true);
      return;
    }
    const id = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const reduce =
    typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

  const cx = size / 2;
  const cy = size / 2;
  const R = size / 2 - 54;

  // From the top, clockwise: a stable seat per teammate, so the map does not
  // reshuffle when someone goes offline.
  const placed = peers.map((p, i) => {
    const a = -Math.PI / 2 + (i / peers.length) * Math.PI * 2;
    return { p, x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) };
  });
  const youHi = hi === self.nodeId;
  const active = youHi ? null : hi ? (placed.find((q) => q.p.nodeId === hi)?.p ?? null) : null;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${size} ${size}`} className="mx-auto block w-full" style={{ maxWidth: size, maxHeight: size }}>
        {[0.45, 0.75, 1].map((k) => (
          <circle key={k} cx={cx} cy={cy} r={R * k} fill="none" stroke="var(--color-stroke)" strokeWidth="1" />
        ))}

        {placed.map(({ p, x, y }) => {
          const dim = hi && hi !== p.nodeId;
          // Roster membership is what "connected" means; direct-vs-relay is the dash.
          const live = p.compatible;
          const col = p.compatible ? LIVE : WARN;
          return (
            <g key={p.nodeId} opacity={dim ? 0.25 : 1} style={{ transition: "opacity 160ms ease-out" }}>
              <line
                x1={cx}
                y1={cy}
                x2={on ? x : cx}
                y2={on ? y : cy}
                stroke={live ? col : "color-mix(in srgb, var(--color-content) 16%, transparent)"}
                strokeWidth={hi === p.nodeId ? 2 : 1.3}
                strokeDasharray={p.relayOnly ? "4 4" : undefined}
                style={{ transition: "x2 700ms cubic-bezier(.2,.8,.2,1), y2 700ms cubic-bezier(.2,.8,.2,1)" }}
              />
              {p.relayOnly && on ? (
                <rect
                  x={(cx + x) / 2 - 3.5}
                  y={(cy + y) / 2 - 3.5}
                  width="7"
                  height="7"
                  rx="1.5"
                  fill="var(--color-background-base)"
                  stroke="color-mix(in srgb, var(--color-content) 45%, transparent)"
                  strokeWidth="1"
                  transform={`rotate(45 ${(cx + x) / 2} ${(cy + y) / 2})`}
                />
              ) : null}
            </g>
          );
        })}

        {placed.map(({ p, x, y }) => {
          const dim = hi && hi !== p.nodeId;
          const live = p.compatible;
          const col = p.compatible ? LIVE : WARN;
          return (
            <g
              key={p.nodeId}
              opacity={on ? (dim ? 0.3 : 1) : 0}
              onMouseEnter={() => setHi(p.nodeId)}
              onMouseLeave={() => setHi(null)}
              style={{ transition: "opacity 400ms ease-out 320ms" }}
            >
              {live && !reduce ? (
                <circle cx={x} cy={y} r="13" fill={col} opacity="0.16">
                  <animate attributeName="r" values="11;16;11" dur="2.6s" repeatCount="indefinite" />
                  <animate attributeName="opacity" values="0.2;0.03;0.2" dur="2.6s" repeatCount="indefinite" />
                </circle>
              ) : null}
              <circle
                cx={x}
                cy={y}
                r={hi === p.nodeId ? 9 : 8}
                fill={live ? col : "var(--color-background-base)"}
                stroke={col}
                strokeWidth={live ? 0 : 1.6}
              />
              {p.role === "viewer" ? (
                // A read-only member, worth seeing on the map rather than in a tooltip.
                <text
                  x={x}
                  y={y + 3.2}
                  textAnchor="middle"
                  fontSize="8"
                  fontWeight="700"
                  fill={live ? "var(--color-background-base)" : col}
                >
                  R
                </text>
              ) : null}
            </g>
          );
        })}

        {/* You: a square, so the centre is unmistakably a different kind of node. */}
        <g
          opacity={on ? 1 : 0}
          style={{ transition: "opacity 400ms ease-out" }}
          onMouseEnter={() => setHi(self.nodeId)}
          onMouseLeave={() => setHi(null)}
        >
          <rect x={cx - 14} y={cy - 14} width="28" height="28" rx="8" fill="var(--color-accent)" />
          <text x={cx} y={cy + 4} textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#0b0b0b">
            YOU
          </text>
        </g>
      </svg>

      {youHi || active ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute top-1/2 left-1/2 z-10 flex -translate-x-1/2 -translate-y-1/2 flex-col gap-1 whitespace-nowrap rounded-lg border border-content/10 bg-background-base/90 px-3 py-2 text-[11.5px] text-content shadow-[0_12px_30px_-12px_rgba(0,0,0,0.6)] backdrop-blur-md"
        >
          <div className="font-medium">{youHi ? "This machine" : shortNode(active?.nodeId ?? "")}</div>
          <div className="flex items-center gap-1.5">
            <span
              className={`size-1.5 rounded-full ${youHi ? "bg-accent" : active?.compatible ? "bg-emerald-500" : "bg-amber-500"}`}
            />
            <span className="text-content/55">
              {(youHi ? self.addr : active?.addr) ? addrHost((youHi ? self.addr : active?.addr) ?? "") : "behind NAT"}
            </span>
          </div>
          <div className="text-[10px] text-content/45">
            {youHi ? (self.relayOnly ? "relay-only" : "direct") : active ? reachLabel(active) : ""}
          </div>
        </div>
      ) : null}

      {active && !active.compatible ? (
        <p className="mt-2.5 text-[11.5px] leading-normal text-amber-500">
          This peer runs a different protocol version — it's excluded from sync so a wire change can't corrupt
          either side.
        </p>
      ) : null}
    </div>
  );
}
