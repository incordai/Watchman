import { useEffect, useState } from "react";
import type { Session } from "../model/session";
import { cacheLabel, coldSend } from "../model/cacheGuard";

/*
 * Said above the composer before a message goes to a session whose cache has
 * expired on a large context (`cacheGuard.ts` coldSend): the next message
 * starts a fresh session (`App.tsx` onSubmit, `restartsCold`) rather than
 * re-read all of it at full price. "Compact first" shrinks it and keeps the
 * conversation here.
 * Shown by `SessionPane.tsx`; its own minute clock, so it appears when the
 * cache runs out even while nothing else redraws the pane.
 */
export function CacheNotice({ session, onCompact }: { session: Session; onCompact: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const cold = coldSend(session, now);
  if (!cold) {
    const label = cacheLabel(session, now);
    return label ? (
      <div className="mb-1 px-1 text-[11px] text-muted-foreground" aria-live="polite">
        {label}
      </div>
    ) : null;
  }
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
