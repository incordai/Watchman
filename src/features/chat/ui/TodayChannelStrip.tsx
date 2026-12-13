// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ConnectorBrandIcon } from "../../../shared/ui/ConnectorBrandIcon";
import type { TodayChannelCounts, TodayChannelKey } from "../model/chatCardsData";

export interface TodayChannelStripProps {
  counts: TodayChannelCounts;
  activeChannel: TodayChannelKey;
  onSelectChannel: (channel: TodayChannelKey) => void;
}

function XBadgeTile() {
  return (
    <span
      className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-[5px] bg-[#0f1115] text-white border border-white/15 shrink-0"
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className="h-[11px] w-[11px]" fill="currentColor">
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </svg>
    </span>
  );
}

const CHANNELS: Array<{
  key: Exclude<TodayChannelKey, "all">;
  label: string;
  brand: string;
}> = [
  { key: "email", label: "Email", brand: "gmail" },
  { key: "whatsapp", label: "WhatsApp", brand: "whatsapp" },
  { key: "x", label: "X", brand: "x" },
  { key: "calendar", label: "Calendar", brand: "calendar" },
];

export function TodayChannelStrip({
  counts,
  activeChannel,
  onSelectChannel,
}: TodayChannelStripProps) {
  const totalPending =
    counts.pending.email +
    counts.pending.whatsapp +
    counts.pending.x +
    counts.pending.calendar;

  return (
    <section
      className="wm-today-strip liquid-glass min-w-0 max-w-full overflow-hidden"
      aria-label="So far today channel summary"
      data-today-channel-strip="true"
    >
      <div className="wm-today-strip-left">
        <span>So far today</span>
        {totalPending > 0 ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent">
            <span className="wm-chan-dot" aria-hidden="true" />
            {totalPending} draft{totalPending === 1 ? "" : "s"} waiting
          </span>
        ) : null}
      </div>

      <div className="wm-today-channels" role="group" aria-label="Filter today activity by channel">
        {CHANNELS.map((ch) => {
          const count = counts[ch.key];
          const pending = counts.pending[ch.key];
          const selected = activeChannel === ch.key;
          return (
            <button
              key={ch.key}
              type="button"
              className={`wm-chan-pill${count === 0 ? " is-empty" : ""}`}
              aria-pressed={selected}
              data-today-channel={ch.key}
              onClick={() => onSelectChannel(selected ? "all" : ch.key)}
            >
              {ch.key === "x" ? (
                <XBadgeTile />
              ) : (
                <ConnectorBrandIcon brand={ch.brand} className="size-4 shrink-0" />
              )}
              <span>{ch.label}</span>
              <span className={`wm-chan-count${count > 0 ? " has-new" : ""}`}>{count}</span>
              {pending > 0 ? <span className="wm-chan-dot" title={`${pending} pending draft`} /> : null}
            </button>
          );
        })}
        {activeChannel !== "all" ? (
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            data-today-channel-reset="true"
            onClick={() => onSelectChannel("all")}
          >
            All
          </button>
        ) : null}
      </div>
    </section>
  );
}
