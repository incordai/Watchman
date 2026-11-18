// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { importLinkKey, open as openSealed, seal as sealRaw, type LinkKey } from "../seal";
import { RelayClient, type SocketLike } from "../relayClient";

/*
 * Test doubles for the phone link: a socket the test drives as the relay, and
 * the engine's side of a sealed session. Used by `relayClient.test.ts` and
 * `linkSocket.test.ts`.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

/** A socket the test drives as the relay. */
export class FakeSocket implements SocketLike {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number, reason?: string) {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }
  // The relay's side.
  accept() {
    this.readyState = 1;
    this.onopen?.({});
  }
  frame(value: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  drop(reason = "network", code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

export async function setupRelay() {
  const sockets: FakeSocket[] = [];
  const key = await importLinkKey(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const client = new RelayClient({
    url: "wss://relay.test/v1/link/u/acct/phone",
    deviceToken: "dev-token",
    connect: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    timing: { pingMs: 30_000, deadMs: 90_000, backoffMinMs: 1_000, backoffMaxMs: 30_000 },
    random: () => 1,
  });
  return { client, sockets, key };
}

/** The engine's message to the phone: sealed `{v, sid, dir:"e2p", seq, ...}`. */
export const engineSays = (key: LinkKey, sid: string, seq: number, message: Record<string, unknown>) =>
  sealRaw(key, enc.encode(JSON.stringify({ v: 1, sid, dir: "e2p", seq, ...message })));

/** Every sealed message the phone has sent on `sid`, opened, in order. */
export async function phoneSent(socket: FakeSocket, key: LinkKey, sid: string) {
  const frames = socket.sent.filter((f) => f.t === "data" && f.sid === sid);
  return Promise.all(frames.map(async (f) => JSON.parse(dec.decode(await openSealed(key, String(f.b)))) as Record<string, unknown>));
}

/** Waits until the phone has sent `count` sealed messages on `sid`, and returns them. */
export async function waitForSent(socket: FakeSocket, key: LinkKey, sid: string, count: number) {
  for (let tries = 0; tries < 200; tries += 1) {
    const sent = await phoneSent(socket, key, sid);
    if (sent.length >= count) return sent;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`the phone sent fewer than ${count} messages on ${sid}`);
}
