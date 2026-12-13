// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { momentOfFinishedTool, noteAgentEvent, phaseOfTool, subscribeWorkMoments, type WorkMoment } from "./agentActivity";
import { CLIP_SOUNDS } from "./clipSounds";
import {
  DANCE_CLIP_SET,
  FALLBACK_LOOPS,
  GESTURE_CLIPS,
  IDLE_STAGES,
  LISTEN_CLIP,
  MOMENT_CLIPS,
  SCENE_CLIPS,
  SILENT_GESTURES,
  TALK_LOOP,
} from "./gestures";
import {
  createWorkGestures,
  isUrgentWorkMoment,
  spokenClipAllowed,
  WORK_CLIPS,
  WORK_GESTURE_GAP_MS,
  WORK_LOOPS,
  WORK_MIX_CLIPS,
} from "./workGestures";

/** The clips Watchman ships, from the folder itself, so a new one can't be left out unnoticed. */
const shipped = readdirSync("src-tauri/resources/voice/clips")
  .filter((name) => name.endsWith(".vrma"))
  .map((name) => name.replace(/\.vrma$/, ""));

describe("every clip Watchman ships", () => {
  const followsWork = new Set([...Object.values(WORK_CLIPS).flat(), ...Object.values(WORK_LOOPS)]);
  const byMoment = new Set(Object.values(MOMENT_CLIPS).flat());
  const byIdle = new Set([...IDLE_STAGES.flatMap((stage) => stage.clips), ...FALLBACK_LOOPS]);

  // SPEC CHANGED 2026-11-19 by the owner: his new pack (no furniture) drops the three desk clips and
  // adds 18: the laptop held standing (5), talking (11), a wave and a cheer; 35 → 50. Its in-place
  // walk is not shipped: the walks in and off already move her. Work loops, the listening and talking
  // loops and the silent gestures are chosen by what she is doing, so only a clip that plays as a
  // gesture with its sentence (GESTURE_CLIPS) needs a sound.
  // SPEC CHANGED 2026-11-20 by the owner: his second pack adds 31 clips (50 → 81), mixed in with the older
  // ones by what each means (gestures.ts, gestureTone.ts, here). Its in-place WalkLoop is not shipped, as
  // the first pack's was not.
  it("ships 84 clips (without floor_crosslegged) and mixes professional clips into coding", () => {
    expect(shipped).toHaveLength(84);
    expect(shipped).not.toContain("floor_crosslegged");
    expect(WORK_MIX_CLIPS.length).toBeGreaterThanOrEqual(20);
    for (const clip of WORK_MIX_CLIPS) expect(shipped).toContain(clip);
  });

  it.each(shipped)("%s has a moment to play in, and a sound when it plays as a gesture", (clip) => {
    const played = followsWork.has(clip) || byMoment.has(clip) || byIdle.has(clip) || DANCE_CLIP_SET.has(clip) || clip === LISTEN_CLIP;
    expect(played || clip === TALK_LOOP || SILENT_GESTURES.has(clip)).toBe(true);
    if (GESTURE_CLIPS.has(clip)) expect(CLIP_SOUNDS[clip]).toBeDefined();
  });

  it("leaves only non-work clips out of followsWork", () => {
    // Coming and going, laughing, standing about, listening, talking, laptop transitions and dedicated dances.
    expect(shipped.filter((clip) => !followsWork.has(clip)).sort()).toEqual([
      "bored",
      "buriki_no_dance",
      "catch_catch_floor",
      "catch_catch_stand",
      "garakuta_road",
      "go_wild",
      "hack",
      "idle_relaxed",
      "koi_hajimemashita",
      "laptop_put_away",
      "laptop_take_out",
      "laugh_big",
      "laugh_small",
      "machiapu_princess",
      "maji_magic_peach",
      "obf",
      "posing_cute",
      "posing_desperate_for_attention",
      "posing_for_attention",
      "relax_pose",
      "showing_affection",
      "sitting_down_showing_affection",
      "sitting_on_floor_looking_at_you",
      "something_got_stuck_in_right_leg",
      "talk_base",
      "talk_beat",
      "talk_count",
      "talk_explain",
      "talk_offer",
      "talk_open_palms",
      "talk_pace",
      "talk_point",
      "talk_self",
      "talk_shrug",
      "talk_think",
      "talking_hand_posing_up",
      "talking_hands_behind_head_pose",
      "talking_important_stuff_pose",
      "talking_leaning_down_hand_on_leg_pose",
      "talking_leaning_down_pose",
      "talking_one_hand_behind_head_pose",
      "talking_playing_with_hairs_pose",
      "talking_shy_pose",
      "talking_with_grace_pose",
      "thinking",
      "thinking_casualty_pose",
      "thinking_deep_pose",
      "thinking_left_hand",
      "thinking_what_to_tell_pose",
      "waiting",
      "walk_in_from_left",
      "walk_in_from_right",
      "wating_for_reply",
    ]);
  });

  it("gives every pack clip that sits or holds something its props, and a loop for each kind of work", () => {
    for (const clip of SCENE_CLIPS) expect(shipped).toContain(clip);
    for (const clip of Object.values(WORK_LOOPS)) {
      expect(SCENE_CLIPS.has(clip!) || clip === LISTEN_CLIP).toBe(true);
    }
  });

  it("names only clips that exist", () => {
    for (const clip of followsWork) expect(shipped).toContain(clip);
  });
});

