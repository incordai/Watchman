// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  githubWorkItem,
  inboxListCacheKey,
  inboxItemKey,
  inboxProjectsForRail,
  listInboxItems,
  type GithubWorkItem,
  type InboxItem,
  type InboxQuery,
  type InboxProvider,
} from "../model/githubTasks";
import {
  applyInboxFilters,
  inboxFetchState,
  loadInboxFilters,
  pruneInboxFilters,
} from "../model/inboxFilters";
import {
  inboxHasUnseenItems,
  rememberInboxItems,
  markInboxItemsSeen,
  seedInboxSeenIfNeeded,
  subscribeInboxSeen,
  type InboxSeenEntry,
} from "../model/inboxSeen";
import {
  linkedSessionUpdates,
  linkedWorkItemTargets,
  linkedWorkItemUpdateKey,
  type LinkedSessionUpdate,
  type LinkedWorkItemTarget,
} from "../model/linkedSessionUpdates";
import {
  markLinkedSessionUpdateSeen,
  linkedSessionSeenAt,
  subscribeLinkedSessionSeen,
} from "../model/linkedSessionSeen";
import { loadHiddenLinearTeamIds } from "../model/linear";
import { JIRA_CHANGE_EVENT, loadHiddenJiraProjectIds } from "../model/jira";
import type { RecentProject } from "../../projects/model/recents";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { playCue } from "../../settings/model/sounds";
import {
  InboxNotificationTracker,
  inboxNotificationSubject,
} from "../model/inboxNotifications";
import {
  inboxNotificationProject,
  rememberNotificationProjects,
} from "../../notifications/model/notificationProjects";
import { readNotificationAloud } from "../../voice/model/notificationSpeech";
import {
  allowsProjectNotification,
  allowsProjectNotificationIndicator,
  loadNotificationPreferences,
  subscribeNotificationPreferences,
  type NotificationSubject,
} from "../../notifications/model/notificationPreferences";
import {
  consumeInboxSelfActivity,
  subscribeInboxSelfActivity,
} from "../model/inboxSelfActivity";

const POLL_MS = 30_000;
const FALLBACK_REFRESH_MS = 60_000;
const MAX_CONCURRENT_LOOKUPS = 3;

type ProjectSeenEntry = InboxSeenEntry & NotificationSubject;

function seenEntries(items: readonly InboxItem[]): ProjectSeenEntry[] {
  return items.map((item) => ({
    key: inboxItemKey(item),
    updatedAt: item.updatedAt,
    ...inboxNotificationSubject(item),
  }));
}

function mergeSnapshots(
  current: ReadonlyMap<string, GithubWorkItem>,
  snapshots: readonly (readonly [string, GithubWorkItem])[],
): ReadonlyMap<string, GithubWorkItem> {
  let next: Map<string, GithubWorkItem> | undefined;
  for (const [key, item] of snapshots) {
    if (current.get(key)?.updatedAt === item.updatedAt) continue;
    next ??= new Map(current);
    next.set(key, item);
  }
  return next ?? current;
}

async function fetchFallbackUpdates(
  cwd: string,
  targets: readonly LinkedWorkItemTarget[],
): Promise<Array<readonly [string, GithubWorkItem]>> {
  const results: Array<readonly [string, GithubWorkItem]> = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const target = targets[cursor++];
      if (!target) return;
      try {
        const item = await githubWorkItem(
          cwd,
          target.item.repo,
          target.item.kind,
          target.item.number,
          { force: true },
        );
        if (Number.isFinite(Date.parse(item.updatedAt))) {
          results.push([target.key, item]);
        }
      } catch {
        // The next shared Inbox poll retries missing items.
      }
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(MAX_CONCURRENT_LOOKUPS, targets.length) },
      worker,
    ),
  );
  return results;
}

export type InboxActivity = {
  unseen: boolean;
  linkedSessionUpdateIds: ReadonlySet<string>;
  linkedSessionUpdates: ReadonlyMap<string, LinkedSessionUpdate>;
};

function announceEligibleInboxChanges(
  changed: readonly InboxItem[],
  visibleKeys: ReadonlySet<string>,
  selfAuthoredKeys: ReadonlySet<string>,
) {
  const eligible = changed.filter(
    (item) => !selfAuthoredKeys.has(inboxItemKey(item)) && visibleKeys.has(inboxItemKey(item)),
  );
  for (const item of eligible) {
    if (playCue("inboxUnseen", inboxNotificationSubject(item))) break;
  }
  const spoken = eligible.find((item) => allowsProjectNotification(inboxNotificationSubject(item)));
  if (spoken) {
    void readNotificationAloud("inbox", spoken.title, `inbox:${inboxItemKey(spoken)}:${spoken.updatedAt}`).catch(
      () => undefined,
    );
  }
}

