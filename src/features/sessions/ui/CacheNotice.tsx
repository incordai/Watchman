import { useEffect, useState } from "react";
import type { Session } from "../model/session";
import { coldSend } from "../model/cacheGuard";

/*
 * Said above the composer before a message goes to a session whose cache has
 * expired on a large context (`cacheGuard.ts` coldSend): the next message
 * starts a fresh session (`App.tsx` onSubmit, `restartsCold`) rather than
 * re-read all of it at full price. "Compact first" shrinks it and keeps the
 * conversation here.
 * Shown by `SessionPane.tsx`; its own minute clock, so it appears when the
 * cache runs out even while nothing else redraws the pane.
 */
/** The time now, to the minute: the cache's state changes when it runs out, with nothing else to redraw. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** The warm or cold state itself is the composer's circle (`cacheGuard.ts` cacheDot); this is only the warning. */
export function CacheNotice({ session, onCompact }: { session: Session; onCompact: () => void }) {
  const now = useMinuteClock();
  const cold = coldSend(session, now);
  if (!cold) return null;
  const hours = cold.idleMinutes >= 120 ? `${Math.floor(cold.idleMinutes / 60)} hours` : `${cold.idleMinutes} minutes`;
  return (
    <div
      role="status"
      className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
    >
      <span className="min-w-0 flex-1 text-foreground">
        Idle {hours}: this session's cache has expired. Going on here would re-read about{" "}
        {Math.round(cold.tokens / 1000)}K tokens at full price, so your next message starts a fresh session
        that carries on from where this one left off. Compact first to stay in this one.
      </span>
      <button
        type="button"
        className="rounded-md border border-border bg-background px-3 py-1 font-medium hover:bg-muted"
        onClick={onCompact}
      >
        Compact first
      </button>
    </div>
  );
}
