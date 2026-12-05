// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessEvent } from "../../../integrations/harness/core/types";
import { forgetApproval, resetVoiceDecisionsForTests } from "./voiceDecisions";
import { announceWorkMoment, noteAgentEvent } from "./agentActivity";
import { VERY_LONG_WORK_MS } from "./workGestures";
import { isVoiceModeOpen, isWhiteboardSpeechOnly, voiceModeSessionId } from "./notificationSpeech";
import { sayInOrder } from "./readAloud";
import { SentenceStream } from "./sentenceStream";
import { speechInterrupts, stopSpeaking } from "./speech";
import { SPEECH_RANK, speechQueue } from "./speechQueue";
import { CHAT_VOICE_SCOPE, sessionVoiceScope, type VoiceScope } from "./voiceSurface";
import { speakableText, sentences } from "./speakable";
import { workNarrator, type NarrationTurnContext } from "./workNarration";

/*
 * Voice mode says the agent's prose as it is written (the owner: "any complete
 * text can be sent before agent completes its task"): each whole sentence goes
 * in line the moment it exists, prose between tool calls too, and the end of
 * the turn says only what is left. Only `message.delta` text comes here, so no
 * tool output or code (sentenceStream.ts drops the code in the prose).
 *
 * Fed by app/hooks/useHarnessPipeline.ts with every event of every session;
 * only voice mode's own session is said. A session elsewhere stays with
 * readAloud.ts `readReplyAloud`, at the end of its turn.
 *
 * The owner stopping speech (a tap, "quiet", a message sent mid-turn) silences
 * the rest of the message being written, not the turn: the next message is
 * heard, or a tap would not hold past the very next sentence.
 *
 * CHAT MODE: the owner's words go to the /btw side thread (voiceRouter.ts). The
 * main agent is not touched and goes on, but it does not talk over the side
 * conversation: its sentences are kept, in order, and said when the owner goes
 * back to work mode. When it finishes meanwhile, that alone is said.
 */

type TurnStream = {
  sentences: SentenceStream;
  /** Any of the turn's text came this way. */
  heard: boolean;
  /** The next sentence is a message's first: the character gestures by it. */
  opening: boolean;
  /** The owner stopped speech: the rest of this message is not said. */
  muted: boolean;
  interrupts: number;
};

const CHAT_PAGE = "\u0000chat";
const streams = new Map<string, TurnStream>();
/** Sessions whose current turn started while voice mode was open, so switching to Chat still queues & pre-records their reply. */
const voiceTurnSessions = new Set<string>();
/** Whether the active Chat turn started while voice mode was open, so switching to Station still queues & pre-records Chat's reply. */
let chatTurnVoice = false;

const newStream = (): TurnStream => ({
  sentences: new SentenceStream(),
  heard: false,
  opening: true,
  muted: false,
  interrupts: speechInterrupts(),
});

function streamFor(key: string): TurnStream {
  let stream = streams.get(key);
  if (!stream) {
    stream = newStream();
    streams.set(key, stream);
  }
  return stream;
}

let chatMode = false;
/** The main agent's sentences waiting for chat mode to end. */
let held: string[] = [];

export const isChatMode = () => chatMode;

const chatModeListeners = new Set<() => void>();
export function subscribeChatMode(listener: () => void) {
  chatModeListeners.add(listener);
  return () => {
    chatModeListeners.delete(listener);
  };
}

/** Chat mode on or off. Off, what the main agent wrote meanwhile is said, after any answer still being said. */
export function setChatMode(on: boolean) {
  if (on === chatMode) return;
  chatMode = on;
  for (const stream of streams.values()) stream.interrupts = speechInterrupts();
  if (on) {
    const active = voiceModeSessionId();
    if (active) workNarrator.endTurn(active);
  } else {
    const waiting = held;
    held = [];
    const activeScope = voiceModeSessionId() ? sessionVoiceScope(voiceModeSessionId()) : undefined;
    for (const words of waiting) void speechQueue.say(SPEECH_RANK.main, words, activeScope ? { scope: activeScope } : undefined);
  }
  for (const listener of chatModeListeners) listener();
}

