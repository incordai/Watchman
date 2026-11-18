// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { LinkChannel, LinkState } from "./relayClient";

/*
 * Whether the paired computer is answering, found by asking it. The relay
 * learns a computer has gone only from its own 30 s ping and 90 s silence
 * (`relayClient.ts` RELAY_TIMING, and the engine's socket likewise), so a
 * computer switched off or asleep looked connected for up to a minute and a
 * half, and anything the phone asked in that time waited with no end.
 *
 * While the app is on screen this sends the desktop a small request
 * (`runtime.status`) every few seconds, and at once when the app comes back
 * into view. Any answer means the computer is up; an answer that no desktop
 * took (`no_desktop`, from the engine's `/v1/link/local` slot) means the
 * computer is on but Watchman is not running there. Two unanswered checks in a
 * row mean it is not answering: what the phone was waiting on is failed with
 * that reason, and the relay socket is redialled, since a phone back from
 * sleep can hold a socket that is no longer there.
 *
 * Built by `installLink.ts`, which shows the result in its status strip;
 * reads and restarts `relayClient.ts` RelayClient.
 */

export type Liveness = "unknown" | "up" | "watchman-closed" | "unreachable";

/** What liveness needs of the relay client: its session, its state, and its two levers. */
export interface LivenessRelay {
  readonly openChannel: Pick<LinkChannel, "request"> | null;
  readonly current: LinkState;
  restart(reason: string): void;
  failPending(reason: string): void;
}

export interface LivenessOptions {
  relay: LivenessRelay;
  onChange: (status: Liveness) => void;
  /** Whether the app is on screen; a hidden page is not checked (a phone suspends it anyway). */
  visible?: () => boolean;
  intervalMs?: number;
  timeoutMs?: number;
  /** Unanswered checks in a row before the computer counts as not answering. */
  misses?: number;
}

export const LIVENESS_TIMING = { intervalMs: 10_000, timeoutMs: 6_000, misses: 2 };

export const NOT_ANSWERING = "Your computer isn't answering. It may be off, asleep or offline.";

export class LinkLiveness {
  private status: Liveness = "unknown";
  private missed = 0;
  private checking = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private readonly misses: number;
  private readonly visible: () => boolean;

  constructor(private readonly options: LivenessOptions) {
    this.intervalMs = options.intervalMs ?? LIVENESS_TIMING.intervalMs;
    this.timeoutMs = options.timeoutMs ?? LIVENESS_TIMING.timeoutMs;
    this.misses = options.misses ?? LIVENESS_TIMING.misses;
    this.visible = options.visible ?? (() => typeof document === "undefined" || document.visibilityState === "visible");
  }

  get current(): Liveness {
    return this.status;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One check now (the app came into view, say). Skipped while one is out or there is no session to ask on. */
  async check(): Promise<void> {
    if (this.checking || !this.visible()) return;
    const relay = this.options.relay;
    const channel = relay.openChannel;
    // Without an open session the relay's own state already says why.
    if (relay.current.kind !== "ready" || !channel) return;
    this.checking = true;
    try {
      const answer = await withTimeout(
        channel.request({ k: "req", target: "desktop", method: "runtime.status", params: {} }),
        this.timeoutMs,
      );
      this.missed = 0;
      const code = answer.ok === false ? (answer.error as { code?: unknown } | undefined)?.code : undefined;
      this.set(code === "no_desktop" ? "watchman-closed" : "up");
    } catch (reason) {
      if (reason !== TIMED_OUT) {
        // The session ended under the check: the relay reopens it and says so itself.
        return;
      }
      this.missed += 1;
      if (this.missed >= this.misses && this.status !== "unreachable") {
        this.set("unreachable");
        relay.failPending(NOT_ANSWERING);
        relay.restart("your computer stopped answering");
      }
    } finally {
      this.checking = false;
    }
  }

  private set(next: Liveness) {
    if (next === this.status) return;
    this.status = next;
    this.options.onChange(next);
  }
}

const TIMED_OUT = Symbol("timed out");

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(TIMED_OUT), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (reason) => {
        clearTimeout(timer);
        reject(reason);
      },
    );
  });
}
