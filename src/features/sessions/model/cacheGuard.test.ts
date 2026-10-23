import { describe, expect, it } from "vitest";
import type { Session } from "./session";
import { cacheLabel, coldSend, compactDue, COMPACT_BEFORE_MS, LARGE_CONTEXT_TOKENS } from "./cacheGuard";
import {
  cacheTtlFromUsage,
  turnMetricsFromResult,
} from "../../../integrations/harness/providers/claude/claudeProtocol";

const HOUR = 60 * 60_000;

/** A session whose last turn started at 0, ran 1 s, and wrote a cache living `ttl`. */
const session = (ttl: number | undefined, used: number, extra: Partial<Session> = {}) =>
  ({
    id: "s",
    busy: false,
    context: { used },
    blocks: [
      { id: "u", role: "user", text: "go", startedAt: 0, durationMs: 1000, ...(ttl ? { turnMetrics: { cacheTtlMs: ttl } } : {}) },
      { id: "a", role: "assistant", text: "done" },
    ],
    ...extra,
  }) as unknown as Session;

describe("the cache's lifetime comes from the agent's own report", () => {
  it("as Claude Code writes it in its usage", () => {
    expect(cacheTtlFromUsage({ cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1377 } })).toBe(HOUR);
    expect(cacheTtlFromUsage({ cache_creation: { ephemeral_5m_input_tokens: 900, ephemeral_1h_input_tokens: 0 } })).toBe(5 * 60_000);
    expect(cacheTtlFromUsage({ cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } })).toBeUndefined();
    expect(cacheTtlFromUsage({ input_tokens: 3 })).toBeUndefined();
  });

  it("rides on the turn's metrics, from the result or its last request", () => {
    const written = { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 40 };
    expect(turnMetricsFromResult({ usage: { input_tokens: 5, cache_creation: written } })?.cacheTtlMs).toBe(HOUR);
    expect(
      turnMetricsFromResult({ usage: { input_tokens: 5, iterations: [{ cache_creation: written }] } })?.cacheTtlMs,
    ).toBe(HOUR);
    expect(turnMetricsFromResult({ usage: { input_tokens: 5 } })?.cacheTtlMs).toBeUndefined();
  });
});

describe("the cache's state is always shown when known", () => {
  it("warm with the minutes left, then cold; nothing for an agent that does not say", () => {
    expect(cacheLabel(session(HOUR, 1000), 1000 + 18 * 60_000)).toBe("Cache warm · 42 min left");
    expect(cacheLabel(session(HOUR, 1000), 1000 + HOUR)).toBe("Cache cold");
    expect(cacheLabel(session(undefined, 1000), 1000)).toBeNull();
    // While a turn runs it uses the cache: shown as warm, not hidden.
    expect(cacheLabel(session(HOUR, 1000, { busy: true }), 1000 + 2 * HOUR)).toBe("Cache warm · in use");
    expect(cacheLabel(session(undefined, 1000, { busy: true }), 1000)).toBeNull();
  });
});

describe("coming back to an expired cache", () => {
  it("is said once it expired, on a large context only", () => {
    const big = session(HOUR, 180_000);
    expect(coldSend(big, HOUR)).toBeNull();
    expect(coldSend(big, HOUR + 1000 + 59 * 60_000)).toEqual({ idleMinutes: 119, tokens: 180_000 });
    expect(coldSend(session(HOUR, LARGE_CONTEXT_TOKENS - 1), 3 * HOUR)).toBeNull();
  });

  it("is never said for an agent that did not report a lifetime, or while it works", () => {
    expect(coldSend(session(undefined, 180_000), 10 * HOUR)).toBeNull();
    expect(coldSend(session(HOUR, 180_000, { busy: true }), 10 * HOUR)).toBeNull();
  });
});

describe("compacting before an hour-long cache expires", () => {
  it("comes due in the last minutes before expiry, once per idle spell", () => {
    const s = session(HOUR, 180_000);
    const done = new Set<string>();
    const expires = 1000 + HOUR;
    expect(compactDue(s, expires - COMPACT_BEFORE_MS - 1, done)).toBeNull();
    const spell = compactDue(s, expires - COMPACT_BEFORE_MS, done);
    expect(spell).toBe("s:1000");
    done.add(spell!);
    expect(compactDue(s, expires - 1000, done)).toBeNull();
    expect(compactDue(s, expires + 1, new Set())).toBeNull();
  });

  it("not for a 5-minute cache, a small context, or one already compacted", () => {
    const due = (s: Session, ttl: number) => compactDue(s, 1000 + ttl - 60_000, new Set());
    expect(due(session(5 * 60_000, 180_000), 5 * 60_000)).toBeNull();
    expect(due(session(HOUR, 10_000), HOUR)).toBeNull();
    expect(due(session(HOUR, 180_000, { context: { used: 180_000, compacted: true } } as never), HOUR)).toBeNull();
  });
});
