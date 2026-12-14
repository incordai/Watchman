// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * ONE SENTENCE AT A TIME TO THE ENGINE (the owner's Mac, 2026-11-23: `speech.engine_failed ... the memory engine didn't
 * answer within 30 s` while an orchestration run shared the GPU). Opening hands-free made every acknowledgement line ahead
 * at once (nine lines, twice: with and without the name), so a reply's first sentence queued behind them in the engine and
 * timed out. Now this window sends the engine one speech request at a time, a sentence to say now before any line made
 * ahead, and its 30 s starts only when it is sent.
 */

type Held = { path: string; body: string; resolve: (response: Response) => void; reject: (error: unknown) => void };
const sent: Held[] = [];
vi.mock("../../memory/model/memoryEngine", () => ({
  fetchEngine: (path: string, init: { body: string }) =>
    new Promise<Response>((resolve, reject) => sent.push({ path, body: init.body, resolve, reject })),
  engineJson: vi.fn(),
}));

const logged: string[] = [];
vi.mock("../../../shared/appLog", () => ({ appLog: (event: string, detail: string) => logged.push(`${event} ${detail}`) }));

import { LANE_HOLD_MS, resetEngineLaneForTests, synthesize, synthesizeStream } from "./engineSpeech";

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const texts = () => sent.map((held) => (JSON.parse(held.body) as { text: string }).text);
const wav = () => new Response(new ArrayBuffer(8), { status: 200 });

afterEach(() => {
  vi.useRealTimers();
  sent.length = 0;
  logged.length = 0;
  resetEngineLaneForTests();
});

/*
 * NO CALLER CAN HOLD THE LANE FOR GOOD (the review, 2026-11-23): a streamed sentence whose caller stops pulling, without
 * ending it, would keep every later sentence waiting. A turn whose holder has not pulled for `LANE_HOLD_MS` is let go.
 */
describe("a turn its holder stopped pulling", () => {
  // Fails if a stream started and then dropped (no return()) keeps the next sentence from being sent.
  it("is let go within the limit, logged once, and the next sentence to say now is sent", async () => {
    vi.useFakeTimers();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0, 0, 0, 0]));
        controller.enqueue(new Uint8Array([0, 0, 0, 0]));
      },
    });
    const dropped = synthesizeStream("A line nobody finished.", "af_heart");
    const first = dropped.next();
    const second = synthesize("Second active slot.", "af_heart");
    await vi.advanceTimersByTimeAsync(0);
    sent[0]!.resolve(new Response(body, { status: 200 }));
    expect((await first).value?.length).toBe(2);
    // Both parallel "now" slots are occupied; the caller drops the stream here (no next(), no return()).
    const next = synthesize("The next sentence.", "af_heart");
    await vi.advanceTimersByTimeAsync(LANE_HOLD_MS - 1);
    expect(texts()).toEqual(["A line nobody finished.", "Second active slot."]);
    await vi.advanceTimersByTimeAsync(1);
    expect(texts()).toEqual(["A line nobody finished.", "Second active slot.", "The next sentence."]);
    expect(logged.filter((line) => line.startsWith("speech.engine_lane "))).toHaveLength(1);
    sent[1]!.resolve(wav());
    sent[2]!.resolve(wav());
    await Promise.all([second, next]);
  });

  it("is kept while its holder goes on pulling, however long the whole sentence takes", async () => {
    vi.useFakeTimers();
    let push!: (bytes: Uint8Array) => void;
    let close!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (bytes) => controller.enqueue(bytes);
        close = () => controller.close();
      },
    });
    const pieces: number[] = [];
    const reading = (async () => {
      for await (const samples of synthesizeStream("A long streamed line.", "af_heart")) pieces.push(samples.length);
    })();
    const second = synthesize("Second slot.", "af_heart");
    await vi.advanceTimersByTimeAsync(0);
    sent[0]!.resolve(new Response(body, { status: 200 }));
    const after = synthesize("After it.", "af_heart");
    // A piece every 20 s, for a minute: past the limit in all, never past it between pulls.
    for (let i = 0; i < 3; i++) {
      push(new Uint8Array([0, 0]));
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(texts()).toEqual(["A long streamed line.", "Second slot."]);
    close();
    await reading;
    await vi.advanceTimersByTimeAsync(0);
    expect(pieces).toEqual([1, 1, 1]);
    expect(texts()).toEqual(["A long streamed line.", "Second slot.", "After it."]);
    expect(logged).toEqual([]);
    sent[1]!.resolve(wav());
    sent[2]!.resolve(wav());
    await Promise.all([second, after]);
  });
});

describe("the engine's speech requests", () => {
  // Fails if more than 2 parallel "now" sentences go to the engine at once.
  it("runs up to 2 parallel now requests and queues the third until a slot finishes", async () => {
    const first = synthesize("One.", "af_heart");
    const second = synthesize("Two.", "af_heart");
    const third = synthesize("Three.", "af_heart");
    await settle();
    expect(texts()).toEqual(["One.", "Two."]);
    sent[0]!.resolve(wav());
    await first;
    await settle();
    expect(texts()).toEqual(["One.", "Two.", "Three."]);
    sent[1]!.resolve(wav());
    await second;
    sent[2]!.resolve(wav());
    await third;
    expect(texts()).toEqual(["One.", "Two.", "Three."]);
  });

  // Fails if a reply's sentence waits behind lines made ahead (the acknowledgements, warmed as hands-free opens).
  it("put a sentence to say now before every line made ahead", async () => {
    const ahead = ["Okay, let me find that for you.", "Sure, give me a moment.", "On it. Let me look into that."].map((text) =>
      synthesize(text, "af_heart", undefined, 1, "ahead"),
    );
    await settle();
    const now = synthesize("The build passed.", "af_heart");
    sent[0]!.resolve(wav());
    await settle();
    expect(texts()).toEqual(["Okay, let me find that for you.", "The build passed."]);
    sent[1]!.resolve(wav());
    await now;
    await settle();
    expect(texts().slice(2)).toEqual(["Sure, give me a moment."]);
    sent[2]!.resolve(wav());
    await settle();
    sent[3]!.resolve(wav());
    await Promise.all(ahead);
  });

  it("free the turn when one fails, so the next still goes", async () => {
    const failed = synthesize("Broken.", "af_heart");
    const next = synthesize("Next.", "af_heart");
    await settle();
    sent[0]!.reject(new Error("the memory engine didn't answer within 30 s"));
    await expect(failed).rejects.toThrow("30 s");
    await settle();
    expect(texts()).toEqual(["Broken.", "Next."]);
    sent[1]!.resolve(wav());
    await next;
  });

  it("hold the turn through a streamed sentence until its last piece has arrived", async () => {
    let finish!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0, 0, 0, 0]));
        finish = () => controller.close();
      },
    });
    const pieces: number[] = [];
    const streaming = (async () => {
      for await (const samples of synthesizeStream("A streamed line.", "af_heart")) pieces.push(samples.length);
    })();
    const second = synthesize("Second slot.", "af_heart");
    await settle();
    sent[0]!.resolve(new Response(body, { status: 200 }));
    const after = synthesize("After it.", "af_heart");
    await settle();
    expect(pieces).toEqual([2]);
    expect(texts()).toEqual(["A streamed line.", "Second slot."]);
    finish();
    await streaming;
    await settle();
    expect(texts()).toEqual(["A streamed line.", "Second slot.", "After it."]);
    sent[1]!.resolve(wav());
    sent[2]!.resolve(wav());
    await Promise.all([second, after]);
  });
});
