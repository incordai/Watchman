// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { emit } from "@tauri-apps/api/event";
import { Check, ExternalLink, X } from "../../../shared/ui/icons";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";
import { DecisionCard, MinimizeButton } from "../../notifications/ui/DecisionCard";
import { QuestionForm } from "../../sessions/ui/QuestionForm";
import {
  MINIBAR_ANSWER_EVENT,
  restoreFromBar,
  type BarAsk,
  type BarCard,
  type BarReply,
  type MinibarAnswer,
  type MinibarStatus,
} from "../model/minibar";

/** The proxy's latest replies shown above the bar; older ones wait in Watchman. */
const REPLIES_SHOWN = 2;

/** The popups' own surface: the bar's window is clear, so a card brings its own background. */
const SURFACE = "rounded-xl border border-stroke bg-background-base/95 text-content shadow-md";

const answer = (sent: MinibarAnswer) => void emit(MINIBAR_ANSWER_EVENT, sent).catch(() => undefined);

export type BarPopupList = {
  ask: BarAsk | undefined;
  card: BarCard | undefined;
  replies: BarReply[];
  /** Asks and cards behind the front ones, or set aside: seen in Watchman. */
  more: number;
};

/**
 * What pops up above the bar: the sessions' front ask, Incord's front card and
 * the proxy's latest replies. What the owner answered on the bar is gone at
 * once (`answered`), before the workspace's next status confirms it; what they
 * set aside (`setAside`) leaves the bar but still counts among the ones
 * waiting in Watchman. The one after shows once the front one is done.
 */
export function barPopups(
  status: MinibarStatus,
  answered: ReadonlySet<string>,
  setAside: ReadonlySet<string>,
): BarPopupList {
  const open = <T,>(items: T[], id: (item: T) => string) => items.filter((item) => !answered.has(id(item)));
  const asks = open(status.asks, (ask) => ask.key);
  const cards = open(status.cards, (card) => card.card.token);
  const openReplies = open(status.replies, (reply) => reply.id);
  const ask = asks.find((item) => !setAside.has(item.key));
  const card = cards.find((item) => !setAside.has(item.card.token));
  const visibleReplies = openReplies.filter((reply) => !setAside.has(reply.id)).slice(-REPLIES_SHOWN);
  const hiddenReplies = openReplies.filter((reply) => setAside.has(reply.id)).length;
  return {
    ask,
    card,
    replies: visibleReplies,
    more: asks.length + cards.length - (ask ? 1 : 0) - (card ? 1 : 0) + hiddenReplies,
  };
}

/**
 * The popups above the floating bar (ui/MiniBar.tsx), with their full text
 * and their answers. A session's approval or question is answered through
 * the workspace window that owns the session (`MINIBAR_ANSWER_EVENT`,
 * hooks/useMinimizeToBar.ts); an Incord card answers the engine itself
 * (DecisionCard.tsx) and tells the workspace it is done.
 */
export function BarPopups({
  popups,
  onAnswered,
  onSetAside,
}: {
  popups: BarPopupList;
  onAnswered: (id: string) => void;
  onSetAside: (id: string) => void;
}) {
  const { ask, card, replies, more } = popups;
  return (
    <div aria-live="polite" className="flex w-full flex-col gap-2">
      {replies.map((reply) => (
        <article key={reply.id} data-notice role="status" className={`${SURFACE} px-3.5 py-3`}>
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1">
              <span className="block text-[12.5px] font-semibold">{reply.title}</span>
              {reply.body ? <NoticeDetails text={reply.body} label="Show details" hideLabel="Hide details" /> : null}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-content/10 px-2 py-0.5 text-[11px] text-content/70 hover:bg-content/20"
                onClick={() => {
                  onAnswered(reply.id);
                  answer({ kind: "reply-dismissed", id: reply.id });
                }}
              >
                <X className="size-3 shrink-0" strokeWidth={2} />
                <span>Dismiss</span>
              </button>
              <MinimizeButton onMinimize={() => onSetAside(reply.id)} />
            </div>
          </div>
        </article>
      ))}
      {card ? (
        <div className="rounded-xl bg-background-base/95">
          <DecisionCard
            key={card.card.token}
            card={card.card}
            proxyWatching={card.proxyWatching}
            onDone={() => {
              onAnswered(card.card.token);
              answer({ kind: "card-done", token: card.card.token });
            }}
            onExpired={() => onAnswered(card.card.token)}
            onMinimize={() => onSetAside(card.card.token)}
          />
        </div>
      ) : null}
      {ask ? (
        <AskCard key={ask.key} ask={ask} onAnswered={() => onAnswered(ask.key)} onSetAside={() => onSetAside(ask.key)} />
      ) : null}
      {more > 0 ? (
        <button
          type="button"
          onClick={() => void restoreFromBar()}
          className={`${SURFACE} self-end px-2 py-1 text-[11px] text-content/60 hover:text-content`}
        >
          {more} more in Watchman
        </button>
      ) : null}
    </div>
  );
}

