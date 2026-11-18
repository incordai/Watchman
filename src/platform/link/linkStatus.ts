// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Liveness } from "./linkLiveness";
import type { LinkChannel, LinkState } from "./relayClient";

/*
 * What the phone's loading screen says while the link to the desktop comes up
 * (`app/web/LinkConnecting.tsx`, shown by `main.tsx` until the app renders).
 *
 * Before this the phone waited on the link with no end and said nothing: the
 * app's first calls queue in the bridge until a session opens
 * (`web/bridge.ts` send, `linkSocket.ts` CONNECTING), the boot splash covers
 * the page until they answer (`main.tsx` bootDesktop, `index.html`), and the
 * only words about the link went to `installLink.ts`'s status strip, under
 * that splash. A desktop that was off left the phone spinning.
 *
 * This reads the relay client's state and session (`relayClient.ts`) and the
 * desktop check (`linkLiveness.ts`) and gives one answer:
 *
 *   connecting    the first attempt, for at most LINK_WAIT_MS
 *   reconnecting  the link was up and dropped, for at most LINK_WAIT_MS
 *   unreachable   the relay says the desktop is offline, the desktop stopped
 *                 answering, Watchman isn't running there, or the wait ran out
 *   connected     a session is open and the desktop has not said otherwise
 *
 * It only reports: the retrying is the relay client's own (its backoff after
 * a drop, its reopen when the desktop comes back online, its redial after an
 * open nobody answered) and liveness's redial, so the phone recovers by itself
 * and this follows. `retry` asks the relay client for an attempt now.
 * Built by `installLink.ts`, which tells it when liveness changes and hands it
 * to `main.tsx` through `whenLinkStatus`.
 */

/** How long the phone waits on the desktop before saying it can't be reached. */
export const LINK_WAIT_MS = 10_000;

export type LinkPhase = "connecting" | "reconnecting" | "unreachable" | "connected";

/** Why the desktop can't be reached: it is off or not answering, the relay can't be reached, or Watchman is closed. */
export type LinkCause = "desktop" | "relay" | "watchman";

export interface LinkStatus {
  phase: LinkPhase;
  /** Set when `phase` is "unreachable". */
  cause: LinkCause | null;
}

/** What the watch needs of the relay client (`relayClient.ts` RelayClient). */
export interface StatusRelay {
  readonly current: LinkState;
  readonly openChannel: LinkChannel | null;
  onState(listener: (state: LinkState) => void): () => void;
  onChannel(listener: (channel: LinkChannel | null) => void): () => void;
  retryNow(): void;
}

export interface LinkStatusOptions {
  relay: StatusRelay;
  /** The paired desktop's engine id. */
  engine: string;
  /** The desktop check's latest answer (`linkLiveness.ts` LinkLiveness.current). */
  liveness: () => Liveness;
  waitMs?: number;
}

export class LinkStatusWatch {
  private status: LinkStatus = { phase: "connecting", cause: null };
  private everConnected = false;
  /** The bounded wait ran out without a session. */
  private waitedOut = false;
  /** A retry was asked for: say "connecting" until the relay has signed in afresh. */
  private retrying = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly waitMs: number;
  private readonly listeners = new Set<(status: LinkStatus) => void>();
  private readonly unlisten: (() => void)[] = [];

  constructor(private readonly options: LinkStatusOptions) {
    this.waitMs = options.waitMs ?? LINK_WAIT_MS;
    this.unlisten.push(
      options.relay.onState((state) => {
        // A fresh sign-in has fresh news about the desktop.
        if (state.kind === "ready") this.retrying = false;
        this.update();
      }),
      options.relay.onChannel(() => this.update()),
    );
    this.update();
  }

  get current(): LinkStatus {
    return this.status;
  }

  /** Calls `listener` on each change; the current status is read with `current`. */
  subscribe(listener: (status: LinkStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The desktop check changed its answer (`installLink.ts` passes LinkLiveness's onChange). */
  livenessChanged(): void {
    this.update();
  }

  /** A new attempt now (the loading screen's Retry): the wait starts over. */
  retry(): void {
    this.waitedOut = false;
    this.retrying = true;
    this.clearTimer();
    this.options.relay.retryNow();
    this.update();
  }

  stop(): void {
    this.clearTimer();
    for (const stop of this.unlisten.splice(0)) stop();
    this.listeners.clear();
  }

  private compute(): LinkStatus {
    const relay = this.options.relay;
    const liveness = this.options.liveness();
    if (relay.openChannel && liveness !== "unreachable") {
      if (liveness === "watchman-closed") return { phase: "unreachable", cause: "watchman" };
      return { phase: "connected", cause: null };
    }
    if (!this.retrying) {
      const state = relay.current;
      const mine = state.kind === "ready" ? state.engines.find((e) => e.id === this.options.engine) : undefined;
      if (mine && !mine.online) return { phase: "unreachable", cause: "desktop" };
      if (liveness === "unreachable") return { phase: "unreachable", cause: "desktop" };
    }
    if (this.waitedOut) {
      return { phase: "unreachable", cause: relay.current.kind === "ready" ? "desktop" : "relay" };
    }
    return { phase: this.everConnected ? "reconnecting" : "connecting", cause: null };
  }

  private update() {
    const next = this.compute();
    if (next.phase === "connected") {
      this.everConnected = true;
      this.waitedOut = false;
      this.retrying = false;
      this.clearTimer();
    } else if (!this.timer && !this.waitedOut) {
      // Bounded: however the desktop fails to answer, the phone says so after waitMs.
      this.timer = setTimeout(() => {
        this.timer = null;
        this.waitedOut = true;
        this.retrying = false;
        this.update();
      }, this.waitMs);
    }
    if (next.phase === this.status.phase && next.cause === this.status.cause) return;
    this.status = next;
    for (const listener of this.listeners) listener(next);
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

// The watch for this page, set by `installLink.ts` once the phone is paired
// and read by `main.tsx`, which shows the loading screen with it.
let published: LinkStatusWatch | null = null;
const waiting: ((watch: LinkStatusWatch) => void)[] = [];

export function publishLinkStatus(watch: LinkStatusWatch): void {
  published = watch;
  for (const resolve of waiting.splice(0)) resolve(watch);
}

/** Settles with the page's watch once the phone is paired and the link started. */
export function whenLinkStatus(): Promise<LinkStatusWatch> {
  if (published) return Promise.resolve(published);
  return new Promise((resolve) => waiting.push(resolve));
}
