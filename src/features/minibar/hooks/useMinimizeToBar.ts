// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isWebClient } from "../../../platform/web/mode";
import type { ApprovalDecision } from "../../../integrations/harness/core/types";
import { pendingInputNotifications, setOnFloatingBar } from "../../notifications/model/notifications";
import { approvalSubject } from "../../notifications/model/approvalToast";
import { HARNESS_TITLE, sessionDisplayTitle, type Session } from "../../sessions/model/session";
import {
  isHiddenTool,
  isProseBlock,
  isThinkingBlock,
  isToolBlock,
  needsApproval,
  toolCallState,
  toolCategory,
  type ActivityWorkKind,
} from "../../sessions/model/transcriptActivity";
import {
  buildQuestionReply,
  isCustomSelection,
  isOtherOption,
  type UserQuestion,
  type UserQuestionReply,
} from "../../sessions/model/userQuestion";
import { hasVisual } from "../../sessions/model/questionVisuals";
import { applyBarCardAnswer, barCards, subscribeBarCards } from "../model/barCards";
import { useChatReplies, type ChatReply } from "./useChatReplies";
import {
  MINIBAR_ANSWER_EVENT,
  MINIBAR_HELLO_EVENT,
  MINIBAR_MINIMIZE_EVENT,
  MINIBAR_STATUS_EVENT,
  MINIMIZE_TO_BAR_CHANGE_EVENT,
  goToBar,
  loadMinimizeToBar,
  syncMinimizeToBar,
  type BarAsk,
  type MinibarAnswer,
  type BarAgent,
  type MinibarStatus,
} from "../model/minibar";

/** The most of a request's detail the bar is sent; it scrolls what it gets. */
const DETAIL_MAX = 2000;

