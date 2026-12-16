// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../../../shared/lib/layers";
import {
  subscribeVoiceRoute,
  voiceRouteSnapshot,
  type VoiceDivertBanner,
  type VoiceResourceMetrics,
} from "../model/voiceRouteState";

function formatMetricSummary(metrics: VoiceResourceMetrics): string {
  const parts: string[] = [];
  if (metrics.ramPct !== null) parts.push(`RAM ${metrics.ramPct}%`);
  if (metrics.cpuPct !== null) parts.push(`CPU ${metrics.cpuPct}%`);
  if (metrics.gpuPct !== null) parts.push(`GPU ${metrics.gpuPct}%`);
  return parts.join(" · ");
}

function headingFor(divert: VoiceDivertBanner): string {
  if (divert.direction === "vps-to-local") {
    return divert.phase === "ready"
      ? "Local voice models ready"
      : "Latency detected — switching to local models";
  }
  return divert.phase === "ready"
    ? "Connected to Incord VPS voice"
    : "Local load above 40% — diverting to Incord VPS";
}

/**
 * Transparent animated popup showing a live Computer <-> Server transfer
 * whenever voice diverts between local on-device models and Incord VPS
 * (in either direction). Holds voice cleanly while local models warm up.
 */
export function VoiceDivertOverlay() {
  const snap = useSyncExternalStore(subscribeVoiceRoute, voiceRouteSnapshot, voiceRouteSnapshot);
  const divert = snap.divert;
  if (!divert || !divert.active) return null;

  const toLocal = divert.direction === "vps-to-local";
  const isReady = divert.phase === "ready";
  const accent = isReady
    ? "#34d399"
    : toLocal
      ? "#fbbf24"
      : "#38bdf8";
  const metricsText = formatMetricSummary(snap.metrics);

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      data-voice-divert={divert.direction}
      style={{ zIndex: LAYER.popover + 20 }}
      className="pointer-events-none fixed left-1/2 top-5 -translate-x-1/2 select-none"
    >
      <style>{`
        @keyframes wmVoiceFlowRight {
          0%   { transform: translateX(0px); opacity: 0.2; }
          30%  { opacity: 1; }
          100% { transform: translateX(52px); opacity: 0.15; }
        }
        @keyframes wmVoiceFlowLeft {
          0%   { transform: translateX(52px); opacity: 0.2; }
          30%  { opacity: 1; }
          100% { transform: translateX(0px); opacity: 0.15; }
        }
        @keyframes wmVoiceNodePulse {
          0%, 100% { transform: scale(1); opacity: 0.92; }
          50%      { transform: scale(1.06); opacity: 1; }
        }
      `}</style>
      <div
        className="flex items-center gap-3.5 rounded-2xl border border-white/15 px-4 py-2.5 text-white shadow-2xl"
        style={{
          background: "rgba(15, 18, 24, 0.58)",
          backdropFilter: "blur(14px)",
          WebkitBackdropFilter: "blur(14px)",
          minWidth: 320,
          maxWidth: 440,
        }}
      >
        {/* Computer <-> Server animated graphic */}
        <div className="flex shrink-0 items-center gap-2">
          {/* Computer / Laptop icon */}
          <div
            className="flex h-9 w-9 items-center justify-center rounded-xl border"
            style={{
              borderColor: toLocal ? `${accent}88` : "rgba(255,255,255,0.16)",
              background: toLocal ? `${accent}22` : "rgba(255,255,255,0.06)",
              animation: toLocal && !isReady ? "wmVoiceNodePulse 1.4s ease-in-out infinite" : undefined,
            }}
            title="Local device"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path d="M2 20h20" />
            </svg>
          </div>

          {/* Animated transfer bridge */}
          <div className="relative flex h-5 w-16 items-center">
            <div className="h-[1.5px] w-full rounded-full bg-white/20" />
            {[0, 0.35, 0.7].map((delay, i) => (
              <span
                key={i}
                className="absolute left-0 h-2 w-2 rounded-full"
                style={{
                  backgroundColor: accent,
                  boxShadow: `0 0 8px ${accent}`,
                  animation: isReady
                    ? undefined
                    : `${toLocal ? "wmVoiceFlowLeft" : "wmVoiceFlowRight"} 1.1s linear ${delay}s infinite`,
                  left: isReady ? `${14 + i * 16}px` : 0,
                  opacity: isReady ? 0.95 : undefined,
                }}
              />
            ))}
          </div>

          {/* Server / VPS icon */}
          <div
            className="flex h-9 w-9 items-center justify-center rounded-xl border"
            style={{
              borderColor: !toLocal ? `${accent}88` : "rgba(255,255,255,0.16)",
              background: !toLocal ? `${accent}22` : "rgba(255,255,255,0.06)",
              animation: !toLocal && !isReady ? "wmVoiceNodePulse 1.4s ease-in-out infinite" : undefined,
            }}
            title="Incord VPS"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="6" rx="1.5" />
              <rect x="3" y="14" width="18" height="6" rx="1.5" />
              <circle cx="7" cy="7" r="0.8" fill="currentColor" />
              <circle cx="7" cy="17" r="0.8" fill="currentColor" />
            </svg>
          </div>
        </div>

        {/* Status copy & warmup badges */}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] font-medium leading-tight text-white">
            {headingFor(divert)}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-white/70">
            {toLocal && !isReady ? (
              <>
                <span>Voice on hold · Warming local:</span>
                <span className={divert.sttWarm ? "text-emerald-300" : "text-amber-200"}>
                  STT {divert.sttWarm ? "✓" : "…"}
                </span>
                <span className={divert.ttsWarm ? "text-emerald-300" : "text-amber-200"}>
                  TTS {divert.ttsWarm ? "✓" : "…"}
                </span>
              </>
            ) : isReady ? (
              <span className="text-emerald-300">Resuming voice…</span>
            ) : (
              <>
                <span>Voice on hold</span>
                {metricsText ? <span>· {metricsText}</span> : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
