import type { LinkKey } from "./seal";
import { LinkSession, ResponseAssembler, SessionError, type Assembled, type Message } from "./session";

/*
 * The phone's socket to the relay (`wss://…/v1/link/u/{account}/phone`,
 * `docs/phone-link-relay-plan.md` §6 in the Chat repo). The relay pairs this
 * socket with the account's engines and forwards sealed bytes it cannot read;
 * this client signs in with the device token, opens a sealed session to one
 * engine, and carries requests, responses and pushed events over it.
 *
 * Relay frames (plaintext JSON, no content):
 *   → {"t":"auth","token"}              ← {"t":"ready","engines":[…]}
 *   → {"t":"open","engine"}             ← {"t":"opened","sid"} | {"t":"error","code"}
 *   ↔ {"t":"data","sid","b"}            ← {"t":"engine","id","online"}
 *   ↔ {"t":"ping"} / {"t":"pong"}       every 30 s; 90 s of silence is a dead link
 *
 * A dropped link reconnects with backoff (1 s → 30 s, with jitter) and opens a
 * fresh session; requests in flight when it dropped fail rather than replay. A
 * revoked device or a refused token never reconnects.
 * Used by `linkSocket.ts`; seals through `session.ts`.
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
  | { kind: "ready"; engines: LinkEngine[] }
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

/** Relay error codes that mean this device can't sign in again with its token. */
const SIGNED_OUT_CODES = new Set(["revoked", "unauthorized", "bad_token", "unknown_device"]);

export interface RelayOptions {
  /** `wss://…/v1/link/u/{account}/phone`. */
  url: string;
  deviceToken: string;
  connect: (url: string) => SocketLike;
  timing?: RelayTiming;
  random?: () => number;
}

type Pending = { resolve: (value: Assembled) => void; reject: (reason: unknown) => void };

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
  async request(message: Omit<Extract<Message, { k: "req" }>, "id">): Promise<Assembled> {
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
  private state: LinkState = { kind: "connecting" };
  private readonly timing: RelayTiming;
  private readonly random: () => number;
  private attempt = 0;
  private stopped = false;
  private lastHeard = 0;
  private pinger: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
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
      if (this.state.kind === "ready") this.sendFrame({ t: "open", engine });
    });
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.dropChannel("The link was closed.");
    this.socket?.close(1000, "closed");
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
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(frame));
  }

  private clearTimers() {
    if (this.pinger) clearInterval(this.pinger);
    if (this.retry) clearTimeout(this.retry);
    this.pinger = null;
    this.retry = null;
  }

  private dial() {
    if (this.stopped) return;
    this.setState({ kind: "connecting" });
    const socket = this.options.connect(this.options.url);
    this.socket = socket;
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
    socket.onclose = (event) => this.onClose(event.reason || `closed (${event.code})`);
  }

  private onClose(reason: string) {
    this.clearTimers();
    this.socket = null;
    this.dropChannel(`The link dropped: ${reason}.`);
    if (this.stopped || this.state.kind === "signed-out") return;
    this.setState({ kind: "offline", reason });
    const base = Math.min(this.timing.backoffMaxMs, this.timing.backoffMinMs * 2 ** this.attempt);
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
        this.setState({ kind: "ready", engines: parseEngines(frame.engines) });
        // After a reconnect nobody is waiting on the open: the session reopens on its own.
        if (!this.opening && this.wanted) this.reopen();
        if (this.opening) this.sendFrame({ t: "open", engine: this.opening.engine });
        return;
      }
      case "engine": {
        if (this.state.kind !== "ready") return;
        const engines = this.state.engines.map((e) => (e.id === frame.id ? { ...e, online: frame.online === true } : e));
        if (!engines.some((e) => e.id === frame.id)) engines.push({ id: String(frame.id), kind: "desktop", name: String(frame.id), online: frame.online === true });
        this.setState({ kind: "ready", engines });
        return;
      }
      case "opened": {
        const opening = this.opening;
        this.opening = null;
        if (!opening || typeof frame.sid !== "string") return;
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
            this.sendFrame({ t: "open", engine: this.wanted.engine });
          }
        }
        return;
      }
      case "error": {
        const code = String(frame.code ?? "error");
        const reason = describeRelayError(code);
        if (SIGNED_OUT_CODES.has(code)) {
          this.signOut(reason);
          return;
        }
        this.opening?.reject(reason);
        this.opening = null;
        return;
      }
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
    case "offline":
      return "That computer isn't connected right now.";
    case "not_yours":
      return "That engine belongs to another account.";
    case "revoked":
      return "This phone was removed from your account. Pair it again from Watchman on your computer.";
    case "unauthorized":
    case "bad_token":
    case "unknown_device":
      return "This phone isn't paired any more. Pair it again from Watchman on your computer.";
    case "too_many_devices":
      return "Your account already has the most phones it can pair. Remove one in Watchman first.";
    case "rate_limited":
      return "Too many requests at once. Try again in a moment.";
    default:
      return `The relay refused: ${code}.`;
  }
}