describe("what a finished tool comes to", () => {
  it("claps for a test run that ended well, and shakes its head at one that didn't", () => {
    expect(momentOfFinishedTool("testing", "completed")).toBe("tests_passed");
    expect(momentOfFinishedTool("testing", "failed")).toBe("tests_failed");
  });

  it("shrugs at any other tool failing", () => {
    expect(momentOfFinishedTool("reading", "error")).toBe("tool_failed");
    expect(momentOfFinishedTool(null, "failed")).toBe("tool_failed");
  });

  it("marks an edit and a commit", () => {
    expect(momentOfFinishedTool("editing", "completed")).toBe("edited");
    expect(momentOfFinishedTool("shipping", "success")).toBe("shipped");
  });

  it("makes nothing of a read going fine, or of a cancelled tool", () => {
    expect(momentOfFinishedTool("reading", "completed")).toBeNull();
    expect(momentOfFinishedTool("testing", "cancelled")).toBeNull();
  });

  it("knows a commit from another command", () => {
    expect(phaseOfTool({ kind: "shell", title: "git commit -m fix" })).toBe("shipping");
    expect(phaseOfTool({ kind: "shell", title: "git status" })).toBe("command");
  });
});

describe("the agent's real events", () => {
  const heard = () => {
    const moments: WorkMoment[] = [];
    const stop = subscribeWorkMoments((moment) => moments.push(moment));
    return { moments, stop };
  };
  const tool = (phase: { kind: string; title: string }, status: string, callId = "c1") => {
    noteAgentEvent({ type: "tool.started", callId, ...phase } as never);
    noteAgentEvent({ type: "tool.updated", callId, status } as never);
  };

  it("turn a test run into its gesture when it ends, not when it starts", () => {
    const { moments, stop } = heard();
    noteAgentEvent({ type: "tool.started", callId: "t", kind: "shell", title: "npx vitest run" } as never);
    expect(moments).toEqual([]);
    noteAgentEvent({ type: "tool.updated", callId: "t", status: "completed" } as never);
    expect(moments).toEqual(["tests_passed"]);
    stop();
  });

  it("wave when the owner must answer, and nod when they have", () => {
    const { moments, stop } = heard();
    noteAgentEvent({ type: "approval.requested" } as never);
    noteAgentEvent({ type: "approval.resolved" } as never);
    expect(moments).toEqual(["asks_owner", "owner_answered"]);
    stop();
  });

  it("note a helper agent starting, and a tool failing", () => {
    const { moments, stop } = heard();
    noteAgentEvent({ type: "tool.started", callId: "h", kind: "agent", title: "helper" } as never);
    tool({ kind: "read", title: "a file" }, "failed");
    expect(moments).toEqual(["helper_started", "tool_failed"]);
    stop();
  });
});

