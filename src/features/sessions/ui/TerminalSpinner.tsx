// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { IncordMark } from "../../../shared/ui/IncordLogo";

/**
 * The "working" mark: Incord's turbine (`IncordMark`) turning like a windmill
 * (the owner, 2026-10-26: "our logo instead of those dots"). It replaced a
 * braille dot spinner, so it keeps its callers' contract: sized by their
 * `text-[…]` font size (the mark is 1em). Always in the accent orange (the
 * owner, 2026-10-29: "the spinner logo also"), whatever its callers' text
 * colour. Still under reduced motion.
 *
 * Shown wherever a session is working: the title bar tab (`TitleBar.tsx`
 * `TabHarnesses`), session cards (`Sidebar.tsx`), orchestration agents and
 * the transcript. A worktree's agent rows turn their provider's icon instead
 * (`WorktreesSection.tsx` AgentStateIcon).
 */
export function TerminalSpinner({
  className = "inline-block w-3.5 select-none text-center text-[11px] leading-none",
}: {
  className?: string;
}) {
  return (
    <span aria-hidden data-working-mark className={className}>
      <IncordMark className="inline-block size-[1.15em] text-logo align-[-0.15em] motion-safe:animate-[spin_1.4s_linear_infinite]" />
    </span>
  );
}
