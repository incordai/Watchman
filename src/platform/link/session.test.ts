// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { importLinkKey, open as openSealed, seal as sealRaw, type LinkKey } from "./seal";
import { LinkSession, ResponseAssembler, SessionError } from "./session";

const key = () => importLinkKey(globalThis.crypto.getRandomValues(new Uint8Array(32)));
const enc = new TextEncoder();
const dec = new TextDecoder();

/** What the engine side would send: sealed `{v, sid, dir, seq, ...}`. */
const fromEngine = (link: LinkKey, fields: Record<string, unknown>) =>
  sealRaw(link, enc.encode(JSON.stringify({ v: 1, dir: "e2p", ...fields })));

describe("a sealed link session", () => {
  it("numbers what the phone sends, marked toward the engine, under its own sid", async () => {
    const link = await key();
    const session = new LinkSession(link, "s1");
    const a = JSON.parse(dec.decode(await openSealed(link, await session.seal({ k: "req", id: "1", target: "desktop", method: "notes.list", params: {} }))));
    const b = JSON.parse(dec.decode(await openSealed(link, await session.seal({ k: "req", id: "2", target: "desktop", method: "notes.list", params: {} }))));
    expect([a.v, a.sid, a.dir, a.seq, b.seq]).toEqual([1, "s1", "p2e", 1, 2]);
  });

  it("accepts the engine's frames in order and strips the envelope fields", async () => {
    const link = await key();
    const session = new LinkSession(link, "s1");
    const msg = await session.open(await fromEngine(link, { sid: "s1", seq: 1, k: "res", id: "1", ok: true, result: [] }));
    expect(msg).toEqual({ k: "res", id: "1", ok: true, result: [] });
    await expect(session.open(await fromEngine(link, { sid: "s1", seq: 2, k: "res", id: "2", ok: true }))).resolves.toBeTruthy();
  });

  it("takes frames that arrive together in their order, though a big first one decrypts last", async () => {
    const link = await key();
    const session = new LinkSession(link, "s1");
    const big = "x".repeat(4 * 1024 * 1024);
    const frames = [await fromEngine(link, { sid: "s1", seq: 1, k: "res", id: "big", ok: true, result: big })];
    for (let seq = 2; seq <= 12; seq += 1) {
      frames.push(await fromEngine(link, { sid: "s1", seq, k: "res", id: String(seq), ok: true }));
    }
    // All opened at once, as the relay client does when frames arrive back to back.
    const opened = await Promise.all(frames.map((frame) => session.open(frame)));
    expect(opened.map((message) => (message as { id: string }).id)).toEqual(["big", ...Array.from({ length: 11 }, (_, i) => String(i + 2))]);
  });

  it("hands back messages sealed at once in their order, so they go out in seq order", async () => {
    const link = await key();
    const session = new LinkSession(link, "s1");
    const big = "x".repeat(4 * 1024 * 1024);
    // The relay client sends each frame as soon as its seal is done
    // (`relayClient.ts` request): the order they finish is the order sent.
    const sent: string[] = [];
    const done: Promise<void>[] = [];
    const finished: string[] = [];
    for (const [id, params] of [["big", { body: big }], ["small", {}]] as const) {
      const sealed = session.seal({ k: "req", id, target: "desktop", method: "notes.upsert", params });
      done.push(sealed.then((b) => void (finished.push(id), sent.push(b))));
    }
    await Promise.all(done);
    expect(finished).toEqual(["big", "small"]);
    const sentSeqs = await Promise.all(sent.map(async (b) => JSON.parse(dec.decode(await openSealed(link, b))).seq));
    expect(sentSeqs).toEqual([1, 2]);
  });

  it("refuses a replayed frame, a frame from another session, and one sent the wrong way", async () => {
    const link = await key();
    const session = new LinkSession(link, "s1");
    const first = await fromEngine(link, { sid: "s1", seq: 1, k: "res", id: "1", ok: true });
    await session.open(first);
    await expect(session.open(first)).rejects.toBeInstanceOf(SessionError);
    await expect(session.open(await fromEngine(link, { sid: "s1", seq: 1, k: "res", id: "9", ok: true }))).rejects.toThrow("replayed");
    await expect(session.open(await fromEngine(link, { sid: "s2", seq: 5, k: "res", id: "1", ok: true }))).rejects.toThrow("another session");
    await expect(
      session.open(await sealRaw(link, enc.encode(JSON.stringify({ v: 1, sid: "s1", dir: "p2e", seq: 9, k: "res", id: "1" })))),
    ).rejects.toThrow("wrong way");
  });
});

describe("a response in parts", () => {
  it("joins the parts' bodies, with status and headers from the first", () => {
    const parts = new ResponseAssembler();
    expect(parts.add({ k: "res", id: "r", part: 0, last: false, status: 200, headers: { "content-type": "text/plain" }, body: "hel", enc: "utf8" })).toBeNull();
    const done = parts.add({ k: "res", id: "r", part: 1, last: true, body: btoa("lo"), enc: "b64" });
    expect(done?.status).toBe(200);
    expect(done?.headers).toEqual({ "content-type": "text/plain" });
    expect(dec.decode(done!.body)).toBe("hello");
  });

  it("treats a response with no part number as whole", () => {
    const done = new ResponseAssembler().add({ k: "res", id: "r", ok: true, result: { a: 1 } });
    expect(done?.result).toEqual({ a: 1 });
  });

  it("refuses a part out of order", () => {
    const parts = new ResponseAssembler();
    parts.add({ k: "res", id: "r", part: 0, last: false, body: "a" });
    expect(() => parts.add({ k: "res", id: "r", part: 2, last: true, body: "c" })).toThrow("out of order");
  });
});
