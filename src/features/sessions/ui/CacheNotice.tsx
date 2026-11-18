// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import type { Session } from "../model/session";
import { coldNotice, coldNoticeText, coldSend } from "../model/cacheGuard";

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

/**
 * The idle gaps whose cache-cold notice the owner closed, for this app's run: each is said once
 * (`cacheGuard.ts` coldNotice), however often the pane is drawn or reopened.
 */
const closedGaps = new Set<string>();

/**
 * The cache-cold notice (`cacheGuard.ts` coldNotice, the owner, 2026-11-15): idle longer than the
 * cache lives, so the next message re-reads the whole conversation. A notice: the message still goes.
 */
function ColdNoticeBar({ session, now }: { session: Session; now: number }) {
  const [, redraw] = useState(0);
  const notice = coldNotice(session, now, closedGaps);
  if (!notice) return null;
  return (
    <div
      role="status"
      data-cache-cold-notice={notice.gap}
      className="mb-2 flex items-start gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-sm"
    >
      <span className="min-w-0 flex-1 text-foreground">{coldNoticeText(notice)}</span>
      <button
        type="button"
        aria-label="Close the cache notice"
        className="rounded-md px-2 text-content/60 hover:bg-muted hover:text-content"
        onClick={() => {
          closedGaps.add(notice.gap);
          redraw((n) => n + 1);
        }}
      >
        ×
      </button>
    </div>
  );
}

/** The warm or cold state itself is the composer's circle (`cacheGuard.ts` cacheDot); this is only the warning. */
export function CacheNotice({ session, onCompact }: { session: Session; onCompact: () => void }) {
  const now = useMinuteClock();
  const cold = coldSend(session, now);
  if (!cold) return <ColdNoticeBar session={session} now={now} />;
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
