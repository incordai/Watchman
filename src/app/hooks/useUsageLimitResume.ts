import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { transferHarnessSessionAccount } from "../../integrations/harness";
import {
  sessionWorkCwd,
  type Session,
  type UsageLimit,
} from "../../features/sessions/model/session";
import {
  USAGE_LIMIT_RESUME_GRACE_MS,
  usageLimitResumeDue,
  withUsageLimitAccount,
} from "../../features/sessions/model/usageLimit";
import {
  providerAccountExists,
  sameProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import {
  fetchClaudeRateLimits,
  fetchCodexRateLimits,
} from "../../features/providers/model/rateLimitsFetch";
import { exhaustedWindowResetAt } from "../../features/providers/model/rateLimits";

/*
 * USAGE LIMITS (`App.tsx` Workspace): a usage-limited session continued
 * under another account of its provider (transcript carried over when the
 * provider allows, `transferHarnessSessionAccount`), resumed once its limit
 * resets when the owner asked for that (`usageLimit.ts`), and the reset time
 * asked of the provider when the stream did not say. Resuming itself is
 * App's `onUsageLimitResume`.
 */

export type UsageLimitResumeInput = {
  sessions: Session[];
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  onUsageLimitResume: (sessionId: string) => void;
  usageResumingRef: MutableRefObject<Set<string>>;
  usageResetLookups: MutableRefObject<WeakSet<UsageLimit>>;
};

export function useUsageLimitResume(input: UsageLimitResumeInput) {
  const {
    sessions,
    sessionsRef,
    setSessions,
    onUsageLimitResume,
    usageResumingRef,
    usageResetLookups,
  } = input;

  /**
   * Continue a usage-limited session under another account of its provider,
   * picked in the usage-limit notice (UsageLimitAccountPicker) or the account
   * menu (`onSelectProviderAccount`). The native transcript is copied to that
   * account first (`transferHarnessSessionAccount`), so the same provider
   * session resumes; if the copy fails, the next turn starts a new thread
   * (`withUsageLimitAccount`) that reads the project's handoff from memory in
   * the submit path (`memoryHandoff.ts`; the limited account cannot be asked
   * to write a new one, so the newest one memory holds is what it gets).
   */
  const usageLimitSwitching = useRef(new Set<string>());
  const onUsageLimitAccountChange = useCallback(
    async (sessionId: string, accountId: string) => {
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      if (
        !session?.usageLimit ||
        session.busy ||
        !supportsProviderAccounts(session.harness) ||
        !providerAccountExists(session.harness, accountId) ||
        sameProviderAccountId(session.providerAccountId, accountId) ||
        usageLimitSwitching.current.has(sessionId)
      )
        return;
      let carried = false;
      if (session.providerSessionId) {
        usageLimitSwitching.current.add(sessionId);
        try {
          await transferHarnessSessionAccount({
            harness: session.harness,
            threadId: sessionId,
            providerSessionId: session.providerSessionId,
            cwd: sessionWorkCwd(session),
            fromAccountId: session.providerAccountId,
            toAccountId: accountId,
            blocks: session.blocks,
          });
          carried = true;
        } catch (error) {
          console.warn(
            "Could not carry the conversation to the other account; continuing from a handoff",
            error,
          );
        } finally {
          usageLimitSwitching.current.delete(sessionId);
        }
        const latest = sessionsRef.current.find(
          (entry) => entry.id === sessionId,
        );
        // The user moved on while the transcript was copied.
        if (
          !latest?.usageLimit ||
          latest.busy ||
          latest.providerSessionId !== session.providerSessionId ||
          !sameProviderAccountId(
            latest.providerAccountId,
            session.providerAccountId,
          )
        )
          return;
      }
      const switchAccount = (sessions: Session[]) =>
        sessions.map((entry) =>
          entry.id === sessionId
            ? withUsageLimitAccount(entry, accountId, carried)
            : entry,
        );
      // The resume below reads the ref, so it must see the new account now.
      sessionsRef.current = switchAccount(sessionsRef.current);
      setSessions(switchAccount);
      onUsageLimitResume(sessionId);
    },
    [onUsageLimitResume],
  );

  const [usageLimitTick, setUsageLimitTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const timers: number[] = [];
    const scheduled = new Set<string>();
    let nextCheck = Number.POSITIVE_INFINITY;
    for (const session of sessions) {
      const limit = session.usageLimit;
      if (!limit?.resumeAtReset || limit.resetsAt == null) continue;
      if (!usageLimitResumeDue(session, now)) {
        nextCheck = Math.min(
          nextCheck,
          limit.resetsAt + USAGE_LIMIT_RESUME_GRACE_MS - now,
        );
        continue;
      }
      if (usageResumingRef.current.has(session.id)) continue;
      usageResumingRef.current.add(session.id);
      scheduled.add(session.id);
      timers.push(
        window.setTimeout(() => {
          usageResumingRef.current.delete(session.id);
          const latest = sessionsRef.current.find(
            (entry) => entry.id === session.id,
          );
          if (latest && usageLimitResumeDue(latest, Date.now())) {
            onUsageLimitResume(session.id);
          }
        }, 0),
      );
    }
    if (Number.isFinite(nextCheck)) {
      // Re-check every minute at most: timers drift while the machine sleeps.
      timers.push(
        window.setTimeout(
          () => setUsageLimitTick((tick) => tick + 1),
          Math.max(1_000, Math.min(nextCheck, 60_000)),
        ),
      );
    }
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      for (const id of scheduled) usageResumingRef.current.delete(id);
    };
  }, [onUsageLimitResume, sessions, usageLimitTick]);

  // The stream does not always say when the limit resets; ask the provider.
  useEffect(() => {
    for (const session of sessions) {
      const limit = session.usageLimit;
      if (!limit || limit.resetsAt != null) continue;
      if (usageResetLookups.current.has(limit)) continue;
      const fetchLimits =
        session.harness === "claude"
          ? fetchClaudeRateLimits
          : session.harness === "codex"
            ? fetchCodexRateLimits
            : undefined;
      if (!fetchLimits) continue;
      usageResetLookups.current.add(limit);
      void fetchLimits(session.providerAccountId).then((limits) => {
        const resetsAt = exhaustedWindowResetAt(limits);
        if (resetsAt == null) return;
        setSessions((prev) =>
          prev.map((entry) =>
            entry.id === session.id && entry.usageLimit === limit
              ? { ...entry, usageLimit: { ...limit, resetsAt } }
              : entry,
          ),
        );
      });
    }
  }, [sessions]);

  return onUsageLimitAccountChange;
}
