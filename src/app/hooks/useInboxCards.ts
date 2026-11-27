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
import { newDefaultSession, type Session } from "../../features/sessions/model/session";
import { newTab, type WorkspaceTab } from "../../features/workspace/model/layout";
import {
  inboxComposerCard,
  type InboxItem,
} from "../../features/inbox/model/githubTasks";
import { linkedWorkItemFromInboxItem } from "../../features/sessions/model/sessionWorkItem";
import type { LinkedWorkItemUpdateCard } from "../../features/inbox/model/linkedWorkItemActivity";
import { inboxTrackerDescription } from "../../features/inbox/model/inboxContext";
import { ADD_NOTE_TO_CHAT_EVENT, type NoteComposerCard } from "../../features/notes";
import { looksLikeProject } from "../../features/projects/model/recents";
import type { SidebarTabId } from "../../features/settings/model/appearance";
import type { SpaceSelection } from "../../features/spaces/model/spaces";

/*
 * WORK BROUGHT INTO A CHAT, AND ITS CARDS (`App.tsx` Workspace): starting a
 * session from an inbox item (with its tracker's description) or from a note
 * (also reached by `ADD_NOTE_TO_CHAT_EVENT`, which the notes view sends), and
 * dismissing the inbox, linked-work-item, note and handoff cards a session
 * carries over its composer.
 */

type SetFlag = Dispatch<SetStateAction<boolean>>;

export type InboxCardsInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  active: Session | undefined;
  sessionDefaults: Session | undefined;
  projectCwd: string;
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
  appendTab: (tab: WorkspaceTab, cwd?: string) => void;
  setActiveTabId: (id: string) => void;
  setComposerFocused: SetFlag;
  setSearchViewOpen: SetFlag;
  setInboxViewOpen: SetFlag;
  setNotesViewOpen: SetFlag;
  setAutomationsViewOpen: SetFlag;
  setMemoryViewOpen: SetFlag;
  setNetworkViewOpen: SetFlag;
  setChatViewOpen: SetFlag;
  setDesignViewOpen?: SetFlag;
  setSpaceSelection: Dispatch<SetStateAction<SpaceSelection | null>>;
};

export function useInboxCards(input: InboxCardsInput) {
  const {
    sessionsRef,
    setSessions,
    active,
    sessionDefaults,
    projectCwd,
    setSidebarTab,
    appendTab,
    setActiveTabId,
    setComposerFocused,
    setSearchViewOpen,
    setInboxViewOpen,
    setNotesViewOpen,
    setAutomationsViewOpen,
    setMemoryViewOpen,
    setNetworkViewOpen,
    setChatViewOpen,
    setDesignViewOpen,
    setSpaceSelection,
  } = input;

  const onStartInboxItem = useCallback(
    async (item: InboxItem, body?: string) => {
      const start = (description?: string) => {
        setInboxViewOpen(false);
        setNotesViewOpen(false);
        setAutomationsViewOpen(false);
        setMemoryViewOpen(false);
        setNetworkViewOpen(false);
        setChatViewOpen(false);
        setDesignViewOpen?.(false);
        setSpaceSelection(null);
        const cwd =
          item.projectPath || active?.cwd || sessionDefaults?.cwd || projectCwd;
        setSidebarTab("sessions", cwd);
        const ref =
          item.provider === "linear" || item.provider === "jira"
            ? item.identifier?.trim() || `#${item.number}`
            : `#${item.number}`;
        const linkedWorkItem = linkedWorkItemFromInboxItem(item);
        const session = {
          ...newDefaultSession(cwd, sessionDefaults?.runtimeMode),
          title: `${ref} ${item.title}`,
          inboxCard: inboxComposerCard(item, description),
          ...(linkedWorkItem ? { linkedWorkItem } : {}),
        };
        const tab = newTab(session.id);
        setSessions((prev) => [...prev, session]);
        appendTab(tab, cwd);
        setActiveTabId(tab.id);
        setComposerFocused(true);
      };

      start(await inboxTrackerDescription(item, body));
    },
    [
      active?.cwd,
      appendTab,
      sessionDefaults?.cwd,
      sessionDefaults?.runtimeMode,
      projectCwd,
    ],
  );

  const onAddNoteToChat = useCallback(
    (card: NoteComposerCard) => {
      if (!card.id) return;
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen?.(false);
      setSpaceSelection(null);
      const cwd =
        (card.sourceCwd && looksLikeProject(card.sourceCwd)
          ? card.sourceCwd
          : undefined) ||
        active?.cwd ||
        sessionDefaults?.cwd ||
        projectCwd;
      setSidebarTab("sessions", cwd);
      const title = card.title.trim();
      const session = {
        ...newDefaultSession(cwd, sessionDefaults?.runtimeMode),
        ...(title ? { title } : {}),
        noteCard: card,
      };
      const tab = newTab(session.id);
      setSessions((prev) => [...prev, session]);
      appendTab(tab, cwd);
      setActiveTabId(tab.id);
      setComposerFocused(true);
    },
    [
      active?.cwd,
      appendTab,
      sessionDefaults?.cwd,
      sessionDefaults?.runtimeMode,
      projectCwd,
    ],
  );

  useEffect(() => {
    const onAdd = (event: Event) => {
      const card = (event as CustomEvent<NoteComposerCard>).detail;
      if (!card?.id) return;
      onAddNoteToChat(card);
    };
    window.addEventListener(ADD_NOTE_TO_CHAT_EVENT, onAdd);
    return () => window.removeEventListener(ADD_NOTE_TO_CHAT_EVENT, onAdd);
  }, [onAddNoteToChat]);

  const onInboxCardDismiss = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId && session.inboxCard
          ? { ...session, inboxCard: undefined }
          : session,
      ),
    );
  }, []);

  const setLinkedWorkItemUpdateCard = useCallback(
    (
      sessionId: string,
      update: (
        card: LinkedWorkItemUpdateCard | undefined,
      ) => LinkedWorkItemUpdateCard | undefined,
    ) => {
      const previous = sessionsRef.current;
      const next = previous.map((session) => {
        if (session.id !== sessionId) return session;
        const card = update(session.linkedWorkItemUpdateCard);
        return card === session.linkedWorkItemUpdateCard
          ? session
          : { ...session, linkedWorkItemUpdateCard: card };
      });
      if (!next.some((session, index) => session !== previous[index])) return;
      sessionsRef.current = next;
      setSessions(next);
    },
    [],
  );

  const onLinkedWorkItemUpdateCardDismiss = useCallback(
    (sessionId: string) => {
      setLinkedWorkItemUpdateCard(sessionId, () => undefined);
    },
    [setLinkedWorkItemUpdateCard],
  );

  const onNoteCardDismiss = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId && session.noteCard
          ? { ...session, noteCard: undefined }
          : session,
      ),
    );
  }, []);

  const onHandoffCardDismiss = useCallback((sessionId: string) => {
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sessionId && session.handoffCard
          ? { ...session, handoffCard: undefined }
          : session,
      ),
    );
  }, []);

  return {
    onStartInboxItem,
    onInboxCardDismiss,
    setLinkedWorkItemUpdateCard,
    onLinkedWorkItemUpdateCardDismiss,
    onNoteCardDismiss,
    onHandoffCardDismiss,
  };
}
