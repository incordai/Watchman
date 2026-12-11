// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Check, X } from "../../../shared/ui/icons";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import {
  inlineClaimsVersion,
  isSessionClaimedInline,
  setInlineApprovalHandler,
  subscribeInlineClaims,
} from "../../notifications/model/inlineCardClaims";
import { noticePlacesVersion, subscribeNoticePlaces, windowState } from "../../notifications/model/noticePlace";
import { useDecisionFooterSlot } from "../../../app/shell/decisionFooterSlot";
import { allowsProjectNotification } from "../../notifications/model/notificationPreferences";
import { knownNotificationProject } from "../../notifications/model/notificationProjects";
import { useProjectNotificationPreferences } from "../../notifications/hooks/useProjectNotificationPreferences";
import { PRIMARY, SECONDARY } from "../../notifications/ui/DecisionCard";
import type { ApprovalDecision } from "../../../integrations/harness";
import { approvalSubject, type PendingApprovalNotice } from "../../notifications/model/approvalToast";
import { projectName } from "../../../shared/lib/paths";
import { noticeGroup, useNoticeLayer } from "../../../app/shell/noticeLayer";
import {
  HARNESS_TITLE,
  sessionDisplayTitle,
  type Session,
} from "../model/session";
import { hasVisual } from "../model/questionVisuals";
import { retireNotice } from "../../notifications/model/noticePlace";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";
import {
  MinimizeButton,
  MinimizedChipRow,
  type MinimizedChipSpec,
} from "../../../shared/ui/NoticeMinimize";
import type { UserQuestionPrompt, UserQuestionReply } from "../model/userQuestion";
import { LAYER } from "../../../shared/lib/layers";
import { HarnessIcon } from "./HarnessIcon";
import { QuestionForm } from "./QuestionForm";
import { useInterruptConfirm } from "./useInterruptConfirm";

type Notice = PendingApprovalNotice & { session: Session };

type Props = {
  notices: Notice[];
  onFocusSession: (sessionId: string) => void;
  onApproval: (
    sessionId: string,
    requestId: number,
    decision: ApprovalDecision,
  ) => void;
  /**
   * Answers a question card as the transcript's own form does (`App.tsx`'s
   * `onQuestionReply`); without it a question card is only a pointer.
   */
  onQuestionReply?: (
    sessionId: string,
    requestId: number,
    reply: UserQuestionReply,
  ) => void;
  onQuestionInteraction?: (sessionId: string, requestId: number) => void;
};

/**
 * Sessions' permission requests and clarifying questions as cards, in the
 * same family as the proxy's decision cards (`notifications/ui/DecisionCard.tsx`,
 * shown by `IncordCardToasts.tsx`). Which requests get a card is decided by
 * `notifications/model/approvalToast.ts` approvalNotices; `App.tsx` mounts it
 * with its `onApproval`, the one handler that answers a session's request (a
 * turn a phone only watches the desktop run is answered on the desktop,
 * `app/mobile/desktopApprovals.ts`). Approval cards share the floating stack
 * with other notices (`app/shell/noticeLayer.ts`).
 */
