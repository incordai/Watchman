// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { OWNER_STREAM_EVENT } from "../web/engine";
import type { SocketLike as BridgeSocket } from "../web/bridge";
import { bytesToBase64 } from "./seal";
import type { Assembled } from "./session";
import type { LinkChannel, RelayClient } from "./relayClient";

/*
 * The web client's bridge (`platform/web/bridge.ts` createBridge) over the
 * phone link instead of the desktop's own WebSocket. The bridge writes runtime
 * requests `{id, method, params}` and reads `{id, ok, result|error}` answers and
 * `{subscription, event, payload}` events; this socket turns each into a sealed
 * message on the relay session (`relayClient.ts` LinkChannel) and back:
 *
 *   engine.request {method, path, contentType, bodyBase64}
 *       → {k:"req", target:"engine", method, path, headers, body, enc:"b64"}
 *       ← {status, contentType, bodyBase64}, as `web/engine.ts` engineFetch reads it
 *   any other method
 *       → {k:"req", target:"desktop", method, params}, which the engine hands to
 *         Watchman on its `/v1/link/local` socket
 *   owner stream event   → {subscription:"owner", event:"engine-owner-stream", payload}
 *   desktop event        → {subscription: sub, event, payload}
 *
 * The engine pushes the owner stream on every session once it has opened that
 * session's first frame, so subscribing to "owner" is answered here, and this
 * socket sends a first request if the page has not. Desktop topics are asked
 * of the desktop, and asked again on every fresh session (after a reconnect),
 * since a session's subscriptions end with it. What changed on the desktop
 * while the link was down was never sent, so once a topic in RESYNC_EVENTS is
 * subscribed again the page is handed that topic's "changed" event with
 * `{resync: true}` and reads it all again (`app/mobile/desktopSessions.ts`).
 *
 * The bridge flushes what it queued on `onopen` and treats `onclose` as final:
 * so `onopen` fires on every (re)opened session, and `onclose` only once the
 * link is signed out or stopped. While the link is down the socket reads as
 * connecting, and the bridge queues.
 * Built by `web/install.ts` in the phone-link build.
 */

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

/** The first request on a session, so the engine starts its owner stream. */
const OWNER_PRIMER = "/v1/owner/pending";

/**
 * Desktop topics whose event only says "this changed, read it again", by the
 * event the page listens for (`web/bridge.ts` EVENT_TOPICS). Handed to the
 * page after a reconnect, since changes made while the link was down are lost.
 */
const RESYNC_EVENTS: Record<string, string> = {
  sessions: "watchman:sessions-changed",
};

