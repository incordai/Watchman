// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Block, Session } from "../model/session";
import { keepLoadedOlder, withOlderBlocks } from "./sessionStore";

const block = (id: string) => ({ id, role: "assistant", kind: "text", text: id }) as unknown as Block;
const session = (ids: string[], olderBlocks?: number) =>
  ({ id: "s", blocks: ids.map(block), ...(olderBlocks ? { olderBlocks } : {}) }) as unknown as Session;
const ids = (s: Session) => s.blocks.map((b) => b.id);

describe("a large session on the phone, newest first", () => {
  it("Show older puts the page in front and counts down what is left", () => {
    const next = withOlderBlocks(session(["c", "d"], 2), { blocks: [block("b")], olderBlocks: 1 });
    expect(ids(next)).toEqual(["b", "c", "d"]);
    expect(next.olderBlocks).toBe(1);
  });

  it("the last page leaves no count, so the button goes", () => {
    const next = withOlderBlocks(session(["b"], 1), { blocks: [block("a")], olderBlocks: 0 });
    expect(ids(next)).toEqual(["a", "b"]);
    expect("olderBlocks" in next).toBe(false);
  });

  it("a block the phone already holds is not doubled", () => {
    const next = withOlderBlocks(session(["b", "c"], 2), { blocks: [block("a"), block("b")], olderBlocks: 0 });
    expect(ids(next)).toEqual(["a", "b", "c"]);
  });

  it("the desktop's newer copy keeps the older pages the phone loaded", () => {
    // The phone loaded back to "b" (one left); the desktop's copy starts at "c" and adds "e".
    const held = session(["b", "c", "d"], 1);
    const copy = session(["c", "d", "e"], 2);
    const next = keepLoadedOlder(held, copy);
    expect(ids(next)).toEqual(["b", "c", "d", "e"]);
    expect(next.olderBlocks).toBe(1);
  });

  it("a copy that does not line up with what the phone holds is taken as it is", () => {
    const copy = session(["x", "y"], 5);
    expect(keepLoadedOlder(session(["b", "c"], 1), copy)).toBe(copy);
    const whole = session(["a", "b"]);
    expect(keepLoadedOlder(session(["a"], 0), whole)).toBe(whole);
  });
});