export function ApprovalToasts({
  notices,
  onFocusSession,
  onApproval,
  onQuestionReply,
  onQuestionInteraction,
}: Props) {
  useProjectNotificationPreferences();
  useSyncExternalStore(subscribeInlineClaims, inlineClaimsVersion, inlineClaimsVersion);
  useSyncExternalStore(subscribeNoticePlaces, noticePlacesVersion, noticePlacesVersion);
  useEffect(() => {
    setInlineApprovalHandler(onApproval);
    return () => setInlineApprovalHandler(null);
  }, [onApproval]);
  const layer = useNoticeLayer();
  const footerSlot = useDecisionFooterSlot();
  const [tucked, setTucked] = useState<ReadonlySet<string>>(() => new Set());
  const suppressInline = !isPhoneMode() && !windowState().onBar;
  const visibleNotices = suppressInline
    ? notices.filter((notice) => !isSessionClaimedInline(notice.sessionId))
    : notices;
  if (visibleNotices.length === 0 || !layer) return null;

  const keyOf = (notice: Notice) => `${notice.sessionId}:${notice.kind}:${notice.requestId}`;
  const tuckedNotices = visibleNotices.filter((notice) => tucked.has(keyOf(notice)));
  const shownNotices = visibleNotices.filter((notice) => !tucked.has(keyOf(notice)));
  const tuck = (key: string) => setTucked((prev) => new Set(prev).add(key));
  const untuck = (key: string) =>
    setTucked((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  const chips: MinimizedChipSpec[] = tuckedNotices.map((notice) => {
    const key = keyOf(notice);
    const title = sessionDisplayTitle(notice.session.title, notice.session.harness);
    return {
      key,
      label: notice.kind === "question" ? "Question" : "Approval",
      title: `${title}: ${notice.label}`,
      urgent: true,
      onRestore: () => untuck(key),
    };
  });

  return (
    <>
      {footerSlot && chips.length > 0 ? createPortal(<MinimizedChipRow items={chips} />, footerSlot) : null}
      {shownNotices.length > 0 || (!footerSlot && chips.length > 0)
        ? createPortal(
            <div {...noticeGroup("approval")}>
              {shownNotices.map((notice) => {
                const key = keyOf(notice);
                // A permission request is answered only here, so the owner's
                // notification switches never hide it; they still quiet a question,
                // whose form is also in the transcript.
                return notice.kind === "approval" ? (
                  <ApprovalToastCard
                    key={key}
                    notice={notice}
                    onFocusSession={onFocusSession}
                    onApproval={onApproval}
                    onMinimize={() => tuck(key)}
                  />
                ) : (
                  <ProjectQuestionToast
                    key={key}
                    notice={notice}
                    onFocusSession={onFocusSession}
                    onApproval={onApproval}
                    onQuestionReply={onQuestionReply}
                    onQuestionInteraction={onQuestionInteraction}
                    onMinimize={() => tuck(key)}
                  />
                );
              })}
              {footerSlot ? null : <MinimizedChipRow items={chips} />}
            </div>,
            layer,
          )
        : null}
    </>
  );
}

function ProjectQuestionToast(props: {
  notice: Notice;
  onFocusSession: Props["onFocusSession"];
  onApproval: Props["onApproval"];
  onQuestionReply: Props["onQuestionReply"];
  onQuestionInteraction: Props["onQuestionInteraction"];
  onMinimize: () => void;
}) {
  const path = props.notice.session.cwd;
  // The keyed gate stays mounted even while hidden. Resuming notifications
  // must not turn a pending request into a new popup.
  const [occurredAt] = useState(Date.now);
  const project = knownNotificationProject(path);

  if (
    !project ||
    !allowsProjectNotification({
      projectId: project.id,
      category: "agentInput",
      occurredAt,
    })
  )
    return null;
  return <ApprovalToastCard {...props} />;
}

function ApprovalToastHeader({
  notice,
  title,
  harness,
  onFocusSession,
  onMinimize,
}: {
  notice: Notice;
  title: string;
  harness: string;
  onFocusSession: (sessionId: string) => void;
  onMinimize: () => void;
}) {
  const { session, label } = notice;
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => onFocusSession(session.id)}
        className="flex w-full flex-col gap-2 px-3.5 py-3 text-left hover:bg-content/5"
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 pr-7 text-[10.5px] font-semibold uppercase tracking-wide">
          <span className="text-content/55">
            {notice.kind === "question" ? "Question" : "Approval"}
          </span>
          <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-amber-300">
            Your call
          </span>
          <span className="ml-auto font-normal normal-case tracking-normal text-content/40">
            {[harness, projectName(session.cwd)].join(" · ")}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <HarnessIcon harness={session.harness} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-snug text-content">
            {title}
          </span>
        </span>
        <span className="line-clamp-3 text-[12px] leading-relaxed text-content/70">
          {label}
        </span>
        {notice.kind === "approval" ? (
          <span className="text-[12px] leading-relaxed text-content/60">
            {harness} is waiting for you to allow this or not.
          </span>
        ) : null}
      </button>
      <span className="absolute top-2.5 right-2.5">
        <MinimizeButton onMinimize={onMinimize} />
      </span>
    </div>
  );
}

function ApprovalToastButtons({
  sessionId,
  requestId,
  onApproval,
  onAskDeny,
}: {
  sessionId: string;
  requestId: Notice["requestId"];
  onApproval: Props["onApproval"];
  onAskDeny: (confirm: () => void) => void;
}) {
  return (
    <div className="scrollbar-none flex flex-nowrap items-center gap-1 overflow-x-auto border-t border-stroke px-3 py-2">
      <button
        type="button"
        className={PRIMARY}
        onClick={() => {
          retireNotice(`${sessionId}:approval:${requestId}`);
          onApproval(sessionId, requestId, "allow");
        }}
      >
        <Check className="size-3 shrink-0" strokeWidth={2} />
        <span>Allow</span>
      </button>
      <button
        type="button"
        className={SECONDARY}
        onClick={() =>
          onAskDeny(() => {
            retireNotice(`${sessionId}:approval:${requestId}`);
            onApproval(sessionId, requestId, "deny");
          })
        }
      >
        <X className="size-3 shrink-0" strokeWidth={2} />
        <span>Deny</span>
      </button>
    </div>
  );
}

