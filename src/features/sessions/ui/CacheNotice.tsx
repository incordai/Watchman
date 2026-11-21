// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import type { Session } from "../model/session";
import { appLog } from "../../../shared/appLog";
import { canCompactHarnessContext } from "../../../integrations/harness/core/registry";
import { loadCacheExpiryAction } from "../../settings/model/settings";
import { cacheLog, coldCompactDue, coldNotice, coldNoticeText, coldSend } from "../model/cacheGuard";

/*
 * Said above the composer for a session whose cache has expired on a large
 * context (`cacheGuard.ts` coldSend). Not a question (the owner, 2026-11-21): the
 * guard compacts it under the owner's setting and says so; where the agent
 * cannot compact, the next message starts a fresh session (`restartsCold`).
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

/**
 * The idle spells the guard has already compacted from here (`cacheGuard.ts` coldCompactDue), for this app's run:
 * once each, however often the pane is drawn.
 */
const autoCompacted = new Set<string>();

/**
 * The cache guard's word above the composer (the owner, 2026-11-21: "it should say it is compacted, as it saves you
 * money"): a STATEMENT, never a question. The cache expired on a large context while the owner was away, so under the
 * owner's setting the guard compacts it now (`coldCompactDue`) and says so; the transcript then says what it saved
 * (`guardStatement`). With the setting off nothing is done and the bar only says the cache is cold. The numbers are in
 * the details, not in the sentence.
 */
export function CacheNotice({
  session,
  onCompact,
  setting = loadCacheExpiryAction(),
  canCompact = canCompactHarnessContext(session.harness),
}: {
  session: Session;
  /** Compacts the session; the guard's own (`away`), so a statement follows when it is done. */
  onCompact: () => void;
  setting?: "handoff" | "compact" | "off";
  canCompact?: boolean;
}) {
  const now = useMinuteClock();
  const cold = coldSend(session, now);
  const due = coldCompactDue(session, now, setting, canCompact, autoCompacted);
  useEffect(() => {
    // Once per idle spell, whatever redraws: the spell is marked before the compaction starts.
    if (!due || autoCompacted.has(due.gap)) return;
    autoCompacted.add(due.gap);
    const line = cacheLog({ id: session.id, action: "compact", tokens: due.tokens, reason: due.reason, trigger: "idle" });
    appLog(line.event, line.detail);
    onCompact();
  }, [due, session.id, onCompact]);
  if (!cold) return <ColdNoticeBar session={session} now={now} />;
  const idle = cold.idleMinutes >= 120 ? `${Math.floor(cold.idleMinutes / 60)} hours` : `${cold.idleMinutes} minutes`;
  const says =
    setting === "off"
      ? "This session's cache has gone cold, so your next message costs more. Automatic compaction is off (Settings, Agents)."
      : canCompact
        ? "Compacting while you were away, so your next message costs less."
        : "This session's cache has gone cold, so your next message starts a fresh session that carries on from where this one left off.";
  return (
    <div
      role="status"
      data-cache-guard-statement={setting === "off" ? "off" : canCompact ? "compacting" : "fresh"}
      className="mb-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-sm"
    >
      <span className="text-foreground">{says}</span>
      <details className="mt-1 text-xs text-content/70">
        <summary className="cursor-pointer">Details</summary>
        Idle {idle}; about {Math.round(cold.tokens / 1000)}K tokens of context would be read again at full price.
      </details>
    </div>
  );
}
