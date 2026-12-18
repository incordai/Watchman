// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { WifiOff } from "./icons";

/**
 * Minimal offline indicator for UI rows & cards when the internet is out.
 * Never dumps raw error logs into the page — the single offline popup lives in `ErrorToasts`.
 */
export function OfflineBadge({
  label = "No net",
  compact = false,
  className = "",
}: {
  label?: string;
  compact?: boolean;
  className?: string;
}) {
  return (
    <span
      data-offline-badge=""
      title="No internet connection"
      className={`inline-flex shrink-0 items-center gap-1 rounded-sm bg-content/[0.06] text-content/55 ${
        compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]"
      } ${className}`}
    >
      <WifiOff className={compact ? "size-3 shrink-0" : "size-3.5 shrink-0"} strokeWidth={1.75} aria-hidden />
      <span>{label}</span>
    </span>
  );
}
