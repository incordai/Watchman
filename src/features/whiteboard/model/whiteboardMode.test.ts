// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Whiteboard mode (the owner, 2026-11-17: "whatever we ask is shown only on the whiteboard"): a per-chat switch, kept
// across runs, and one instruction block that every agent gets the same.
import { describe, expect, it, vi } from "vitest";
import {
  createWhiteboardModeStore,
  pageChat,
  sessionChat,
  WHITEBOARD_MODE_KEY,
  WHITEBOARD_MODE_ORIGIN,
  whiteboardModeInstructions,
  whiteboardTurnBlock,
  type KeyValueStorage,
} from "./whiteboardMode";

function memoryStorage(seed: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (key) => (key in data ? data[key]! : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe("the Whiteboard mode switch", () => {
  it("is per chat: a project chat and a Chat page chat are separate, and off until turned on", () => {
    const store = createWhiteboardModeStore(memoryStorage());
    expect(store.isOn(sessionChat("s1"))).toBe(false);
    store.set(sessionChat("s1"), true);
    expect(store.isOn(sessionChat("s1"))).toBe(true);
    expect(store.isOn(sessionChat("s2"))).toBe(false);
    expect(store.isOn(pageChat("s1"))).toBe(false);
    store.set(sessionChat("s1"), false);
    expect(store.isOn(sessionChat("s1"))).toBe(false);
  });

  it("is kept across runs, and a broken saved value reads as all off", () => {
    const storage = memoryStorage();
    createWhiteboardModeStore(storage).set(pageChat("c7"), true);
    expect(JSON.parse(storage.data[WHITEBOARD_MODE_KEY]!)).toEqual(["chat:c7"]);
    expect(createWhiteboardModeStore(storage).isOn(pageChat("c7"))).toBe(true);
    expect(createWhiteboardModeStore(memoryStorage({ [WHITEBOARD_MODE_KEY]: "{not json" })).isOn(pageChat("c7"))).toBe(false);
    expect(createWhiteboardModeStore(memoryStorage({ [WHITEBOARD_MODE_KEY]: "[1, \"chat:x\"]" })).isOn(pageChat("x"))).toBe(true);
  });

  it("keeps working when storage cannot be read or written", () => {
    const store = createWhiteboardModeStore({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    store.set(sessionChat("s1"), true);
    expect(store.isOn(sessionChat("s1"))).toBe(true);
  });

  it("tells its listeners of a change, once, and not of a set that changes nothing", () => {
    const store = createWhiteboardModeStore(memoryStorage());
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    store.set(sessionChat("s1"), true);
    store.set(sessionChat("s1"), true);
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    store.set(sessionChat("s1"), false);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("keeps only the newest chats that have it on", () => {
    const store = createWhiteboardModeStore(memoryStorage());
    for (let n = 0; n < 250; n++) store.set(sessionChat(`s${n}`), true);
    expect(store.isOn(sessionChat("s249"))).toBe(true);
    expect(store.isOn(sessionChat("s0"))).toBe(false);
  });
});

describe("a project chat's turn", () => {
  it("carries the block when its chat is in Whiteboard mode, and not for a raw command or another chat", () => {
    const store = createWhiteboardModeStore(memoryStorage());
    store.set(sessionChat("s1"), true);
    expect(whiteboardTurnBlock(store, "s1", false)).toBe(`\n\n${whiteboardModeInstructions()}`);
    expect(whiteboardTurnBlock(store, "s1", true)).toBe("");
    expect(whiteboardTurnBlock(store, "s2", false)).toBe("");
  });
});

describe("what the agent is told", () => {
  it("is the same block for every agent: the board tools, a narration, and a short spoken reply", () => {
    const text = whiteboardModeInstructions();
    expect(text).toMatch(/^<watchman_whiteboard_mode>\n[\s\S]*\n<\/watchman_whiteboard_mode>$/);
    for (const tool of [
      "open_board", "check_math", "draw_math", "draw_plot", "draw_chart", "draw_geometry", "draw_molecule", "draw_chart3d", "write_answer",
      "draw_timeline", "draw_cycle", "draw_parts", "draw_circuit", "draw_map", "draw_music", "board_index", "replace=PREFIX", "edit_items",
    ]) {
      expect(text).toContain(tool);
    }
    expect(text).toMatch(/\bsay\b/);
    expect(text).toMatch(/spoken summary/);
    expect(text).not.toMatch(/Claude|Codex|Gemini|Antigravity|\bagy\b/);
    expect(WHITEBOARD_MODE_ORIGIN).toBe("automated:whiteboard_mode");
  });
});
