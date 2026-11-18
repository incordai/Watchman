// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { base64ToBytes, base64UrlToBytes, bytesToBase64, importLinkKey, open, OpenError, seal } from "./seal";

/*
 * A known answer from an independent AES-256-GCM (a reference implementation,
 * not this file): key 00..1f, nonce 64..6f, the "ISL2" ++ key_id header as
 * associated data, exactly as `Inmem/src/sync/p2p/seal.rs` seals.
 */
const VECTOR = {
  key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  nonceHex: "6465666768696a6b6c6d6e6f",
  keyIdHex: "630dcd2966c43366",
  plaintext: '{"k":"req","id":"1","target":"engine","method":"GET","path":"/v1/owner/pending"}',
  sealed:
    "SVNMMmMNzSlmxDNmZGVmZ2hpamtsbW5vMzm1REPLJPtPQHPKswFIx2DzJCapGJIAwLTYasGBwCbzgC6lbj65aZiHEFCZYPDtXB7MxQxoMUmOmY7sza7TuyfjrGCzORR17gGJKn/tE5skC3cDUZVzr89QtHUstZDL",
};

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string) => new Uint8Array(text.match(/../g)!.map((h) => parseInt(h, 16)));
const utf8 = new TextEncoder();
const text = new TextDecoder();

describe("the link seal, as the engine seals", () => {
  it("names the key with the first 8 bytes of its SHA-256", async () => {
    const link = await importLinkKey(base64ToBytes(VECTOR.key));
    expect(hex(link.id)).toBe(VECTOR.keyIdHex);
  });

  it("seals to the reference envelope byte for byte, header bound as associated data", async () => {
    const link = await importLinkKey(base64ToBytes(VECTOR.key));
    expect(await seal(link, utf8.encode(VECTOR.plaintext), fromHex(VECTOR.nonceHex))).toBe(VECTOR.sealed);
  });

  it("opens the reference envelope", async () => {
    const link = await importLinkKey(base64ToBytes(VECTOR.key));
    expect(text.decode(await open(link, VECTOR.sealed))).toBe(VECTOR.plaintext);
  });

  it("opens a frame the engine itself sealed (`link::payload` an_engine_sealed_frame_round_trips)", async () => {
    // Sealed by the engine's own seal() with a random nonce: the two
    // implementations agree, not only this one with a reference.
    const link = await importLinkKey(base64ToBytes(VECTOR.key));
    const sealed =
      "SVNMMmMNzSlmxDNm9XDzBux9Vefqc7EFC9TYW/CaU9kUvNktM8SWS0DK59rSx9b222p7gaNSM/kWuO1FaWGbhDaMzBkuYwqzL9w/ETrqf2X5Iz36Hcob2gTuubYDAsiJM6F+So3sXOzchqabJEeJ0+OT2fmsucgPrxAeKNlN0i3w8zLR";
    expect(JSON.parse(text.decode(await open(link, sealed)))).toEqual({
      k: "res",
      id: "1",
      part: 0,
      last: true,
      status: 200,
      headers: {},
      body: "[]",
      enc: "utf8",
    });
  });

  it("uses a fresh nonce each time and still opens", async () => {
    const link = await importLinkKey(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    const a = await seal(link, utf8.encode("same"));
    const b = await seal(link, utf8.encode("same"));
    expect(a).not.toBe(b);
    expect(text.decode(await open(link, a))).toBe("same");
  });

  it("refuses an edited header, a tampered body, and another key's frame", async () => {
    const link = await importLinkKey(base64ToBytes(VECTOR.key));
    const raw = base64ToBytes(VECTOR.sealed);

    const body = raw.slice();
    body[body.length - 1] ^= 1;
    await expect(open(link, bytesToBase64(body))).rejects.toMatchObject({ kind: "bad" });

    const head = raw.slice();
    head[0] ^= 1; // not "ISL2" any more
    await expect(open(link, bytesToBase64(head))).rejects.toMatchObject({ kind: "bad" });

    const other = await importLinkKey(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    await expect(open(other, VECTOR.sealed)).rejects.toBeInstanceOf(OpenError);
    await expect(open(other, VECTOR.sealed)).rejects.toMatchObject({ kind: "unknown-key" });
  });

  it("reads the pairing link's base64url key as the same 32 bytes", () => {
    const url = VECTOR.key.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(base64UrlToBytes(url)).toEqual(base64ToBytes(VECTOR.key));
  });

  it("refuses a key that is not 32 bytes", async () => {
    await expect(importLinkKey(new Uint8Array(16))).rejects.toThrow("32 bytes");
  });
});
