// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { formatMemory } from "../../features/sessions/model/agentMemory";

const isTauriDesktop = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Live machine CPU, GPU, and RAM utilization returned by `agent_memory::system_resources`. */
export interface SystemResources {
  cpuPercent: number;
  gpuPercent: number | null;
  memoryPercent: number | null;
  freeMemoryBytes: number | null;
  totalMemoryBytes: number | null;
  cpuCores: number;
}

export type ResourceTone = "green" | "yellow" | "red";

const POLL_MS = 4_000;
const BAR_HEIGHTS = ["h-[4px]", "h-[6px]", "h-[8px]", "h-[10px]", "h-[12px]"] as const;

const TONE_BAR_CLASS: Record<ResourceTone, string> = {
  green: "bg-emerald-500",
  yellow: "bg-amber-400",
  red: "bg-rose-500",
};

const TONE_LABEL_CLASS: Record<ResourceTone, string> = {
  green: "text-emerald-600 dark:text-emerald-400",
  yellow: "text-amber-600 dark:text-amber-400",
  red: "text-rose-600 dark:text-rose-400",
};

/** Clamp a raw utilization percentage to `0..=100`. */
export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * How many of the 5 bars are lit for a usage percentage (`0..=5`).
 * 0% → 0, 1–20% → 1, 21–40% → 2, 41–60% → 3, 61–80% → 4, 81–100% → 5.
 */
export function resourceBarCount(percent: number): number {
  const pct = clampPercent(percent);
  if (pct <= 0) return 0;
  return Math.min(5, Math.ceil(pct / 20));
}

/**
 * Color band aligned with the engine's 50% agent queue headroom rule:
 * - green:  <= 50% used (healthy headroom, agents run freely)
 * - yellow: 51–80% used (above 50% threshold, extra heavy jobs queue)
 * - red:    > 80% used (low available resources)
 */
export function resourceTone(percent: number): ResourceTone {
  const pct = clampPercent(percent);
  if (pct <= 50) return "green";
  if (pct <= 80) return "yellow";
  return "red";
}

/** Human-readable tooltip showing used & available headroom across CPU, GPU, and RAM. */
export function formatResourceTooltip(res: SystemResources): string {
  const cpuUsed = clampPercent(res.cpuPercent);
  const parts: string[] = [
    `CPU ${cpuUsed}% used (${100 - cpuUsed}% free · ${res.cpuCores} ${res.cpuCores === 1 ? "core" : "cores"})`,
  ];
  if (res.gpuPercent !== null) {
    const gpuUsed = clampPercent(res.gpuPercent);
    parts.push(`GPU ${gpuUsed}% used (${100 - gpuUsed}% free)`);
  }
  if (res.memoryPercent !== null) {
    const memUsed = clampPercent(res.memoryPercent);
    if (res.freeMemoryBytes !== null && res.totalMemoryBytes !== null && res.totalMemoryBytes > 0) {
      parts.push(
        `RAM ${memUsed}% used (${formatMemory(res.freeMemoryBytes)} free of ${formatMemory(res.totalMemoryBytes)})`,
      );
    } else {
      parts.push(`RAM ${memUsed}% used (${100 - memUsed}% free)`);
    }
  }
  return parts.join(" · ");
}

function ResourceBars({ label, percent }: { label: string; percent: number }) {
  const pct = clampPercent(percent);
  const lit = resourceBarCount(pct);
  const tone = resourceTone(pct);
  const activeBar = TONE_BAR_CLASS[tone];
  const labelTone = TONE_LABEL_CLASS[tone];

  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap"
      aria-label={`${label} ${pct}% used, ${100 - pct}% available`}
    >
      <span className={`text-[10px] font-medium tracking-tight ${labelTone}`}>{label}</span>
      <span className="inline-flex h-3 items-end gap-[1.5px]" aria-hidden>
        {BAR_HEIGHTS.map((heightClass, index) => (
          <span
            key={heightClass}
            className={`w-[2.5px] rounded-[1px] transition-colors duration-200 ${heightClass} ${
              index < lit ? activeBar : "bg-content/15"
            }`}
          />
        ))}
      </span>
    </span>
  );
}

/**
 * Compact 5-bar CPU / GPU / RAM meter for Watchman's footer bar.
 * Polls `system_resources` every 4s only in Tauri desktop while the window is visible.
 */
export function SystemResourceMeter() {
  const [resources, setResources] = useState<SystemResources | null>(null);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let active = true;
    let inFlight = false;

    const sample = () => {
      if (!active || inFlight) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      inFlight = true;
      invoke<SystemResources>("system_resources")
        .then((next) => {
          if (active && next && typeof next.cpuPercent === "number") {
            setResources(next);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    };

    sample();
    const timer = window.setInterval(sample, POLL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible") sample();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  if (!resources) return null;
  const tooltip = formatResourceTooltip(resources);

  return (
    <div
      data-system-resource-meter
      role="status"
      aria-label={tooltip}
      title={tooltip}
      className="inline-flex h-5 shrink-0 items-center gap-2 rounded px-1.5 text-content/60 select-none hover:bg-content/5"
    >
      <ResourceBars label="CPU" percent={resources.cpuPercent} />
      {resources.gpuPercent !== null ? (
        <ResourceBars label="GPU" percent={resources.gpuPercent} />
      ) : null}
      {resources.memoryPercent !== null ? (
        <ResourceBars label="RAM" percent={resources.memoryPercent} />
      ) : null}
    </div>
  );
}
