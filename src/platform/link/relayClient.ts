// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { FramePacer } from "./framePacer";
import type { LinkKey } from "./seal";
import { LinkSession, ResponseAssembler, SessionError, type Assembled, type Message } from "./session";

/*
 * The phone's socket to the relay (`wss://…/v1/link/u/{account}/phone`,
 * `docs/phone-link-relay-plan.md` §6 in the Chat repo). The relay pairs this
 * socket with the account's engines and forwards sealed bytes it cannot read;
 * this client signs in with the device token, opens a sealed session to one
 * engine, and carries requests, responses and pushed events over it.
 *
 * Relay frames (plaintext JSON, no content), as `server/src/link/socket.rs`
 * in the Chat repo sends and reads them:
 *   → {"t":"auth","token"}        ← {"t":"ready","device_id","engines":[…]}
 *   → {"t":"open","engine"}       ← {"t":"opened","sid","engine"}
 *                                 | {"t":"error","code":"engine_offline"|"unknown_engine","engine"}
 *                                 | {"t":"error","code":"too_many_sessions"}
 *   ↔ {"t":"data","sid","b"}      ← {"t":"error","code":"session_closed","sid"}
 *                                 ← {"t":"engine","id","online"}
 *   ↔ {"t":"ping"} / {"t":"pong"} both sides every 30 s; 90 s of silence is a dead link
 * Other error codes (`link/mod.rs` ERROR_CODES): frame_too_large, rate_limited,
 * bad_frame. Close codes are `CLOSE` below.
 *
 * A dropped link reconnects with backoff (1 s → 30 s, with jitter) and opens a
 * fresh session; requests in flight when it dropped fail rather than replay. A
 * revoked device or a refused token never reconnects.
 *
 * An open the relay neither answers nor refuses within OPEN_TIMEOUT_MS (a
 * computer that went off or to sleep can still be listed as online for up to
 * 90 s) is given up: the socket is redialled through the same backoff, growing
 * with each unanswered open, and the engine reopened once it signs in again.
 * Left waiting, that open also blocked the reopen when the engine came back
 * (`engine` frame below), so the phone never recovered by itself.
 * Used by `linkSocket.ts`, `linkLiveness.ts` and `linkStatus.ts` (the phone's
 * loading screen, which calls `retryNow`); seals through `session.ts`.
 */

export type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

export interface LinkEngine {
  id: string;
  kind: "desktop" | "cloud" | string;
  name: string;
  online: boolean;
}

export type LinkState =
  | { kind: "connecting" }
  | { kind: "ready"; deviceId: string; engines: LinkEngine[] }
  | { kind: "offline"; reason: string }
  /** The device was revoked or its token refused: pairing again is the only way back. */
  | { kind: "signed-out"; reason: string };

export interface RelayTiming {
  pingMs: number;
  deadMs: number;
  backoffMinMs: number;
  backoffMaxMs: number;
}

/** The plan's §6 numbers. */
export const RELAY_TIMING: RelayTiming = { pingMs: 30_000, deadMs: 90_000, backoffMinMs: 1_000, backoffMaxMs: 30_000 };

/**
 * How the relay closes a phone's socket (`server/src/link/` in the Chat repo):
 * 4401 a bad, unknown or revoked token, or no auth frame in 10 s (the relay keeps
 * only token hashes, so it cannot tell revoked from unknown); 4403 revoked while
 * connected (`link/hub.rs` revoke); 4408 idle 90 s; 4410 too slow to read;
 * 4429 too many sockets or connections. (4409 "replaced" is sent to engine
 * sockets only: an account may hold several phone sockets.) Every other close
 * reconnects with backoff.
 */
export const CLOSE = {
  badToken: 4401,
  revoked: 4403,
  idle: 4408,
  tooSlow: 4410,
  tooMany: 4429,
} as const;

/** How long an open may go without `opened` or a refusal before it is given up. */
export const OPEN_TIMEOUT_MS = 10_000;

export interface RelayOptions {
  /** `wss://…/v1/link/u/{account}/phone`. */
  url: string;
  deviceToken: string;
  connect: (url: string) => SocketLike;
  timing?: RelayTiming;
  random?: () => number;
  /** OPEN_TIMEOUT_MS unless a test says otherwise. */
  openTimeoutMs?: number;
}

type Pending = { resolve: (value: Assembled) => void; reject: (reason: unknown) => void };

/** A request before it is numbered: each request shape without its `id`. */
export type OutgoingRequest = Extract<Message, { k: "req" }> extends infer R ? (R extends unknown ? Omit<R, "id"> : never) : never;

