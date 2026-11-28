// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  rememberProject,
  type RecentProject,
} from "../../features/projects/model/recents";
import type { QuickLaunch } from "../../features/quick-composer/model/quickComposer";
import type { PromptOrigin } from "../../integrations/harness/core/types";
import { applyQuickWorkspace } from "../../features/quick-composer/model/quickWorkspace";
import { prepareAttachments } from "../../features/sessions/model/attachments";
import {
  mergeModelSettings,
  resolveModel,
} from "../../features/sessions/model/models";
import {
  newSession,
  type Session,
  type Attachment,
} from "../../features/sessions/model/session";
import {
  newTab,
  type SplitDir,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import type { SubmissionAcceptance } from "./submissionAcceptance";

/**
 * Whether a session another session starts through the app CLI gets a
 * workspace tab. It waits in the sidebar, under its caller, until the user
 * opens it; only an explicit split or a reveal puts it in the workspace.
 * Called from App.tsx (the app CLI's `start`), whose result is `openTab`
 * below. The floating composer (useQuickComposerLaunches) always opens one.
 */
export function appLaunchOpensTab(
  launch: Pick<QuickLaunch, "reveal">,
  placement?: { direction: SplitDir; besideSessionId: string },
): boolean {
  return !!placement || !!launch.reveal;
}

/**
 * What a launch tells the send path about its first turn: the mode, and who wrote the prompt,
 * so the session event log takes the owner's words as the owner's and anything else as
 * Watchman's. An empty list when it says nothing, and the turn is then logged as automated.
 */
export function quickSubmitOptions(
  launch: Pick<QuickLaunch, "intent" | "origin" | "ownerWords">,
): Array<{
  intent?: "plan" | "orchestrate";
  origin?: PromptOrigin;
  ownerWords?: string;
}> {
  const options = {
    ...(launch.intent ? { intent: launch.intent } : {}),
    ...(launch.origin ? { origin: launch.origin } : {}),
    ...(launch.ownerWords ? { ownerWords: launch.ownerWords } : {}),
  };
  return Object.keys(options).length > 0 ? [options] : [];
}

/** Complete the workspace handoff before the receiver acknowledges the launch. */
export async function acceptQuickLaunch(
  launch: QuickLaunch,
  deliveryId: string,
  workspace: {
    getSessions: () => Session[];
    updateSessions: (update: (sessions: Session[]) => Session[]) => void;
    appendTab: (tab: WorkspaceTab, cwd: string) => void;
    placeSession?: (
      sessionId: string,
      placement: { direction: SplitDir; besideSessionId: string },
      cwd: string,
    ) => string;
    setProjectCwd: (cwd: string) => void;
    setRecents: (recents: RecentProject[]) => void;
    revealTab: (id: string, cwd: string) => void;
    submit: (
      sessionId: string,
      text: string,
      attachments: Attachment[],
      options?: {
        intent?: "plan" | "orchestrate";
        origin?: PromptOrigin;
        ownerWords?: string;
      },
    ) => SubmissionAcceptance;
    saveDraft?: (
      sessionId: string,
      text: string,
      attachments: Attachment[],
      requestId: string,
    ) => SubmissionAcceptance;
  },
  placement?: { direction: SplitDir; besideSessionId: string },
  /** Off for a session that waits in the sidebar until the user opens it,
   * such as one an /operator thread starts without asking to reveal it
   * (App.tsx, the app CLI's `start`). */
  openTab = true,
): Promise<void> {
  // Rehydrate image previews in this webview; the floating panel sends paths.
  const attachments = await prepareAttachments(launch.attachments ?? []);
  const existing = workspace
    .getSessions()
    .find(
      (session) =>
        session.id === deliveryId ||
        session.quickLaunchDeliveryId === deliveryId,
    );
  const previous = existing?.blocks.find(
    (block) => block.appRequestId === deliveryId,
  );
  if (previous) {
    if (previous.text !== launch.prompt || (!launch.draft && !!previous.draft))
      throw new Error("Request ID was already used for another session launch");
    return;
  }
  if (
    existing?.quickLaunchAccepted ||
    existing?.blocks.some((block) => block.role === "user" && !block.draft)
  )
    return;
  const session =
    existing ??
    applyQuickWorkspace(
      newSession(launch.harness, launch.cwd, launch.model, launch.runtimeMode),
      launch,
    );
  // Never carry a `cold-restart:<uuid>:<ts>` delivery id into session.id (Claude Code and Inmem reject it).
  if (!deliveryId.startsWith("cold-restart:")) {
    session.id = deliveryId;
  } else {
    session.quickLaunchDeliveryId = deliveryId;
  }
  if (launch.modelSettings) {
    session.modelSettings = mergeModelSettings(
      resolveModel(session.harness, session.model),
      launch.modelSettings,
    );
  }
  if (!existing) {
    const tab = newTab(session.id);
    // Resolve the target before adding the session, so a closed pane cannot
    // leave behind an orphaned launch if placement fails.
    const tabId = placement
      ? workspace.placeSession?.(session.id, placement, launch.cwd)
      : tab.id;
    if (!tabId) throw new Error("The target pane is unavailable");
    workspace.updateSessions((sessions) => [...sessions, session]);
    if (!placement && openTab) workspace.appendTab(tab, launch.cwd);
    if (launch.reveal && (placement || openTab)) {
      // The title bar filters tabs by this project. Select it before the tab.
      workspace.setProjectCwd(launch.cwd);
      workspace.setRecents(rememberProject(launch.cwd));
      workspace.revealTab(tabId, launch.cwd);
    }
  }
  if (launch.draft) {
    if (
      !workspace.saveDraft ||
      !(await workspace.saveDraft(
        session.id,
        launch.prompt,
        attachments,
        deliveryId,
      ))
    ) {
      throw new Error("The workspace could not save the session draft yet.");
    }
  } else if (
    !(await workspace.submit(
      session.id,
      launch.prompt,
      attachments,
      ...quickSubmitOptions(launch),
    ))
  ) {
    throw new Error("The workspace could not accept the queued session yet.");
  }
  const targetId = session.id;
  workspace.updateSessions((sessions) =>
    sessions.map((item) =>
      item.id === targetId ? { ...item, quickLaunchAccepted: true } : item,
    ),
  );
}
