// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { FolderIconButton } from "../../../shared/ui/FolderIconButton";
import { Group, Row, SettingsTabs, Toggle } from "./settingsControls";
import { RemoveProjectDialog } from "../../projects/ui/RemoveProjectDialog";
import { projectKey, projectName } from "../../../shared/lib/paths";
import {
  loadArchivedProjects,
  looksLikeProject,
  subscribeArchivedProjects,
  type ArchivedProject,
} from "../../projects/model/recents";
import { sessionDisplayTitle } from "../../sessions/model/session";
import {
  loadSessionSidebarFilters,
  saveSessionSidebarFilters,
} from "../../sessions/model/sessionFilters";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { loadTabGroupLabels, resolveTabGroupLabel } from "../../workspace/model/tabGroups";
import {
  loadCleanFinishedWorktrees,
  saveCleanFinishedWorktrees,
  subscribeCleanFinishedWorktrees,
} from "../model/settings";
import { WorktreesPage } from "../../source-control/ui/WorktreesPage";

function useArchivedProjects(): ArchivedProject[] {
  const [items, setItems] = useState(loadArchivedProjects);
  useEffect(() => subscribeArchivedProjects(() => setItems(loadArchivedProjects())), []);
  return items;
}

function archivedProjectLabel(path: string): string {
  return resolveTabGroupLabel(projectKey(path), loadTabGroupLabels(), projectName(path));
}

function formatDate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  try {
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(
      new Date(value),
    );
  } catch {
    return "";
  }
}

function ArchivedProjectsGroup({
  archivedProjects,
  onRestoreProject,
  onDeleteProject,
  onRequestDelete,
}: {
  archivedProjects: ArchivedProject[];
  onRestoreProject?: (path: string) => void;
  onDeleteProject?: (path: string) => void;
  onRequestDelete: (project: ArchivedProject) => void;
}) {
  return (
    <Group
      title="Archived projects"
      description="Archive a project from the rail to keep its chats without listing it in the sidebar."
    >
      {archivedProjects.length === 0 ? (
        <p className="px-4 py-3.5 text-[12px] text-content/45">No archived projects.</p>
      ) : (
        archivedProjects.map((project) => (
          <div
            key={project.path}
            className="flex items-center gap-3 border-b border-content/5 px-4 py-2.5 last:border-b-0"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <div className="truncate text-[13px]">{archivedProjectLabel(project.path)}</div>
              <FolderIconButton path={project.path} label="Open project folder" />
            </div>
            {onRestoreProject ? (
              <SecondaryButton onClick={() => onRestoreProject(project.path)}>
                Restore
              </SecondaryButton>
            ) : null}
            {onDeleteProject ? (
              <SecondaryButton danger onClick={() => onRequestDelete(project)}>
                Delete
              </SecondaryButton>
            ) : null}
          </div>
        ))
      )}
    </Group>
  );
}

function ArchivedConversationsGroup({
  cwd,
  archived,
  showArchived,
  onShowArchived,
  onOpenSession,
  onArchiveSession,
  onDeleteSession,
}: {
  cwd: string;
  archived: SessionSummary[];
  showArchived: boolean;
  onShowArchived: (next: boolean) => void;
  onOpenSession: (sessionId: string) => void;
  onArchiveSession: (sessionId: string, archived: boolean) => void;
  onDeleteSession: (sessionId: string) => void;
}) {
  return (
    <Group
      title={
        looksLikeProject(cwd) ? `Archived in ${projectName(cwd)}` : "Archived conversations"
      }
    >
      <Row
        id="show-archived"
        label="Show archived in the sidebar"
        description="Keep archived conversations listed alongside the active ones."
      >
        <Toggle
          label="Show archived in the sidebar"
          on={showArchived}
          onChange={onShowArchived}
        />
      </Row>
      {!looksLikeProject(cwd) ? (
        <p className="px-4 py-3.5 text-[12px] text-content/45">
          Open a project to see its archived conversations.
        </p>
      ) : archived.length === 0 ? (
        <p className="px-4 py-3.5 text-[12px] text-content/45">
          No archived conversations in this project.
        </p>
      ) : (
        archived.map((session) => (
          <div
            key={session.id}
            className="flex items-center gap-3 border-b border-content/5 px-4 py-2.5 last:border-b-0"
          >
            <HarnessIcon harness={session.harness} className="size-3.5 shrink-0" />
            <button
              type="button"
              onClick={() => onOpenSession(session.id)}
              className="min-w-0 flex-1 truncate text-left text-[13px] hover:text-content"
            >
              {sessionDisplayTitle(session.title, session.harness)}
            </button>
            <span className="shrink-0 text-[11px] text-content/35 tabular-nums">
              {formatDate(session.updatedAt)}
            </span>
            <SecondaryButton onClick={() => onArchiveSession(session.id, false)}>
              Unarchive
            </SecondaryButton>
            <SecondaryButton danger onClick={() => onDeleteSession(session.id)}>
              Delete
            </SecondaryButton>
          </div>
        ))
      )}
    </Group>
  );
}