function deliver(stream: TurnStream, words: string[], scope: VoiceScope) {
  if (isWhiteboardSpeechOnly()) return;
  for (const sentence of words) {
    if (chatMode && scope !== CHAT_VOICE_SCOPE) {
      held.push(sentence);
      continue;
    }
    if (stream.muted) continue;
    const opening = stream.opening;
    stream.opening = false;
    void sayInOrder(sentence, SPEECH_RANK.main, opening, scope);
  }
}

function checkInterrupt(stream: TurnStream) {
  const now = speechInterrupts();
  if (now === stream.interrupts) return;
  stream.interrupts = now;
  if (!chatMode) stream.muted = true;
}

function feed(stream: TurnStream, text: string, scope: VoiceScope) {
  stream.heard = true;
  checkInterrupt(stream);
  deliver(stream, stream.sentences.push(text), scope);
}

function endMessage(stream: TurnStream, scope: VoiceScope) {
  checkInterrupt(stream);
  deliver(stream, stream.sentences.endOfMessage(), scope);
  stream.muted = false;
  stream.opening = true;
}

const isVoiceSession = (sessionId: string) => isVoiceModeOpen() && voiceModeSessionId() === sessionId;
const isVoiceTurnSession = (sessionId: string) =>
  isVoiceSession(sessionId) || (isVoiceModeOpen() && voiceTurnSessions.has(sessionId));

/** True when `sessionId`'s current turn started while voice mode was open (even if hands-free since followed to Chat). */
export const hadVoiceTurn = (sessionId: string) => isVoiceModeOpen() && voiceTurnSessions.has(sessionId);

/** An event of a session (useHarnessPipeline.ts). Also relays orchestration worker activity to the lead's live narrator. */
export function observeTurnEvent(
  sessionId: string,
  event: HarnessEvent,
  worker?: { leadId: string; label: string; context?: NarrationTurnContext },
) {
  // Any session's: a worker's approval read out in voice mode can be answered elsewhere too (a click, the proxy).
  if (event.type === "approval.resolved") forgetApproval(sessionId, event.requestId);
  if (worker && isVoiceSession(worker.leadId) && !chatMode) {
    workNarrator.observeWorkerEvent(worker.leadId, worker.label, event, worker.context);
  }
  if (!isVoiceTurnSession(sessionId)) return;
  if (isVoiceSession(sessionId)) {
    noteAgentEvent(event);
    if (!chatMode) workNarrator.observeEvent(sessionId, event);
  }
  const scope = sessionVoiceScope(sessionId);
  if (event.type === "message.delta") {
    feed(streamFor(sessionId), event.text, scope);
    return;
  }
  // The message before a tool call is whole, even with no end mark.
  if (event.type === "message.completed" || event.type === "tool.started") {
    const stream = streams.get(sessionId);
    if (stream) endMessage(stream, scope);
  }
}

/** When one turn began; `sayWorkDone` tells that turn from a newer one by it. */
export type TurnClock = { at: number };

/**
 * A new turn: nothing of the last one carries over (useSubmitSession.ts, after
 * the composer stopped speech, which a queued follow-up doesn't go through). Its
 * closing line gives way too, waiting or being said: "the work is done" is no
 * longer true, and its end would send the character away from this turn.
 */
export function beginTurnSpeech(sessionId: string, context?: NarrationTurnContext): TurnClock {
  if (closing?.sessionId === sessionId) {
    closing = null;
    stopSpeaking();
  }
  streams.delete(sessionId);
  if (isVoiceSession(sessionId)) voiceTurnSessions.add(sessionId);
  else voiceTurnSessions.delete(sessionId);
  workNarrator.beginTurn(sessionId, context);
  const clock = { at: Date.now() };
  turnStarted.set(sessionId, clock);
  return clock;
}

/** When each session's turn began, to tell real work from a quick answer. */
const turnStarted = new Map<string, TurnClock>();
/** The closing line waiting or being said: a new turn of its session calls it off. */
let closing: { sessionId: string } | null = null;
/**
 * Whether "wake up" would be heard: the microphone is open and no goodbye is
 * closing it. Set by VoiceButton.tsx. The closing line says to use that command,
 * so without it there is none (the owner, 2026-11-04).
 */
let wakeCanBeHeard = true;
export function setWakeCanBeHeard(heard: boolean) {
  wakeCanBeHeard = heard;
}

