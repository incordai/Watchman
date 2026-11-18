// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Holds the phone's frames back so no one-second span carries more than
 * FRAMES_PER_SEC. The relay drops every frame over its own limit
 * (`server/src/link/mod.rs` MAX_FRAMES_PER_SEC, 50) with a single
 * `rate_limited` warning, so a phone opening with a burst of requests lost
 * some of them and waited on answers that never came. A sliding window, so it
 * holds whichever second the relay counts.
 *
 * Used by `relayClient.ts` (one per socket). Its twin on the engine's socket:
 * `Inmem/src/sync/link/client.rs` Pacer.
 */

export const FRAMES_PER_SEC = 40;

export class FramePacer {
  private readonly sent: number[] = [];
  private readonly queue: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly write: (text: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** Sends `text` now, or as soon as the window has room; order is kept. */
  push(text: string): void {
    this.queue.push(text);
    this.drain();
  }

  /** Frames still waiting (the socket is gone): dropped, never sent on the next one. */
  clear(): void {
    this.queue.length = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  get waiting(): number {
    return this.queue.length;
  }

  private drain(): void {
    if (this.timer) return;
    while (this.queue.length > 0) {
      const at = this.now();
      while (this.sent.length > 0 && at - this.sent[0]! >= 1000) this.sent.shift();
      if (this.sent.length >= FRAMES_PER_SEC) {
        this.timer = setTimeout(() => {
          this.timer = null;
          this.drain();
        }, 1000 - (at - this.sent[0]!));
        return;
      }
      this.sent.push(at);
      this.write(this.queue.shift()!);
    }
  }
}