/** One open, sealed session to an engine: requests in, responses and events out. */
export class LinkChannel {
  private readonly pending = new Map<string, Pending>();
  private readonly parts = new ResponseAssembler();
  private nextId = 0;
  onEvent: ((event: Extract<Message, { k: "event" }>) => void) | null = null;

  constructor(
    readonly engine: string,
    private readonly session: LinkSession,
    private readonly send: (b: string) => void,
  ) {}

  get sid() {
    return this.session.sid;
  }

  /** Sends one request and resolves with its whole response. */
  async request(message: OutgoingRequest): Promise<Assembled> {
    const id = `p${++this.nextId}`;
    const answer = new Promise<Assembled>((resolve, reject) => this.pending.set(id, { resolve, reject }));
    try {
      this.send(await this.session.seal({ ...message, id } as Message));
    } catch (reason) {
      this.pending.delete(id);
      throw reason;
    }
    return answer;
  }

  /** One sealed frame from the engine. A frame that must not be acted on ends the session. */
  async receive(b: string): Promise<void> {
    const message = await this.session.open(b);
    if (message.k === "event") {
      this.onEvent?.(message);
      return;
    }
    if (message.k !== "res") throw new SessionError("The engine sent a request to the phone.");
    const done = this.parts.add(message);
    if (!done) return;
    const waiting = this.pending.get(message.id);
    this.pending.delete(message.id);
    waiting?.resolve(done);
  }

  /** Fails every request still waiting: the session is gone and nothing is resent. */
  fail(reason: string): void {
    for (const waiting of this.pending.values()) waiting.reject(reason);
    this.pending.clear();
    this.parts.clear();
  }
}

export class RelayClient {
  private socket: SocketLike | null = null;
  /** Keeps this socket under the relay's frame limit (`framePacer.ts`). */
  private pacer: FramePacer | null = null;
  private state: LinkState = { kind: "connecting" };
  private readonly timing: RelayTiming;
  private readonly random: () => number;
  private attempt = 0;
  private stopped = false;
  private lastHeard = 0;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** Gives up the open sent last when nothing answers it (OPEN_TIMEOUT_MS). */
  private openTimer: ReturnType<typeof setTimeout> | null = null;
  /** Opens given up in a row, so each redial after one waits longer. */
  private unanswered = 0;
  private channel: LinkChannel | null = null;
  /** The engine to reopen after a reconnect, and its key. */
  private wanted: { engine: string; key: LinkKey } | null = null;
  private opening: { resolve: (channel: LinkChannel) => void; reject: (reason: unknown) => void; engine: string; key: LinkKey } | null = null;
  private readonly stateListeners = new Set<(state: LinkState) => void>();
  private readonly channelListeners = new Set<(channel: LinkChannel | null) => void>();

  constructor(private readonly options: RelayOptions) {
    this.timing = options.timing ?? RELAY_TIMING;
    this.random = options.random ?? Math.random;
    this.dial();
  }

  get current(): LinkState {
    return this.state;
  }

  /** The open session, or null while none is. */
  get openChannel(): LinkChannel | null {
    return this.channel;
  }

