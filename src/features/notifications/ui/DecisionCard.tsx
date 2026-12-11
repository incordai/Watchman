// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import {
  CardRefused,
  decideCard,
  type CardVerb,
  type OwnerCard,
} from "../../memory/model/ownerConsole";
import {
  answerComplete,
  answerNote,
  answersOnOneClick,
  cardKind,
  cardMove,
  deadline,
  expiresIn,
  moveLabel,
  PROXY_ASK,
  pastDeadline,
  splitCommand,
  timeLeftShare,
  togglePick,
  withOwnAnswers,
} from "../../memory/model/decisionCards";
import { clearError, reasonText, reportError } from "../model/errorNotices";
import { hasVisual } from "../../sessions/model/questionVisuals";
import { OptionTile } from "../../sessions/ui/OptionTile";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";
import { Check, CircleHelp, MessageSquare, Pencil, Terminal, X } from "../../../shared/ui/icons";

/*
 * One decision waiting on the owner, answered in place, as the Incord desktop's
 * `DecisionCard.tsx` showed it: its kind, severity and whose move it is; the
 * command it asks about; the proxy's recommendation; the agent's own options
 * when it asked a question; and every answer the engine takes — Approve,
 * Dismiss, What is it?, Revise with your own words — with the PIN when the
 * engine wants one. Shown by `IncordCardToasts.tsx` and the proxy chat
 * (`automations/ui/builtin/ConsoleChat.tsx`).
 */

// Unified 3-level authority display matching `owner_web.rs` (`authority_level` 1..=3).
const LEVEL_TONE = ["text-content/45", "text-content/55", "text-accent", "text-red-400"];
const cardAuthorityLevel = (severity: number): number =>
  severity >= 5 ? 3 : severity >= 2 ? 2 : 1;

/** The countdown ticks each second, as the engine's deadline is in seconds. */
const CLOCK_MS = 1000;
/** Below this share of its answering time, the countdown turns to a warning. */
const RUNNING_OUT = 0.1;

/**
 * A decision's answers; also the session approval cards' (`sessions/ui/ApprovalToasts.tsx`):
 * the app's buttons (`.btn`, styles/index.css).
 */
export const PRIMARY = "btn btn-primary btn-xs inline-flex shrink items-center justify-center gap-1 whitespace-nowrap px-2 py-1 text-[11px] leading-none";
export const SECONDARY = "btn btn-xs inline-flex shrink items-center justify-center gap-1 whitespace-nowrap px-2 py-1 text-[11px] leading-none";

function age(createdAt: number, nowSecs: number): string {
  if (!createdAt) return "";
  const secs = Math.max(0, nowSecs - createdAt);
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.round(secs / 60)} min ago`;
  if (secs < 86400) return `${Math.round(secs / 3600)} h ago`;
  return `${Math.round(secs / 86400)} d ago`;
}

const projectName = (project: string) =>
  project.replace(/\\/g, "/").split("/").filter(Boolean).pop() || project;

export { MinimizeButton } from "../../../shared/ui/NoticeMinimize";
import { MinimizeButton } from "../../../shared/ui/NoticeMinimize";

function useDecisionCardState(card: OwnerCard, onDone: () => void, onExpired: () => void) {
  const [picks, setPicks] = useState<string[][]>(() => card.questions.map(() => []));
  const [own, setOwn] = useState<(string | undefined)[]>(() => card.questions.map(() => undefined));
  const [revising, setRevising] = useState(false);
  const [note, setNote] = useState("");
  const [words, setWords] = useState("");
  const [pin, setPin] = useState("");
  const [needsPin, setNeedsPin] = useState(card.pinRequired);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [nowSecs, setNowSecs] = useState(() => Math.floor(Date.now() / 1000));

  const due = deadline(card);
  useEffect(() => {
    if (!due) return;
    const timer = window.setInterval(() => setNowSecs(Math.floor(Date.now() / 1000)), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [due?.at]);
  const expired = pastDeadline(card, nowSecs);
  useEffect(() => {
    if (expired) onExpired();
  }, [expired]);

  const errorKey = `incord-card:decide:${card.token}`;
  const answer = async (verb: CardVerb, withNote = "") => {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      await decideCard(card.token, verb, withNote, needsPin ? pin.trim() : "");
      clearError(errorKey);
      if (verb === "info") {
        setNotice("Asked the proxy to explain it. Its answer appears in the proxy chat.");
        return true;
      }
      onDone();
      return true;
    } catch (reason) {
      if (reason instanceof CardRefused && reason.result === "pin_required") {
        setNeedsPin(true);
        setNotice(pin.trim() ? "That PIN was not accepted." : "Enter your PIN to answer this card.");
        return false;
      }
      reportError(errorKey, `Couldn't answer “${card.title}”`, {
        say: "Your answer did not go through. Try again in a moment.",
        details: reasonText(reason),
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    picks, setPicks, own, setOwn, revising, setRevising, note, setNote,
    words, setWords, pin, setPin, needsPin, busy, notice, nowSecs, due, answer,
  };
}

