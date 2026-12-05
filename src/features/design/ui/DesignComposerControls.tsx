// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Settings } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";

export interface StudioDropdownOption {
  value: string;
  label: string;
  hint?: string;
}

/**
 * Watchman-native Popover dropdown (matching `settingsControls.tsx` `Select` & `ModelPicker.tsx`).
 * Replaces raw HTML `<select>` elements across Design Studio.
 */
export function WatchmanStudioSelect({
  label,
  value,
  options,
  onChange,
  footerLabel,
  onFooterAction,
  compact = false,
}: {
  label: string;
  value: string;
  options: readonly StudioDropdownOption[];
  onChange: (value: string) => void;
  footerLabel?: string;
  onFooterAction?: () => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value) ?? options[0];

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-label={`${label}: ${current?.label ?? value}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-7 shrink-0 items-center justify-between gap-1.5 rounded-md border border-content/10 bg-content/5 px-2 text-[11.5px] font-medium text-content/85 transition-colors hover:border-content/20 hover:bg-content/8 hover:text-content ${
          compact ? "max-w-[112px] sm:max-w-[140px]" : "max-w-[180px]"
        }`}
      >
        <span className="truncate">{current?.label ?? value}</span>
        <ChevronDown className="size-3 shrink-0 text-content/45" strokeWidth={1.75} />
      </button>
      {open ? (
        <Popover
          id={listId}
          role="listbox"
          aria-label={label}
          anchor={anchorRef}
          side="top"
          align="start"
          maxHeight={280}
          onDismiss={() => setOpen(false)}
          className="min-w-[210px] overflow-y-auto overscroll-contain p-1"
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] ${
                  active ? "bg-selection font-medium text-content" : "text-content/80 hover:bg-content/5 hover:text-content"
                }`}
              >
                <span className="min-w-0 flex-1 truncate">
                  {opt.label}
                  {opt.hint ? <span className="ml-1.5 text-[10.5px] text-content/45">{opt.hint}</span> : null}
                </span>
                <Check className={`size-3.5 shrink-0 ${active ? "text-content" : "invisible"}`} strokeWidth={2} />
              </button>
            );
          })}
          {footerLabel && onFooterAction ? (
            <div className="mt-1 border-t border-stroke pt-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onFooterAction();
                }}
                className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-content/65 hover:bg-content/5 hover:text-content"
              >
                <Settings className="size-3.5 shrink-0" />
                <span className="truncate">{footerLabel}</span>
              </button>
            </div>
          ) : null}
        </Popover>
      ) : null}
    </>
  );
}

/**
 * Desktop hover-reveal icon pill modeled after Chat's `SlidingIconButton`, styled strictly
 * with Watchman's semantic tokens. Icon-only (`w-7`) at rest so all items fit on one row;
 * smoothly slides open horizontally on hover/focus to reveal its text label.
 */
export function HoverRevealButton({
  icon,
  label,
  active = false,
  disabled = false,
  ariaLabel,
  onClick,
  buttonRef,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  onClick: (el: HTMLButtonElement) => void;
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
}) {
  const [hovered, setHovered] = useState(false);
  const [labelWidth, setLabelWidth] = useState(0);
  const measureRef = useRef<HTMLSpanElement>(null);
  const localRef = useRef<HTMLButtonElement>(null);
  const targetRef = buttonRef ?? localRef;

  useEffect(() => {
    if (measureRef.current) {
      setLabelWidth(Math.ceil(measureRef.current.getBoundingClientRect().width));
    }
  }, [label]);

  const expandedWidth = labelWidth > 0 ? 28 + labelWidth + 10 : 92;

  return (
    <button
      ref={targetRef as React.RefObject<HTMLButtonElement>}
      type="button"
      disabled={disabled}
      aria-label={ariaLabel ?? label}
      title={label}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      onClick={(e) => onClick(e.currentTarget)}
      style={{ width: hovered ? `${expandedWidth}px` : "28px" }}
      className={`relative inline-flex h-7 shrink-0 items-center overflow-hidden rounded-md border text-[11.5px] font-medium transition-[width,background-color,border-color,color] duration-200 ease-out disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none ${
        active
          ? "border-accent/50 bg-selection text-content"
          : "border-content/10 bg-content/5 text-content/75 hover:border-content/20 hover:bg-content/8 hover:text-content"
      }`}
    >
      <span className="grid size-7 shrink-0 place-items-center">{icon}</span>
      <span
        className={`whitespace-nowrap pr-2 transition-opacity duration-150 ${
          hovered ? "opacity-100" : "opacity-0"
        }`}
      >
        {label}
      </span>
      <span
        ref={measureRef}
        aria-hidden="true"
        className="pointer-events-none invisible fixed whitespace-nowrap text-[11.5px] font-medium"
      >
        {label}
      </span>
    </button>
  );
}

/**
 * Hover-reveal icon button backed by a Watchman native `Popover` listbox menu.
 */
export function HoverRevealMenu({
  icon,
  label,
  value,
  options,
  onChange,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  options: readonly StudioDropdownOption[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value) ?? options[0];
  const displayLabel = current?.label ?? value;

  return (
    <>
      <HoverRevealButton
        buttonRef={anchorRef}
        icon={icon}
        label={displayLabel}
        ariaLabel={`${label}: ${displayLabel}`}
        active={open}
        onClick={() => setOpen((v) => !v)}
      />
      {open ? (
        <Popover
          id={listId}
          role="listbox"
          aria-label={label}
          anchor={anchorRef}
          side="top"
          align="start"
          maxHeight={260}
          onDismiss={() => setOpen(false)}
          className="min-w-[170px] overflow-y-auto overscroll-contain p-1"
        >
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] ${
                  selected ? "bg-selection font-medium text-content" : "text-content/80 hover:bg-content/5 hover:text-content"
                }`}
              >
                <span className="truncate">{opt.label}</span>
                <Check className={`size-3.5 shrink-0 ${selected ? "text-content" : "invisible"}`} strokeWidth={2} />
              </button>
            );
          })}
        </Popover>
      ) : null}
    </>
  );
}
