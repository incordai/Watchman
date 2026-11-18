// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState } from "react";
import { useColorScheme } from "../../../../shared/hooks/useColorScheme";
import type { SelfNode, TeamPeer } from "../../../team/model/teamEngine";
import { WORLD_RINGS } from "./geoWorld";
import { addrHost, placeByCountry, type PlacedCountry } from "./networkModel";
import { readCanvasTheme } from "./themeColors";

const DEG = Math.PI / 180;

/**
 * The team on a rotating globe, or on a flat map. Ported from the Incord
 * dashboard's `viz/Globe.tsx`.
 *
 * Hand-rolled on a canvas: the whole thing is an orthographic projection and a
 * few great circles. The polygons are stored in LON/LAT and projected every
 * frame, because a pre-projected outline cannot rotate; the far side is culled
 * by the sign of the angular distance from the view centre.
 *
 * Links are great circles lifted off the surface. A SOLID arc with a travelling
 * dot is a live teammate; a DASHED arc is relay-only — behind NAT with no
 * published address, reached through the sealed relay mailbox. Only a resolved
 * country earns a point; a LAN or VPN machine is never given a guessed one.
 */
export function Globe({
  self,
  peers,
  mode,
  height = 460,
}: {
  /** This machine, from the team roster; null before there is one, which draws the bare world. */
  self: SelfNode | null;
  peers: readonly TeamPeer[];
  mode: "globe" | "flat";
  height?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // Rotation lives in a ref: it changes every frame, and re-rendering React
  // sixty times a second to spin a canvas would be absurd.
  const rot = useRef({ lon: -10, lat: -18 });
  const drag = useRef<{ x: number; y: number; lon: number; lat: number } | null>(null);
  const spin = useRef(true);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; location: PlacedCountry } | null>(null);
  const hoverIso = useRef<string | null>(null);
  const scheme = useColorScheme();

  const placed = useMemo(() => placeByCountry(self, peers), [self, peers]);
  // The drawing restarts only when what it draws changes, not on every poll.
  const placedKey = JSON.stringify(placed);

  useEffect(() => {
    const canvas = canvasRef.current;
    const box = boxRef.current;
    if (!canvas || !box) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reduce) spin.current = false;

    const theme = readCanvasTheme();
    const ink = (a: number) => `rgba(${theme.inkRgb}, ${a})`;
    const LAND = ink(0.11);
    const EDGE = ink(0.22);
    const GRAT = ink(0.06);
    const DARK = ink(0.4);

    const you = placed.find((p) => p.you) ?? null;
    const links = placed.filter((p) => !p.you);

    let W = 0;
    let H = 0;
    let R = 0;
    let cx = 0;
    let cy = 0;
    // Flat-mode fit: one uniform scale and offsets, so the map keeps its 2:1 shape.
    let fs = 1;
    let fx = 0;
    let fy = 0;

    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = box.clientWidth;
      H = height;
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      R = Math.min(W, H) / 2 - 12;
      cx = W / 2;
      cy = H / 2;
      fs = Math.min(W / 360, H / 180);
      fx = (W - 360 * fs) / 2;
      fy = (H - 180 * fs) / 2;
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(box);

    /** lon/lat → screen; null on the far side of the globe. */
    const proj = (lon: number, lat: number): [number, number, number] | null => {
      if (mode === "flat") return [fx + (lon + 180) * fs, fy + (90 - lat) * fs, 1];
      const l0 = rot.current.lon * DEG;
      const p0 = rot.current.lat * DEG;
      const l = lon * DEG;
      const p = lat * DEG;
      const cosc = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l - l0);
      if (cosc < 0) return null;
      const x = cx + R * Math.cos(p) * Math.sin(l - l0);
      const y = cy - R * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l - l0));
      return [x, y, cosc];
    };

    /** The great circle between two points, as screen points (slerp), lifted into an arc. */
    const arc = (a: [number, number], b: [number, number], lift: number, steps = 48) => {
      const v = (lon: number, lat: number) => {
        const l = lon * DEG;
        const p = lat * DEG;
        return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)] as const;
      };
      const A = v(a[0], a[1]);
      const B = v(b[0], b[1]);
      const dot = Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2]));
      const om = Math.acos(dot);
      const out: ([number, number] | null)[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        let p: [number, number, number];
        if (om < 1e-6) p = [A[0], A[1], A[2]];
        else {
          const s = Math.sin(om);
          const k0 = Math.sin((1 - t) * om) / s;
          const k1 = Math.sin(t * om) / s;
          p = [A[0] * k0 + B[0] * k1, A[1] * k0 + B[1] * k1, A[2] * k0 + B[2] * k1];
        }
        const lat = Math.asin(Math.max(-1, Math.min(1, p[2]))) / DEG;
        const lon = Math.atan2(p[1], p[0]) / DEG;
        const s = proj(lon, lat);
        if (!s) {
          out.push(null);
          continue;
        }
        if (mode === "flat") {
          // Bow the line so two flat points don't read as a ruler.
          out.push([s[0], s[1] - Math.sin(t * Math.PI) * lift * 40]);
        } else {
          const k = 1 + Math.sin(t * Math.PI) * lift * 0.28;
          out.push([cx + (s[0] - cx) * k, cy + (s[1] - cy) * k]);
        }
      }
      return out;
    };

    const polyline = (points: Iterable<[number, number] | null>) => {
      ctx.beginPath();
      let started = false;
      for (const q of points) {
        if (!q) {
          started = false;
          continue;
        }
        if (!started) {
          ctx.moveTo(q[0], q[1]);
          started = true;
        } else ctx.lineTo(q[0], q[1]);
      }
      ctx.stroke();
    };

    let frame = 0;
    let last = 0;
    const draw = (now: number) => {
      const dt = last ? now - last : 0;
      last = now;
      if (spin.current && mode === "globe" && !drag.current) {
        // 360° in two minutes: alive, and still slow enough to read a label.
        rot.current.lon += (dt / 1000) * 3;
      }

      ctx.clearRect(0, 0, W, H);

      if (mode === "globe") {
        const g = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R);
        g.addColorStop(0, ink(0.045));
        g.addColorStop(1, ink(0.012));
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.fill();
        ctx.strokeStyle = ink(0.1);
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.strokeStyle = GRAT;
        ctx.lineWidth = 0.6;
        for (let lat = -60; lat <= 60; lat += 30) {
          const pts: ([number, number] | null)[] = [];
          for (let lon = -180; lon <= 180; lon += 4) {
            const s = proj(lon, lat);
            pts.push(s ? [s[0], s[1]] : null);
          }
          polyline(pts);
        }
        for (let lon = -180; lon < 180; lon += 30) {
          const pts: ([number, number] | null)[] = [];
          for (let lat = -90; lat <= 90; lat += 4) {
            const s = proj(lon, lat);
            pts.push(s ? [s[0], s[1]] : null);
          }
          polyline(pts);
        }
      }

      ctx.fillStyle = LAND;
      ctx.strokeStyle = EDGE;
      ctx.lineWidth = 0.6;
      for (const ring of WORLD_RINGS) {
        ctx.beginPath();
        let started = false;
        let drew = false;
        for (const [lon, lat] of ring) {
          const s = proj(lon, lat);
          if (!s) {
            started = false;
            continue;
          }
          if (!started) {
            ctx.moveTo(s[0], s[1]);
            started = true;
          } else {
            ctx.lineTo(s[0], s[1]);
            drew = true;
          }
        }
        if (drew) {
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }

      if (you) {
        for (const p of links) {
          const pts = arc([you.lon, you.lat], [p.lon, p.lat], 1);
          const col = p.live ? theme.live : DARK;
          const relayOnly = p.machines.some((m) => m.relay);
          ctx.strokeStyle = col;
          ctx.globalAlpha = p.live ? 0.75 : 0.3;
          ctx.lineWidth = 1.4;
          ctx.setLineDash(relayOnly ? [4, 4] : []);
          polyline(pts);
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;

          // The packet in flight, only toward a live teammate: a dot travelling
          // to a machine that is switched off would be a lie.
          if (p.live && !reduce) {
            const t = (((now / 2600) % 1) + (p.lon + 180) / 360) % 1;
            const q = pts[Math.floor(t * (pts.length - 1))];
            if (q) {
              ctx.beginPath();
              ctx.arc(q[0], q[1], 2.6, 0, Math.PI * 2);
              ctx.fillStyle = col;
              ctx.shadowBlur = 8;
              ctx.shadowColor = col;
              ctx.fill();
              ctx.shadowBlur = 0;
            }
          }
        }
      }

      let hit: { x: number; y: number; location: PlacedCountry } | null = null;
      for (const p of placed) {
        const s = proj(p.lon, p.lat);
        if (!s) continue;
        const n = p.machines.length;
        const cluster = n > 1 ? 5 + n * 1.5 : 0;
        for (let i = 0; i < n; i++) {
          const m = p.machines[i];
          const angle = n > 1 ? (Math.PI * 2 * i) / n : 0;
          const sx = s[0] + Math.cos(angle) * cluster;
          const sy = s[1] + Math.sin(angle) * cluster;
          const r = 3.5;
          // Incompatible is a real fault, so it is warn — not the grey of "not connected".
          const col = m.you ? theme.accent : !m.compatible ? theme.warn : m.connected ? theme.live : DARK;
          if (m.connected) {
            const pulse = reduce ? 0.5 : (Math.sin(now / 500) + 1) / 2;
            ctx.beginPath();
            ctx.arc(sx, sy, r + 3 + pulse * 5, 0, Math.PI * 2);
            ctx.fillStyle = col;
            ctx.globalAlpha = 0.16 * (1 - pulse * 0.7);
            ctx.fill();
            ctx.globalAlpha = 1;
          }
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          if (m.connected) {
            ctx.fillStyle = col;
            ctx.fill();
          } else {
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }
          const h = pointer.current;
          if (h && Math.hypot(h.x - sx, h.y - sy) < r + 5) {
            hit = { x: s[0], y: s[1] - cluster - 10, location: p };
          }
        }

        ctx.font = "600 10px Inter, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.lineWidth = 3;
        ctx.strokeStyle = `rgba(${theme.baseRgb}, 0.85)`;
        const label = p.iso + (n > 1 ? ` ·${n}` : "");
        const labelY = s[1] - cluster - 8;
        ctx.strokeText(label, s[0], labelY);
        ctx.fillStyle = ink(0.95);
        ctx.fillText(label, s[0], labelY);
      }
      const hitIso = hit?.location.iso ?? null;
      if (hitIso !== hoverIso.current) {
        hoverIso.current = hitIso;
        setHover(hit);
      }

      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    // Drag turns the globe; taking hold of it stops the idle drift for good.
    const down = (e: PointerEvent) => {
      spin.current = false;
      drag.current = { x: e.clientX, y: e.clientY, lon: rot.current.lon, lat: rot.current.lat };
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      pointer.current = { x: e.clientX - r.left, y: e.clientY - r.top };
      const d = drag.current;
      if (!d || mode !== "globe") return;
      rot.current.lon = d.lon + (e.clientX - d.x) * 0.35;
      rot.current.lat = Math.max(-80, Math.min(80, d.lat - (e.clientY - d.y) * 0.35));
    };
    const up = () => {
      drag.current = null;
    };
    const leave = () => {
      pointer.current = null;
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    canvas.addEventListener("pointerleave", leave);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointerleave", leave);
    };
    // `placed` is keyed by its content, so a poll with the same roster does not restart the drawing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, height, placedKey, scheme]);

  return (
    <div ref={boxRef} className="relative w-full">
      <canvas
        ref={canvasRef}
        aria-label={mode === "globe" ? "Team machines on a globe" : "Team machines on a map"}
        role="img"
        className={`block w-full touch-none ${mode === "globe" ? "cursor-grab active:cursor-grabbing" : ""}`}
        style={{ height }}
      />
      {hover ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute whitespace-nowrap rounded-lg border border-content/10 bg-background-base/90 px-2.5 py-1.5 text-[11.5px] text-content shadow-[0_12px_30px_-12px_rgba(0,0,0,0.6)] backdrop-blur-md"
          style={{ left: Math.max(6, hover.x - 80), top: Math.max(6, hover.y - 44) }}
        >
          <div className="mb-1.5 border-b border-stroke pb-1.5 font-medium">
            {hover.location.name} ({hover.location.machines.length} machine
            {hover.location.machines.length > 1 ? "s" : ""})
          </div>
          <div className="flex flex-col gap-1">
            {hover.location.machines.map((m) => (
              <div key={m.id} className="flex items-center gap-2">
                <span
                  className={`size-1.5 rounded-full ${
                    m.you ? "bg-accent" : !m.compatible ? "bg-amber-500" : m.connected ? "bg-emerald-500" : "bg-content/35"
                  }`}
                />
                <span className="font-mono text-content/75">{m.id.slice(0, 8)}</span>
                {/* No address is a ROUTE, not a fault: behind NAT, synced through the relay. */}
                <span className="text-content/50">
                  {m.addr ? addrHost(m.addr) : m.relay ? "via relay" : "no addr"}
                </span>
                {m.you ? <span className="text-[9px] font-semibold text-accent">YOU</span> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
