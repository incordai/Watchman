// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { HarnessEvent } from "../../integrations/harness";
import { forgetHarnessSession, isLiveHarness } from "../../integrations/harness";
import { finishSessionScratch } from "../../integrations/harness/core/sessionScratch";
import { syncDockBadge } from "../../features/notifications/model/dockBadge";
import { clearAtExpiry } from "../../features/sessions/model/memoryHandoff";
import { requestOutgoingHandoff } from "../../features/sessions/model/handoffTurn";
import { sessionWorkCwd, type Session } from "../../features/sessions/model/session";
import {
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import {
  appendReadyHandoff,
  isPreparingHandoff,
  sessionChildHarnesses,
} from "../../features/sessions/model/handoff";
import { isWebClient } from "../../platform/web/mode";
import { appLog } from "../../shared/appLog";
import { cacheLog, cacheSavingUsd, guardStatement, guardTick } from "../../features/sessions/model/cacheGuard";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { canCompactHarnessContext } from "../../integrations/harness/core/registry";
import { loadCacheExpiryAction } from "../../features/settings/model/settings";
import type { MemoryPriming } from "../../features/sessions/model/memoryPriming";

/*
 * THE CACHE GUARD (`cacheGuard.ts`), for the workspace (`App.tsx` Workspace):
 * before an idle session's prompt cache expires, its agent writes a handoff
 * to memory and its conversation is cleared, or it is compacted, as the owner
 * set it (Settings → General → Before the cache expires).
 */

export type CacheGuardInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  /** Each session's turn generation, bumped so a stale run gives up. */
  turnGen: MutableRefObject<Map<string, number>>;
  memoryPrimed: MutableRefObject<MemoryPriming>;
  toolsPrimed: MutableRefObject<MemoryPriming>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  /** `away`: the guard compacts it while the owner is away, and says so as a statement when done (`guardStatement`). */
  onCompactContext: (sessionId: string, options?: { handoffTried?: boolean; away?: boolean }) => unknown;
};

function setBusy(input: CacheGuardInput, sessionId: string, busy: boolean, patch: Partial<Session> = {}) {
  const next = input.sessionsRef.current.map((session) =>
    session.id === sessionId ? { ...session, ...patch, busy } : session,
  );
  input.sessionsRef.current = next;
  syncDockBadge(next);
  input.setSessions(next);
}

function sayStatus(input: CacheGuardInput, sessionId: string, text: string) {
  input.enqueueHarnessEvent(sessionId, { type: "status", text });
  input.flushHarnessEvents();
}

/**
 * The divider marks the fresh thread, and its `pending` makes the next turn
 * carry the handoff just saved, read back from memory (`memoryHandoff.ts`
 * freshThreadHandoff, in the submit path).
 */
function clearToFreshThread(input: CacheGuardInput, sessionId: string) {
  const cleared = input.sessionsRef.current.map((session) =>
    session.id === sessionId
      ? {
          ...appendReadyHandoff(session, session.harness, session.harness),
          providerSessionId: undefined,
          context: undefined,
          pendingSwitch: undefined,
          cacheClearedAt: Date.now(),
          busy: false,
        }
      : session,
  );
  input.sessionsRef.current = cleared;
  syncDockBadge(cleared);
  input.setSessions(cleared);
}

/**
 * THE CACHE GUARD's handoff and clear (the owner, 2026-10-24: "we run
 * handoff from memory, not from Watchman"): before an idle session's cache
 * expires, its agent writes a handoff while that is still a cache read,
 * memory stores it (`memoryHandoff.ts`), and only once memory gives it back
 * is the agent's conversation forgotten. The next message then starts a
 * fresh conversation that the handoff reaches from memory: the engine's
 * session start, and the submit path's `freshThreadHandoff` for the pending
 * divider appended here. A handoff that does not land compacts instead, so
 * nothing is cleared unsaved. Run by the timer in `useCacheGuard`; also the
 * model change's handoff runner (App.tsx `handoffAndClearRef`).
 */
