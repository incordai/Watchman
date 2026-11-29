// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ask } from "@tauri-apps/plugin-dialog";
import { isHarnessAvailable } from "../integrations/harness/core/availability";
import { appLog } from "../shared/appLog";
import { worktreeFocus } from "../features/source-control/model/worktreeFocus";
import { leafIds, type FilePaneTab, type WorkspaceTab } from "../features/workspace/model/layout";
import { planComposerSwitch } from "../features/sessions/model/handoff";
import {
  defaultSessionChoice,
  mergeModelSettings,
  preferredModelSettings,
  resolveModel,
} from "../features/sessions/model/models";
import { noteCardMeta, type NoteComposerCard } from "../features/notes";
import {
  formatSessionTitle,
  HARNESS_LABEL,
  sessionDisplayTitle,
  type HarnessId,
  type PlanBuildTarget,
  type PlanStatus,
  type SecondOpinionMeta,
  type Session,
} from "../features/sessions/model/session";
import { dropContextWindow } from "../features/sessions/model/contextUsage";
import type { Tab as TitleTab } from "./shell/TitleBar";

/*
 * The workspace's pure helpers (`App.tsx` Workspace): a session changed for a
 * new agent or a plan's build target, the open sessions and files of the
 * tabs, and comparisons the workspace uses to skip needless renders.
 */

export function withPlanStatus(
  session: Session,
  blockId: string,
  status: PlanStatus,
): Session {
  return {
    ...session,
    blocks: session.blocks.map((block) =>
      block.id === blockId && block.role === "plan"
        ? {
            ...block,
            plan: { ...(block.plan ?? { status: "ready" }), status },
          }
        : block,
    ),
  };
}

export function lastAssistantTextInTurn(session: Session): string {
  for (let index = session.blocks.length - 1; index >= 0; index -= 1) {
    const block = session.blocks[index];
    if (block.role === "user") return "";
    if (block.role === "assistant" && block.text.trim()) return block.text;
  }
  return "";
}

export function setsEqual<T>(a: Set<T>, b: Set<T>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

export function userTurnCards(
  noteCard: NoteComposerCard | undefined,
  secondOpinion?: SecondOpinionMeta,
) {
  if (!noteCard && !secondOpinion) return undefined;
  return {
    ...(secondOpinion ? { secondOpinion } : {}),
    ...(noteCard ? { noteCard: noteCardMeta(noteCard) } : {}),
  };
}

/**
 * What a model change runs to carry the chat (`handoff.ts`
 * carryChatAcrossModelChange): the compact and handoff actions are defined
 * after `onModelChange`, so it reaches them through refs, read at the moment
 * of the change rather than when the runners are made.
 */
export function modelChangeRunners(
  compact: { current: (sessionId: string, options?: { modelChange?: boolean }) => unknown },
  handoff: { current: (sessionId: string) => unknown },
) {
  return {
    // A model change's compaction: the new model's next turn then carries the saved handoff (`useHandoffAndCompact.ts`).
    compact: (sessionId: string) => compact.current(sessionId, { modelChange: true }),
    handoff: (sessionId: string) => handoff.current(sessionId),
    log: appLog,
  };
}

export function withHarnessChoice(
  session: Session,
  harness: HarnessId,
  model: string,
  modelSettings: Record<string, string>,
): Session {
  return {
    ...session,
    harness,
    model,
    modelSettings,
    title:
      session.blocks.length === 0
        ? HARNESS_LABEL[harness]
        : formatSessionTitle(
            harness,
            sessionDisplayTitle(session.title, session.harness),
          ),
    ...(session.model === model
      ? {}
      : { context: dropContextWindow(session.context) }),
    ...(session.harness === harness
      ? {}
      : { providerSessionId: undefined, providerAccountId: undefined }),
  };
}

/**
 * A conversation that hasn't begun, whose agent isn't installed, given the
 * agent a new conversation gets now that the installed ones are known. A new
 * conversation is made before the first availability probe answers (on a
 * phone, over the link, that takes a while), and before it every agent counts
 * as there: the phone's first conversation got Cursor on a computer without
 * it. Unchanged when it has begun, its agent is installed, or nothing better
 * is. Called once the probe answers (the `probeHarnessAvailability` effect).
 */
export function withInstalledHarness(session: Session): Session {
  if (session.blocks.length > 0 || session.providerSessionId) return session;
  if (isHarnessAvailable(session.harness)) return session;
  const choice = defaultSessionChoice(session.cwd);
  if (choice.harness === session.harness || !isHarnessAvailable(choice.harness)) {
    return session;
  }
  const resolved = resolveModel(choice.harness, choice.model);
  return withHarnessChoice(
    session,
    choice.harness,
    resolved.id,
    preferredModelSettings(resolved, session.modelSettings),
  );
}

export function withPlanBuildTarget(
  session: Session,
  target: PlanBuildTarget,
): Session {
  const resolved = resolveModel(target.harness, target.model);
  const modelSettings = mergeModelSettings(resolved, target.modelSettings);
  const plan = planComposerSwitch(session, target.harness);
  const next = withHarnessChoice(
    session,
    target.harness,
    resolved.id,
    modelSettings,
  );

  if (plan.kind === "arm") {
    return { ...next, pendingSwitch: plan.pending };
  }
  if (plan.kind === "revert") {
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
  if (plan.kind === "empty") {
    return { ...next, pendingSwitch: undefined };
  }
  return next;
}

export function openSessionIds(tabs: WorkspaceTab[]): Set<string> {
  const ids = new Set<string>();
  for (const tab of tabs) {
    for (const id of leafIds(tab.layout)) ids.add(id);
  }
  return ids;
}

export function filesInWorkspaceTabs(tabs: readonly WorkspaceTab[]): FilePaneTab[] {
  return tabs.flatMap((tab) => [
    ...tab.editorPanes.flatMap((pane) => pane.files),
    ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
  ]);
}

/** Native sheet. `window.confirm` is swallowed when a macOS menu accelerator fires. */
export function confirmDiscardUnsaved(message: string): Promise<boolean> {
  return ask(message, { title: "Watchman", kind: "warning" });
}

function sameList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return (a ?? []).join("\u0000") === (b ?? []).join("\u0000");
}

function titleTabScalarsEqual(tab: TitleTab, other: TitleTab): boolean {
  return (
    tab.id === other.id &&
    tab.project === other.project &&
    tab.title === other.title &&
    tab.sessionCount === other.sessionCount &&
    tab.dirty === other.dirty &&
    tab.multiPane === other.multiPane &&
    tab.fileFocused === other.fileFocused &&
    tab.blank === other.blank &&
    tab.terminal === other.terminal &&
    tab.browser === other.browser &&
    tab.previewFileId === other.previewFileId &&
    tab.groupId === other.groupId
  );
}

function titleTabListsEqual(tab: TitleTab, other: TitleTab): boolean {
  return (
    sameList(tab.sessionIds, other.sessionIds) &&
    sameList(tab.more, other.more) &&
    sameList(tab.harnesses, other.harnesses) &&
    sameList(tab.busyHarnesses, other.busyHarnesses) &&
    sameList(tab.doneHarnesses, other.doneHarnesses) &&
    sameList(tab.files, other.files)
  );
}

export function titleTabsEqual(a: TitleTab[], b: TitleTab[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((tab, index) => {
    const other = b[index];
    return other != null && titleTabScalarsEqual(tab, other) && titleTabListsEqual(tab, other);
  });
}

/** The worktree a project's workspace currently shows. */
export function currentWorkspace(project: string): string {
  return worktreeFocus(project)?.path ?? project;
}
