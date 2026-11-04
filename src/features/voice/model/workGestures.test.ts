import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { momentOfFinishedTool, noteAgentEvent, phaseOfTool, subscribeWorkMoments, type WorkMoment } from "./agentActivity";
import { CLIP_SOUNDS } from "./clipSounds";
import { FALLBACK_LOOPS, IDLE_STAGES, MOMENT_CLIPS } from "./gestures";
import { createWorkGestures, WORK_CLIPS, WORK_GESTURE_GAP_MS, WORK_LOOPS } from "./workGestures";

/** The clips Watchman ships, from the folder itself, so a new one can't be left out unnoticed. */
const shipped = readdirSync("src-tauri/resources/voice/clips")
  .filter((name) => name.endsWith(".vrma"))
  .map((name) => name.replace(/\.vrma$/, ""));

describe("every clip Watchman ships", () => {
  const followsWork = new Set([...Object.values(WORK_CLIPS).flat(), ...Object.values(WORK_LOOPS)]);
  const byMoment = new Set(Object.values(MOMENT_CLIPS).flat());
  const byIdle = new Set([...IDLE_STAGES.flatMap((stage) => stage.clips), ...FALLBACK_LOOPS]);

  it("is the 24 the owner counted", () => {
    expect(shipped).toHaveLength(24);
  });

  it.each(shipped)("%s has a moment to play in, and a sound", (clip) => {
    expect(followsWork.has(clip) || byMoment.has(clip) || byIdle.has(clip)).toBe(true);
    expect(CLIP_SOUNDS[clip]).toBeDefined();
  });

  it("leaves only those with no part in an agent's work out of following it", () => {
    // Coming and going, laughing at a joke and standing about: moments of their own.
    expect(shipped.filter((clip) => !followsWork.has(clip)).sort()).toEqual([
      "bored",
      "idle_relaxed",
      "laugh_big",
      "laugh_small",
      "walk_in_from_left",
      "walk_in_from_right",
    ]);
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
    expect(pick("long_work_done", 1)).toBe("victory");
    expect(pick("long_work_done", 2)).toBe("cheer_jump");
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
  it("fits the kind of work", () => {
    expect(WORK_LOOPS.reading).toBe("thinking");
    expect(WORK_LOOPS.editing).toBe("thinking_left_hand");
    expect(WORK_LOOPS.testing).toBe("waiting");
  });
});
