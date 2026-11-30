// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import {
  canReplaceSessionTitle,
  HARNESS_LABEL,
  removeSessionDraft,
  sessionDraftBlock,
  titleFromPrompt,
  type Attachment,
  type HarnessId,
  type RuntimeMode,
  type Session,
} from "../../features/sessions/model/session";
import {
  carryChatAcrossModelChange,
  isPreparingHandoff,
  planComposerSwitch,
} from "../../features/sessions/model/handoff";
import {
  preferredModelSettings,
  resolveModel,
  saveLastModelChoice,
  saveLastModelSettings,
  saveRecentModelChoice,
} from "../../features/sessions/model/models";
import { setActiveCli } from "../../features/providers/model/activeCli";
import {
  sameProviderAccountId,
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import {
  discardDraftSessionRecord,
  shouldPersistSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import {
  canCompactHarnessContext,
  forgetHarnessSession,
} from "../../integrations/harness";
import { modelChangeRunners, withHarnessChoice } from "../workspaceSessionModel";

/*
 * A SESSION'S MODEL AND DRAFTS (`App.tsx` Workspace): changing the agent or
 * model (carrying the chat across, `handoff.ts` modelSwitchCarry), model
 * settings and runtime mode, and saving or removing a queued draft turn.
 * `onSaveDraft` also reaches `useSessionLaunch.ts` (saveDraftRef); the rest
 * are handed to the session panes.
 */

export type ModelAndDraftsInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  /** Assigned in App once compaction and handoff are defined further down. */
  compactRef: Parameters<typeof modelChangeRunners>[0];
  handoffAndClearRef: Parameters<typeof modelChangeRunners>[1];
  pendingPersist: MutableRefObject<Map<string, Session>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  lastPersistedUserBlock: MutableRefObject<Map<string, string>>;
  invalidateLoadedSession: (sessionId: string) => void;
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  setStoredLinkedSessions: Dispatch<SetStateAction<SessionSummary[]>>;
};

export function useModelAndDrafts(input: ModelAndDraftsInput) {
  const {
    sessionsRef,
    setSessions,
    compactRef,
    handoffAndClearRef,
    pendingPersist,
    lastPersisted,
    lastPersistedUserBlock,
    invalidateLoadedSession,
    setHistory,
    setStoredLinkedSessions,
  } = input;

  const onModelChange = useCallback(
    (sessionId: string, harness: HarnessId, model: string, userPick = true) => {
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (!current) return;
      if (isPreparingHandoff(current)) return;
      const resolved = resolveModel(harness, model);
      if (userPick) {
        saveLastModelChoice(resolved.harness, resolved.id);
        saveRecentModelChoice(resolved.harness, resolved.id);
        setActiveCli(resolved.harness, resolved.nativeId ?? resolved.id);
      }
      if (current.modelSettings) {
        saveLastModelSettings(current.modelSettings, "fill");
      }
      const modelSettings = preferredModelSettings(
        resolved,
        current.modelSettings,
      );
      // THE NEW MODEL DOES NOT RE-READ THE WHOLE CHAT (`handoff.ts`
      // modelSwitchCarry). Started before the change below, so both read the
      // OLD model off the session and run with the cache that holds the chat.
      carryChatAcrossModelChange(
        current,
        harness,
        resolved.id,
        canCompactHarnessContext(harness),
        modelChangeRunners(compactRef, handoffAndClearRef),
      );
      const plan = planComposerSwitch(current, harness);
      if (plan.kind === "empty") {
        void forgetHarnessSession(plan.forget, sessionId);
      }
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const nextBase = withHarnessChoice(
            s,
            harness,
            resolved.id,
            modelSettings,
          );
          const pickedAccountId =
            s.harness !== harness && supportsProviderAccounts(harness)
              ? selectedProviderAccountId(harness, s.cwd)
              : undefined;
          const next =
            pickedAccountId !== undefined
              ? { ...nextBase, providerAccountId: pickedAccountId }
              : nextBase;
          if (plan.kind === "arm") {
            return { ...next, pendingSwitch: plan.pending };
          }
          if (plan.kind === "revert") {
            if (
              pickedAccountId === undefined ||
              sameProviderAccountId(
                pickedAccountId,
                plan.restoreProviderAccountId,
              )
            ) {
              return {
                ...next,
                pendingSwitch: undefined,
                ...(plan.restoreProviderSessionId
                  ? { providerSessionId: plan.restoreProviderSessionId }
                  : { providerSessionId: undefined }),
                ...(plan.restoreProviderAccountId
                  ? { providerAccountId: plan.restoreProviderAccountId }
                  : { providerAccountId: undefined }),
              };
            }
            return {
              ...next,
              providerSessionId: undefined,
              providerAccountId: pickedAccountId,
            };
          }
          if (plan.kind === "empty") {
            return { ...next, pendingSwitch: undefined };
          }
          return next;
        }),
      );
    },
    [],
  );

  const onModelSettingsChange = useCallback(
    (sessionId: string, modelSettings: Record<string, string>) => {
      saveLastModelSettings(modelSettings);
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, modelSettings } : s)),
      );
    },
    [],
  );

  const onRuntimeModeChange = useCallback(
    (sessionId: string, runtimeMode: RuntimeMode) => {
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, runtimeMode } : s)),
      );
    },
    [],
  );

  const onSaveDraft = useCallback(
    (
      sessionId: string,
      text: string,
      attachments: Attachment[] = [],
      appRequestId?: string,
    ) => {
      const current = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (
        !current ||
        current.busy ||
        sessionDraftBlock(current) ||
        current.inboxAsk ||
        current.worktreeRemoved ||
        (!text.trim() && attachments.length === 0)
      ) {
        return false;
      }
      const placeholderTitle = canReplaceSessionTitle(
        current.title,
        current.harness,
        HARNESS_LABEL[current.harness],
      );
      const title = placeholderTitle
        ? titleFromPrompt(text, current.harness, attachments)
        : current.title;
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId && !sessionDraftBlock(session)
            ? {
                ...session,
                title,
                blocks: [
                  ...session.blocks,
                  {
                    id: crypto.randomUUID(),
                    role: "user",
                    text,
                    ...(attachments.length > 0 ? { attachments } : {}),
                    draft: true,
                    ...(appRequestId ? { appRequestId } : {}),
                  },
                ],
              }
            : session,
        ),
      );
      return true;
    },
    [],
  );

  const onRemoveDraft = useCallback(
    (sessionId: string, draftBlockId: string) => {
      const current = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (!current) return false;
      const withoutDraft = removeSessionDraft(current, draftBlockId);
      if (!withoutDraft) return false;

      if (!shouldPersistSession(withoutDraft)) {
        pendingPersist.current.delete(sessionId);
        lastPersisted.current.delete(sessionId);
        lastPersistedUserBlock.current.delete(sessionId);
        invalidateLoadedSession(sessionId);
        setHistory((history) =>
          history.filter((session) => session.id !== sessionId),
        );
        setStoredLinkedSessions((history) =>
          history.filter((session) => session.id !== sessionId),
        );
        void discardDraftSessionRecord(sessionId).catch(() => undefined);
      }

      setSessions((sessions) =>
        sessions.map((session) =>
          session.id === sessionId
            ? (removeSessionDraft(session, draftBlockId) ?? session)
            : session,
        ),
      );
      return true;
    },
    [invalidateLoadedSession],
  );

  return {
    onModelChange,
    onModelSettingsChange,
    onRuntimeModeChange,
    onSaveDraft,
    onRemoveDraft,
  };
}