export function DecisionCard({
  card,
  proxyWatching,
  onDone,
  onExpired,
  onMinimize,
  origin,
  className = "",
}: {
  /** Shown as a − in the corner: the card goes to the footer and keeps waiting there. */
  onMinimize?: () => void;
  /**
   * The Watchman session the card is from (`model/cardSession.ts`): its title is on the card, and
   * clicking the card's title opens that chat.
   */
  origin?: { title: string; onOpen: () => void };
  card: OwnerCard;
  /** The proxy reviews this card's project before the owner (`proxy.ts` proxyWatches). */
  proxyWatching: boolean;
  /** The card was answered and leaves the queue. */
  onDone: () => void;
  /** The card's deadline passed (`decisionCards.ts` deadline): the agent stopped waiting, or the engine takes no answer. */
  onExpired: () => void;
  className?: string;
}) {
  const st = useDecisionCardState(card, onDone, onExpired);
  const sentPicks = withOwnAnswers(card.questions, st.picks, st.own);
  const typing = st.own.some((text) => text !== undefined);
  const isQuestion = card.questions.length > 0;
  const proxyAsk = card.source === PROXY_ASK;
  const inWords = proxyAsk && !isQuestion;
  const { command, rest } = splitCommand(card.detail);
  const share = timeLeftShare(card, st.nowSecs);
  const pinMissing = st.needsPin && st.pin.trim() === "";

  const pick = (index: number, label: string, multi: boolean) => {
    if (answersOnOneClick(card.questions)) {
      void st.answer("change", label);
      return;
    }
    st.setPicks((current) => current.map((p, i) => (i === index ? togglePick(p, label, multi) : p)));
  };

  const sendRevision = async () => {
    const trimmed = st.note.trim();
    if (!trimmed) return;
    if (await st.answer("change", trimmed)) {
      st.setRevising(false);
      st.setNote("");
    }
  };

  return (
    <article
      data-notice
      data-notice-id={`card:${card.token}`}
      role="status"
      className={`liquid-glass relative shrink-0 overflow-hidden rounded-2xl ${className}`}
    >
      {onMinimize ? (
        <span className="absolute top-2 right-2">
          <MinimizeButton onMinimize={onMinimize} />
        </span>
      ) : null}
      <div className="flex flex-col gap-2 px-3.5 py-3">
        <DecisionCardHeader
          card={card} proxyWatching={proxyWatching} hasMinimize={Boolean(onMinimize)}
          origin={origin} nowSecs={st.nowSecs} due={st.due} share={share}
        />
        <DecisionCardBodyDetails command={command} rest={rest} proxyNote={card.proxyNote} />
        <DecisionQuestionsList
          questions={card.questions} picks={st.picks} own={st.own} disabled={st.busy || pinMissing}
          onPick={pick}
          onOwnChange={(index, value) => st.setOwn((current) => current.map((text, i) => (i === index ? value : text)))}
        />
        <DecisionCardInputs
          inWords={inWords} words={st.words} needsPin={st.needsPin} pin={st.pin}
          busy={st.busy} pinMissing={pinMissing} notice={st.notice}
          onWordsChange={st.setWords} onSubmitWords={() => void st.answer("change", st.words.trim())}
          onPinChange={st.setPin}
        />
      </div>

      <DecisionCardFooter
        card={card} inWords={inWords} isQuestion={isQuestion} proxyAsk={proxyAsk}
        typing={typing} sentPicks={sentPicks} words={st.words} busy={st.busy}
        pinMissing={pinMissing} revising={st.revising} note={st.note}
        onAnswer={(verb, n) => void st.answer(verb, n)}
        onToggleRevise={() => st.setRevising((open) => !open)}
        onNoteChange={st.setNote} onSendRevision={() => void sendRevision()}
      />
      {share !== null ? <TimeoutBar share={share} className="h-1.5" /> : null}
    </article>
  );
}