/** A turn at least this long was real work; a quick answer gets no closing line. */
export const WORK_DONE_MIN_MS = 90_000;
/** What the character says when real work ends (the owner's words, 2026-11-04). */
export const WORK_DONE_LINE =
  "I think the work is done from the agent's side. You can test around, and use the wake up command when you spot any issue or want to add something else to the project. Until then, good luck and take care.";

/**
 * Whether the turn just ended calls for `WORK_DONE_LINE`: it ran long enough to
 * be work, ended well, and doesn't leave the owner a question to answer, in its
 * words or as an open question or approval card (`waitsOnOwner`, from
 * `session.ts` sessionNeedsInput). In chat mode the side conversation goes on,
 * and `AGENT_FINISHED_LINE` already told them.
 */
export function workDoneDue(input: {
  ok: boolean;
  turnMs: number;
  chat: boolean;
  reply: string;
  waitsOnOwner: boolean;
}): boolean {
  return (
    input.ok &&
    !input.chat &&
    !input.waitsOnOwner &&
    input.turnMs >= WORK_DONE_MIN_MS &&
    !input.reply.trimEnd().endsWith("?")
  );
}

const workDoneListeners = new Set<() => void>();
/** Told once the line has been said whole, not cut off (VoiceButton.tsx: the character then walks off). */
export function subscribeWorkDone(listener: () => void) {
  workDoneListeners.add(listener);
  return () => {
    workDoneListeners.delete(listener);
  };
}

/**
 * The turn ended: says the closing line after the reply, when it is due.
 * Called by useSubmitSession.ts once the reply is on its way; `ok` is that the
 * turn built and its provider didn't fail. A stopped turn never gets here
 * with a start time (`cancelTurnSpeech`). `turn` is the turn that ended: its
 * reply can take long enough to summarize that the next one has begun, and that
 * one's start is not this one's to use up. `waitsOnOwner`: the turn left a
 * question or approval card open (`workDoneDue`).
 */
export function sayWorkDone(
  sessionId: string,
  ok: boolean,
  reply: string,
  now = Date.now(),
  turn?: TurnClock,
  waitsOnOwner = false,
) {
  const started = turnStarted.get(sessionId);
  if (turn && started !== turn) return;
  turnStarted.delete(sessionId);
  if (started === undefined || !isVoiceSession(sessionId)) return;
  if (!ok) announceWorkMoment("turn_failed");
  const turnMs = now - started.at;
  if (!wakeCanBeHeard || isWhiteboardSpeechOnly() || !workDoneDue({ ok, turnMs, chat: chatMode, reply, waitsOnOwner })) return;
  announceWorkMoment(turnMs >= VERY_LONG_WORK_MS ? "very_long_work_done" : "long_work_done");
  announceWorkMoment("signing_off");
  const interrupts = speechInterrupts();
  const mine = { sessionId };
  closing = mine;
  void speechQueue.say(SPEECH_RANK.progress, WORK_DONE_LINE, { scope: sessionVoiceScope(sessionId) }).then(() => {
    if (closing !== mine) return;
    closing = null;
    if (speechInterrupts() !== interrupts) return;
    for (const listener of workDoneListeners) listener();
  });
}

/** The owner stopped the agent: what it was about to say goes too. */
export function cancelTurnSpeech(sessionId: string) {
  streams.delete(sessionId);
  voiceTurnSessions.delete(sessionId);
  turnStarted.delete(sessionId);
  workNarrator.endTurn(sessionId);
  if (isVoiceSession(sessionId)) stopSpeaking();
}

/** What is said when the main agent finishes during chat mode. */
export const AGENT_FINISHED_LINE = "The agent has finished its turn. Say work mode to hear it.";

/**
 * The turn ended: says what has not been said. True when this handled the
 * reply; false leaves it to `readReplyAloud` (not voice mode's session, or none
 * of its text came this way, as when voice mode opened at the very end).
 */
export function finishTurnSpeech(sessionId: string, reply: string): boolean {
  const stream = streams.get(sessionId);
  streams.delete(sessionId);
  const wanted = isVoiceTurnSession(sessionId);
  voiceTurnSessions.delete(sessionId);
  workNarrator.endTurn(sessionId);
  if (!wanted) return false;
  if (isWhiteboardSpeechOnly()) return true;
  const scope = sessionVoiceScope(sessionId);
  if (chatMode && isVoiceSession(sessionId)) {
    if (stream?.heard) endMessage(stream, scope);
    else held.push(...sentences(speakableText(reply)));
    void speechQueue.say(SPEECH_RANK.main, AGENT_FINISHED_LINE, { scope });
    return true;
  }
  if (!stream?.heard) return false;
  endMessage(stream, scope);
  return true;
}