const clip = (text: string) => (text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX - 1)}…` : text);

/** The sessions' approvals and questions waiting on the owner, as the bar shows them. */
export function barAsks(sessions: readonly Session[]): BarAsk[] {
  return [...pendingInputNotifications([...sessions])].map(([key, { session, event }]) => {
    const base = { key, sessionId: session.id, requestId: event.requestId, session: sessionDisplayTitle(session.title, session.harness) };
    const harness = HARNESS_TITLE[session.harness];
    if (event.kind === "approval") {
      const block = session.blocks.find((b) => b.approval?.requestId === event.requestId && !b.approval.decided);
      const text = block?.tool?.title?.trim() || block?.text.trim() || `${harness} needs your approval`;
      // The file, command or search it is about, as the in-app card shows it.
      const more = approvalSubject(block, session.cwd) || block?.text.trim();
      return { ...base, kind: "approval", text, ...(more && more !== text ? { detail: clip(more) } : {}) };
    }
    const asked = session.pendingQuestion;
    const first = asked?.questions[0];
    const text = asked?.title?.trim() || first?.prompt.trim() || `${harness} has a question for you`;
    const prompt = first?.prompt.trim();
    // One single-choice question of named options is answered in one tap; anything more (several
    // questions, pick-any, drawn options) is the same form as the popup card, on the bar.
    const options =
      asked?.questions.length === 1 && first && !first.multiSelect && !first.options.some(hasVisual)
        ? first.options.filter((option) => !isOtherOption(option))
        : [];
    return {
      ...base,
      kind: "question",
      text,
      ...(prompt && prompt !== text ? { detail: clip(prompt) } : {}),
      ...(options.length > 0 ? { options } : {}),
      ...(asked && asked.questions.length > 0 ? { questions: asked.questions } : {}),
    };
  });
}

/** A running tool, in the bar's words, by the kind of work it is. */
const TOOL_DOING: Record<ActivityWorkKind, string> = {
  edit: "Editing",
  run: "Running a command",
  research: "Reading",
  agent: "Running an agent",
  other: "Working",
};

/**
 * What a session's running turn is doing now, from its latest step: waiting
 * on the owner, a tool still running, typing its reply, or thinking (also
 * between steps, and before the first one arrives).
 */
export function sessionDoing(session: Session): string {
  if (session.pendingQuestion) return "Waiting for you";
  // The running turn: everything after the owner's last message.
  let start = session.blocks.length;
  while (start > 0 && session.blocks[start - 1]!.role !== "user") start--;
  const turn = session.blocks.slice(start);
  if (turn.some(needsApproval)) return "Waiting for you";
  for (let i = turn.length - 1; i >= 0; i--) {
    const block = turn[i]!;
    if (isToolBlock(block) && !isHiddenTool(block)) {
      return toolCallState(block) === "pending" ? TOOL_DOING[toolCategory(block)] : "Thinking";
    }
    if (isProseBlock(block)) return "Typing";
    if (isThinkingBlock(block)) return "Thinking";
  }
  return "Thinking";
}

/** The most pets the bar shows at once: its track has room for these. */
export const BAR_AGENTS_MAX = 4;
/** How long a finished agent's pet stays to say it is done, ms. */
export const BAR_DONE_MS = 6000;

/** A session whose turn just ended, while its "done" shows. */
export type FinishedAgent = { id: string; title: string; at: number };

/**
 * The agents the bar's pets stand for: each session at work or waiting on the
 * owner, each Chat reply being written (`chats`, `useChatReplies.ts`), then
 * those `finished` (done), at most `BAR_AGENTS_MAX`.
 */
export function barAgents(
  sessions: readonly Session[],
  finished: readonly FinishedAgent[] = [],
  chats: readonly ChatReply[] = [],
): BarAgent[] {
  const live = [
    ...sessions
      .filter((session) => session.busy || session.pendingQuestion)
      .map((session) => ({ id: session.id, title: session.title, doing: sessionDoing(session), done: false })),
    ...chats.map((chat) => ({ ...chat, done: false })),
  ];
  const done = finished
    .filter((agent) => !live.some((a) => a.id === agent.id))
    .map((agent) => ({ id: agent.id, title: agent.title, doing: "Done", done: true }));
  return [...live, ...done].slice(0, BAR_AGENTS_MAX);
}

/**
 * The bar's status from the sessions and the Chat replies being written: how
 * many are working and on what, and what waits on the owner.
 */
export function minibarStatus(
  sessions: readonly Session[],
  finished: readonly FinishedAgent[] = [],
  chats: readonly ChatReply[] = [],
): Omit<MinibarStatus, "cards" | "replies"> {
  const asks = barAsks(sessions);
  const busy = sessions.filter((session) => session.busy);
  const working = busy.length + chats.length;
  return {
    working,
    agents: barAgents(sessions, finished, chats),
    doing: working === 1 ? (busy[0] ? sessionDoing(busy[0]) : chats[0]!.doing) : "",
    // The agents whose chats outside Watchman are shown too (agents_live.rs): its own are never counted twice.
    own: sessions.flatMap((session) =>
      (session.harness === "claude" || session.harness === "codex") && session.providerSessionId ? [session.providerSessionId] : [],
    ),
    attention: asks.length > 0,
    asks,
  };
}

/** What a workspace window does with the bar's answers to its sessions' asks (app/App.tsx). */
export type BarAskHandlers = {
  onApproval: (sessionId: string, requestId: number, decision: ApprovalDecision) => void;
  onQuestionReply: (sessionId: string, requestId: number, reply: UserQuestionReply) => void;
};

/**
 * Whether a reply from the bar's form answers only questions of the ask, with options of their own
 * (or a typed answer where one is allowed), one for a single-choice question.
 */
function replyFitsAsk(reply: UserQuestionReply, questions: readonly UserQuestion[]): boolean {
  if (reply.kind === "skipped") return true;
  if (reply.kind !== "answered") return false;
  const known = new Map(questions.map((question) => [question.id, question]));
  const fits = (id: string, picked: readonly string[]) => {
    const question = known.get(id);
    if (!question || (!question.multiSelect && picked.length > 1)) return false;
    return picked.every(
      (option) => question.options.some((candidate) => candidate.id === option) || (question.allowCustom && isCustomSelection(question, option)),
    );
  };
  const hasGalleryOption = (id: string) => {
    const sep = id.indexOf("#gallery:");
    if (sep < 0) return false;
    const question = known.get(id.slice(0, sep));
    const optionId = id.slice(sep + "#gallery:".length);
    return question?.options.some((opt) => opt.id === optionId && opt.gallery) === true;
  };
  return (
    Object.entries(reply.answers).every(([id, picked]) => Array.isArray(picked) && fits(id, picked)) &&
    Object.keys(reply.custom ?? {}).every((id) => known.get(id)?.allowCustom === true || hasGalleryOption(id))
  );
}

/**
 * Applies one of the bar's answers if it still answers something open: the
 * approval still undecided, the question still the session's, the option one
 * of its own. A stale or forged answer does nothing and returns false.
 */
export function applyBarAnswer(answer: MinibarAnswer, sessions: readonly Session[], handlers: BarAskHandlers): boolean {
  if (answer.kind === "card-done" || answer.kind === "reply-dismissed") {
    applyBarCardAnswer(answer);
    return true;
  }
  const session = sessions.find((s) => s.id === answer.sessionId);
  if (!session) return false;
  if (answer.kind === "approval") {
    const open = session.blocks.some((b) => b.approval?.requestId === answer.requestId && !b.approval.decided);
    if (!open || (answer.decision !== "allow" && answer.decision !== "deny")) return false;
    handlers.onApproval(session.id, answer.requestId, answer.decision);
    return true;
  }
  const asked = session.pendingQuestion;
  if (answer.kind === "question-reply") {
    if (!asked || asked.requestId !== answer.requestId || !replyFitsAsk(answer.reply, asked.questions)) return false;
    handlers.onQuestionReply(session.id, answer.requestId, answer.reply);
    return true;
  }
  const question = asked?.questions[0];
  if (!asked || asked.requestId !== answer.requestId || asked.questions.length !== 1 || !question) return false;
  if (question.multiSelect || !question.options.some((option) => option.id === answer.optionId)) return false;
  handlers.onQuestionReply(session.id, answer.requestId, buildQuestionReply(asked.questions, { [question.id]: [answer.optionId] }));
  return true;
}

/**
 * A workspace window (app/App.tsx) going to the floating bar when minimized,
 * when the setting is on (model/minibar.ts), and keeping the bar told how its
 * sessions stand while it is hidden: their asks, and Incord's cards and the
 * proxy's replies (model/barCards.ts, from IncordCardToasts.tsx). The bar's
 * answers come back here (`MINIBAR_ANSWER_EVENT`, ui/MiniBar.tsx).
 */
/**
 * The sessions whose turn just ended, each kept `BAR_DONE_MS` so its pet on
 * the bar can say it is done (`barAgents`), then dropped. A session busy again
 * leaves the list at once.
 */
export function useFinishedAgents(sessions: readonly Pick<Session, "id" | "title" | "busy">[]): FinishedAgent[] {
  const wasBusy = useRef(new Map<string, string>());
  const [finished, setFinished] = useState<FinishedAgent[]>([]);
  useEffect(() => {
    const now = Date.now();
    const busyNow = new Map(sessions.filter((s) => s.busy).map((s) => [s.id, s.title] as const));
    const ended = [...wasBusy.current].filter(([id]) => !busyNow.has(id)).map(([id, title]) => ({ id, title, at: now }));
    wasBusy.current = busyNow;
    // A session busy again is no longer done, whether or not another one ended.
    setFinished((current) => {
      const kept = current.filter((f) => !busyNow.has(f.id));
      return ended.length || kept.length !== current.length ? [...kept, ...ended] : current;
    });
  }, [sessions]);
  useEffect(() => {
    if (!finished.length) return;
    const timer = window.setTimeout(
      () => setFinished((current) => current.filter((f) => Date.now() - f.at < BAR_DONE_MS)),
      BAR_DONE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [finished]);
  return finished;
}

/** How many times a window that just lost focus is asked whether it is minimized, and the gap between. */
export const MINIMIZED_CHECKS = 8;
export const MINIMIZED_CHECK_GAP_MS = 100;

/**
 * Whether the window is minimized, asked up to `checks` times `MINIMIZED_CHECK_GAP_MS`
 * apart: macOS answers "no" until its minimize animation has finished.
 */
export async function minimizedWithin(
  isMinimized: () => Promise<boolean>,
  checks: number,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<boolean> {
  for (let asked = 0; asked < checks; asked += 1) {
    if (await isMinimized().catch(() => false)) return true;
    if (asked + 1 < checks) await wait(MINIMIZED_CHECK_GAP_MS);
  }
  return false;
}

export function useMinimizeToBar(sessions: readonly Session[], handlers: BarAskHandlers) {
  // A Chat reply counts as an agent at work, and says "Done" when it ends, as a session does.
  const chats = useChatReplies();
  const working = useMemo(() => [...sessions, ...chats.map((chat) => ({ ...chat, busy: true }))], [sessions, chats]);
  const finished = useFinishedAgents(working);
  const status = useMemo(() => minibarStatus(sessions, finished, chats), [sessions, finished, chats]);
  const statusRef = useRef(status);
  statusRef.current = status;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  /** The last status sent, so an unchanged one is not sent again. */
  const sentRef = useRef("");

  const send = (force: boolean) => {
    const payload: MinibarStatus = { ...statusRef.current, ...barCards() };
    const key = JSON.stringify(payload);
    if (!force && key === sentRef.current) return;
    sentRef.current = key;
    void emit(MINIBAR_STATUS_EVENT, payload).catch(() => undefined);
  };

  useEffect(() => {
    if (isWebClient()) return;
    const win = getCurrentWindow();
    let live = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => (live ? stops.push(stop) : stop());
    // A minimized window is told two ways, and both end here. Windows reports a
    // resize to a minimized state. macOS reports no resize at all: the window
    // loses focus, and is minimized a moment later when its animation is done.
    let going = false;
    const toBarIfMinimized = async (checks: number) => {
      if (going || !loadMinimizeToBar()) return;
      going = true;
      try {
        // On the bar, its popups stand in for the OS banners until the window is back.
        if (await minimizedWithin(() => win.isMinimized(), checks)) {
          await goToBar().then(() => setOnFloatingBar(true), () => undefined);
        }
      } finally {
        going = false;
      }
    };
    void win.onResized(() => toBarIfMinimized(1)).then(keep, () => undefined);
    void win
      .onFocusChanged(({ payload: focused }) => {
        if (!focused) void toBarIfMinimized(MINIMIZED_CHECKS);
      })
      .then(keep, () => undefined);
    void listen(MINIBAR_HELLO_EVENT, () => send(true)).then(keep, () => undefined);
    // The owner's own minimize (the yellow button, Cmd-M, Window > Minimize) is answered at
    // once, before the window has gone anywhere: the app is told whether the bar is on, and
    // sends the window here when it is. With it off the window minimizes as it always did.
    syncMinimizeToBar();
    window.addEventListener(MINIMIZE_TO_BAR_CHANGE_EVENT, syncMinimizeToBar);
    stops.push(() => window.removeEventListener(MINIMIZE_TO_BAR_CHANGE_EVENT, syncMinimizeToBar));
    void listen(MINIBAR_MINIMIZE_EVENT, () => {
      if (!loadMinimizeToBar()) {
        void win.minimize().catch(() => undefined);
        return;
      }
      void goToBar().then(() => setOnFloatingBar(true), () => undefined);
    }).then(keep, () => undefined);
    // An answer applied shows on the bar with the sessions' next status; one
    // turned down is answered with the status as it stands, putting its popup back.
    void listen<MinibarAnswer>(MINIBAR_ANSWER_EVENT, (event) => {
      if (!applyBarAnswer(event.payload, sessionsRef.current, handlersRef.current)) send(true);
    }).then(keep, () => undefined);
    stops.push(subscribeBarCards(() => send(false)));
    return () => {
      live = false;
      for (const stop of stops) stop();
    };
  }, []);

  useEffect(() => {
    if (isWebClient()) return;
    send(false);
  }, [status]);
}
