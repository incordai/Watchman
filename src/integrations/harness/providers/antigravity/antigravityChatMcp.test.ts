// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

/*
 * A CHAT PAGE AGY REPLY RUNS IN AGY'S OWN HOME, WHERE ITS SIGN-IN IS.
 *
 * SPEC CHANGED (the owner on the Mac, 2026-11-17: "it says auth fail when in terminal it's working"). Running the
 * reply in a home of its own (chat_board.rs chat_agy_home) cost agy its login there: its print mode's silent sign-in
 * failed ("not logged in and no controlling terminal") while the same agy in the real home signed in. The chat's MCP
 * set needs no home of its own: agy refuses every MCP tool not on its own allow list, which the engine writes with the
 * chat's servers (memory, the news sources, the board), so the reply still reaches exactly those.
 */
const invoked: Array<[string, unknown]> = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: unknown) => {
    invoked.push([command, args]);
    return true;
  },
}));
const spawned: unknown[][] = [];
let onLine: ((line: string) => void) | undefined;
const SUCCESS = '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"ok","num_turns":1}}';
vi.mock("../../core/child", () => ({
  resolveAgyCliBinary: async () => ({ path: "/fake/agy" }),
  execChild: async () => "",
  spawnChild: async (...args: unknown[]) => {
    spawned.push(args);
  },
  watchChild: (_id: string, line: (value: string) => void) => {
    onLine = line;
  },
  writeChild: async () => {
    onLine?.(SUCCESS);
  },
  killChild: async () => undefined,
  unwatchChild: () => undefined,
}));
vi.mock("../../../../shared/appLog", () => ({ appLog: () => undefined }));

const { runAntigravityTextPrompt } = await import("./antigravityText");

describe("a Chat page agy reply", () => {
  // Fails if the reply is moved to a home of its own, where agy is not signed in.
  it("runs in agy's own home, where its sign-in is", async () => {
    invoked.length = 0;
    spawned.length = 0;
    expect(await runAntigravityTextPrompt({ cwd: "/chat", prompt: "hi", explain: true, research: true })).toBe("ok");
    expect(invoked).toEqual([]);
    expect(spawned[0]?.[6]).toEqual({});
  });

  // Watchman's own helpers (titles, commit messages) run the same way.
  it("runs every other agy reply the same way", async () => {
    invoked.length = 0;
    spawned.length = 0;
    await runAntigravityTextPrompt({ cwd: "/chat", prompt: "title this" });
    expect(invoked).toEqual([]);
    expect(spawned[0]?.[6]).toEqual({});
  });
});