function useClearAtExpiry(input: CacheGuardInput) {
  const { enqueueHarnessEvent, flushHarnessEvents, onCompactContext } = input;
  const latest = useRef(input);
  latest.current = input;
  return useCallback(
    (sessionId: string) => {
      const guard = latest.current;
      const current = guard.sessionsRef.current.find((session) => session.id === sessionId);
      if (!current || current.busy || current.worktreeRemoved || isPreparingHandoff(current)) return;
      const gen = (guard.turnGen.current.get(sessionId) ?? 0) + 1;
      guard.turnGen.current.set(sessionId, gen);
      sayStatus(guard, sessionId, "Saving a handoff to memory before this session's cache expires…");
      setBusy(guard, sessionId, true);
      void (async () => {
        const outcome = await clearAtExpiry({
          cwd: current.cwd,
          providerSessionId: current.providerSessionId,
          ask: (prompt) =>
            requestOutgoingHandoff({
              harness: current.harness,
              sessionId,
              cwd: sessionWorkCwd(current),
              model: current.model,
              modelSettings: current.modelSettings,
              providerAccountId: supportsProviderAccounts(current.harness)
                ? (current.providerAccountId ?? selectedProviderAccountId(current.harness, current.cwd))
                : undefined,
              prompt,
            }),
          forget: async () => {
            const latestSession = guard.sessionsRef.current.find((session) => session.id === sessionId) ?? current;
            for (const harness of sessionChildHarnesses(latestSession)) {
              await forgetHarnessSession(harness, sessionId);
            }
          },
          current: () => guard.turnGen.current.get(sessionId) === gen,
        });
        if (outcome === "stale") return;
        if (outcome === "compact") {
          sayStatus(
            guard,
            sessionId,
            "The handoff did not reach memory, so this session is compacted instead and keeps its context.",
          );
          setBusy(guard, sessionId, false);
          guard.onCompactContext(sessionId, { handoffTried: true, away: true });
          return;
        }
        guard.memoryPrimed.current.forget(sessionId);
        guard.toolsPrimed.current.forget(sessionId);
        // This agent's conversation is over and its process was killed (no
        // SessionEnd hook): the engine ends it and cleans the scratch files it
        // made, leaving what was used in the last two hours.
        void finishSessionScratch(current.providerSessionId);
        // A statement, with what it saves in money when the price table gives it.
        sayStatus(
          guard,
          sessionId,
          `${guardStatement("clear", cacheSavingUsd(current, current.context?.used ?? 0))} Your next message starts a fresh conversation from the handoff.`,
        );
        clearToFreshThread(guard, sessionId);
      })();
    },
    [enqueueHarnessEvent, flushHarnessEvents, onCompactContext],
  );
}

/**
 * THE CACHE GUARD's timer (`cacheGuard.ts` expiryAction): an idle session
 * whose hour-long cache is about to run out gets the owner's setting
 * (Settings → General → Before the cache expires), once per idle spell, in
 * every project: handoff and clear (the default), or compact while the
 * compaction is still a cache read (the owner, 2026-10-23: "compact, else
 * restart"). One that went cold anyway restarts on the next message
 * (`onSubmit`). On the desktop that runs the agents. Returns the handoff and
 * clear, for App.tsx's model change.
 */
export function useCacheGuard(input: CacheGuardInput): (sessionId: string) => void {
  const onClearAtExpiry = useClearAtExpiry(input);
  const { enqueueHarnessEvent, flushHarnessEvents, onCompactContext, sessionsRef } = input;
  const expirySpells = useRef(new Set<string>());
  useEffect(() => {
    if (isWebClient()) return;
    const done = expirySpells.current;
    const timer = window.setInterval(() => {
      // The decisions are `guardTick`'s (the hand-off and clear, the compaction before expiry, the smart
      // compaction, and the sessions left alone), tested there; this logs each and carries it out.
      for (const step of guardTick(
        sessionsRef.current,
        Date.now(),
        done,
        loadCacheExpiryAction(),
        isLiveHarness,
        canCompactHarnessContext,
        (id) => Boolean(orchestrator.activeRun(id)),
      )) {
        const line = cacheLog(step);
        appLog(line.event, line.detail);
        if (step.action === "left") continue;
        if (step.action === "clear") {
          onClearAtExpiry(step.id);
          continue;
        }
        if (step.trigger === "smart") {
          enqueueHarnessEvent(step.id, {
            type: "status",
            text: `Compacting in the background: ${step.reason}, so each next turn re-reads less.`,
          });
          flushHarnessEvents();
          onCompactContext(step.id);
          continue;
        }
        // Said as a statement when it is done (`away`), not asked.
        onCompactContext(step.id, { away: true });
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [enqueueHarnessEvent, flushHarnessEvents, onClearAtExpiry, onCompactContext]);
  return onClearAtExpiry;
}
