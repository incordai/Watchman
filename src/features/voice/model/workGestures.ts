// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { WorkMoment, WorkPhase } from "./agentActivity";
import { TALK_GESTURES, TALK_LOOP, WALK_BACK_CLIP, WALK_OFF_CLIP } from "./gestures";

/*
 * The character's animations by what the agent is really doing (the owner,
 * 2026-11-04: "use them all smartly as per the agent's work"). Before this only
 * the three thinking clips followed the work; the rest waited on a word in a
 * reply or on idle time.
 *
 *   while a tool runs   the thinking loop that fits it (`WORK_LOOPS`);
 *   when work comes to something   a gesture (`WORK_CLIPS`), silent, at most one
 *   per `WORK_GESTURE_GAP_MS`, so a run of edits doesn't look like a fit.
 *
 * Moments come from agentActivity.ts and turnSpeech.ts; ui/VoiceMode.tsx plays
 * them; ui/avatar/VrmAvatar.tsx's rotation reads `WORK_LOOPS` through vrmClips.ts.
 */

/** Which clips each moment plays, taken in turn. */
export const WORK_CLIPS: Record<WorkMoment, readonly string[]> = {
  tests_passed: ["clap", "victory", "victory_with_one_hand"],
  tests_failed: ["shake_no", "made_a_mistake_pose"],
  tool_failed: ["shrug"],
  edited: ["finger_shot", "posing"],
  shipped: ["bragging", "posing"],
  helper_started: ["nod_yes", "replying_with_ok"],
  // The owner has something to answer: it waves to say so, or asks for his decision.
  asks_owner: ["wave_hello_left_hand", "wave_hello", "wave", "asking_you_your_decision"],
  owner_answered: ["nod_yes", "replying_with_ok"],
  // The turn is over: joy by how long it took, then a bow as it says the closing line.
  long_work_done: ["cheer_jump", "cheer", "victory", "stretch_yawn", "victory_with_both_hands"],
  very_long_work_done: ["dance_groove", "dancing", "happy_pose", "ex_happy"],
  signing_off: ["bow", "exiting_hello"],
  turn_failed: ["shrug", "asking_for_forgiveness"],
};

/**
 * The loop that fits each kind of work, by clip name; the thinking pool as usual for the rest.
 * The working clips of the owner's pack, at a laptop, on a phone or on the floor (the owner,
 * 2026-11-11: "most have a laptop and mobile, use them for agent working, agent testing"; since
 * 2026-11-19 the laptop is held standing, no desk: reading it, thinking over it, typing on it).
 */
export const WORK_LOOPS: Partial<Record<WorkPhase, string>> = {
  reading: "laptop_read_stand",
  searching: "laptop_think_stand",
  web: "phone_scroll",
  editing: "laptop_type_stand",
  helper: "floor_crosslegged",
  shipping: "laptop_type_stand",
  testing: "laptop_type_stand",
  command: "laptop_think_stand",
  queued: "floor_crosslegged",
  background: "laptop_think_stand",
  compacting: "laptop_read_stand",
};

/**
 * Large mixed pool played while the agent works/codes so she uses dozens of
 * varied work, thinking, prop and standing poses instead of repeating 2-3 clips.
 */
export const WORK_MIX_CLIPS: readonly string[] = [
  "laptop_type_stand",
  "laptop_read_stand",
  "laptop_think_stand",
  "phone_scroll",
  "floor_crosslegged",
  "thinking",
  "thinking_left_hand",
  "thinking_casualty_pose",
  "thinking_deep_pose",
  "thinking_what_to_tell_pose",
  "asking_you_your_decision",
  "bored",
  "bragging",
  "cheer",
  "clap",
  "finger_shot",
  "happy_pose",
  "nod_yes",
  "posing",
  "posing_cute",
  "posing_for_attention",
  "relax_pose",
  "replying_with_ok",
  "showing_affection",
  "shrug",
  "sitting_down_showing_affection",
  "sitting_on_floor_looking_at_you",
  "stretch_yawn",
  "talk_count",
  "talk_explain",
  "talk_open_palms",
  "talk_pace",
  "talk_point",
  "talk_shrug",
  "talk_think",
  "victory_with_one_hand",
  "waiting",
  "wating_for_reply",
];
export const WORK_MIX_SET: ReadonlySet<string> = new Set(WORK_MIX_CLIPS);

/** The least time between two gestures of ordinary work. */
export const WORK_GESTURE_GAP_MS = 25_000;
/** These always show: the owner is needed, or the turn is over. */
const ALWAYS: ReadonlySet<WorkMoment> = new Set<WorkMoment>([
  "asks_owner",
  "long_work_done",
  "very_long_work_done",
  "signing_off",
  "turn_failed",
]);

/** Delay before mixing a deferred work gesture into a quiet pause after speaking stops, ms. */
export const PAUSE_GESTURE_DELAY_MS = 1200;

/**
 * Urgent or end-of-turn moments may play immediately even if speech is active;
 * ordinary mid-task reactions (edits, passing checks) wait for a quiet pause.
 */
export const isUrgentWorkMoment = (moment: WorkMoment): boolean => ALWAYS.has(moment);

const TALKING_SET: ReadonlySet<string> = new Set([...TALK_GESTURES, TALK_LOOP]);

/**
 * Clips allowed to interrupt talking during an ongoing task (`busy`): only talking clips,
 * greetings/goodbyes/walks, laughs, and prompts needing the owner's decision. Routine
 * per-sentence tone clips (`thinking`, `waiting`, `nod_yes`, `finger_shot`, `posing`, etc.)
 * are held back so the character stays in its talking animations while speaking.
 */
const TASK_SPEECH_EXCEPTIONS: ReadonlySet<string> = new Set([
  WALK_OFF_CLIP,
  WALK_BACK_CLIP,
  "bow",
  "exiting_hello",
  "laugh_big",
  "laugh_small",
  "asking_you_your_decision",
  "wave_hello",
  "wave_hello_left_hand",
  "wave",
]);

/**
 * Routine `explain`/`ponder`/`agree` tone clips stay silent even after a task finishes,
 * so multi-sentence summaries use the character's talking animations rather than flipping
 * back into standing thinking poses on every "because" or "first".
 */
const ROUTINE_THINK_CLIPS: ReadonlySet<string> = new Set([
  "thinking",
  "thinking_left_hand",
  "thinking_casualty_pose",
  "thinking_deep_pose",
  "thinking_what_to_tell_pose",
  "waiting",
  "wating_for_reply",
  "nod_yes",
  "replying_with_ok",
]);

/** Whether a spoken-reply clip should override the character's talking animations right now. */
export function spokenClipAllowed(clip: string | null | undefined, busy: boolean): boolean {
  if (!clip) return false;
  if (TALKING_SET.has(clip) || TASK_SPEECH_EXCEPTIONS.has(clip)) return true;
  if (busy) return false;
  return !ROUTINE_THINK_CLIPS.has(clip);
}

/** A turn this long ended in a dance, not a cheer. */
export const VERY_LONG_WORK_MS = 8 * 60_000;

/** Decides which clip a moment plays now, if any; one per voice mode. */
export function createWorkGestures() {
  let lastAt = -Infinity;
  const turn = new Map<WorkMoment, number>();
  return (moment: WorkMoment, now = Date.now()): string | null => {
    if (!ALWAYS.has(moment) && now - lastAt < WORK_GESTURE_GAP_MS) return null;
    lastAt = now;
    const clips = WORK_CLIPS[moment];
    const at = turn.get(moment) ?? 0;
    turn.set(moment, at + 1);
    return clips[at % clips.length]!;
  };
}
