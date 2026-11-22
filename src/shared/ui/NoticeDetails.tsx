// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useId, useState } from "react";
import { ChevronDown } from "./icons";

/**
 * The only place a notification shows anything technical (the owner, 2026-11-22): a code, a command, a diff, a
 * log line, a file's content, a path or a reason as the engine or the platform said it. A notice says what
 * happened and what to do in plain words; this is its "Show details" slide-down, closed until the owner opens
 * it, so the text is not even in the page while it is closed. Used by every notice that has such text
 * (`ErrorToasts`, `IncordCardToasts`, `ApprovalToasts`, `ReminderNotices`, `HarnessUpdateNotice`, `DecisionCard`).
 */
export function NoticeDetails({
  text,
  label = "Show details",
  hideLabel = "Hide details",
}: {
  text: string;
  label?: string;
  hideLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  // Opens from no height to its own on the next frame, so it slides; reduced motion has no slide.
  const [entered, setEntered] = useState(false);
  const panel = useId();
  useEffect(() => {
    if (!open) {
      setEntered(false);
      return;
    }
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  if (!text.trim()) return null;
  return (
    <div data-notice-details className="mt-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((now) => !now)}
        className="inline-flex items-center gap-1 text-[11px] text-content/55 hover:text-content"
      >
        <ChevronDown
          aria-hidden
          className={`size-3 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        />
        {open ? hideLabel : label}
      </button>
      {open ? (
        <div
          id={panel}
          className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${
            entered ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            <div
              data-notice-details-text
              className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/30 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-content/85 select-text"
            >
              {text}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
