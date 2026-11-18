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
  formatSessionTitle,
  newSession,
  sessionWorkCwd,
  type Block,
  type ModelTarget,
  type Session,
} from "../../features/sessions/model/session";
import { mergeModelSettings, resolveModel } from "../../features/sessions/model/models";
import { inheritedMemoryLink } from "../../features/sessions/model/sessionMemory";
import {
  SECOND_OPINION_TITLE,
  buildSecondOpinionRequest,
  harnessForTurn,
} from "../../features/sessions/model/secondOpinion";
import {
  leafIds,
  newTab,
  splitPane,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import type { useSessionLaunch } from "./useSessionLaunch";

/*
 * A SESSION OPENED BESIDE ANOTHER (`App.tsx` Workspace): split to the right
 * of the source's pane in its tab, or a new tab when the source has none.
 * A second opinion opens that way on another agent and sends it the turn to
 * review (`secondOpinion.ts`); a handoff opens that way too
 * (`useHandoffAndCompact.ts` onHandoff).
 */

export type OpenBesideInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  activeTabIdRef: MutableRefObject<string>;
  setActiveTabId: (id: string) => void;
  appendTab: (tab: WorkspaceTab, cwd?: string) => void;
  setProjectTerminalFocused: Dispatch<SetStateAction<boolean>>;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  onSubmit: ReturnType<typeof useSessionLaunch>["onSubmit"];
};

export function useOpenBeside(input: OpenBesideInput) {
  const {
    sessionsRef,
    setSessions,
    tabsRef,
    setTabs,
    activeTabIdRef,
    setActiveTabId,
    appendTab,
    setProjectTerminalFocused,
    setComposerFocused,
    onSubmit,
  } = input;

  const openSessionBeside = useCallback(
    (
      sourceId: string,
      session: Session,
      cwd: string,
      focusComposer = false,
    ) => {
      const nextSessions = [...sessionsRef.current, session];
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);

      const tab = tabsRef.current.find((entry) =>
        leafIds(entry.layout).includes(sourceId),
      );
      if (tab) {
        const nextTabs = tabsRef.current.map((entry) =>
          entry.id === tab.id
            ? {
                ...entry,
                layout: splitPane(entry.layout, sourceId, "right", session.id),
                focusedId: session.id,
                diffFocused: false,
              }
            : entry,
        );
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
        if (tab.id !== activeTabIdRef.current) setActiveTabId(tab.id);
      } else {
        const nextTab = newTab(session.id);
        appendTab(nextTab, cwd);
        setActiveTabId(nextTab.id);
      }

      setProjectTerminalFocused(false);
      setComposerFocused(focusComposer);
    },
    [appendTab],
  );

  const onSecondOpinion = useCallback(
    (sourceId: string, target: ModelTarget, turn: Block[]) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sourceId,
      );
      if (!source || source.worktreeRemoved) return;
      const { harness, model, modelSettings } = target;
      const cwd = sessionWorkCwd(source);
      const from = harnessForTurn(source.blocks, turn, source.harness);
      const request = buildSecondOpinionRequest({
        from,
        to: harness,
        turn,
        cwd,
      });
      const session = {
        ...newSession(harness, source.cwd, model, source.runtimeMode),
        worktreeCwd: source.worktreeCwd,
        branch: source.branch,
        modelSettings: mergeModelSettings(
          resolveModel(harness, model),
          modelSettings,
        ),
        title: formatSessionTitle(harness, SECOND_OPINION_TITLE),
        // It starts from the source's memory: its topics and records, not
        // only the turn it reviews (sessionMemory.ts inheritedMemoryLink).
        memoryLink: inheritedMemoryLink(source),
      };
      openSessionBeside(sourceId, session, source.cwd);
      // The review request Watchman writes, not the owner's words.
      onSubmit(session.id, request.prompt, [], {
        ...request.options,
        origin: "automated:second_opinion",
      });
    },
    [onSubmit, openSessionBeside],
  );

  return { openSessionBeside, onSecondOpinion };
}
