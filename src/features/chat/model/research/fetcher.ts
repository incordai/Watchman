import { invoke } from "@tauri-apps/api/core";
import type { RawFetcher } from "./types";

/*
 * The one way Research's last-30-days sources reach the web: this machine's
 * headless web reader (Inbrowse, shipped as web-reader.exe), through
 * src-tauri/src/web_reader.rs `web_fetch_raw`, which hands back a response
 * body as sent (http(s) and public addresses only, 1 MB at most). Siblings on
 * the same reader: webReader.ts (`web_search`, `web_page_text`) for Research's
 * planned tasks and the web source (sources/web.ts).
 *
 * Adapters take a `RawFetcher` (types.ts), never this module, so the fetch
 * path can change without touching them; pipeline.ts wraps it in
 * `guardedFetcher` (a per-request timeout and a cap on requests at once).
 */

/** The reader's raw-body command. */
export const readerFetcher: RawFetcher = (url) => invoke<string>("web_fetch_raw", { url });

/** One request may take this long before the stage stops waiting on it. */
export const REQUEST_TIMEOUT_MS = 20_000;
/** At most this many reader processes at once: each is a process on the owner's machine. */
export const MAX_PARALLEL_REQUESTS = 4;

/**
 * `fetcher` with a timeout per request, a cap on requests in flight, and
 * http(s) addresses only; the signal stops waiting (the reader process itself
 * is ended by web_reader.rs's own deadline).
 */
export function guardedFetcher(
  fetcher: RawFetcher,
  timeoutMs = REQUEST_TIMEOUT_MS,
  parallel = MAX_PARALLEL_REQUESTS,
): RawFetcher {
  let running = 0;
  const waiting: (() => void)[] = [];
  const acquire = () =>
    running < parallel
      ? (running++, Promise.resolve())
      : new Promise<void>((resolve) => waiting.push(() => (running++, resolve())));
  const release = () => {
    running--;
    waiting.shift()?.();
  };
  return async (url, signal) => {
    if (!/^https?:\/\//i.test(url)) throw new Error("only http(s) addresses are fetched");
    await acquire();
    try {
      return await withTimeout(fetcher(url, signal), timeoutMs, signal, `${hostOf(url)} took too long`);
    } finally {
      release();
    }
  };
}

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

/** A body parsed as JSON; a page that isn't (a block page, a login wall) is an error naming the host. */
export async function fetchJson(fetchRaw: RawFetcher, url: string, signal?: AbortSignal): Promise<unknown> {
  const body = await fetchRaw(url, signal);
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${hostOf(url)} did not answer with data`);
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "the site";
  }
}

/** A record's field as a record, or an empty one. */
export function obj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/** A field as an array, or an empty one. */
export function arr(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : [];
}
