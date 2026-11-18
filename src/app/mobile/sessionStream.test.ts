// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Block, Session } from "../../features/sessions/model/session";
import { mergeStreamed, readStreamed, streamTail } from "./sessionStream";

const block = (id: string, text = id, role = "assistant") => ({ id, role, text }) as unknown as Block;
const session = (blocks: Block[]) => ({ id: "s", blocks }) as unknown as Session;

describe("a running turn, streamed to the phone", () => {
  it("only the newest blocks go, each long text cut, the whole bounded", () => {
    const many = Array.from({ length: 20 }, (_, i) => block(`b${i}`));
    expect(streamTail(session(many)).map((b) => b.id)).toEqual(["b12", "b13", "b14", "b15", "b16", "b17", "b18", "b19"]);
    const long = streamTail(session([block("big", "x".repeat(100_000))]));
    expect(long[0]!.text.length).toBeLessThan(16_100);
    const heavy = Array.from({ length: 8 }, (_, i) => block(`h${i}`, "y".repeat(15_999)));
    const sent = streamTail(session(heavy));
    expect(JSON.stringify(sent).length).toBeLessThanOrEqual(192 * 1024);
    expect(sent.at(-1)!.id).toBe("h7");
  });

  it("the phone adds new blocks after what it holds and updates the ones that grew", () => {
    const held = session([block("a"), block("b", "partial")]);
    const next = mergeStreamed(held, [block("b", "partial and more"), block("c")]);
    expect(next.blocks.map((b) => [b.id, b.text])).toEqual([
      ["a", "a"],
      ["b", "partial and more"],
      ["c", "c"],
    ]);
    expect(held.blocks[1]!.text).toBe("partial");
  });

  it("nothing new keeps the same session, so nothing redraws", () => {
    const held = session([block("a"), block("b")]);
    expect(mergeStreamed(held, [block("b")])).toBe(held);
    expect(mergeStreamed(held, [])).toBe(held);
  });

  it("reads only well-formed announcements", () => {
    expect(readStreamed({ sessionId: "s", blocks: [block("a"), { nope: 1 }] })?.blocks.map((b) => b.id)).toEqual(["a"]);
    expect(readStreamed({ blocks: [] })).toBeNull();
    expect(readStreamed(null)).toBeNull();
  });

  it("carries the desktop's last request time for the phone's cache circle, when it is one", () => {
    expect(readStreamed({ sessionId: "s", blocks: [], cacheUsedAt: 1_700 })?.cacheUsedAt).toBe(1_700);
    expect(readStreamed({ sessionId: "s", blocks: [], cacheUsedAt: "soon" })).toEqual({ sessionId: "s", blocks: [] });
    expect(readStreamed({ sessionId: "s", blocks: [] })).toEqual({ sessionId: "s", blocks: [] });
  });
});