function DecisionCardBodyDetails({ command, rest, proxyNote }: { command: string | null; rest: string; proxyNote?: string }) {
  const sections: string[] = [];
  if (command?.trim()) sections.push(command.trim());
  if (rest.trim()) sections.push(rest.trim());
  if (proxyNote?.trim()) sections.push(`Proxy: ${proxyNote.trim()}`);
  const combined = sections.join("\n\n");
  return combined ? <NoticeDetails text={combined} label="Show details" hideLabel="Hide details" /> : null;
}

function DecisionCardInputs(props: {
  inWords: boolean;
  words: string;
  needsPin: boolean;
  pin: string;
  busy: boolean;
  pinMissing: boolean;
  notice: string | null;
  onWordsChange: (w: string) => void;
  onSubmitWords: () => void;
  onPinChange: (p: string) => void;
}) {
  return (
    <>
      {props.inWords ? (
        <input
          autoFocus aria-label="Your answer to the proxy" placeholder="Type your answer…"
          value={props.words} disabled={props.busy || props.pinMissing}
          onChange={(event) => props.onWordsChange(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && props.words.trim() !== "") props.onSubmitWords(); }}
          className="h-7 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
        />
      ) : null}
      {props.needsPin ? (
        <input
          type="password" inputMode="numeric" autoComplete="off" aria-label="Your PIN" placeholder="Your PIN"
          value={props.pin} onChange={(event) => props.onPinChange(event.target.value)}
          className="h-7 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
        />
      ) : null}
      {props.notice ? <span className="text-[11.5px] text-content/60">{props.notice}</span> : null}
    </>
  );
}

