// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { momentOfFinishedTool, noteAgentEvent, phaseOfTool, subscribeWorkMoments, type WorkMoment } from "./agentActivity";
import { CLIP_SOUNDS } from "./clipSounds";
import {
  FALLBACK_LOOPS,
  GESTURE_CLIPS,
  IDLE_STAGES,
  LISTEN_CLIP,
  MOMENT_CLIPS,
  SCENE_CLIPS,
  SILENT_GESTURES,
  TALK_LOOP,
} from "./gestures";
import { createWorkGestures, WORK_CLIPS, WORK_GESTURE_GAP_MS, WORK_LOOPS } from "./workGestures";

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
  it("is the 50 the owner counted", () => {
    expect(shipped).toHaveLength(50);
  });

  it.each(shipped)("%s has a moment to play in, and a sound when it plays as a gesture", (clip) => {
    const played = followsWork.has(clip) || byMoment.has(clip) || byIdle.has(clip) || clip === LISTEN_CLIP;
    expect(played || clip === TALK_LOOP || SILENT_GESTURES.has(clip)).toBe(true);
    if (GESTURE_CLIPS.has(clip)) expect(CLIP_SOUNDS[clip]).toBeDefined();
  });

  it("leaves only those with no part in an agent's work out of following it", () => {
    // Coming and going, laughing at a joke, standing about, listening, talking and the laptop's
    // coming out and going away: moments of their own.
    expect(shipped.filter((clip) => !followsWork.has(clip)).sort()).toEqual([
      "bored",
      "idle_breathe",
      "idle_relaxed",
      "laptop_put_away",
      "laptop_take_out",
      "laugh_big",
      "laugh_small",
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
      // The standing thinking clips: no longer the loop of a kind of work (the pack's are), still
      // the thinking loop when no kind of work has its own (vrmClips.ts `rotationPool`).
      "thinking",
      "thinking_left_hand",
      "waiting",
      "walk_in_from_left",
      "walk_in_from_right",
    ]);
  });

  it("gives every pack clip that sits or holds something its props, and a loop for each kind of work", () => {
    for (const clip of SCENE_CLIPS) expect(shipped).toContain(clip);
    for (const clip of Object.values(WORK_LOOPS)) expect(SCENE_CLIPS.has(clip!)).toBe(true);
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
    expect(pick("long_work_done", 4)).toBe("cheer_jump");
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
    expect(WORK_LOOPS.testing).toBe("floor_laptop");
    expect(WORK_LOOPS.web).toBe("phone_scroll");
    expect(WORK_LOOPS.queued).toBe("floor_hug_knees");
  });
});
