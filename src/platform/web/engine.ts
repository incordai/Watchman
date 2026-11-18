// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The memory engine, for the app in a browser tab.
//
// The window calls the engine on its own computer over HTTP, at
// `ENGINE_ORIGIN` (`config/engineApi.ts`), with plain `fetch` and, for the
// owner console, an `EventSource`. In a tab on a phone that address is the
// phone itself, so `install.ts` puts these two in their place: an engine
// request goes over the WebSocket as `engine.request` and the desktop passes
// it to its engine (`src-tauri/src/runtime/engine.rs`); the owner console's
// stream arrives as the `owner` topic and the notification bus as the
// `notifications` topic (`bridge.ts` EVENT_TOPICS). Every other request and
// stream is the browser's own.

import { ENGINE_API, ENGINE_ORIGIN } from "../../config/engineApi";

/** The bridge's API call (`bridge.ts` `createBridge` → `call`). */
type Call = (method: string, params: unknown) => Promise<unknown>;

/** What `engine.request` answers. */
type EngineReply = { status: number; contentType: string; bodyBase64: string };

/** The app event carrying one event of the owner stream (`engine.rs` OWNER_STREAM_EVENT). */
export const OWNER_STREAM_EVENT = "engine-owner-stream";
/** The app event carrying one notification of the engine's bus (`engine.rs` NOTIFICATIONS_EVENT). */
export const NOTIFICATIONS_EVENT = "engine-notifications";

/** Statuses a Response may not carry a body with. */
const NO_BODY = new Set([101, 103, 204, 205, 304]);

const engineOrigin = () => new URL(ENGINE_ORIGIN).origin;

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(text);
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

/**
 * `fetch` that sends a request for the engine to the desktop, and leaves
 * every other request to `browserFetch`. A refusal (read access asking for a
 * change, say) or an engine that isn't running rejects as a network failure
 * does, with the desktop's reason, which is what the pages already handle.
 */
export function engineFetch(call: Call, browserFetch: typeof fetch): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== engineOrigin()) return browserFetch(input, init);
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? null
        : new Uint8Array(await request.arrayBuffer());
    // The caller's signal (its own cancel, or `memoryEngine.ts` fetchEngine's
    // time limit) ends the wait here as it would end the browser's fetch.
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal?.aborted) throw signal.reason;
    const aborted = new Promise<never>((_, reject) =>
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
    let reply: EngineReply;
    try {
      reply = (await Promise.race([
        call("engine.request", {
          method: request.method,
          path: `${url.pathname}${url.search}`,
          contentType: request.headers.get("content-type") ?? undefined,
          bodyBase64: body && body.length > 0 ? toBase64(body) : undefined,
        }),
        aborted,
      ])) as EngineReply;
    } catch (reason) {
      if (signal?.aborted) throw signal.reason;
      throw new TypeError(typeof reason === "string" ? reason : String(reason));
    }
    const bytes = NO_BODY.has(reply.status) ? null : fromBase64(reply.bodyBase64);
    return new Response(bytes as BodyInit | null, {
      status: reply.status,
      headers: reply.contentType ? { "content-type": reply.contentType } : {},
    });
  };
}

/** The bridge's event plumbing (`bridge.ts` `internals` / `eventInternals`). */
type EventPlumbing = {
  invoke(command: string, args: Record<string, unknown>): Promise<unknown>;
  transformCallback(callback: (data: unknown) => void): number;
  unregisterListener(event: string, id: number): void;
};

type Listener = EventListenerOrEventListenerObject;

/**
 * One of the engine's live streams (the owner console's, the notification
 * bus) as an `EventSource`: each event the desktop passes on as the app
 * event `event` is dispatched by its name, as the browser's would be. Only
 * what the pages use is here: named events and `message`, `onopen`,
 * `onerror`, `readyState` and `close`. It keeps its own listeners rather than
 * extend `EventTarget`, whose `on…` handling differs between environments.
 */
class PipedStream {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly withCredentials = false;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private listener: number | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(
    readonly url: string,
    private readonly plumbing: EventPlumbing,
    private readonly event: string,
  ) {
    const listener = plumbing.transformCallback((data) => this.deliver(data));
    this.listener = listener;
    plumbing.invoke("plugin:event|listen", { event, handler: listener }).then(
      () => {
        if (this.readyState === PipedStream.CLOSED) return;
        this.readyState = PipedStream.OPEN;
        this.fire(new Event("open"), this.onopen);
      },
      () => {
        if (this.readyState === PipedStream.CLOSED) return;
        this.close();
        this.fire(new Event("error"), this.onerror);
      },
    );
  }

  private deliver(data: unknown) {
    if (this.readyState === PipedStream.CLOSED) return;
    const payload = (data as { payload?: { event?: unknown; data?: unknown; id?: unknown } } | null)
      ?.payload;
    if (!payload) return;
    const name = typeof payload.event === "string" && payload.event ? payload.event : "message";
    const event = new MessageEvent(name, {
      data: typeof payload.data === "string" ? payload.data : "",
      lastEventId: typeof payload.id === "string" ? payload.id : "",
      origin: engineOrigin(),
    });
    this.fire(event, name === "message" ? this.onmessage : null);
  }

  addEventListener(type: string, listener: Listener | null) {
    if (!listener) return;
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: Listener | null) {
    if (listener) this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    for (const listener of [...(this.listeners.get(event.type) ?? [])]) {
      if (typeof listener === "function") listener.call(this, event);
      else listener.handleEvent(event);
    }
    return true;
  }

  private fire<E extends Event>(event: E, handler: ((event: E) => void) | null) {
    handler?.(event);
    this.dispatchEvent(event);
  }

  close() {
    this.readyState = PipedStream.CLOSED;
    if (this.listener !== null) {
      this.plumbing.unregisterListener(this.event, this.listener);
      this.listener = null;
    }
  }
}

/**
 * `EventSource` that hands the engine's live streams over from the desktop
 * (the owner console's, as `OWNER_STREAM_EVENT`; the notification bus, as
 * `NOTIFICATIONS_EVENT`), and opens any other stream with
 * `BrowserEventSource`.
 */
export function engineEventSource(
  plumbing: EventPlumbing,
  BrowserEventSource: typeof EventSource | undefined,
): typeof EventSource {
  const piped = new Map([
    [new URL(`${engineOrigin()}${ENGINE_API.owner.stream}`).href, OWNER_STREAM_EVENT],
    [new URL(`${engineOrigin()}${ENGINE_API.owner.notifications}`).href, NOTIFICATIONS_EVENT],
  ]);
  function EngineEventSource(url: string | URL, init?: EventSourceInit) {
    const href = new URL(String(url), location.href).href;
    const event = piped.get(href);
    if (event) return new PipedStream(href, plumbing, event);
    if (!BrowserEventSource) throw new TypeError("EventSource isn't available here");
    return new BrowserEventSource(url, init);
  }
  Object.assign(EngineEventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
  return EngineEventSource as unknown as typeof EventSource;
}
