// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Live broadcast icon (center dot + twin left & right curved signal waves)
 * used in Uma Live and Team Live chat composer buttons.
 */
export function LiveBroadcastIcon({ className = "size-[18px]" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <circle cx="12" cy="12" r="2.75" fill="currentColor" />
      <path
        d="M8.1 8.1a5.5 5.5 0 0 0 0 7.8M15.9 8.1a5.5 5.5 0 0 1 0 7.8"
        stroke="currentColor"
        strokeWidth="2.15"
        strokeLinecap="butt"
      />
      <path
        d="M5.2 5.2a9.6 9.6 0 0 0 0 13.6M18.8 5.2a9.6 9.6 0 0 1 0 13.6"
        stroke="currentColor"
        strokeWidth="2.15"
        strokeLinecap="butt"
      />
    </svg>
  );
}
