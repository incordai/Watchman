// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useState, type ReactNode } from "react";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import { ConfirmDialog } from "../../team/ui/parts";

/** A button that cuts into an agent's work. */
export type Interrupt = "stop" | "deny";

const ASKS: Record<Interrupt, { title: string; body: string; confirmLabel: string }> = {
  stop: {
    title: "Stop the agent?",
    body: "It stops what it is doing right now. What it has already done stays.",
    confirmLabel: "Stop",
  },
  deny: {
    title: "Deny this request?",
    body: "The agent is told no and has to find another way to go on.",
    confirmLabel: "Deny",
  },
};

/**
 * On a phone, asks before a tap that interrupts an agent: a small screen is
 * easy to touch by mistake, and a stopped turn cannot be taken back. On the
 * desktop the action runs at once, as it always has.
 *
 * Used by `Composer.tsx` SendStopButton (Stop, in sessions, the chat page and
 * side questions), and the Deny buttons of `AgentTranscript.tsx`
 * ApprovalControls and `ApprovalToasts.tsx`. Allow is not asked about: it
 * lets the agent go on. Render `dialog` beside the button; it portals.
 */
export function useInterruptConfirm(phone: boolean = isPhoneMode()): {
  ask: (kind: Interrupt, run: () => void) => void;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<{ kind: Interrupt; run: () => void } | null>(null);
  const ask = useCallback(
    (kind: Interrupt, run: () => void) => {
      if (phone) setPending({ kind, run });
      else run();
    },
    [phone],
  );
  const dialog = pending ? (
    <ConfirmDialog
      {...ASKS[pending.kind]}
      danger
      onCancel={() => setPending(null)}
      onConfirm={() => {
        setPending(null);
        pending.run();
      }}
    />
  ) : null;
  return { ask, dialog };
}
