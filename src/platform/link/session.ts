// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { open, seal, type LinkKey } from "./seal";

/*
 * One sealed session between the phone and an engine, over the relay
 * (`docs/phone-link-relay-plan.md` §6 in the Chat repo, as agreed with the
 * engine side). Every `data` frame's `b` is a sealed JSON payload carrying
 *
 *   { v: 1, sid, dir: "p2e" | "e2p", seq, ...the message }
 *
 * The relay is not trusted with content, so it must not be able to replay a
 * frame (an approval twice, a terminal write twice) or move one into another
 * session either: a payload is refused unless its sid is this session's, its
 * direction is toward the phone, and its seq is strictly greater than the last
 * one accepted. Each side starts at seq 1 per session. The engine's
 * `link_client.rs` applies the same rule to what the phone sends.
 *
 * Used by the relay client (`relayClient.ts`); sealed with `seal.ts`.
 */

export const PROTOCOL_VERSION = 1;

export type Message =
  | { k: "req"; id: string; target: "engine"; method: string; path: string; headers?: Record<string, string>; body?: string; enc?: "utf8" | "b64" }
  | { k: "req"; id: string; target: "desktop"; method: string; params: unknown }
  | {
      k: "res";
      id: string;
      part?: number;
      last?: boolean;
      status?: number;
      headers?: Record<string, string>;
      body?: string;
      enc?: "utf8" | "b64";
      ok?: boolean;
      result?: unknown;
      error?: unknown;
    }
  | { k: "event"; stream: "owner" | "desktop"; sub?: string; event: string; payload: unknown };

/** A payload that must not be acted on: from another session, the wrong way, or replayed. */
export class SessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionError";
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class LinkSession {
  private sent = 0;
  private received = 0;
  // Sealing and opening are WebCrypto's, so asynchronous, and the relay
  // client starts one for every request made and every frame that arrives
  // (`relayClient.ts`), several at once. Each waits for the one before, so
  // frames are numbered, checked and handed on in the order they were made
  // and arrived: a later frame that finished decrypting first used to take
  // the next seq, and the earlier one was then refused as replayed.
  private sealing: Promise<unknown> = Promise.resolve();
  private opening: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly link: LinkKey,
    readonly sid: string,
  ) {}

  /** Seals one message from the phone, numbered after the last, once the last is sealed. */
  seal(message: Message): Promise<string> {
    const sealed = this.sealing.then(() => this.sealNext(message));
    this.sealing = sealed.catch(() => undefined);
    return sealed;
  }

  /** Opens one frame from the engine, after those that arrived before it. */
  open(b: string): Promise<Message> {
    const opened = this.opening.then(() => this.openNext(b));
    this.opening = opened.catch(() => undefined);
    return opened;
  }

  private sealNext(message: Message): Promise<string> {
    this.sent += 1;
    const payload = { v: PROTOCOL_VERSION, sid: this.sid, dir: "p2e", seq: this.sent, ...message };
    return seal(this.link, encoder.encode(JSON.stringify(payload)));
  }

  /** Refuses anything this session must not act on. */
  private async openNext(b: string): Promise<Message> {
    const raw = JSON.parse(decoder.decode(await open(this.link, b))) as Record<string, unknown>;
    if (raw.v !== PROTOCOL_VERSION) throw new SessionError(`Unknown link protocol version ${String(raw.v)}.`);
    if (raw.sid !== this.sid) throw new SessionError("The frame belongs to another session.");
    if (raw.dir !== "e2p") throw new SessionError("The frame was sent the wrong way.");
    const seq = raw.seq;
    if (typeof seq !== "number" || !Number.isInteger(seq) || seq <= this.received) {
      throw new SessionError("The frame was replayed or arrived out of order.");
    }
    this.received = seq;
    const { v: _v, sid: _sid, dir: _dir, seq: _seq, ...message } = raw;
    return message as unknown as Message;
  }
}

type ResPart = Extract<Message, { k: "res" }>;

/** A response put back together from its parts: status and headers from part 0, the body joined. */
export interface Assembled {
  status?: number;
  headers?: Record<string, string>;
  ok?: boolean;
  result?: unknown;
  error?: unknown;
  /** The body as bytes, decoded from each part's own encoding. */
  body: Uint8Array;
}

const decodeBody = (part: ResPart): Uint8Array => {
  if (part.body === undefined) return new Uint8Array();
  if (part.enc === "b64") {
    const text = atob(part.body);
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i);
    return out;
  }
  return encoder.encode(part.body);
};

/**
 * Collects a response's parts by request id (`{"k":"res","id","part","last"}`,
 * at most 512 KiB of body each, status and headers on part 0 only). A response
 * with no `part` is whole. Parts arrive in order on one session; one out of
 * order is refused rather than reordered, since the session already rejects
 * reordered frames.
 */
export class ResponseAssembler {
  private readonly open = new Map<string, { next: number; head: ResPart; chunks: Uint8Array[] }>();

  /** The finished response, or null while more parts are due. */
  add(part: ResPart): Assembled | null {
    const index = part.part ?? 0;
    const whole = part.part === undefined;
    let entry = this.open.get(part.id);
    if (index === 0) {
      if (entry) throw new SessionError(`Response ${part.id} started twice.`);
      entry = { next: 0, head: part, chunks: [] };
      this.open.set(part.id, entry);
    }
    if (!entry || index !== entry.next) throw new SessionError(`Response ${part.id} part ${index} arrived out of order.`);
    entry.chunks.push(decodeBody(part));
    entry.next += 1;
    if (!whole && part.last !== true) return null;
    this.open.delete(part.id);
    const size = entry.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const body = new Uint8Array(size);
    let at = 0;
    for (const chunk of entry.chunks) {
      body.set(chunk, at);
      at += chunk.length;
    }
    const { status, headers, ok, result, error } = entry.head;
    return { status, headers, ok, result, error, body };
  }

  /** Drops every unfinished response, as when the session ends. */
  clear(): string[] {
    const ids = [...this.open.keys()];
    this.open.clear();
    return ids;
  }
}
