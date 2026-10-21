import { useState } from "react";
import { createPortal } from "react-dom";
import { allowsProjectNotification } from "../../notifications/model/notificationPreferences";
import { knownNotificationProject } from "../../notifications/model/notificationProjects";
import { useProjectNotificationPreferences } from "../../notifications/hooks/useProjectNotificationPreferences";
import { PRIMARY, SECONDARY } from "../../notifications/ui/DecisionCard";
import type { ApprovalDecision } from "../../../integrations/harness";
import type { PendingApprovalNotice } from "../../notifications/model/approvalToast";
import { LAYER } from "../../../shared/lib/layers";
import { projectName } from "../../../shared/lib/paths";
import { useNoticeLayer } from "../../../app/mobile/noticeLayer";
import {
  HARNESS_TITLE,
  sessionDisplayTitle,
  type Session,
} from "../model/session";
import { HarnessIcon } from "./HarnessIcon";
import { useInterruptConfirm } from "./useInterruptConfirm";

type Notice = PendingApprovalNotice & { session: Session };

type Props = {
  notices: Notice[];
  topOffset?: number;
  onFocusSession: (sessionId: string) => void;
  onApproval: (
    sessionId: string,
    requestId: number,
    decision: ApprovalDecision,
  ) => void;
};

/**
 * Sessions' permission requests and clarifying questions as cards, in the
 * same family as the proxy's decision cards (`notifications/ui/DecisionCard.tsx`,
 * shown by `IncordCardToasts.tsx`). Which requests get a card is decided by
 * `notifications/model/approvalToast.ts` approvalNotices; `App.tsx` mounts it
 * with its `onApproval`, the one handler that answers a session's request.
 * Over the page on the desktop, in the footer's tray on a phone
 * (`app/mobile/noticeLayer.ts`).
 */
export function ApprovalToasts({
  notices,
  onFocusSession,
  onApproval,
  topOffset = 12,
}: Props) {
  useProjectNotificationPreferences();
  const layer = useNoticeLayer();
  if (notices.length === 0 || !layer) return null;

  return createPortal(
    <div
      aria-live="polite"
      style={{ zIndex: LAYER.toast, top: topOffset }}
      className="pointer-events-none fixed right-3 flex w-[min(360px,calc(100vw-24px))] flex-col gap-2"
    >
      {notices.map((notice) => {
        const key = `${notice.sessionId}:${notice.kind}:${notice.requestId}`;
        // A permission request is answered only here, so the owner's
        // notification switches never hide it; they still quiet a question,
        // whose form stays in the transcript.
        return notice.kind === "approval" ? (
          <ApprovalToastCard
            key={key}
            notice={notice}
            onFocusSession={onFocusSession}
            onApproval={onApproval}
          />
        ) : (
          <ProjectQuestionToast
            key={key}
            notice={notice}
            onFocusSession={onFocusSession}
            onApproval={onApproval}
          />
        );
      })}
    </div>,
    layer,
  );
}

function ProjectQuestionToast(props: {
  notice: Notice;
  onFocusSession: Props["onFocusSession"];
  onApproval: Props["onApproval"];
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

function ApprovalToastCard({
  notice,
  onFocusSession,
  onApproval,
}: {
  notice: Notice;
  onFocusSession: (sessionId: string) => void;
  onApproval: Props["onApproval"];
}) {
  const { session, label, requestId } = notice;
  const title = sessionDisplayTitle(session.title, session.harness);
  const harness = HARNESS_TITLE[session.harness];
  const detail = notice.block?.tool?.detail?.trim();
  const interrupt = useInterruptConfirm();

  return (
    <article
      data-notice
      className="approval-toast pointer-events-auto shrink-0 overflow-hidden rounded-xl border border-content/20 border-dashed bg-content/10 shadow-xl backdrop-blur-xl"
      role="status"
    >
      <button
        type="button"
        onClick={() => onFocusSession(session.id)}
        className="flex w-full flex-col gap-2 px-3.5 py-3 text-left hover:bg-content/5"
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] font-semibold uppercase tracking-wide">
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
        {detail && detail !== label ? (
          <span className="block max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-black/30 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-content/85 select-text">
            {detail}
          </span>
        ) : null}
      </button>
      {notice.kind === "question" ? null : (
        <div className="flex flex-wrap gap-1.5 border-t border-stroke px-3.5 py-2.5">
          <button
            type="button"
            className={PRIMARY}
            onClick={() => onApproval(session.id, requestId, "allow")}
          >
            Allow
          </button>
          <button
            type="button"
            className={SECONDARY}
            onClick={() => interrupt.ask("deny", () => onApproval(session.id, requestId, "deny"))}
          >
            Deny
          </button>
        </div>
      )}
      {interrupt.dialog}
    </article>
  );
}
