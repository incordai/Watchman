// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import {
  applyHarnessEvent,
  canCompactHarnessContext,
  compactHarnessContext,
  isLiveHarness,
  type HarnessEvent,
} from "../../integrations/harness";
import {
  HARNESS_TITLE,
  formatSessionTitle,
  newSession,
  sessionDisplayTitle,
  sessionWorkCwd,
  type Block,
  type ModelTarget,
  type Session,
} from "../../features/sessions/model/session";
import { mergeModelSettings, resolveModel } from "../../features/sessions/model/models";
import {
  appendReadyHandoff,
  buildHandoffComposerCard,
  HANDOFF_TITLE,
  isPreparingHandoff,
  sessionThroughTurn,
  shouldAskOutgoingAgent,
} from "../../features/sessions/model/handoff";
import { requestOutgoingHandoff } from "../../features/sessions/model/handoffTurn";
import {
  writeMemoryHandoff,
  type MemoryHandoffWrite,
} from "../../features/sessions/model/memoryHandoff";
import { inheritedMemoryLink } from "../../features/sessions/model/sessionMemory";
import {
  harnessForTurn,
  turnEditedFiles,
  turnUserRequest,
} from "../../features/sessions/model/secondOpinion";
import { CONTINUE_PROMPT, canAutoContinue } from "../../features/sessions/model/inFlight";
import {
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import { syncDockBadge } from "../../features/notifications/model/dockBadge";
import { appLog } from "../../shared/appLog";
import { cacheSavingUsd, guardStatement } from "../../features/sessions/model/cacheGuard";
import type { useSessionLaunch } from "./useSessionLaunch";

/*
 * HANDOFF AND COMPACTION (`App.tsx` Workspace): handing a turn to another
 * agent opens a new session beside the source, whose idle agent first writes
 * its handoff into memory (`memoryHandoff.ts`; the new session's first turn
 * awaits it through `handoffWrites`, `useSubmitSession.ts`); compacting a
 * session's context saves its handoff first, then compacts. Sessions left
 * mid-turn by a reload are continued once (`inFlight.ts` canAutoContinue).
 * The cache guard (`useCacheGuard.ts`) compacts through `compactRef`.
 */

export type HandoffAndCompactInput = {
  sessions: Session[];
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  turnGen: MutableRefObject<Map<string, number>>;
  handoffWrites: MutableRefObject<Map<string, Promise<MemoryHandoffWrite>>>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  openSessionBeside: (
    sourceId: string,
    session: Session,
    cwd: string,
    focusComposer?: boolean,
  ) => void;
  onSubmit: ReturnType<typeof useSessionLaunch>["onSubmit"];
};

export function useHandoffAndCompact(input: HandoffAndCompactInput) {
  const {
    sessions,
    sessionsRef,
    setSessions,
    turnGen,
    handoffWrites,
    enqueueHarnessEvent,
    flushHarnessEvents,
    openSessionBeside,
    onSubmit,
  } = input;

  const onHandoff = useCallback(
    (sourceId: string, target: ModelTarget, turn: Block[]) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sourceId,
      );
      if (!source || source.worktreeRemoved) return;
      const { harness, model, modelSettings } = target;
      const cwd = sessionWorkCwd(source);
      const from = harnessForTurn(source.blocks, turn, source.harness);
      const sliced = sessionThroughTurn(source, turn);
      const userRequest = turnUserRequest(turn);
      const files = turnEditedFiles(sliced.blocks, cwd);
      const display = sessionDisplayTitle(source.title, source.harness);
      const session = {
        ...newSession(harness, source.cwd, model, source.runtimeMode),
        worktreeCwd: source.worktreeCwd,
        branch: source.branch,
        modelSettings: mergeModelSettings(
          resolveModel(harness, model),
          modelSettings,
        ),
        title: formatSessionTitle(
          harness,
          display === "New session" ? HANDOFF_TITLE : display,
        ),
        handoffCard: buildHandoffComposerCard({
          from,
          to: harness,
          userRequest,
          files,
        }),
        // It continues the source's work from its memory: its topics and
        // records (sessionMemory.ts inheritedMemoryLink).
        memoryLink: inheritedMemoryLink(source),
      };
      // THE ONE HANDOFF (the owner, 2026-10-24: "ONE system"): the source's
      // agent, idle and on the thread that did the work, writes its handoff
      // into memory now, while its cache is warm; the new session's first
      // turn awaits that write and reads the handoff from memory
      // (`handoffWrites`, `submitSession`). No brief of Watchman's own.
      if (
        !source.busy &&
        from === source.harness &&
        isLiveHarness(source.harness) &&
        shouldAskOutgoingAgent(source) &&
        !isPreparingHandoff(source)
      ) {
        const gen = (turnGen.current.get(sourceId) ?? 0) + 1;
        turnGen.current.set(sourceId, gen);
        const setSourceBusy = (busy: boolean) => {
          const next = sessionsRef.current.map((entry) =>
            entry.id === sourceId ? { ...entry, busy } : entry,
          );
          sessionsRef.current = next;
          syncDockBadge(next);
          setSessions(next);
        };
        enqueueHarnessEvent(sourceId, {
          type: "status",
          text: `Saving a handoff to memory for ${HARNESS_TITLE[harness]}…`,
        });
        flushHarnessEvents();
        setSourceBusy(true);
        handoffWrites.current.set(
          session.id,
          writeMemoryHandoff({
            cwd: source.cwd,
            occasion: "session",
            providerSessionId: source.providerSessionId,
            ask: (prompt) =>
              requestOutgoingHandoff({
                harness: source.harness,
                sessionId: sourceId,
                cwd,
                model: source.model,
                modelSettings: source.modelSettings,
                providerAccountId: supportsProviderAccounts(source.harness)
                  ? (source.providerAccountId ??
                    selectedProviderAccountId(source.harness, source.cwd))
                  : undefined,
                prompt,
              }),
            current: () => turnGen.current.get(sourceId) === gen,
          }).then((written) => {
            if (turnGen.current.get(sourceId) === gen) {
              enqueueHarnessEvent(sourceId, {
                type: "status",
                text: written.saved
                  ? "Handoff saved to memory."
                  : `The handoff did not reach memory (${written.reason}).`,
              });
              flushHarnessEvents();
              setSourceBusy(false);
            }
            return written;
          }),
        );
      }
      openSessionBeside(sourceId, session, source.cwd, true);
    },
    [enqueueHarnessEvent, flushHarnessEvents, openSessionBeside],
  );

  const autoContinueKey = sessions
    .filter(
      (session) => canAutoContinue(session) && isLiveHarness(session.harness),
    )
    .map((session) => session.id)
    .join("\n");

  useEffect(() => {
    if (!autoContinueKey) return;
    const ids = autoContinueKey.split("\n");
    // Delay past React StrictMode's dev remount so Continue is not claimed
    // against a discarded tree (sessionStorage also survives Vite reloads).
    const timer = window.setTimeout(() => {
      for (const id of ids) {
        const session = sessionsRef.current.find((entry) => entry.id === id);
        if (
          !session ||
          !canAutoContinue(session) ||
          !isLiveHarness(session.harness)
        ) {
          continue;
        }
        onSubmit(id, CONTINUE_PROMPT, [], { origin: "automated:auto_continue" });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [autoContinueKey, onSubmit]);

  const onCompactContext = useCallback(
    /**
     * `handoffTried`: the caller already asked for the memory handoff and it
     * did not land (`onClearAtExpiry`), so it is not asked twice.
     * `away`: the cache guard compacts it while the owner is away, so a statement follows.
     * `modelChange`: a model change compacts it (`handoff.ts` carryChatAcrossModelChange): once compacted, the new
     * model's next turn carries the handoff the old one just saved, as the memory packet, since a compaction can drop
     * what was done and what was not (the owner, 2026-11-25).
     */
    (sessionId: string, options?: { handoffTried?: boolean; away?: boolean; modelChange?: boolean }) => {
      const current = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (!current || current.busy || current.compacting || current.worktreeRemoved) return false;
      if (!canCompactHarnessContext(current.harness)) {
        const unsupported = sessionsRef.current.map((session) =>
          session.id === sessionId
            ? applyHarnessEvent(session, {
                type: "status",
                text: `${HARNESS_TITLE[current.harness]} does not support manual context compaction.`,
              })
            : session,
        );
        sessionsRef.current = unsupported;
        syncDockBadge(unsupported);
        setSessions(unsupported);
        return true;
      }

      const gen = (turnGen.current.get(sessionId) ?? 0) + 1;
      turnGen.current.set(sessionId, gen);
      const workCwd = sessionWorkCwd(current);
      // IN THE BACKGROUND (the owner, 2026-11-11: "the compact should not show a hang"): the
      // session is not marked busy, only `compacting`, so nothing spins; a message sent
      // meanwhile is queued and goes once it is done (`followUpSend.ts`, `useQueuedTurns.ts`).
      const started = sessionsRef.current.map((session) =>
        session.id === sessionId
          ? applyHarnessEvent(
              { ...session, compacting: true },
              { type: "status", text: "Compacting context in the background…" },
            )
          : session,
      );
      sessionsRef.current = started;
      syncDockBadge(started);
      setSessions(started);

      const providerAccountId = supportsProviderAccounts(current.harness)
        ? (current.providerAccountId ??
          selectedProviderAccountId(current.harness, current.cwd))
        : undefined;
      void (async () => {
        // Whether the old model's handoff reached memory, for the packet a model change's compaction is followed by.
        let handoffSaved = false;
        try {
          // SAVE, THEN COMPACT (the owner, 2026-10-24: "ONE system"): the
          // agent writes its handoff into memory first (`memoryHandoff.ts`
          // writeMemoryHandoff), so the project's handoff is current whatever
          // the compaction keeps. A compaction keeps the conversation, so a
          // save that fails still compacts, and says so where the owner sees
          // it.
          if (
            !options?.handoffTried &&
            current.providerSessionId &&
            isLiveHarness(current.harness)
          ) {
            const written = await writeMemoryHandoff({
              cwd: current.cwd,
              occasion: "compact",
              providerSessionId: current.providerSessionId,
              ask: (prompt) =>
                requestOutgoingHandoff({
                  harness: current.harness,
                  sessionId,
                  cwd: workCwd,
                  model: current.model,
                  modelSettings: current.modelSettings,
                  providerAccountId,
                  prompt,
                }),
              current: () => turnGen.current.get(sessionId) === gen,
            });
            if (turnGen.current.get(sessionId) !== gen) return;
            handoffSaved = written.saved;
            enqueueHarnessEvent(sessionId, {
              type: "status",
              text: written.saved
                ? "Handoff saved to memory · compacting context…"
                : `The handoff did not reach memory (${written.reason}); compacting anyway, the conversation is kept.`,
            });
            flushHarnessEvents();
          }
          await compactHarnessContext({
            harness: current.harness,
            sessionId,
            cwd: workCwd,
            model: current.model,
            modelSettings: current.modelSettings,
            providerAccountId,
            runtimeMode: current.runtimeMode,
            onEvent: (event) => {
              if (turnGen.current.get(sessionId) !== gen) return;
              enqueueHarnessEvent(sessionId, event);
            },
          });
          if (turnGen.current.get(sessionId) !== gen) return;
          appLog("session.compacted", `session=${sessionId} model=${current.model} used_before=${current.context?.used ?? 0}`);
          enqueueHarnessEvent(sessionId, {
            type: "status",
            text: "Compacted context",
          });
          // A model change's compaction: the new model's next turn carries the saved handoff once (`pendingHandoff`),
          // into the compacted chat (the thread is kept; only an agent switch starts a fresh one).
          if (options?.modelChange && handoffSaved) {
            flushHarnessEvents();
            const marked = sessionsRef.current.map((session) =>
              session.id === sessionId
                ? appendReadyHandoff(session, current.harness, current.harness, "The model changed and the chat was compacted.")
                : session,
            );
            sessionsRef.current = marked;
            setSessions(marked);
          }
          // The guard compacted it while the owner was away: a statement of what it saves, in money when the
          // price table gives it (`cacheGuard.ts` guardStatement), read from what is left after the compaction.
          if (options?.away) {
            flushHarnessEvents();
            const after = sessionsRef.current.find((entry) => entry.id === sessionId)?.context?.used;
            const before = current.context?.used ?? 0;
            const saving = after != null && after < before ? cacheSavingUsd(current, before - after) : undefined;
            enqueueHarnessEvent(sessionId, { type: "status", text: guardStatement("compact", saving) });
          }
        } catch (error: unknown) {
          if (turnGen.current.get(sessionId) !== gen) return;
          appLog("session.compact_failed", `session=${sessionId} model=${current.model}: ${error instanceof Error ? error.message : String(error)}`);
          enqueueHarnessEvent(sessionId, {
            type: "session.error",
            message:
              error instanceof Error
                ? error.message
                : `${current.harness} could not compact this context`,
          });
        } finally {
          flushHarnessEvents();
          // The compaction is over however it ended: what was queued meanwhile goes now.
          const settled = sessionsRef.current.map((session) =>
            session.id === sessionId && session.compacting ? { ...session, compacting: false } : session,
          );
          sessionsRef.current = settled;
          syncDockBadge(settled);
          setSessions(settled);
        }
      })();
      return true;
    },
    [enqueueHarnessEvent, flushHarnessEvents],
  );

  return { onHandoff, onCompactContext };
}
