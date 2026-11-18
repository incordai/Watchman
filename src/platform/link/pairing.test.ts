// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { importLinkKey, open as openSealed, seal } from "./seal";
import { PairingError, pairPhone, parsePairingLink, phoneSocketUrl } from "./pairing";

/** A key whose base64url spelling uses both `-` and `_`, which standard base64 spells `+` and `/`. */
const RAW = Uint8Array.from({ length: 32 }, (_, i) => (i % 2 === 0 ? 0xfb : 0xff));
const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fragment = (fields: Record<string, string>) => `#${new URLSearchParams(fields).toString()}`;
const good = { v: "1", a: "user 42/ü", c: "K7M2Q9XA", k: base64Url(RAW), e: "pc-01.home" };

function relay(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("reading a pairing link", () => {
  it("reads the account, code, engine and the key from base64url", () => {
    const link = parsePairingLink(fragment(good))!;
    expect([link.account, link.code, link.engine]).toEqual(["user 42/ü", "K7M2Q9XA", "pc-01.home"]);
    expect([...link.key]).toEqual([...RAW]);
  });

  it("is not a pairing link when the page was opened without one", () => {
    expect(parsePairingLink("")).toBeNull();
    expect(parsePairingLink("#/settings")).toBeNull();
  });

  it("refuses a link from another protocol version, or one missing a part or with a short key", () => {
    expect(() => parsePairingLink(fragment({ ...good, v: "2" }))).toThrow(/newer Watchman/);
    expect(() => parsePairingLink(fragment({ ...good, c: "" }))).toThrow(PairingError);
    expect(() => parsePairingLink(fragment({ ...good, e: "pc 01" }))).toThrow(/incomplete/);
    expect(() => parsePairingLink(fragment({ ...good, k: base64Url(RAW.slice(0, 16)) }))).toThrow(/damaged/);
  });
});

describe("pairing with the relay", () => {
  const options = (fetch: typeof globalThis.fetch) => ({ relayOrigin: "https://relay.test", deviceName: "Ravi's phone", fetch });

  it("redeems the code for a device token and keeps the link key, unreadable", async () => {
    const { fetch, calls } = relay(200, {
      device_id: "dev_1",
      device_token: "tok_1",
      account: "user 42/ü",
      engines: [{ id: "pc-01.home", kind: "desktop", name: "Home PC", online: true }],
    });
    const phone = await pairPhone(parsePairingLink(fragment(good))!, options(fetch));
    expect(calls[0]!.url).toBe("https://relay.test/v1/link/u/user%2042%2F%C3%BC/pair/redeem");
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ code: "K7M2Q9XA", device_name: "Ravi's phone" });
    expect([phone.deviceId, phone.deviceToken, phone.engine]).toEqual(["dev_1", "tok_1", "pc-01.home"]);
    expect(phone.engines).toEqual([{ id: "pc-01.home", kind: "desktop", name: "Home PC", online: true }]);
    expect(phone.link.key.extractable).toBe(false);
    // The kept key is the link's key: the engine's frame sealed with it opens.
    const engineSide = await importLinkKey(RAW);
    const sealed = await seal(engineSide, new TextEncoder().encode("hello"));
    expect(new TextDecoder().decode(await openSealed(phone.link, sealed))).toBe("hello");
  });

  it("says why the relay refused", async () => {
    const link = parsePairingLink(fragment(good))!;
    await expect(pairPhone(link, options(relay(400, { error: { type: "invalid_code", message: "x" } }).fetch))).rejects.toThrow(/expired or was already used/);
    await expect(pairPhone(link, options(relay(409, { error: { type: "too_many_devices", message: "x" } }).fetch))).rejects.toThrow(/most phones/);
    await expect(pairPhone(link, options(relay(429, { error: { type: "rate_limit_error" } }, { "retry-after": "42" }).fetch))).rejects.toThrow(/42 seconds/);
  });

  it("refuses an answer with no device token", async () => {
    const link = parsePairingLink(fragment(good))!;
    await expect(pairPhone(link, options(relay(200, { device_id: "dev_1" }).fetch))).rejects.toThrow(/not a pairing/);
  });
});

describe("the phone socket's address", () => {
  it("is the relay's origin as a WebSocket, with the account escaped", () => {
    expect(phoneSocketUrl("https://api.example.test", "user 42/ü")).toBe("wss://api.example.test/v1/link/u/user%2042%2F%C3%BC/phone");
    expect(phoneSocketUrl("http://127.0.0.1:8080", "a")).toBe("ws://127.0.0.1:8080/v1/link/u/a/phone");
  });
});
