// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { lazy, Suspense, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { isWebClient } from "../../platform/web/mode";
import { ApprovalToasts } from "../../features/sessions/ui/ApprovalToasts";
import { HarnessUpdateNotice } from "../../features/providers/ui/HarnessUpdateNotice";
import { WhatsNewDialog } from "../shell/WhatsNewDialog";
import { ProviderSignInDialog } from "../../features/sessions/ui/ProviderSignInDialog";
import { SandboxSetupCard } from "../../features/orchestration/ui/SandboxSetupCard";
import { NoticeStack } from "../shell/NoticeStack";
import { IncordCardToasts } from "../../features/notifications/ui/IncordCardToasts";
import { AgentMailDraftCards } from "../../features/spaces/ui/AgentMailDraftCards";
import { ErrorToasts } from "../../features/notifications/ui/ErrorToasts";
import { GlobalTooltip } from "../../shared/ui/GlobalTooltip";
import { WebUnsupportedNotice } from "../web/WebUnsupportedNotice";
import { PhoneSetup } from "../web/PhoneSetup";
import { MobileDisconnectPopup } from "../mobile/MobileDisconnectPopup";
import { PermissionSetup } from "../../features/permissions/ui/PermissionSetup";
import { ReminderNotices } from "../../features/sessions/ui/ReminderNotices";
import { mountSpatialGestureWake } from "../../features/spatial/model/spatialGestureWake";
import {
  closeSpatialHud,
  SPATIAL_HUD_WORKSPACE_ACTION_EVENT,
  WATCHMAN_SPATIAL_CHAT_PROMPT_EVENT,
} from "../../features/spatial/model/spatialHudCatalog";
import {
  getWatchmanOperatorUI,
  navigateWatchmanSurface,
  type WatchmanSurface,
} from "../../features/agent-app/model/watchmanOperatorBridge";
import type { WorkspaceModel } from "./useWorkspaceController";

const SpatialGestureHud = lazy(() =>
  import("../../features/spatial/ui/SpatialGestureHud").then((m) => ({ default: m.SpatialGestureHud })),
);

export function WorkspaceNoticesAndModals({ model }: { model: WorkspaceModel }) {
  const { core, derived, tabAndSession, turnAndAgent, pageAndKeys } = model;

  useEffect(() => {
    const unmountWake = mountSpatialGestureWake();
    if (isWebClient()) return unmountWake;

    let unlistenAction: (() => void) | null = null;
    let unlistenClosed: (() => void) | null = null;

    void listen<{ kind?: string; target?: string; label?: string }>(
      SPATIAL_HUD_WORKSPACE_ACTION_EVENT,
      (event) => {
        const p = event.payload;
        if (!p?.kind || !p.target) return;
        if (p.kind === "project") {
          const ui = getWatchmanOperatorUI();
          ui?.selectProject?.(p.target);
          ui?.openWorkspace();
        } else if (p.kind === "surface") {
          void navigateWatchmanSurface({ surface: p.target as WatchmanSurface });
        } else if (p.kind === "prompt") {
          void navigateWatchmanSurface({ surface: "chat" });
          window.dispatchEvent(
            new CustomEvent(WATCHMAN_SPATIAL_CHAT_PROMPT_EVENT, {
              detail: { prompt: p.target, label: p.label ?? "" },
            }),
          );
        }
      },
    ).then((u) => {
      unlistenAction = u;
    });

    void listen("spatial-hud:closed", () => {
      closeSpatialHud();
    }).then((u) => {
      unlistenClosed = u;
    });

    // Normal behavior: when the full Watchman workspace window comes into focus,
    // automatically hide the floating Air Menu items so standby gesture wake resumes cleanly.
    const onMainFocus = () => {
      if (document.visibilityState === "visible") {
        closeSpatialHud();
      }
    };
    window.addEventListener("focus", onMainFocus);

    return () => {
      window.removeEventListener("focus", onMainFocus);
      unmountWake();
      unlistenAction?.();
      unlistenClosed?.();
    };
  }, []);
  return (
    <>
      <NoticeStack />
      <HarnessUpdateNotice />
      <ApprovalToasts
        notices={derived.approvalToasts}
        onFocusSession={turnAndAgent.onOpenApprovalSession}
        onApproval={turnAndAgent.onApproval}
        onQuestionReply={turnAndAgent.onQuestionReply}
        onQuestionInteraction={turnAndAgent.onQuestionInteraction}
      />
      <IncordCardToasts
        sessions={core.sessions}
        onOpenSession={turnAndAgent.onOpenApprovalSession}
      />
      <AgentMailDraftCards />
      <ErrorToasts />
      <GlobalTooltip />
      <WebUnsupportedNotice />
      <PhoneSetup />
      <MobileDisconnectPopup />
      <PermissionSetup />
      <ReminderNotices
        reminders={tabAndSession.sessionReminders.due}
        error={tabAndSession.sessionReminders.error}
        onOpen={tabAndSession.sessionReminders.open}
        onSnooze={tabAndSession.sessionReminders.schedule}
        onDismiss={tabAndSession.sessionReminders.cancel}
        onRetry={tabAndSession.sessionReminders.refresh}
        onOpenSettings={() => pageAndKeys.openSettings("general", "notifications")}
      />
      {core.whatsNewVersion ? (
        <WhatsNewDialog
          version={core.whatsNewVersion}
          onClose={() => core.setWhatsNewVersion(null)}
        />
      ) : null}
      {core.providerSignInRequest ? (
        <ProviderSignInDialog
          key={core.providerSignInRequest.key}
          harness={core.providerSignInRequest.harness}
          onClose={() => core.setProviderSignInRequest(null)}
        />
      ) : null}
      <SandboxSetupCard />
      {isWebClient() ? (
        <Suspense fallback={null}>
          <SpatialGestureHud />
        </Suspense>
      ) : null}
    </>
  );
}