function markSelfAuthoredLinkedSessionsSeen(
  selfAuthored: readonly InboxItem[],
  sessions: readonly SessionSummary[],
) {
  for (const item of selfAuthored) {
    if (item.provider !== "github" || (item.kind !== "issue" && item.kind !== "pr")) continue;
    const updatedAt = Date.parse(item.updatedAt);
    if (!Number.isFinite(updatedAt)) continue;
    const key = linkedWorkItemUpdateKey({ repo: item.repo, kind: item.kind, number: item.number });
    for (const session of sessions) {
      if (session.linkedWorkItem && linkedWorkItemUpdateKey(session.linkedWorkItem) === key) {
        markLinkedSessionUpdateSeen(session.id, updatedAt);
      }
    }
  }
}

function collectListedWorkItemSnapshots(
  items: readonly InboxItem[],
  targetKeys: ReadonlySet<string>,
): { listedKeys: Set<string>; snapshots: Array<readonly [string, GithubWorkItem]> } {
  const listedKeys = new Set<string>();
  const snapshots: Array<readonly [string, GithubWorkItem]> = [];
  for (const item of items) {
    const kind = item.kind;
    if (item.provider !== "github" || (kind !== "issue" && kind !== "pr")) continue;
    const key = linkedWorkItemUpdateKey({ repo: item.repo, kind, number: item.number });
    if (!targetKeys.has(key)) continue;
    listedKeys.add(key);
    if (Number.isFinite(Date.parse(item.updatedAt))) snapshots.push([key, { ...item, kind }]);
  }
  return { listedKeys, snapshots };
}

function dueFallbackTargets(
  targets: readonly LinkedWorkItemTarget[],
  listedKeys: ReadonlySet<string>,
  fallbackFetchedAt: Map<string, number>,
): LinkedWorkItemTarget[] {
  const now = Date.now();
  return targets.filter((target) => {
    if (listedKeys.has(target.key)) return false;
    const last = fallbackFetchedAt.get(target.key) ?? 0;
    if (now - last < FALLBACK_REFRESH_MS) return false;
    fallbackFetchedAt.set(target.key, now);
    return true;
  });
}

async function processInboxPull(params: {
  projects: ReturnType<typeof inboxProjectsForRail>;
  cwd: string;
  force: boolean;
  isCancelled: () => boolean;
  notifications: InboxNotificationTracker;
  entriesRef: React.RefObject<ProjectSeenEntry[]>;
  sessionsRef: React.RefObject<readonly SessionSummary[]>;
  fallbackFetchedAt: Map<string, number>;
  applyUnseen: () => void;
  setWorkItems: React.Dispatch<React.SetStateAction<ReadonlyMap<string, GithubWorkItem>>>;
}) {
  const { projects, cwd, force, isCancelled, notifications, entriesRef, sessionsRef, fallbackFetchedAt, applyUnseen, setWorkItems } =
    params;
  const projectPaths = projects.map((project) => project.path);
  const filters = pruneInboxFilters(loadInboxFilters(), projectPaths);
  const query: InboxQuery = {
    assignedToMe: filters.assignedToMe,
    state: inboxFetchState(filters),
    search: "",
    linearHiddenTeamIds: loadHiddenLinearTeamIds(),
    jiraHiddenProjectIds: loadHiddenJiraProjectIds(),
  };
  const listed = await listInboxItems(projects, query, { force });
  if (isCancelled()) return;

  const visible = applyInboxFilters(listed.items, filters, "");
  rememberNotificationProjects(listed.items.map(inboxNotificationProject));
  const observed = notifications.observe(
    listed.items,
    inboxListCacheKey(projects, query),
    Object.keys(listed.errors) as InboxProvider[],
  );
  const selfAuthored = observed.changed.filter((item) => consumeInboxSelfActivity(item));
  const selfAuthoredKeys = new Set(selfAuthored.map(inboxItemKey));
  announceEligibleInboxChanges(observed.changed, new Set(visible.map(inboxItemKey)), selfAuthoredKeys);

  const entries = seenEntries(visible);
  entriesRef.current = entries;
  rememberInboxItems(
    listed.items.map((item) => ({ key: inboxItemKey(item), updatedAt: item.updatedAt, projectPath: item.projectPath })),
  );
  seedInboxSeenIfNeeded(entries);
  const selfAuthoredEntries = entries.filter((entry) => selfAuthoredKeys.has(entry.key));
  if (selfAuthoredEntries.length > 0) markInboxItemsSeen(selfAuthoredEntries);
  markSelfAuthoredLinkedSessionsSeen(selfAuthored, sessionsRef.current);
  applyUnseen();

  const targets = linkedWorkItemTargets(sessionsRef.current);
  const { listedKeys, snapshots } = collectListedWorkItemSnapshots(
    listed.items,
    new Set(targets.map((target) => target.key)),
  );
  if (snapshots.length > 0) setWorkItems((current) => mergeSnapshots(current, snapshots));

  const missing = dueFallbackTargets(targets, listedKeys, fallbackFetchedAt);
  if (missing.length > 0) {
    const fallback = await fetchFallbackUpdates(cwd, missing);
    if (!isCancelled() && fallback.length > 0) setWorkItems((current) => mergeSnapshots(current, fallback));
  }
}

