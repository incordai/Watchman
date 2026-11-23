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

import { resetEngineLaneForTests, synthesize, synthesizeStream } from "./engineSpeech";

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const texts = () => sent.map((held) => (JSON.parse(held.body) as { text: string }).text);
const wav = () => new Response(new ArrayBuffer(8), { status: 200 });

afterEach(() => {
  sent.length = 0;
  resetEngineLaneForTests();
});

describe("the engine's speech requests", () => {
  // Fails if several sentences go to the engine at once again.
  it("go one at a time: the next is sent only when the last has come back", async () => {
    const first = synthesize("One.", "af_heart");
    const second = synthesize("Two.", "af_heart");
    const third = synthesize("Three.", "af_heart");
    await settle();
    expect(texts()).toEqual(["One."]);
    sent[0]!.resolve(wav());
    await first;
    await settle();
    expect(texts()).toEqual(["One.", "Two."]);
    sent[1]!.resolve(wav());
    await second;
    await settle();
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
    await settle();
    sent[0]!.resolve(new Response(body, { status: 200 }));
    const after = synthesize("After it.", "af_heart");
    await settle();
    expect(pieces).toEqual([2]);
    expect(texts()).toEqual(["A streamed line."]);
    finish();
    await streaming;
    await settle();
    expect(texts()).toEqual(["A streamed line.", "After it."]);
    sent[1]!.resolve(wav());
    await after;
  });
});