function ApprovalToastCard({
  notice,
  onFocusSession,
  onApproval,
  onQuestionReply,
  onQuestionInteraction,
  onMinimize,
}: {
  notice: Notice;
  onFocusSession: (sessionId: string) => void;
  onApproval: Props["onApproval"];
  onQuestionReply?: Props["onQuestionReply"];
  onQuestionInteraction?: Props["onQuestionInteraction"];
  onMinimize: () => void;
}) {
  const { session, label, requestId } = notice;
  const title = sessionDisplayTitle(session.title, session.harness);
  const harness = HARNESS_TITLE[session.harness];
  const detail = approvalSubject(notice.block, session.cwd);
  const interrupt = useInterruptConfirm();
  const asked = notice.kind === "question" && onQuestionReply ? session.pendingQuestion : undefined;
  if (asked && asked.questions.some((question) => question.options.some(hasVisual))) {
    return (
      <VisualQuestionDialog
        key={asked.requestId}
        session={session}
        prompt={asked}
        onFocusSession={onFocusSession}
        onQuestionReply={onQuestionReply!}
        onQuestionInteraction={onQuestionInteraction}
        onMinimize={onMinimize}
      />
    );
  }

  return (
    <article
      data-notice
      data-notice-id={`${session.id}:${notice.kind}:${requestId}`}
      className={`approval-toast liquid-glass pointer-events-auto shrink-0 overflow-hidden rounded-2xl ${
        asked ? "flex max-h-[min(70dvh,calc(100dvh-4rem))] flex-col" : ""
      }`}
      role="status"
    >
      <ApprovalToastHeader
        notice={notice}
        title={title}
        harness={harness}
        onFocusSession={onFocusSession}
        onMinimize={onMinimize}
      />
      {detail && detail !== label ? (
        <div className="px-3.5 pb-2.5">
          <NoticeDetails text={detail} />
        </div>
      ) : null}
      {notice.kind === "question" ? (
        asked && onQuestionReply ? (
          <div className="flex min-h-0 flex-1 flex-col border-t border-stroke pt-1.5" data-question-card>
            <QuestionForm
              bounded
              prompt={asked}
              onReply={(id, reply) => onQuestionReply(session.id, id, reply)}
              onInteraction={(id) => onQuestionInteraction?.(session.id, id)}
            />
          </div>
        ) : null
      ) : (
        <ApprovalToastButtons
          sessionId={session.id}
          requestId={requestId}
          onApproval={onApproval}
          onAskDeny={(fn) => interrupt.ask("deny", fn)}
        />
      )}
      {interrupt.dialog}
    </article>
  );
}

/**
 * An ask whose options are drawn (`model/questionVisuals.ts`): a gallery of option cards needs more
 * room than a toast, so it opens as a dialog over the app, never larger than the window (its
 * questions scroll between the title and Send). "Later" puts it away; the transcript still holds
 * the same form.
 */
function VisualQuestionDialog({
  session,
  prompt,
  onFocusSession,
  onQuestionReply,
  onQuestionInteraction,
  onMinimize,
}: {
  session: Session;
  prompt: UserQuestionPrompt;
  onFocusSession: (sessionId: string) => void;
  onQuestionReply: NonNullable<Props["onQuestionReply"]>;
  onQuestionInteraction?: Props["onQuestionInteraction"];
  onMinimize: () => void;
}) {
  const [later, setLater] = useState(false);
  if (later) return null;
  return createPortal(
    <div
      data-visual-question
      style={{ zIndex: LAYER.dialog }}
      className="fixed inset-0 grid place-items-center bg-black/45 p-4"
    >
      <article
        data-notice
        role="dialog"
        aria-label="Question from an agent"
        className="liquid-glass pointer-events-auto flex max-h-[70dvh] w-[min(52rem,100%)] flex-col overflow-hidden rounded-2xl"
      >
        <div className="flex shrink-0 items-center gap-2 px-3.5 py-2.5">
          <button
            type="button"
            title="Open the chat"
            onClick={() => onFocusSession(session.id)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left hover:underline"
          >
            <HarnessIcon harness={session.harness} className="size-4 shrink-0" />
            <span className="min-w-0 truncate text-[13px] font-semibold text-content">
              {sessionDisplayTitle(session.title, session.harness)}
            </span>
            <span className="shrink-0 text-[11px] text-content/45">{projectName(session.cwd)}</span>
          </button>
          <button type="button" className={SECONDARY} onClick={() => setLater(true)}>
            Later
          </button>
          <MinimizeButton onMinimize={onMinimize} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col border-t border-stroke pt-1.5" data-question-card>
          <QuestionForm
            bounded
            prompt={prompt}
            onReply={(id, reply) => onQuestionReply(session.id, id, reply)}
            onInteraction={(id) => onQuestionInteraction?.(session.id, id)}
          />
        </div>
      </article>
    </div>,
    document.body,
  );
}
