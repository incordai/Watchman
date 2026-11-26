// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentPhase,
  agentPhaseHeld,
  noteAgentEvent,
  resetAgentActivityForTests,
  setAgentBusy,
  subscribeAgentPhase,
} from "./agentActivity";
import { clipRotation, type ScoredClip } from "./avatar";

/*
 * THE CHARACTER SITS WHILE THE AGENT WORKS (the owner watched it stand through a whole turn,
 * 2026-11-12): Claude's tools last a second or two, so with none out `agentPhase()` was null and
 * the rotation played its standing clips. The phase the last tool showed is held until another
 * tool shows its own or the turn ends, and a change of it picks a new clip at once.
 */

afterEach(() => {
  vi.useRealTimers();
  resetAgentActivityForTests();
});

const start = (callId: string, title: string, kind: string) => noteAgentEvent({ type: "tool.started", callId, title, kind });
const end = (callId: string) => noteAgentEvent({ type: "tool.updated", callId, status: "completed" });

describe("the phase the character works by", () => {
  it("is kept after the tool ends, while the agent thinks between two tools", () => {
    setAgentBusy(true);
    start("c1", "Edit src/a.ts", "edit");
    expect(agentPhaseHeld()).toBe("editing");
    end("c1");
    expect(agentPhase()).toBeNull();
    expect(agentPhaseHeld()).toBe("editing");
    noteAgentEvent({ type: "reasoning.delta", text: "Let me look at the tests." });
    expect(agentPhaseHeld()).toBe("editing");
  });

  it("follows the next tool, and keeps the last phase through a tool it cannot tell", () => {
    setAgentBusy(true);
    start("c1", "Edit src/a.ts", "edit");
    end("c1");
    start("c2", "npm test", "shell");
    expect(agentPhaseHeld()).toBe("testing");
    end("c2");
    start("c3", "something unnamed", "mystery");
    end("c3");
    expect(agentPhaseHeld()).toBe("testing");
  });

  it("ends with the turn, and while the agent waits for the owner", () => {
    setAgentBusy(true);
    start("c1", "Edit src/a.ts", "edit");
    end("c1");
    noteAgentEvent({ type: "approval.requested", requestId: 9, title: "rm", kind: "shell" });
    expect(agentPhaseHeld()).toBeNull();
    noteAgentEvent({ type: "approval.resolved", requestId: 9, decision: "allow" });
    expect(agentPhaseHeld()).toBe("editing");
    setAgentBusy(false);
    expect(agentPhaseHeld()).toBeNull();
    setAgentBusy(true);
    expect(agentPhaseHeld()).toBeNull();
  });

  it("is told to listeners only when it changes", () => {
    const heard = vi.fn();
    const stop = subscribeAgentPhase(heard);
    setAgentBusy(true);
    start("c1", "Edit src/a.ts", "edit");
    expect(heard).toHaveBeenCalledTimes(1);
    end("c1");
    expect(heard).toHaveBeenCalledTimes(1);
    start("c2", "Read src/b.ts", "read");
    expect(heard).toHaveBeenCalledTimes(2);
    setAgentBusy(false);
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
    setAgentBusy(true);
    start("c3", "Edit x", "edit");
    expect(heard).toHaveBeenCalledTimes(3);
  });
});

describe("the rotation moves on when the phase does", () => {
  const clips: ScoredClip[] = [
    { path: "/c/desk_typing.vrma", motion: 1 },
    { path: "/c/laptop_read_stand.vrma", motion: 1 },
  ];

  /** A rotation whose pool is the one clip the phase names: one clip, so no timer runs. */
  function phaseRotation() {
    const played: string[] = [];
    const rotation = clipRotation({
      clips: () => {
        const phase = agentPhaseHeld();
        const wanted = phase === "testing" ? "laptop_read_stand" : phase === "editing" ? "desk_typing" : "";
        return clips.filter((clip) => clip.path.includes(wanted) && wanted);
      },
      key: (role) => (role === "thinking" ? (agentPhaseHeld() ?? "") : ""),
      play: (path) => played.push(path),
    });
    return { rotation, played };
  }

  it("plays the clip of the new phase at once, though a pool of one clip has no timer", () => {
    vi.useFakeTimers();
    setAgentBusy(true);
    start("c1", "Edit src/a.ts", "edit");
    const { rotation, played } = phaseRotation();
    rotation.setRole("thinking");
    expect(played).toEqual(["/c/desk_typing.vrma"]);
    vi.advanceTimersByTime(60_000);
    expect(played).toHaveLength(1);

    end("c1");
    rotation.recheck();
    expect(played).toHaveLength(1);
    start("c2", "npm test", "shell");
    rotation.recheck();
    expect(played).toEqual(["/c/desk_typing.vrma", "/c/laptop_read_stand.vrma"]);
    rotation.stop();
  });

  it("does nothing when the phase is the same, in another pose, or after the rotation stopped", () => {
    setAgentBusy(true);
    const { rotation, played } = phaseRotation();
    rotation.recheck();
    expect(played).toEqual([]);
    start("c1", "Edit src/a.ts", "edit");
    rotation.setRole("listening");
    expect(played).toHaveLength(1);
    start("c2", "npm test", "shell");
    rotation.recheck();
    expect(played).toHaveLength(1);
    rotation.stop();
    rotation.recheck();
    expect(played).toHaveLength(1);
  });
});
