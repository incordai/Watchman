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
import { Minus } from "../../../shared/ui/icons";
import { hasVisual } from "../../sessions/model/questionVisuals";
import { OptionTile } from "../../sessions/ui/OptionTile";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";

/*
 * One decision waiting on the owner, answered in place, as the Incord desktop's
 * `DecisionCard.tsx` showed it: its kind, severity and whose move it is; the
 * command it asks about; the proxy's recommendation; the agent's own options
 * when it asked a question; and every answer the engine takes — Approve,
 * Dismiss, What is it?, Revise with your own words — with the PIN when the
 * engine wants one. Shown by `IncordCardToasts.tsx` and the proxy chat
 * (`automations/ui/builtin/ConsoleChat.tsx`).
 */

// The accent orange, not yellow (unreadable on the light theme) or green (the owner, 2026-10-29).
const SEVERITY_TONE = ["text-content/45", "text-content/45", "text-content/45", "text-accent", "text-accent", "text-red-400"];

/** The countdown ticks each second, as the engine's deadline is in seconds. */
const CLOCK_MS = 1000;
/** Below this share of its answering time, the countdown turns to a warning. */
const RUNNING_OUT = 0.1;

/**
 * A decision's answers; also the session approval cards' (`sessions/ui/ApprovalToasts.tsx`):
 * the app's buttons (`.btn`, styles/index.css).
 */
export const PRIMARY = "btn btn-primary btn-xs";
export const SECONDARY = "btn btn-xs";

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

/**
 * The − on one notification: that notification alone goes to the footer as a
 * chip and keeps waiting there (`IncordCardToasts.tsx` FooterChip).
 */
