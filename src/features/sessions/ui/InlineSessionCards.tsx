// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useId, useSyncExternalStore } from "react";
import { Check, Shield, X } from "../../../shared/ui/icons";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import { approvalSubject, pendingApprovalForSession } from "../../notifications/model/approvalToast";
import {
  answerInlineApproval,
  claimInlineSession,
  claimInlineTokens,
  releaseInlineSession,
  releaseInlineTokens,
  useSessionDecisionCards,
} from "../../notifications/model/inlineCardClaims";
import {
  noticePlacesVersion,
  retireNotice,
  subscribeNoticePlaces,
  windowState,
} from "../../notifications/model/noticePlace";
import { DecisionCard, PRIMARY, SECONDARY } from "../../notifications/ui/DecisionCard";
import { HARNESS_TITLE, type Session } from "../model/session";

/**
 * Inline approval and guard/proxy decision cards shown right inside an open desktop
 * session/terminal pane above the composer (the owner, 2026-12-10: when the terminal
 * is open, cards appear inside the terminal — never duplicated in the floating popup;
 * when minimized or switched away, the claim releases so one floating popup appears).
 */
export function InlineSessionCards({
  session,
  visible,
}: {
  session: Session;
  visible: boolean;
}) {
  const ownerId = useId();
  useSyncExternalStore(subscribeNoticePlaces, noticePlacesVersion, noticePlacesVersion);
  const activeInline = visible && !isPhoneMode() && !windowState().onBar && !session.orchestrationLeadId;
  const sessionCards = useSessionDecisionCards(activeInline ? session.providerSessionId : undefined);
  const pending = activeInline && !session.worktreeRemoved ? pendingApprovalForSession(session) : null;
  const pendingApproval = pending?.kind === "approval" ? pending : null;
  const cardTokens = sessionCards.map((entry) => entry.card.token).join(",");

  useEffect(() => {
    if (activeInline) {
      claimInlineSession(ownerId, session.id);
    } else {
      releaseInlineSession(ownerId);
    }
    return () => releaseInlineSession(ownerId);
  }, [activeInline, ownerId, session.id]);

  useEffect(() => {
    if (activeInline && cardTokens) {
      claimInlineTokens(ownerId, cardTokens.split(","));
    } else {
      releaseInlineTokens(ownerId);
    }
    return () => releaseInlineTokens(ownerId);
  }, [activeInline, ownerId, cardTokens]);

  if (!activeInline || (!pendingApproval && sessionCards.length === 0)) return null;

  const harness = HARNESS_TITLE[session.harness];
  const detail = pendingApproval ? approvalSubject(pendingApproval.block, session.cwd) : undefined;

  return (
    <div data-inline-session-cards className="mb-1.5 flex flex-col gap-1.5 px-1">
      {pendingApproval ? (
        <article
          data-inline-approval
          role="status"
          className="liquid-glass overflow-hidden rounded-xl border border-stroke"
        >
          <div className="flex flex-col gap-1.5 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide">
              <Shield className="size-3 shrink-0 text-amber-300" strokeWidth={2} />
              <span className="text-content/60">Approval</span>
              <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-amber-300">Your call</span>
              <span className="ml-auto font-normal normal-case tracking-normal text-content/45">{harness}</span>
            </div>
            <p className="line-clamp-2 text-[12.5px] font-semibold leading-snug text-content">
              {pendingApproval.label}
            </p>
            {detail && detail !== pendingApproval.label ? <NoticeDetails text={detail} /> : null}
          </div>
          <div className="flex flex-nowrap items-center gap-1 border-t border-stroke px-3 py-2">
            <button
              type="button"
              className={`${PRIMARY} inline-flex shrink items-center gap-1 whitespace-nowrap px-2 py-1 text-[11px]`}
              onClick={() => {
                retireNotice(`${session.id}:approval:${pendingApproval.requestId}`);
                answerInlineApproval(session.id, pendingApproval.requestId, "allow");
              }}
            >
              <Check className="size-3 shrink-0" strokeWidth={2} />
              <span>Allow</span>
            </button>
            <button
              type="button"
              className={`${SECONDARY} inline-flex shrink items-center gap-1 whitespace-nowrap px-2 py-1 text-[11px]`}
              onClick={() => {
                retireNotice(`${session.id}:approval:${pendingApproval.requestId}`);
                answerInlineApproval(session.id, pendingApproval.requestId, "deny");
              }}
            >
              <X className="size-3 shrink-0" strokeWidth={2} />
              <span>Deny</span>
            </button>
          </div>
        </article>
      ) : null}
      {sessionCards.map((entry) => (
        <DecisionCard
          key={entry.card.token}
          card={entry.card}
          proxyWatching={entry.proxyWatching}
          onDone={entry.onDone}
          onExpired={entry.onExpired}
        />
      ))}
    </div>
  );
}
