// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { Shield, X } from "../../../shared/ui/icons";
import {
  resolveActiveConfirmation,
  subscribeComputerUseConfirmation,
  type PendingConfirmation,
} from "../model/computerUseSafety";

/**
 * Compact glass confirmation banner shown ONLY when an irreversible computer-use
 * action (Send, Delete, Payment, or Sensitive/Credential field) requires user approval.
 * Renders nothing when idle.
 */
export function ComputerUseConfirmBanner() {
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    return subscribeComputerUseConfirmation((next) => {
      setPending(next);
      setSecondsLeft(next ? next.timeoutSec : 0);
    });
  }, []);

  useEffect(() => {
    if (!pending) return;
    const id = window.setInterval(() => {
      setSecondsLeft((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [pending]);

  if (!pending) return null;

  return (
    <div
      role="alertdialog"
      aria-label="Confirm computer-use action"
      className="mb-1.5 flex items-center justify-between gap-3 rounded-lg border border-amber-400/35 bg-[#12141b]/95 px-3 py-2 text-xs text-white shadow-lg backdrop-blur-xl"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Shield className="h-4 w-4 shrink-0 text-amber-300" />
        <div className="min-w-0">
          <div className="truncate font-medium text-amber-200">
            Confirm {pending.tool}: {pending.label} ({secondsLeft}s)
          </div>
          <div className="truncate text-[11px] text-white/65">{pending.reason}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => resolveActiveConfirmation(false)}
          className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-white/80 transition hover:bg-white/15 hover:text-white"
        >
          <X className="h-3 w-3" />
          Cancel
        </button>
        <button
          type="button"
          onClick={() => resolveActiveConfirmation(true)}
          className="rounded-md bg-amber-500/30 px-2.5 py-1 text-[11px] font-semibold text-amber-100 transition hover:bg-amber-500/45"
        >
          Run Now
        </button>
      </div>
    </div>
  );
}