function useInboxPollingEffect(params: {
  recents: RecentProject[];
  cwd: string;
  targetKey: string;
  entriesRef: React.RefObject<ProjectSeenEntry[]>;
  notifications: React.RefObject<InboxNotificationTracker>;
  sessionsRef: React.RefObject<readonly SessionSummary[]>;
  fallbackFetchedAt: React.RefObject<Map<string, number>>;
  applyUnseen: () => void;
  setWorkItems: React.Dispatch<React.SetStateAction<ReadonlyMap<string, GithubWorkItem>>>;
}) {
  const { recents, cwd, targetKey, entriesRef, notifications, sessionsRef, fallbackFetchedAt, applyUnseen, setWorkItems } =
    params;
  useEffect(() => {
    const projects = inboxProjectsForRail(recents, cwd);
    if (projects.length === 0) {
      entriesRef.current = [];
      applyUnseen();
      return;
    }

    let cancelled = false;
    let pulling = false;
    let pullAgain = false;

    const pull = async (force: boolean) => {
      if (pulling) {
        pullAgain ||= force;
        return;
      }
      pulling = true;
      try {
        await processInboxPull({
          projects,
          cwd,
          force,
          isCancelled: () => cancelled,
          notifications: notifications.current,
          entriesRef,
          sessionsRef,
          fallbackFetchedAt: fallbackFetchedAt.current,
          applyUnseen,
          setWorkItems,
        });
      } catch {
        // Leave the last known badges; a later poll can try again.
      } finally {
        pulling = false;
        if (!cancelled && pullAgain) {
          pullAgain = false;
          void pull(true);
        }
      }
    };

    void pull(false);
    const stopSelfActivity = subscribeInboxSelfActivity(() => void pull(true));
    const timer = window.setInterval(() => void pull(true), POLL_MS);
    const onVis = () => {
      if (!document.hidden) void pull(true);
    };
    document.addEventListener("visibilitychange", onVis);
    const onJiraChange = () => void pull(true);
    window.addEventListener(JIRA_CHANGE_EVENT, onJiraChange);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener(JIRA_CHANGE_EVENT, onJiraChange);
      stopSelfActivity();
    };
  }, [applyUnseen, cwd, recents, targetKey, entriesRef, notifications, sessionsRef, fallbackFetchedAt, setWorkItems]);
}

/** One background refresh supplies both the Inbox badge and linked sessions. */
export function useInboxActivity(
  recents: RecentProject[],
  cwd: string,
  sessions: readonly SessionSummary[],
): InboxActivity {
  const [unseen, setUnseen] = useState(false);
  const [workItems, setWorkItems] = useState<ReadonlyMap<string, GithubWorkItem>>(() => new Map());
  const [linkedSeenRevision, setLinkedSeenRevision] = useState(0);
  const [notificationRevision, setNotificationRevision] = useState(0);
  const entriesRef = useRef<ProjectSeenEntry[]>([]);
  const notifications = useRef(new InboxNotificationTracker());
  const sessionsRef = useRef(sessions);
  const fallbackFetchedAt = useRef(new Map<string, number>());
  const targetKey = linkedWorkItemTargets(sessions)
    .map((target) => target.key)
    .join("\0");

  const applyUnseen = useCallback(() => {
    const preferences = loadNotificationPreferences();
    setUnseen(
      inboxHasUnseenItems(entriesRef.current.filter((entry) => allowsProjectNotificationIndicator(entry, preferences))),
    );
  }, []);

  useLayoutEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    const stopSeen = subscribeInboxSeen(applyUnseen);
    const stopPreferences = subscribeNotificationPreferences(() => {
      applyUnseen();
      setNotificationRevision((revision) => revision + 1);
    });
    return () => {
      stopSeen();
      stopPreferences();
    };
  }, [applyUnseen]);

  useEffect(() => subscribeLinkedSessionSeen(() => setLinkedSeenRevision((revision) => revision + 1)), []);

  useInboxPollingEffect({
    recents,
    cwd,
    targetKey,
    entriesRef,
    notifications,
    sessionsRef,
    fallbackFetchedAt,
    applyUnseen,
    setWorkItems,
  });

  const updates = useMemo(
    () => linkedSessionUpdates(sessions, workItems, linkedSessionSeenAt),
    [sessions, workItems, linkedSeenRevision],
  );
  const linkedIndicators = useMemo(() => {
    const preferences = loadNotificationPreferences();
    return new Set(
      [...updates]
        .filter(([, update]) =>
          allowsProjectNotificationIndicator(inboxNotificationSubject({ ...update.item, provider: "github" }), preferences),
        )
        .map(([id]) => id),
    );
  }, [updates, notificationRevision]);
  return {
    unseen,
    linkedSessionUpdates: updates,
    linkedSessionUpdateIds: linkedIndicators,
  };
}

/** Badge-only compatibility wrapper for consumers that do not render sessions. */
export function useInboxUnseen(recents: RecentProject[], cwd: string): boolean {
  return useInboxActivity(recents, cwd, []).unseen;
}
