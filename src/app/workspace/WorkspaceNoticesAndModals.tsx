// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { lazy, Suspense } from "react";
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
import type { WorkspaceModel } from "./useWorkspaceController";

const SpatialGestureHud = lazy(() =>
  import("../../features/spatial/ui/SpatialGestureHud").then((m) => ({ default: m.SpatialGestureHud })),
);

export function WorkspaceNoticesAndModals({ model }: { model: WorkspaceModel }) {
  const { core, derived, tabAndSession, turnAndAgent, pageAndKeys } = model;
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
      <Suspense fallback={null}>
        <SpatialGestureHud />
      </Suspense>
    </>
  );
}
