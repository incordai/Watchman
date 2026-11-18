// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_SETTINGS_CHANGE_EVENT,
  HEARTBEAT_CHOICES,
  HEARTBEAT_DEFAULT_MINUTES,
  heartbeatLabel,
  loadHeartbeatMinutes,
  loadQuestionPopups,
  loadRoadmapContinuation,
  saveHeartbeatMinutes,
  saveQuestionPopups,
  saveRoadmapContinuation,
  subscribeAgentSettings,
} from "./agentSettings";

/* Settings › Agents, the desktop's own switches (the owner, 2026-11-15). Each case names what breaks it. */

afterEach(() => localStorage.clear());

describe("the heartbeat's interval", () => {
  // Fails if the default is not ten minutes, or a value the owner picked is not kept.
  it("is ten minutes until the owner picks another, and keeps what they pick", () => {
    expect(HEARTBEAT_DEFAULT_MINUTES).toBe(10);
    expect(loadHeartbeatMinutes()).toBe(10);
    expect(HEARTBEAT_CHOICES).toContain(10);
    saveHeartbeatMinutes(30);
    expect(loadHeartbeatMinutes()).toBe(30);
    saveHeartbeatMinutes(0);
    expect(loadHeartbeatMinutes()).toBe(0);
  });

  // Fails if a broken stored value or a write past a day is taken as the interval.
  it("reads a broken value as the default and refuses one past a day", () => {
    localStorage.setItem("watchman.heartbeatMinutes", "soon");
    expect(loadHeartbeatMinutes()).toBe(10);
    localStorage.setItem("watchman.heartbeatMinutes", "99999");
    expect(loadHeartbeatMinutes()).toBe(10);
    saveHeartbeatMinutes(20);
    saveHeartbeatMinutes(-5);
    saveHeartbeatMinutes(5000);
    expect(loadHeartbeatMinutes()).toBe(20);
  });

  // Fails if the page names an interval wrongly.
  it("is named in words", () => {
    expect([0, 1, 10, 60].map(heartbeatLabel)).toEqual(["Off", "1 minute", "10 minutes", "1 hour"]);
  });
});

describe("roadmap continuation and question popups", () => {
  // Fails if either starts off, or turning one off is not kept.
  it("are on until the owner turns them off", () => {
    expect([loadRoadmapContinuation(), loadQuestionPopups()]).toEqual([true, true]);
    saveRoadmapContinuation(false);
    saveQuestionPopups(false);
    expect([loadRoadmapContinuation(), loadQuestionPopups()]).toEqual([false, false]);
  });

  // Fails if the workspace is not told of a change (the heartbeat's timer and the popups follow it at once).
  it("say every change on the window", () => {
    const heard = vi.fn();
    const stop = subscribeAgentSettings(heard);
    saveQuestionPopups(false);
    saveRoadmapContinuation(true);
    saveHeartbeatMinutes(15);
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
    window.dispatchEvent(new Event(AGENT_SETTINGS_CHANGE_EVENT));
    expect(heard).toHaveBeenCalledTimes(3);
  });
});