type BridgeRequest = { id?: unknown; method?: unknown; params?: unknown };

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** `{status, contentType, bodyBase64}` from an engine response put back together. */
export function engineReply(done: Assembled) {
  if (done.status === undefined) {
    // The engine refused before asking itself (a `/v1/link/*` path, say).
    throw done.error ?? { code: "engine_error", message: "The engine did not answer." };
  }
  const headers = Object.fromEntries(Object.entries(done.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  return { status: done.status, contentType: headers["content-type"] ?? "", bodyBase64: bytesToBase64(done.body) };
}

export class LinkSocket implements BridgeSocket {
  readyState = CONNECTING;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  private channel: LinkChannel | null = null;
  /** Whether the current session has carried a request yet. */
  private primed = false;
  /** Whether a session was open before: the next one is a reconnect. */
  private everOpened = false;
  private readonly desktopTopics = new Set<string>();
  private readonly unlisten: (() => void)[] = [];

  constructor(private readonly relay: RelayClient) {
    this.unlisten.push(relay.onChannel((channel) => this.useChannel(channel)));
    this.unlisten.push(
      relay.onState((state) => {
        if (state.kind === "signed-out") this.finish(4401, state.reason);
      }),
    );
    // A session already open is taken up once the bridge has set its handlers,
    // which it does after `connect()` returns this socket.
    const open = relay.openChannel;
    if (open) queueMicrotask(() => relay.openChannel === open && this.useChannel(open));
  }

  send(data: string): void {
    let request: BridgeRequest;
    try {
      request = JSON.parse(data);
    } catch {
      return;
    }
    const id = String(request.id ?? "");
    const method = String(request.method ?? "");
    void this.carry(method, request.params ?? {}).then(
      (result) => this.deliver({ id, ok: true, result }),
      (reason) => this.deliver({ id, ok: false, error: asError(reason) }),
    );
  }

  close(): void {
    this.relay.stop();
    this.finish(1000, "closed");
  }

  private finish(code: number, reason: string) {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    for (const stop of this.unlisten.splice(0)) stop();
    this.onclose?.({ code, reason });
  }

  private deliver(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  private useChannel(channel: LinkChannel | null) {
    if (this.readyState === CLOSED) return;
    this.channel = channel;
    this.primed = false;
    if (!channel) {
      this.readyState = CONNECTING;
      return;
    }
    channel.onEvent = (event) => {
      if (event.stream === "owner") {
        this.deliver({ subscription: "owner", event: OWNER_STREAM_EVENT, payload: event.payload });
      } else {
        this.deliver({ subscription: event.sub ?? "", event: event.event, payload: event.payload });
      }
    };
    this.readyState = OPEN;
    const reconnected = this.everOpened;
    this.everOpened = true;
    if (this.desktopTopics.size > 0) {
      const topics = [...this.desktopTopics];
      void this.desktop("events.subscribe", { topics }).then(
        (done) => {
          if (done.ok !== false && reconnected && this.channel === channel) this.resync(topics);
        },
        () => undefined,
      );
    }
    this.prime();
    this.onopen?.({});
  }

  /** Tells the page to read again what may have changed while the link was down (RESYNC_EVENTS). */
  private resync(topics: string[]) {
    for (const topic of topics) {
      const event = RESYNC_EVENTS[topic];
      if (event) this.deliver({ subscription: "", event, payload: { resync: true } });
    }
  }

  /** Starts the engine's owner stream on this session if nothing else has. */
  private prime() {
    if (this.primed || !this.channel) return;
    void this.engine({ method: "GET", path: OWNER_PRIMER }).catch(() => undefined);
  }

  private async carry(method: string, params: unknown): Promise<unknown> {
    if (method === "events.subscribe") return this.subscribe(params);
    if (method === "engine.request") return engineReply(await this.engine(params as EngineParams));
    const done = await this.desktop(method, params);
    if (done.ok === false) throw done.error ?? { code: "error", message: "The desktop refused." };
    return done.result ?? null;
  }

  private async subscribe(params: unknown) {
    const topics = Array.isArray((params as { topics?: unknown })?.topics) ? ((params as { topics: unknown[] }).topics).map(String) : [];
    const desktop = topics.filter((topic) => topic !== "owner");
    if (desktop.length > 0) {
      for (const topic of desktop) this.desktopTopics.add(topic);
      const done = await this.desktop("events.subscribe", { topics: desktop });
      if (done.ok === false) {
        for (const topic of desktop) this.desktopTopics.delete(topic);
        throw done.error ?? { code: "error", message: "The desktop refused the subscription." };
      }
    }
    if (topics.includes("owner")) this.prime();
    return { topics };
  }

  private open(): LinkChannel {
    // The bridge queues while CONNECTING; a request reaching here without a
    // session was sent in the moment between a drop and the bridge seeing it.
    if (!this.channel) throw { code: "link_down", message: "The link to your computer is down. It reconnects by itself." };
    this.primed = true;
    return this.channel;
  }

  private engine(params: EngineParams): Promise<Assembled> {
    const channel = this.open();
    return channel.request({
      k: "req",
      target: "engine",
      method: String(params.method ?? "GET"),
      path: String(params.path ?? "/"),
      ...(params.contentType ? { headers: { "content-type": String(params.contentType) } } : {}),
      ...(params.bodyBase64 ? { body: String(params.bodyBase64), enc: "b64" as const } : {}),
    });
  }

  private desktop(method: string, params: unknown): Promise<Assembled> {
    return this.open().request({ k: "req", target: "desktop", method, params });
  }
}

type EngineParams = { method?: unknown; path?: unknown; contentType?: unknown; bodyBase64?: unknown };

/** An error as the bridge reads one: `{code, message}`. */
function asError(reason: unknown): { code: string; message: string } {
  if (reason && typeof reason === "object") {
    const { code, message } = reason as { code?: unknown; message?: unknown };
    if (typeof message === "string") return { code: typeof code === "string" ? code : "error", message };
  }
  return { code: "link_error", message: errorText(reason) };
}