describe("how often it gestures", () => {
  it("takes each moment's clips in turn", () => {
    const pick = createWorkGestures();
    expect(pick("long_work_done", 0)).toBe("cheer_jump");
    // SPEC CHANGED 2026-11-19 (the owner's new pack): its cheer joined the end of a long turn.
    expect(pick("long_work_done", 1)).toBe("cheer");
    expect(pick("long_work_done", 2)).toBe("victory");
    // SPEC CHANGED 2026-11-11 (the owner's pack): the stretch and yawn joined the end of a long turn.
    expect(pick("long_work_done", 3)).toBe("stretch_yawn");
    // SPEC CHANGED 2026-11-20 (the owner's second pack): the victory with both hands joined it.
    expect(pick("long_work_done", 4)).toBe("victory_with_both_hands");
    expect(pick("long_work_done", 5)).toBe("cheer_jump");
  });

  it("mixes the second pack's clips in with the older ones of a moment, none left out", () => {
    expect(WORK_CLIPS.tests_passed).toEqual(["clap", "victory", "victory_with_one_hand"]);
    expect(WORK_CLIPS.tests_failed).toEqual(["shake_no", "made_a_mistake_pose"]);
    expect(WORK_CLIPS.asks_owner).toContain("asking_you_your_decision");
    expect(WORK_CLIPS.owner_answered).toEqual(["nod_yes", "replying_with_ok"]);
    expect(WORK_CLIPS.very_long_work_done).toEqual(["dance_groove", "dancing", "happy_pose", "ex_happy"]);
    expect(WORK_CLIPS.turn_failed).toEqual(["shrug", "asking_for_forgiveness"]);
  });

  it("holds ordinary work to one gesture a while, so a run of edits isn't a fit", () => {
    const pick = createWorkGestures();
    expect(pick("edited", 0)).toBe("finger_shot");
    expect(pick("edited", 1000)).toBeNull();
    expect(pick("tests_passed", WORK_GESTURE_GAP_MS - 1)).toBeNull();
    expect(pick("edited", WORK_GESTURE_GAP_MS)).toBe("posing");
  });

  it("always shows that the owner is needed, or that the turn is over", () => {
    const pick = createWorkGestures();
    pick("edited", 0);
    expect(pick("asks_owner", 1)).toBe("wave_hello_left_hand");
    expect(pick("turn_failed", 2)).toBe("shrug");
    expect(pick("signing_off", 3)).toBe("bow");
  });
});

describe("the loop while a tool runs", () => {
  // SPEC CHANGED 2026-11-11 by the owner ("most have a laptop and mobile: set them like agent is
  // working, agent is testing"): the pack's laptop and phone loops replace the standing ones.
  // SPEC CHANGED 2026-11-19 by the owner (no desk): the laptop is held standing, read, thought over and typed on.
  it("fits the kind of work", () => {
    expect(WORK_LOOPS.reading).toBe("laptop_read_stand");
    expect(WORK_LOOPS.searching).toBe("laptop_think_stand");
    expect(WORK_LOOPS.editing).toBe("laptop_type_stand");
    expect(WORK_LOOPS.testing).toBe("laptop_type_stand");
    expect(WORK_LOOPS.web).toBe("phone_scroll");
    expect(WORK_LOOPS.queued).toBe("idle_breathe");
  });
});

describe("talking-vs-pause clip gating", () => {
  it("keeps talking clips and suppresses routine non-talking clips during a task, blocking talking_* in code mode", () => {
    expect(spokenClipAllowed("talk_explain", true)).toBe(true);
    expect(spokenClipAllowed("talk_explain", true, true)).toBe(true);
    expect(spokenClipAllowed("talking_with_grace_pose", true, false)).toBe(true);
    expect(spokenClipAllowed("talking_with_grace_pose", true, true)).toBe(false);
    expect(spokenClipAllowed("laugh_big", true)).toBe(true);
    expect(spokenClipAllowed("bow", true)).toBe(true);
    // Routine narration / explanation clips must not cut off talking animations mid-task.
    expect(spokenClipAllowed("finger_shot", true)).toBe(false);
    expect(spokenClipAllowed("posing", true)).toBe(false);
    expect(spokenClipAllowed("thinking", true)).toBe(false);
    expect(spokenClipAllowed("nod_yes", true)).toBe(false);
    expect(spokenClipAllowed("victory", true)).toBe(false);
    // Even after a task finishes, routine explain/ponder thinking clips stay out of talking.
    expect(spokenClipAllowed("thinking", false)).toBe(false);
    expect(spokenClipAllowed("nod_yes", false)).toBe(false);
    expect(spokenClipAllowed("victory", false)).toBe(true);
  });

  it("only lets urgent/terminal moments interrupt speech", () => {
    expect(isUrgentWorkMoment("asks_owner")).toBe(true);
    expect(isUrgentWorkMoment("long_work_done")).toBe(true);
    expect(isUrgentWorkMoment("signing_off")).toBe(true);
    expect(isUrgentWorkMoment("turn_failed")).toBe(true);
    expect(isUrgentWorkMoment("edited")).toBe(false);
    expect(isUrgentWorkMoment("tests_passed")).toBe(false);
  });
});
