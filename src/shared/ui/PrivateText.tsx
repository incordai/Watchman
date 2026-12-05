// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Eye, EyeOff } from "./icons";
import { useState, type InputHTMLAttributes } from "react";
import { useMaskEmails } from "../../features/settings/model/displayPrefs";

export interface PrivateTextProps {
  value: string;
  /** Human label used in aria-label / tooltip (e.g. "email", "account name", "phone number"). */
  label?: string;
  /** Optional className applied to the outer container / text. */
  className?: string;
  /** Show an explicit Eye / EyeOff icon next to the value when masking is active. */
  showEye?: boolean;
  /** "blur" blurs the real value; "dots" hides characters behind bullets until revealed. */
  mode?: "blur" | "dots";
  /** Force masking even if global privacy mask is toggled off (e.g. API keys / secrets). */
  alwaysMask?: boolean;
  /** Optional external controlled reveal override (e.g. section-level View All / Hide All). */
  forceRevealed?: boolean;
  /** Allow multi-line wrapping inside cards/boxes instead of single-line truncation. */
  wrap?: boolean;
}

/**
 * Masks sensitive text (account names, emails, WhatsApp numbers, DNA fields,
 * user IDs, secrets, project sites) by default for screen recording. Clicking
 * the item or its eye icon reveals/hides just that value.
 */
export function PrivateText({
  value,
  label = "value",
  className = "",
  showEye = false,
  mode = "blur",
  alwaysMask = false,
  forceRevealed = false,
  wrap = false,
}: PrivateTextProps) {
  const globalMask = useMaskEmails();
  const masked = alwaysMask || globalMask;
  const [revealed, setRevealed] = useState(false);
  const [wasMasked, setWasMasked] = useState(masked);

  if (masked !== wasMasked) {
    setWasMasked(masked);
    setRevealed(false);
  }

  if (!masked || forceRevealed) {
    const unmaskedCls = wrap
      ? "block max-w-full min-w-0 whitespace-pre-wrap break-words"
      : "inline-block max-w-full min-w-0 align-bottom truncate";
    return (
      <span className={`${unmaskedCls} ${className}`.trim()} title={value}>
        {value}
      </span>
    );
  }

  const isVisible = revealed;
  const action = isVisible ? `Hide ${label}` : `Reveal ${label}`;
  const displayText =
    mode === "dots" && !isVisible
      ? "•".repeat(Math.min(Math.max(value.length, 6), 14))
      : value;

  const buttonLayout = wrap
    ? "items-start gap-1.5 align-top"
    : "items-center gap-1 align-middle";
  const textLayout = wrap
    ? isVisible
      ? "min-w-0 flex-1 whitespace-pre-wrap break-words"
      : mode === "dots"
        ? "min-w-0 flex-1 break-all select-none tracking-widest"
        : "min-w-0 flex-1 whitespace-pre-wrap break-words select-none blur-[5px]"
    : isVisible
      ? "min-w-0 truncate"
      : mode === "dots"
        ? "min-w-0 truncate select-none tracking-widest"
        : "min-w-0 truncate select-none blur-[5px]";
  const eyeClass = wrap ? "mt-0.5 size-3 shrink-0 text-content/45" : "size-3 shrink-0 text-content/45";

  return (
    <button
      type="button"
      aria-label={action}
      aria-pressed={isVisible}
      title={action}
      className={`pointer-events-auto relative inline-flex max-w-full min-w-0 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-accent ${buttonLayout} ${className}`.trim()}
      onClick={(event) => {
        event.stopPropagation();
        setRevealed((v) => !v);
      }}
    >
      <span aria-hidden={!isVisible} className={textLayout}>
        {displayText}
      </span>
      {showEye ? (
        isVisible ? (
          <EyeOff
            className={eyeClass}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ) : (
          <Eye
            className={eyeClass}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        )
      ) : null}
    </button>
  );
}

export interface SecretInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** Human label for the View / Hide toggle button. */
  revealLabel?: string;
  /** Underlying type when revealed (defaults to "text"). */
  revealedType?: "text" | "email" | "tel" | "url";
  /** When true, always starts hidden; when false, follows global privacy mask setting. */
  alwaysMask?: boolean;
  /** Optional wrapper className. */
  wrapperClassName?: string;
}

/**
 * Input field with a built-in Hide / View eye button. Masks API keys, tokens,
 * phone numbers, and personal profile fields by default for safe screen recording.
 */
export function SecretInput({
  revealLabel = "value",
  revealedType = "text",
  alwaysMask = true,
  wrapperClassName = "",
  className = "",
  ...rest
}: SecretInputProps) {
  const globalMask = useMaskEmails();
  const shouldMask = alwaysMask || globalMask;
  const [visible, setVisible] = useState(false);
  const [wasMasked, setWasMasked] = useState(shouldMask);

  if (shouldMask !== wasMasked) {
    setWasMasked(shouldMask);
    setVisible(false);
  }

  const effectiveType = shouldMask && !visible ? "password" : revealedType;
  const toggleLabel = visible ? `Hide ${revealLabel}` : `View ${revealLabel}`;

  return (
    <div className={`relative flex w-full items-center ${wrapperClassName}`.trim()}>
      <input
        {...rest}
        type={effectiveType}
        className={`${className} pr-8`.trim()}
      />
      {shouldMask ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={toggleLabel}
          aria-pressed={visible}
          title={toggleLabel}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setVisible((v) => !v);
          }}
          className="absolute right-1.5 grid size-6 place-items-center rounded text-content/45 transition-colors hover:bg-content/10 hover:text-content"
        >
          {visible ? (
            <EyeOff className="size-3.5" strokeWidth={1.75} />
          ) : (
            <Eye className="size-3.5" strokeWidth={1.75} />
          )}
        </button>
      ) : null}
    </div>
  );
}