function DecisionCardHeader(props: {
  card: OwnerCard;
  proxyWatching: boolean;
  hasMinimize: boolean;
  origin?: { title: string; onOpen: () => void };
  nowSecs: number;
  due: ReturnType<typeof deadline>;
  share: number | null;
}) {
  const { card, proxyWatching, hasMinimize, origin, nowSecs, due, share } = props;
  const move = cardMove(card, proxyWatching);
  const expiry = expiresIn(card, nowSecs);
  const runningOut = share !== null && share < RUNNING_OUT;
  return (
    <>
      <div
        className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] font-semibold uppercase tracking-wide ${hasMinimize ? "pr-7" : ""}`}
      >
        <span className={LEVEL_TONE[cardAuthorityLevel(card.severity)]}>
          Level {cardAuthorityLevel(card.severity)}
        </span>
        <span className="text-content/55">{cardKind(card)}</span>
        <span
          className={
            move === "owner"
              ? "rounded bg-content/10 px-1.5 py-0.5 text-accent"
              : "rounded bg-content/10 px-1.5 py-0.5 text-content/60"
          }
        >
          {moveLabel(card, proxyWatching)}
        </span>
        <span className="ml-auto font-normal normal-case tracking-normal text-content/40">
          {[origin?.title, projectName(card.project), age(card.createdAt, nowSecs)].filter(Boolean).join(" · ")}
        </span>
        {expiry ? (
          <span
            title={
              due?.agentWaits
                ? "The agent waits this long for your answer, then asks in its terminal"
                : "The engine takes an answer until then"
            }
            className={`font-normal normal-case tracking-normal tabular-nums ${runningOut ? "text-red-400" : "text-content/60"}`}
          >
            {expiry}
          </span>
        ) : null}
      </div>
      <h3 className="text-[13px] font-semibold leading-snug text-content">
        {origin ? (
          <button
            type="button"
            data-open-chat
            title={`Open the chat: ${origin.title}`}
            onClick={origin.onOpen}
            className="text-left hover:underline"
          >
            {card.title}
          </button>
        ) : (
          card.title
        )}
      </h3>
    </>
  );
}

function DecisionQuestionsList({
  questions,
  picks,
  own,
  disabled,
  onPick,
  onOwnChange,
}: {
  questions: OwnerCard["questions"];
  picks: string[][];
  own: (string | undefined)[];
  disabled: boolean;
  onPick: (index: number, label: string, multi: boolean) => void;
  onOwnChange: (index: number, value: string) => void;
}) {
  return (
    <>
      {questions.map((q, index) => (
        <div key={`${index}:${q.question}`} className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium text-content/85">
            {q.question}
            <span className="font-normal text-content/45"> · {q.multiSelect ? "pick any" : "pick one"}</span>
          </span>
          {q.options.some(hasVisual) ? (
            <div data-option-grid className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">
              {q.options.filter(hasVisual).map((option) => {
                const chosen = (picks[index] ?? []).includes(option.label);
                return (
                  <OptionTile
                    key={option.label}
                    option={option}
                    active={chosen}
                    multiSelect={q.multiSelect}
                    buttonProps={{
                      type: "button",
                      disabled,
                      "aria-pressed": chosen,
                      onClick: () => onPick(index, option.label, q.multiSelect),
                    }}
                  />
                );
              })}
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            {q.options.map((option) => {
              if (hasVisual(option)) return null;
              const chosen = (picks[index] ?? []).includes(option.label);
              return (
                <button
                  key={option.label}
                  type="button"
                  disabled={disabled}
                  onClick={() => onPick(index, option.label, q.multiSelect)}
                  className={`rounded-md border px-2.5 py-1.5 text-left text-[12px] disabled:opacity-40 ${
                    chosen ? "border-accent/60 bg-accent/10" : "border-content/15 hover:border-content/30 hover:bg-content/5"
                  }`}
                >
                  <b className="font-semibold text-content">{option.label}</b>
                  {option.description ? <span className="text-content/55"> — {option.description}</span> : null}
                </button>
              );
            })}
            {own[index] === undefined ? (
              <button
                type="button"
                data-own-answer
                disabled={disabled}
                onClick={() => onOwnChange(index, "")}
                className="rounded-md border border-dashed border-content/15 px-2.5 py-1.5 text-left text-[12px] text-content/70 hover:border-content/30 hover:bg-content/5 disabled:opacity-40"
              >
                Something else — type it, or ask to talk it over
              </button>
            ) : (
              <input
                autoFocus
                aria-label={`Your own answer to: ${q.question}`}
                placeholder="Type your answer…"
                value={own[index]}
                onChange={(event) => onOwnChange(index, event.target.value)}
                className="h-7 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
              />
            )}
          </div>
        </div>
      ))}
    </>
  );
}

function DecisionCardFooter(props: {
  card: OwnerCard;
  inWords: boolean;
  isQuestion: boolean;
  proxyAsk: boolean;
  typing: boolean;
  sentPicks: string[][];
  words: string;
  busy: boolean;
  pinMissing: boolean;
  revising: boolean;
  note: string;
  onAnswer: (verb: CardVerb, note?: string) => void;
  onToggleRevise: () => void;
  onNoteChange: (note: string) => void;
  onSendRevision: () => void;
}) {
  const { card, inWords, isQuestion, proxyAsk, typing, sentPicks, words, busy, pinMissing, revising, note } = props;
  const dismissTitle = proxyAsk
    ? "Don't answer here — the question stays in the proxy chat"
    : isQuestion
      ? "Don't answer here — the agent asks you in its terminal instead"
      : undefined;
  return (
    <>
      {inWords ? (
        <div className="scrollbar-none flex flex-nowrap items-center gap-1 overflow-x-auto border-t border-stroke px-3 py-2">
          <button
            type="button"
            className={PRIMARY}
            disabled={busy || pinMissing || words.trim() === ""}
            onClick={() => props.onAnswer("change", words.trim())}
          >
            <Check className="size-3 shrink-0" strokeWidth={2} />
            <span>Send answer</span>
          </button>
          <button
            type="button"
            className={SECONDARY}
            disabled={busy || pinMissing}
            title="Don't answer here — the question stays in the proxy chat"
            onClick={() => props.onAnswer("dismiss")}
          >
            <MessageSquare className="size-3 shrink-0" strokeWidth={2} />
            <span>Answer in the chat</span>
          </button>
        </div>
      ) : (
        <div className="scrollbar-none flex flex-nowrap items-center gap-1 overflow-x-auto border-t border-stroke px-3 py-2">
          {isQuestion ? (
            answersOnOneClick(card.questions) && !typing ? null : (
              <button
                type="button"
                className={PRIMARY}
                disabled={busy || pinMissing || !answerComplete(card.questions, sentPicks)}
                onClick={() => props.onAnswer("change", answerNote(card.questions, sentPicks))}
              >
                <Check className="size-3 shrink-0" strokeWidth={2} />
                <span>Send answer</span>
              </button>
            )
          ) : (
            <button type="button" className={PRIMARY} disabled={busy || pinMissing} onClick={() => props.onAnswer("approve")}>
              <Check className="size-3 shrink-0" strokeWidth={2} />
              <span>Approve</span>
            </button>
          )}
          <button
            type="button"
            className={SECONDARY}
            disabled={busy || pinMissing}
            title={dismissTitle}
            onClick={() => props.onAnswer("dismiss")}
          >
            {proxyAsk ? (
              <MessageSquare className="size-3 shrink-0" strokeWidth={2} />
            ) : isQuestion ? (
              <Terminal className="size-3 shrink-0" strokeWidth={2} />
            ) : (
              <X className="size-3 shrink-0" strokeWidth={2} />
            )}
            <span>{proxyAsk ? "Answer in the chat" : isQuestion ? "Answer in terminal" : "Dismiss"}</span>
          </button>
          {isQuestion ? null : (
            <button type="button" className={SECONDARY} disabled={busy} onClick={() => props.onAnswer("info")}>
              <CircleHelp className="size-3 shrink-0" strokeWidth={2} />
              <span>What is it?</span>
            </button>
          )}
          <button type="button" className={SECONDARY} disabled={busy} onClick={props.onToggleRevise}>
            <Pencil className="size-3 shrink-0" strokeWidth={2} />
            <span>{isQuestion ? "Other answer…" : "Revise…"}</span>
          </button>
        </div>
      )}
      {revising ? (
        <DecisionReviseForm
          isQuestion={isQuestion} note={note} disabled={busy || pinMissing}
          onNoteChange={props.onNoteChange} onSubmit={props.onSendRevision}
        />
      ) : null}
    </>
  );
}

function DecisionReviseForm({
  isQuestion,
  note,
  disabled,
  onNoteChange,
  onSubmit,
}: {
  isQuestion: boolean;
  note: string;
  disabled: boolean;
  onNoteChange: (note: string) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      className="flex gap-1.5 border-t border-stroke px-3.5 py-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <input
        autoFocus
        aria-label={isQuestion ? "Your answer" : "What should change"}
        placeholder={isQuestion ? "Your answer, in your words" : "What should change, in your words"}
        value={note}
        onChange={(event) => onNoteChange(event.target.value)}
        className="h-7 min-w-0 flex-1 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
      />
      <button type="submit" className={PRIMARY} disabled={disabled || note.trim() === ""}>
        <Check className="size-3 shrink-0" strokeWidth={2} />
        <span>Send</span>
      </button>
    </form>
  );
}

/**
 * The time a notification has left, as a bar that drains along its bottom
 * edge: gliding between the clock's ticks, and turning red in its last tenth.
 * On every decision card and on each minimized chip in the footer
 * (`IncordCardToasts.tsx` FooterChip).
 */
export function TimeoutBar({ share, className = "" }: { share: number; className?: string }) {
  return (
    <div
      role="progressbar"
      aria-label="Time left to answer"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
      className={`w-full shrink-0 bg-content/10 ${className}`}
    >
      <div
        className={`h-full ease-linear [transition-property:width,background-color] ${
          share < RUNNING_OUT ? "bg-red-400" : "bg-accent/80"
        }`}
        style={{ width: `${share * 100}%`, transitionDuration: `${CLOCK_MS}ms` }}
      />
    </div>
  );
}