  onState(listener: (state: LinkState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** The session after each (re)open, or null while none is open. */
  onChannel(listener: (channel: LinkChannel | null) => void): () => void {
    this.channelListeners.add(listener);
    return () => this.channelListeners.delete(listener);
  }

  /** Opens a sealed session to `engine`, reopened by itself after every reconnect. */
  open(engine: string, key: LinkKey): Promise<LinkChannel> {
    this.wanted = { engine, key };
    return new Promise((resolve, reject) => {
      this.opening?.reject("Another engine was chosen.");
      this.opening = { resolve, reject, engine, key };
      if (this.state.kind === "ready") this.sendOpen(engine);
    });
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.dropChannel("The link was closed.");
    this.socket?.close(1000, "closed");
  }

  /**
   * Drops the relay socket and dials again at once, as a dead link does after
   * 90 s of silence. Called by `linkLiveness.ts` when the computer stops
   * answering: a phone back from sleep can hold a socket that is no longer
   * there, and waiting out the ping would leave it looking connected.
   */
  restart(reason: string): void {
    if (this.stopped || this.state.kind === "signed-out" || !this.socket) return;
    this.attempt = 0;
    this.socket.close(4000, reason);
  }

  /**
   * A fresh attempt now, asked for by the phone's Retry (`linkStatus.ts`
   * LinkStatusWatch.retry): the socket is redialled, or dialled at once when
   * it is waiting out its backoff, and the chosen engine reopened after.
   */
  retryNow(): void {
    if (this.stopped || this.state.kind === "signed-out") return;
    this.unanswered = 0;
    if (this.socket) {
      this.restart("retrying");
      return;
    }
    this.attempt = 0;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.dial();
  }

  /** Fails what the open session is waiting on: its computer stopped answering. */
  failPending(reason: string): void {
    this.channel?.fail(reason);
  }

  private setState(next: LinkState) {
    this.state = next;
    for (const listener of this.stateListeners) listener(next);
  }

  private setChannel(next: LinkChannel | null) {
    this.channel = next;
    for (const listener of this.channelListeners) listener(next);
  }

  private dropChannel(reason: string) {
    this.channel?.fail(reason);
    if (this.channel) this.setChannel(null);
  }

  private sendFrame(frame: Record<string, unknown>) {
    if (this.socket?.readyState === 1) this.pacer?.push(JSON.stringify(frame));
  }

  /** Sends `open` for `engine` and gives it OPEN_TIMEOUT_MS to be answered. */
  private sendOpen(engine: string) {
    this.sendFrame({ t: "open", engine });
    this.clearOpenTimer();
    this.openTimer = setTimeout(() => this.openUnanswered(), this.options.openTimeoutMs ?? OPEN_TIMEOUT_MS);
  }

  private clearOpenTimer() {
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = null;
  }

  /**
   * Nothing answered the open: give it up and redial, each time after a
   * longer backoff (`onClose`), keeping the engine wanted so the next sign-in
   * reopens it.
   */
  private openUnanswered() {
    this.openTimer = null;
    if (!this.opening || this.stopped || this.state.kind === "signed-out") return;
    this.opening.reject(describeRelayError("open_unanswered"));
    this.opening = null;
    this.unanswered += 1;
    // `ready` resets the backoff on every sign-in; this keeps it growing while opens go unanswered.
    this.attempt = Math.max(this.attempt, this.unanswered - 1);
    this.socket?.close(4000, "your computer didn't answer");
  }

  private clearTimers() {
    if (this.pinger) clearInterval(this.pinger);
    if (this.retry) clearTimeout(this.retry);
    this.pinger = null;
    this.retry = null;
    this.clearOpenTimer();
  }

  private dial() {
    if (this.stopped) return;
    this.setState({ kind: "connecting" });
    const socket = this.options.connect(this.options.url);
    this.socket = socket;
    this.pacer?.clear();
    this.pacer = new FramePacer((text) => {
      if (socket.readyState === 1) socket.send(text);
    });
    socket.onopen = () => {
      this.lastHeard = Date.now();
      // A browser WebSocket cannot send headers: the token is the first frame.
      socket.send(JSON.stringify({ t: "auth", token: this.options.deviceToken }));
      this.pinger = setInterval(() => {
        if (Date.now() - this.lastHeard > this.timing.deadMs) {
          socket.close(4000, "no answer from the relay");
          return;
        }
        this.sendFrame({ t: "ping" });
      }, this.timing.pingMs);
    };
    socket.onmessage = (event) => void this.onFrame(String(event.data));
    socket.onerror = () => {};
    socket.onclose = (event) => this.onClose(event.code, event.reason || `closed (${event.code})`);
  }

  private onClose(code: number, reason: string) {
    this.clearTimers();
    this.socket = null;
    this.pacer?.clear();
    this.pacer = null;
    this.dropChannel(`The link dropped: ${reason}.`);
    if (this.stopped || this.state.kind === "signed-out") return;
    if (code === CLOSE.badToken || code === CLOSE.revoked) {
      this.signOut(describeRelayError(code === CLOSE.revoked ? "revoked" : "not_paired"));
      return;
    }
    this.setState({ kind: "offline", reason });
    // Refused for too many sockets or connects: coming back soon only counts again.
    if (code === CLOSE.tooMany) this.attempt = Math.max(this.attempt, 30);
    const base = Math.min(this.timing.backoffMaxMs, this.timing.backoffMinMs * 2 ** Math.min(this.attempt, 30));
    this.attempt += 1;
    // Jitter, so many phones dropped at once do not all return at once.
    const wait = base / 2 + this.random() * (base / 2);
    this.retry = setTimeout(() => this.dial(), wait);
  }

  /** Reopens the chosen engine with nobody awaiting it; the new channel reaches `onChannel` listeners. */
  private reopen() {
    if (this.wanted) this.opening = { ...this.wanted, resolve: () => undefined, reject: () => undefined };
  }

  private signOut(reason: string) {
    this.setState({ kind: "signed-out", reason });
    this.opening?.reject(reason);
    this.opening = null;
    this.wanted = null;
    this.socket?.close(1000, reason);
  }

  private async onFrame(text: string) {
    this.lastHeard = Date.now();
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    switch (frame.t) {
      case "ready": {
        this.attempt = 0;
        this.setState({ kind: "ready", deviceId: typeof frame.device_id === "string" ? frame.device_id : "", engines: parseEngines(frame.engines) });
        // After a reconnect nobody is waiting on the open: the session reopens on its own.
        if (!this.opening && this.wanted) this.reopen();
        if (this.opening) this.sendOpen(this.opening.engine);
        return;
      }
      case "engine": {
        if (this.state.kind !== "ready") return;
        const engines = this.state.engines.map((e) => (e.id === frame.id ? { ...e, online: frame.online === true } : e));
        if (!engines.some((e) => e.id === frame.id)) engines.push({ id: String(frame.id), kind: "desktop", name: String(frame.id), online: frame.online === true });
        this.setState({ ...this.state, engines });
        // The chosen engine came back (it restarted, or its computer woke): reopen it.
        const wanted = this.wanted;
        if (frame.online === true && wanted && wanted.engine === frame.id && !this.channel && !this.opening) {
          this.reopen();
          this.sendOpen(wanted.engine);
        }
        return;
      }
      case "opened": {
        const opening = this.opening;
        this.opening = null;
        if (!opening || typeof frame.sid !== "string") return;
        this.clearOpenTimer();
        this.unanswered = 0;
        this.dropChannel("A new session replaced this one.");
        const sid = frame.sid;
        const channel = new LinkChannel(opening.engine, new LinkSession(opening.key, sid), (b) => this.sendFrame({ t: "data", sid, b }));
        this.setChannel(channel);
        opening.resolve(channel);
        return;
      }
      case "data": {
        const channel = this.channel;
        if (!channel || frame.sid !== channel.sid || typeof frame.b !== "string") return;
        try {
          await channel.receive(frame.b);
        } catch (reason) {
          // A frame that won't open or must not be acted on: end this session
          // and open a fresh one, never carry on past it.
          this.dropChannel(reason instanceof Error ? reason.message : String(reason));
          if (this.wanted) {
            this.reopen();
            this.sendOpen(this.wanted.engine);
          }
        }
        return;
      }
      case "error": {
        const code = String(frame.code ?? "error");
        const reason = describeRelayError(code);
        if (code === "session_closed") {
          // The engine ended this session (it restarted, say): open a fresh one.
          if (this.channel && frame.sid === this.channel.sid) {
            this.dropChannel(reason);
            if (this.wanted) {
              this.reopen();
              this.sendOpen(this.wanted.engine);
            }
          }
          return;
        }
        // Only an open's refusal ends the open waiting; frame_too_large,
        // rate_limited and bad_frame are about a frame, not the session.
        const refusesOpen =
          code === "too_many_sessions" ||
          ((code === "engine_offline" || code === "unknown_engine") && frame.engine === this.opening?.engine);
        if (refusesOpen) {
          // Refused, not unanswered: the relay says when the engine is back (`engine` frame).
          this.clearOpenTimer();
          this.opening?.reject(reason);
          this.opening = null;
        }
        return;
      }
      case "ping":
        this.sendFrame({ t: "pong" });
        return;
      case "pong":
      default:
        return;
    }
  }
}

function parseEngines(raw: unknown): LinkEngine[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is Record<string, unknown> => !!e && typeof e === "object" && typeof (e as { id?: unknown }).id === "string")
    .map((e) => ({
      id: String(e.id),
      kind: typeof e.kind === "string" ? e.kind : "desktop",
      name: typeof e.name === "string" && e.name ? e.name : String(e.id),
      online: e.online === true,
    }));
}

/** The relay's error codes in words the phone shows. */
export function describeRelayError(code: string): string {
  switch (code) {
    case "engine_offline":
      return "That computer isn't connected right now.";
    case "unknown_engine":
      return "That computer isn't on your account any more.";
    case "session_closed":
      return "The computer closed the connection.";
    case "open_unanswered":
      return "Your computer didn't answer. It may be off or asleep.";
    case "too_many_sessions":
      return "Too many open connections to that computer. Close another tab and try again.";
    case "frame_too_large":
      return "That was too large to send over the link.";
    case "rate_limited":
      return "Too many requests at once. Try again in a moment.";
    case "bad_frame":
      return "The link sent something the relay couldn't read.";
    case "revoked":
      return "This phone was removed from your account. Pair it again from Watchman on your computer.";
    case "not_paired":
      return "This phone isn't paired, or was removed. Pair it again from Watchman on your computer.";
    default:
      return `The relay refused: ${code}.`;
  }
}