export function ArchivePage({
  cwd,
  sessions,
  onOpenSession,
  onArchiveSession,
  onDeleteSession,
  onRestoreProject,
  onDeleteProject,
}: {
  cwd: string;
  sessions: SessionSummary[];
  onOpenSession: (sessionId: string) => void;
  onArchiveSession: (sessionId: string, archived: boolean) => void;
  onDeleteSession: (sessionId: string) => void;
  onRestoreProject?: (path: string) => void;
  onDeleteProject?: (path: string) => void;
}) {
  const [filters, setFilters] = useState(loadSessionSidebarFilters);
  const [deleting, setDeleting] = useState<ArchivedProject | null>(null);
  const archivedProjects = useArchivedProjects();
  const archived = useMemo(
    () => sessions.filter((session) => session.archived).sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions],
  );
  const onShowArchived = (showArchived: boolean) => {
    const next = { ...filters, showArchived };
    saveSessionSidebarFilters(next);
    setFilters(next);
  };

  return (
    <>
      <SettingsTabs
        label="Archive sections"
        tabs={[
          {
            id: "projects",
            label: "Projects",
            description:
              "Archive a project from the rail to keep its chats without listing it in the sidebar.",
            content: (
              <ArchivedProjectsGroup
                archivedProjects={archivedProjects}
                onRestoreProject={onRestoreProject}
                onDeleteProject={onDeleteProject}
                onRequestDelete={setDeleting}
              />
            ),
          },
          {
            id: "conversations",
            label: "Conversations",
            settingIds: ["show-archived"],
            content: (
              <ArchivedConversationsGroup
                cwd={cwd}
                archived={archived}
                showArchived={filters.showArchived}
                onShowArchived={onShowArchived}
                onOpenSession={onOpenSession}
                onArchiveSession={onArchiveSession}
                onDeleteSession={onDeleteSession}
              />
            ),
          },
        ]}
      />
      {deleting ? (
        <RemoveProjectDialog
          name={archivedProjectLabel(deleting.path)}
          path={deleting.path}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            onDeleteProject?.(deleting.path);
            setDeleting(null);
          }}
        />
      ) : null}
    </>
  );
}

function FinishedWorktreesSetting() {
  const clean = useSyncExternalStore(
    subscribeCleanFinishedWorktrees,
    loadCleanFinishedWorktrees,
  );
  return (
    <Group
      title="Finished worktrees"
      description="Agents' worktrees are tidied away once their work is in."
    >
      <Row
        id="clean-finished-worktrees"
        label="Remove finished worktrees"
        description="An agent's worktree is removed once its work is in the project's checked-out branch (merged, squashed or cherry-picked), it has no uncommitted changes, and no conversation open here works in it. Worktrees another agent tool left in the project's .claude/worktrees folder go the same way once untouched for two hours. Worktrees you made yourself are never removed."
      >
        <Toggle
          label="Remove finished worktrees"
          on={clean}
          onChange={saveCleanFinishedWorktrees}
        />
      </Row>
    </Group>
  );
}

export function WorktreesSection({
  cwd,
  recents,
  liveSessions,
  onRemove,
  onCheckRemove,
  onDeleteSessions,
}: ComponentProps<typeof WorktreesPage>) {
  return (
    <SettingsTabs
      label="Worktree sections"
      tabs={[
        {
          id: "worktrees",
          label: "Worktrees",
          content: (
            <WorktreesPage
              cwd={cwd}
              recents={recents}
              liveSessions={liveSessions}
              onRemove={onRemove}
              onCheckRemove={onCheckRemove}
              onDeleteSessions={onDeleteSessions}
            />
          ),
        },
        {
          id: "cleanup",
          label: "Cleanup",
          description: "Agents' worktrees are tidied away once their work is in.",
          settingIds: ["clean-finished-worktrees"],
          content: <FinishedWorktreesSetting />,
        },
      ]}
    />
  );
}
