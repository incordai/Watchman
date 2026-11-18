// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Research's wait on an answer: every source is read by the memory engine now
 * (sources/engine.ts, agentResearch.ts), so what is left here is the one
 * timeout both put around the engine's answer.
 */

/** `work`, or a rejection after `ms` or when `signal` aborts, whichever comes first. */
export function withTimeout<T>(work: Promise<T>, ms: number, signal: AbortSignal | undefined, why: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("stopped"));
    const timer = setTimeout(() => reject(new Error(why)), ms);
    const stop = () => reject(new Error("stopped"));
    signal?.addEventListener("abort", stop, { once: true });
    work.then(
      (value) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        reject(error);
      },
    );
  });
}