/*
 * The Chat page answers through its own call (ChatPage.tsx), reporting the whole
 * text so far, and has no tools or chat mode.
 */
let chatSeen = "";
const onChatPage = () => isVoiceModeOpen() && voiceModeSessionId() === null;
const wantsChatSpeech = () => onChatPage() || (chatTurnVoice && isVoiceModeOpen());

export function beginChatSpeech() {
  chatSeen = "";
  streams.delete(CHAT_PAGE);
  chatTurnVoice = isVoiceModeOpen();
}

export function observeChatText(text: string) {
  if (!wantsChatSpeech()) return;
  const grew = text.startsWith(chatSeen);
  const fresh = grew ? text.slice(chatSeen.length) : "";
  chatSeen = text;
  if (fresh) feed(streamFor(CHAT_PAGE), fresh, CHAT_VOICE_SCOPE);
}

/** The chat's reply ended; as `finishTurnSpeech`. */
export function finishChatSpeech(): boolean {
  const stream = streams.get(CHAT_PAGE);
  streams.delete(CHAT_PAGE);
  chatSeen = "";
  const wanted = wantsChatSpeech();
  chatTurnVoice = false;
  if (isWhiteboardSpeechOnly()) return wanted || Boolean(stream);
  if (!wanted || !stream?.heard) return false;
  endMessage(stream, CHAT_VOICE_SCOPE);
  return true;
}

/*
 * The side thread's answer, said as it is written. Only a thread voice asked
 * (`markVoiceAside`): a /btw typed by hand keeps its own quiet tab.
 */
const asides = new Map<string, { sentences: SentenceStream; heard: boolean }>();
const asideListeners = new Set<() => void>();

export function markVoiceAside(threadId: string) {
  asides.set(threadId, { sentences: new SentenceStream(), heard: false });
  for (const listener of asideListeners) listener();
}
export const isAnsweringAside = () => asides.size > 0;
export function subscribeAsides(listener: () => void) {
  asideListeners.add(listener);
  return () => {
    asideListeners.delete(listener);
  };
}

const sayAside = (words: string[]) => {
  for (const sentence of words) void speechQueue.say(SPEECH_RANK.btw, sentence);
};

/** An event of a /btw thread (useBtwThreads.ts). */
export function observeAsideEvent(threadId: string, event: HarnessEvent) {
  const aside = asides.get(threadId);
  if (!aside) return;
  if (event.type === "message.delta") {
    aside.heard = true;
    sayAside(aside.sentences.push(event.text));
  } else if (event.type === "message.completed" || event.type === "tool.started") {
    sayAside(aside.sentences.endOfMessage());
  }
}

/** The thread's answer is complete. `answer` is said only when none of it came as it was written. */
export function finishAside(threadId: string, answer: string) {
  const aside = asides.get(threadId);
  if (!aside) return;
  asides.delete(threadId);
  sayAside(aside.heard ? aside.sentences.endOfMessage() : sentences(speakableText(answer)));
  for (const listener of asideListeners) listener();
}

/** The thread stopped without an answer (the owner stopped it): nothing more to say. */
export function dropAside(threadId: string) {
  if (asides.delete(threadId)) for (const listener of asideListeners) listener();
}

/** The thread failed: said plainly, once. */
export function failAside(threadId: string) {
  if (!asides.delete(threadId)) return;
  for (const listener of asideListeners) listener();
  void speechQueue.say(SPEECH_RANK.btw, "I couldn't get an answer on the side.");
}

/*
 * An approval said aloud can be answered aloud ("approve", "deny"): the newest decision offered, in any session or an
 * Incord card (voiceDecisions.ts, where the offer is kept).
 */
export { answerApprovalByVoice, hasOfferedApproval, offerApproval, setApprovalResponder } from "./voiceDecisions";

export function resetTurnSpeechForTests() {
  streams.clear();
  voiceTurnSessions.clear();
  asides.clear();
  held = [];
  chatMode = false;
  chatTurnVoice = false;
  chatSeen = "";
  workNarrator.resetForTests();
  resetVoiceDecisionsForTests();
}
