// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { backgroundCommandRows, noteCommandItem, type OpenCommands } from "./codexBackgroundJobs";
import type { HarnessEvent } from "../../core/types";

/*
 * A Codex command left running when its turn ends (the owner, 2026-11-15: the heartbeat sees every
 * agent's background jobs, not only Claude's). Codex keeps such a command's item in progress with the id
 * of its PTY process and sends the item completed when the process exits (openai/codex
 * `core/src/unified_exec/async_watcher.rs` `spawn_exit_watcher`). Each case names what breaks it.
 */

const item = (status: string, processId?: string) => ({
  item: { type: "commandExecution", id: "call-1", command: "npm test -- --watch", status, ...(processId ? { processId } : {}) },
});
const started: HarnessEvent[] = [{ type: "tool.started", callId: "call-1", title: "npm test -- --watch", kind: "execute", status: "in_progress" }];

describe("Codex background commands", () => {
  // Fails if a command still running with a process when the turn ends is not marked a background job.
  it("marks a command left running with its process as a background job when the turn ends", () => {
    const open: OpenCommands = new Map();
    noteCommandItem(open, "item/started", item("inProgress", "pty-7"), started);
    expect(backgroundCommandRows(open)).toEqual([
      { type: "tool.started", callId: "call-1", title: "npm test -- --watch", kind: "execute", status: "in_progress", background: true },
    ]);
  });

  // Fails if a command that ended, or one with no process of its own, is taken for a background job.
  it("lets go of a command once it ends, and never holds one with no process", () => {
    const open: OpenCommands = new Map();
    noteCommandItem(open, "item/started", item("inProgress", "pty-7"), started);
    noteCommandItem(open, "item/completed", item("completed", "pty-7"), []);
    expect(backgroundCommandRows(open)).toEqual([]);
    noteCommandItem(open, "item/started", item("inProgress"), started);
    expect(backgroundCommandRows(open)).toEqual([]);
    noteCommandItem(open, "item/started", { item: { type: "fileChange", id: "x", status: "inProgress", processId: "p" } }, []);
    expect(backgroundCommandRows(open)).toEqual([]);
  });
});
