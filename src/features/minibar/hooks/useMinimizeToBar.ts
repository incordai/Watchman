import { useEffect, useMemo, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isWebClient } from "../../../platform/web/mode";
import type { ApprovalDecision } from "../../../integrations/harness/core/types";
import { pendingInputNotifications, setOnFloatingBar } from "../../notifications/model/notifications";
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
import { buildQuestionReply, isOtherOption, type UserQuestionReply } from "../../sessions/model/userQuestion";
import { applyBarCardAnswer, barCards, subscribeBarCards } from "../model/barCards";
import {
  MINIBAR_ANSWER_EVENT,
  MINIBAR_HELLO_EVENT,
  MINIBAR_STATUS_EVENT,
  goToBar,
  loadMinimizeToBar,
  type BarAsk,
  type MinibarAnswer,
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
      const more = block?.tool?.detail?.trim() || block?.text.trim();
      return { ...base, kind: "approval", text, ...(more && more !== text ? { detail: clip(more) } : {}) };
    }
    const asked = session.pendingQuestion;
    const first = asked?.questions[0];
    const text = asked?.title?.trim() || first?.prompt.trim() || `${harness} has a question for you`;
    const prompt = first?.prompt.trim();
    // One single-choice question is answered in one tap; anything more is answered in Watchman.
    const options =
      asked?.questions.length === 1 && first && !first.multiSelect
        ? first.options.filter((option) => !isOtherOption(option))
        : [];
    return {
      ...base,
      kind: "question",
      text,
      ...(prompt && prompt !== text ? { detail: clip(prompt) } : {}),
      ...(options.length > 0 ? { options } : {}),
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

/** The bar's status from the sessions: how many are working and on what, and what waits on the owner. */
export function minibarStatus(sessions: readonly Session[]): Omit<MinibarStatus, "cards" | "replies"> {
  const asks = barAsks(sessions);
  const busy = sessions.filter((session) => session.busy);
  return {
    working: busy.length,
    doing: busy.length === 1 ? sessionDoing(busy[0]!) : "",
    own: sessions.flatMap((session) => (session.harness === "claude" && session.providerSessionId ? [session.providerSessionId] : [])),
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
export function useMinimizeToBar(sessions: readonly Session[], handlers: BarAskHandlers) {
  const status = useMemo(() => minibarStatus(sessions), [sessions]);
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
    // Windows reports a minimize as a resize to a minimized state.
    void win
      .onResized(async () => {
        if (!loadMinimizeToBar()) return;
        // On the bar, its popups stand in for the OS banners until the window is back.
        if (await win.isMinimized()) await goToBar().then(() => setOnFloatingBar(true), () => undefined);
      })
      .then(keep, () => undefined);
    void listen(MINIBAR_HELLO_EVENT, () => send(true)).then(keep, () => undefined);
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