/** A session's approval or question: allowed or denied, or one option tapped, right here. */
function AskCard({ ask, onAnswered, onSetAside }: { ask: BarAsk; onAnswered: () => void; onSetAside: () => void }) {
  const { sessionId, requestId } = ask;
  const done = (sent: MinibarAnswer) => {
    onAnswered();
    answer(sent);
  };
  const button = "inline-flex shrink items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium leading-none";
  const form = ask.kind === "question" && !ask.options && (ask.questions?.length ?? 0) > 0;
  return (
    <article data-notice role="status" className={`${SURFACE} px-3.5 py-3`}>
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[11px] text-content/55">
            {ask.session} · {ask.kind === "approval" ? "Approval needed" : "Question"}
          </span>
          <span className="mt-0.5 block break-words text-[12.5px] font-semibold">{ask.text}</span>
        </span>
        <MinimizeButton onMinimize={onSetAside} />
      </div>
      {ask.detail && !form ? <NoticeDetails text={ask.detail} label="Show details" hideLabel="Hide details" /> : null}
      {form ? (
        // More than one tap: the same form as the popup card and the transcript, every part of the
        // ask at once, scrolling inside a share of the bar's window.
        <div className="-mx-1.5 mt-2 flex max-h-[min(60dvh,28rem)] min-h-0 flex-col" data-ask-form>
          <QuestionForm
            bounded
            prompt={{ requestId, questions: ask.questions! }}
            onReply={(id, reply) => done({ kind: "question-reply", sessionId, requestId: id, reply })}
          />
        </div>
      ) : null}
      <div className="scrollbar-none mt-2.5 flex flex-nowrap items-center gap-1 overflow-x-auto">
        {ask.kind === "approval" ? (
          <>
            <button type="button" className={`${button} primary-action`} onClick={() => done({ kind: "approval", sessionId, requestId, decision: "allow" })}>
              <Check className="size-3 shrink-0" strokeWidth={2} />
              <span>Allow</span>
            </button>
            <button
              type="button"
              className={`${button} bg-content/10 text-content/80 hover:bg-content/20`}
              onClick={() => done({ kind: "approval", sessionId, requestId, decision: "deny" })}
            >
              <X className="size-3 shrink-0" strokeWidth={2} />
              <span>Deny</span>
            </button>
          </>
        ) : (
          ask.options?.map((option) => (
            <button
              key={option.id}
              type="button"
              title={option.description}
              className={`${button} bg-content/10 text-content/85 hover:bg-content/20`}
              onClick={() => done({ kind: "question", sessionId, requestId, optionId: option.id })}
            >
              <span>{option.label}</span>
            </button>
          ))
        )}
        <button
          type="button"
          onClick={() => void restoreFromBar()}
          className="ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] text-content/55 hover:text-content"
        >
          <ExternalLink className="size-3 shrink-0" strokeWidth={2} />
          <span>{ask.kind === "question" && !ask.options && !form ? "Answer" : "Open"}</span>
        </button>
      </div>
    </article>
  );
}