export function MinimizeButton({ onMinimize }: { onMinimize: () => void }) {
  return (
    <button
      type="button"
      aria-label="Minimize"
      title="Minimize to the footer"
      onClick={onMinimize}
      className="grid size-6 shrink-0 place-items-center rounded-md bg-content/15 text-content/85 hover:bg-content/25 hover:text-content"
    >
      <Minus className="size-3.5" strokeWidth={2.5} aria-hidden />
    </button>
  );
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
  const [picks, setPicks] = useState<string[][]>(() => card.questions.map(() => []));
  // Each question's own typed answer: undefined until its "Something else" row is opened.
  const [own, setOwn] = useState<(string | undefined)[]>(() => card.questions.map(() => undefined));
  // What is sent: the picks, with typed words added (pick-any) or in their place (pick-one).
  const sentPicks = withOwnAnswers(card.questions, picks, own);
  const typing = own.some((text) => text !== undefined);
  const [revising, setRevising] = useState(false);
  const [note, setNote] = useState("");
  // The proxy's question without choices: its answer is typed right on the card.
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

  const isQuestion = card.questions.length > 0;
  // The proxy's own question (`guard/proxy_question.rs`): its choices are the options above; with none, the answer is
  // typed here. Either way the answer goes back to the proxy chat, and closing the card leaves the question there.
  const proxyAsk = card.source === PROXY_ASK;
  const inWords = proxyAsk && !isQuestion;
  const { command, rest } = splitCommand(card.detail);
  const move = cardMove(card, proxyWatching);
  const expiry = expiresIn(card, nowSecs);
  const share = timeLeftShare(card, nowSecs);
  const runningOut = share !== null && share < RUNNING_OUT;
  const errorKey = `incord-card:decide:${card.token}`;

  const answer = async (verb: CardVerb, withNote = "") => {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      await decideCard(card.token, verb, withNote, needsPin ? pin.trim() : "");
      clearError(errorKey);
      if (verb === "info") {
        // The card stays open; the proxy explains it in its chat.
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

  const pick = (index: number, label: string, multi: boolean) => {
    if (answersOnOneClick(card.questions)) {
      void answer("change", label);
      return;
    }
    setPicks((current) => current.map((p, i) => (i === index ? togglePick(p, label, multi) : p)));
  };

  const sendRevision = async () => {
    const words = note.trim();
    if (!words) return;
    if (await answer("change", words)) {
      setRevising(false);
      setNote("");
    }
  };

  const pinMissing = needsPin && pin.trim() === "";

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
      {/* Even on both sides. Only the top row makes room for the minimise
          button: reserving it down the whole card left the title, command and
          text with almost three times the space on the right. */}
      <div className="flex flex-col gap-2 px-3.5 py-3">
        <div
          className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] font-semibold uppercase tracking-wide ${onMinimize ? "pr-7" : ""}`}
        >
          <span className={SEVERITY_TONE[Math.min(5, Math.max(1, card.severity))]}>Sev {card.severity || "?"}</span>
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

        {/* The command the agent wants to run is code: behind "Show details", closed until clicked. */}
        {command ? <NoticeDetails text={command} /> : null}

        {rest ? (
          <p className="max-h-48 overflow-auto whitespace-pre-wrap text-[12px] leading-relaxed text-content/70 select-text">
            {rest}
          </p>
        ) : null}

        {card.proxyNote ? (
          <p className="whitespace-pre-wrap rounded-md border border-content/10 bg-content/5 px-2.5 py-1.5 text-[12px] leading-relaxed text-content/75">
            <span className="font-semibold text-content/85">Proxy: </span>
            {card.proxyNote}
          </p>
        ) : null}

        {card.questions.map((q, index) => (
          <div key={`${index}:${q.question}`} className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-content/85">
              {q.question}
              <span className="font-normal text-content/45"> · {q.multiSelect ? "pick any" : "pick one"}</span>
            </span>
            {/* Look choices are shown, never words (the owner, 2026-11-17): the same tiles as a
                session's own question form, from the option's picture (`ownerConsole.ts`). */}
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
                        disabled: busy || pinMissing,
                        "aria-pressed": chosen,
                        onClick: () => pick(index, option.label, q.multiSelect),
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
                    disabled={busy || pinMissing}
                    onClick={() => pick(index, option.label, q.multiSelect)}
                    className={`rounded-md border px-2.5 py-1.5 text-left text-[12px] disabled:opacity-40 ${
                      chosen ? "border-accent/60 bg-accent/10" : "border-content/15 hover:border-content/30 hover:bg-content/5"
                    }`}
                  >
                    <b className="font-semibold text-content">{option.label}</b>
                    {option.description ? <span className="text-content/55"> — {option.description}</span> : null}
                  </button>
                );
              })}
              {/* The last option, as in the agent's own question dialog: your own
                  words, or a request to talk it over (the owner, 2026-10-29: the
                  popup missed it, in pick-several questions too). */}
              {own[index] === undefined ? (
                <button
                  type="button"
                  data-own-answer
                  disabled={busy || pinMissing}
                  onClick={() => setOwn((current) => current.map((text, i) => (i === index ? "" : text)))}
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
                  onChange={(event) => setOwn((current) => current.map((text, i) => (i === index ? event.target.value : text)))}
                  className="h-7 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
                />
              )}
            </div>
          </div>
        ))}

        {inWords ? (
          <input
            autoFocus
            aria-label="Your answer to the proxy"
            placeholder="Type your answer…"
            value={words}
            disabled={busy || pinMissing}
            onChange={(event) => setWords(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && words.trim() !== "") void answer("change", words.trim());
            }}
            className="h-7 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
          />
        ) : null}

        {needsPin ? (
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            aria-label="Your PIN"
            placeholder="Your PIN"
            value={pin}
            onChange={(event) => setPin(event.target.value)}
            className="h-7 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
          />
        ) : null}

        {notice ? <span className="text-[11.5px] text-content/60">{notice}</span> : null}
      </div>

      {inWords ? (
        <div className="flex flex-wrap gap-1.5 border-t border-stroke px-3.5 py-2.5">
          <button
            type="button"
            className={PRIMARY}
            disabled={busy || pinMissing || words.trim() === ""}
            onClick={() => void answer("change", words.trim())}
          >
            Send answer
          </button>
          <button
            type="button"
            className={SECONDARY}
            disabled={busy || pinMissing}
            title="Don't answer here — the question stays in the proxy chat"
            onClick={() => void answer("dismiss")}
          >
            Answer in the chat
          </button>
        </div>
      ) : (
      <div className="flex flex-wrap gap-1.5 border-t border-stroke px-3.5 py-2.5">
        {isQuestion ? (
          answersOnOneClick(card.questions) && !typing ? null : (
            <button
              type="button"
              className={PRIMARY}
              disabled={busy || pinMissing || !answerComplete(card.questions, sentPicks)}
              onClick={() => void answer("change", answerNote(card.questions, sentPicks))}
            >
              Send answer
            </button>
          )
        ) : (
          <button type="button" className={PRIMARY} disabled={busy || pinMissing} onClick={() => void answer("approve")}>
            Approve
          </button>
        )}
        <button
          type="button"
          className={SECONDARY}
          disabled={busy || pinMissing}
          title={
            proxyAsk
              ? "Don't answer here — the question stays in the proxy chat"
              : isQuestion
                ? "Don't answer here — the agent asks you in its terminal instead"
                : undefined
          }
          onClick={() => void answer("dismiss")}
        >
          {proxyAsk ? "Answer in the chat" : isQuestion ? "Answer in terminal" : "Dismiss"}
        </button>
        {isQuestion ? null : (
          <button type="button" className={SECONDARY} disabled={busy} onClick={() => void answer("info")}>
            What is it?
          </button>
        )}
        <button type="button" className={SECONDARY} disabled={busy} onClick={() => setRevising((open) => !open)}>
          {isQuestion ? "Other answer…" : "Revise…"}
        </button>
      </div>
      )}

      {revising ? (
        <form
          className="flex gap-1.5 border-t border-stroke px-3.5 py-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void sendRevision();
          }}
        >
          <input
            autoFocus
            aria-label={isQuestion ? "Your answer" : "What should change"}
            placeholder={isQuestion ? "Your answer, in your words" : "What should change, in your words"}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className="h-7 min-w-0 flex-1 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
          />
          <button type="submit" className={PRIMARY} disabled={busy || pinMissing || note.trim() === ""}>
            Send
          </button>
        </form>
      ) : null}
      {share !== null ? <TimeoutBar share={share} className="h-1.5" /> : null}
    </article>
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
