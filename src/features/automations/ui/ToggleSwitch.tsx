// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

export function ToggleSwitch({
  label,
  on,
  onChange,
  compact = false,
  disabled = false,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative shrink-0 rounded-full transition-colors duration-150 ease-out active:scale-[0.96] disabled:cursor-default disabled:opacity-40 ${
        compact ? "h-4 w-7" : "h-5 w-9"
      } ${on ? "bg-accent" : "bg-content/20"}`}
    >
      <span
        className={`absolute top-0.5 left-0.5 rounded-full bg-white transition-transform duration-150 ease-out ${
          compact
            ? `size-3 ${on ? "translate-x-3" : "translate-x-0"}`
            : `size-4 ${on ? "translate-x-4" : "translate-x-0"}`
        }`}
      />
    </button>
  );
}
