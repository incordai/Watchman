// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  keybindingPressed,
  loadFollowUpBehavior,
  type FollowUpBehavior,
} from "../../settings/model/settings";

/*
 * A message sent while the agent's turn is still running: does it steer the
 * turn (the agent reads it now) or wait in the queue for the next turn? The
 * owner's Settings choice (`loadFollowUpBehavior`) answers by default; the
 * alternate send (Ctrl+Enter, Cmd+Enter on macOS, or the same modifier on the
 * send button) answers the other way for that one message. The composer
 * (`Composer.tsx`) uses this to label its send button and to mark the send,
 * and the one send path (`useSubmitSession.ts`) to deliver it.
 */

/** The keybinding row (`settings.ts` KEYBINDINGS) the owner can remap or turn off. */
export const ALTERNATE_SEND_COMMAND = "Composer: Send the Other Way";

/**
 * The other way: steer becomes queue, while queue and auto flip to steer so
 * Ctrl+Enter / Ctrl+M always forces immediate mid-turn steering when needed.
 */
export function otherFollowUp(behavior: FollowUpBehavior): FollowUpBehavior {
  return behavior === "steer" ? "queue" : "steer";
}

/**
 * What the owner asked for this message: the Settings choice, flipped when
 * the alternate send was used. Called by `useSubmitSession.ts` and
 * `composerFollowUp`; calls `loadFollowUpBehavior` (when no preference is
 * passed) and `otherFollowUp`.
 */
export function preferredFollowUp(
  alternate: boolean,
  preference: FollowUpBehavior = loadFollowUpBehavior(),
): FollowUpBehavior {
  return alternate ? otherFollowUp(preference) : preference;
}

export type FollowUpTurn = {
  /** What the owner asked for (`preferredFollowUp`, or a queued message's own Steer). */
  requested: FollowUpBehavior;
  /** Plan, orchestrator and /operator turns start a turn of their own, so they always wait. */
  modeTurn: boolean;
  /** The worktree is still being made; nothing can be steered into it yet. */
  worktreePreparing?: boolean;
  /** The agent has yielded and only background work runs, which may never end (a dev server). */
  backgroundWork?: boolean;
  /**
   * Watchman is compacting the session (`useHandoffAndCompact.ts` onCompactContext): its
   * handoff turn is a hidden one, and a message steered into it is answered out of sight while
   * the screen still says "Compacting" (the owner, 2026-11-11, on the Mac).
   */
  compacting?: boolean;
  /**
   * The agent can take a message mid-turn (`canSteerHarness`). One that cannot (agy, fx) gets every mid-turn message
   * queued, sent by itself as its turn ends (the owner, 2026-11-26: agy refused chat in the middle of its work, which
   * breaks orchestration; it used to be refused outright with "cannot take a follow-up mid-turn"). Left out: steerable.
   */
  steerable?: boolean;
};

/**
 * How a mid-turn message is delivered. Mode turns, a worktree still being
 * prepared and a compaction always queue (the message goes, in sight, once it
 * is done), and so does every message to an agent that cannot be steered; once
 * only background work is left the message goes in now, since queuing would
 * park it behind work that may never end; else the owner's request stands.
 * Called by `useSubmitSession.ts` (the send) and `composerFollowUp` (the
 * button's label); calls nothing.
 */
export function followUpBehaviorFor(turn: FollowUpTurn): FollowUpBehavior {
  if (turn.worktreePreparing || turn.modeTurn || turn.compacting) return "queue";
  if (turn.steerable === false) return "queue";
  if (turn.backgroundWork) return "steer";
  return turn.requested;
}

/**
 * What the composer's send button does while a turn runs, for its label:
 * "steer" or "queue" ("queue" for an agent that cannot be steered), or null
 * when the agent is idle (a plain send starts a turn). Called by `Composer.tsx`
 * (`ComposerAction`'s `followUp`); calls `preferredFollowUp` and
 * `followUpBehaviorFor`.
 */
export function composerFollowUp(input: {
  busy: boolean;
  steerable: boolean;
  alternate: boolean;
  modeTurn: boolean;
  preference?: FollowUpBehavior;
}): FollowUpBehavior | null {
  if (!input.busy) return null;
  return followUpBehaviorFor({
    requested: preferredFollowUp(input.alternate, input.preference),
    modeTurn: input.modeTurn,
    steerable: input.steerable,
  });
}

type ModifierEvent = {
  code?: string;
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

/**
 * Whether the platform's command modifier alone is held: Cmd on macOS, Ctrl
 * elsewhere. Called by `isAlternateSend` and `Composer.tsx` (a modified click
 * on the send button, and the label while the modifier is held); calls nothing.
 */
export function alternateModifier(
  event: Pick<ModifierEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean,
): boolean {
  if (event.altKey || event.shiftKey) return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/**
 * Whether a key press in the composer is an explicit mid-turn alternate/steer send:
 * Ctrl+Enter (Cmd+Enter on macOS), Ctrl+M (quick mid-task steer), or the remapped
 * `ALTERNATE_SEND_COMMAND`.
 */
export function isAlternateSend(event: ModifierEvent, mac: boolean): boolean {
  const isCtrlM =
    event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    !event.metaKey &&
    (event.key.toLowerCase() === "m" || event.code === "KeyM");
  if (isCtrlM) return true;
  return keybindingPressed(
    ALTERNATE_SEND_COMMAND,
    { ...event, code: event.code ?? "" },
    event.key === "Enter" && alternateModifier(event, mac),
  );
}
