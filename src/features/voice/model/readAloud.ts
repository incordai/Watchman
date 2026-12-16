// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { runHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import { backgroundModelSettings } from "../../../integrations/harness/core/backgroundEffort";
import { pickTextHarness } from "../../../integrations/harness/core/textHarness";
import { HARNESS_TITLE, type HarnessId, type ToolPreview } from "../../sessions/model/session";
import { loadProfile, profileSnapshot } from "../../profile/model/userProfile";
import {
  firstName,
  nextAcknowledgement,
  pickPreparedAcknowledgement,
  preparedAcknowledgement,
  warmAcknowledgements,
  type AckKind,
} from "./acknowledgements";
import { afterClip } from "./gestures";
import { pathsAsWords } from "./speakable";
import { playPrepared, speak } from "./speech";
import { spokenApproval, spokenReply } from "./spokenReply";
import { loadVoicePreferences } from "./voicePreferences";
import { isVoiceModeOpen, isWhiteboardSpeechOnly, speakNotification, voiceModeSessionId } from "./notificationSpeech";
import { logSpeech } from "./speechLog";
import {
  SPEECH_RANK,
  setAcknowledging,
  setSpokenPartListener,
  speechQueue,
  type SpeechRank,
} from "./speechQueue";
import { CHAT_VOICE_SCOPE, sessionVoiceScope, type VoiceScope } from "./voiceSurface";
import { sentenceGesture } from "./clipSounds";
// A reply that could not be heard is told in the chat, once (unspokenReplies.ts listens from loading).
import "./unspokenReplies";

/** The voice mode's flag lives with the notifications that keep quiet while it is open. */
export { setVoiceModeOpen } from "./notificationSpeech";

const SUMMARY_TIMEOUT_MS = 30_000;

/** Last spoken reply text per voice scope so "come again" / "repeat that" replays with 0 tokens. */
const lastSpokenByScope = new Map<string, string>();

const REPEAT_REQUEST_RE =
  /^(?:(?:hey|hi|ok|okay|um+|uh+|sorry|excuse me|please|pls|plz)[,\s]+)*(?:come again|repeat(?:\s+(?:that|it|this|again|please|pls|plz|one more time|the last (?:message|reply|one)))*|can\s+(?:you|u)\s+repea?t(?:\s+(?:that|it|again|please|pls|plz|one more time))*|could\s+(?:you|u)\s+repea?t(?:\s+(?:that|it|again|please|pls|plz))*|say\s+(?:that|it)?\s*again|tell\s+me\s+(?:that\s+)?again|read\s+(?:that|it|the last (?:message|reply|one))\s+again|replay(?:\s+(?:that|it|last))?|pardon(?:\s+me)?|what\s+did\s+(?:you|u)\s+say|(?:i\s+)?didn'?t\s+(?:catch|hear)\s+(?:that|you)|(?:i\s+)?did\s+not\s+(?:catch|hear)\s+(?:that|you)|(?:i\s+)?missed\s+that|phir\s*se\s+bolo|dobara\s+bolo|ek\s+baar\s+phir(?:\s+bolo)?|firse\s+bolo)(?:\s+(?:please|pls|plz))?[?.!\s]*$/i;

/**
 * True when the user is simply asking the assistant to repeat / re-read its
 * previous message (e.g. "come again", "can you repeat that", "say that again").
 * Strictly bounded so real questions containing the word "repeat" still go to AI.
 */
export function isRepeatLastRequest(raw: string): boolean {
  const clean = raw.trim();
  if (!clean || clean.length > 72) return false;
  return REPEAT_REQUEST_RE.test(clean);
}

export function rememberSpokenReply(scope: VoiceScope, text: string, append = false): void {
  const clean = text.trim();
  if (!clean) return;
  if (append) {
    const prev = lastSpokenByScope.get(scope);
    lastSpokenByScope.set(scope, prev ? `${prev} ${clean}`.slice(-4000) : clean);
  } else {
    lastSpokenByScope.set(scope, clean.slice(-4000));
  }
}

export function hasLastSpokenReply(scope: VoiceScope = CHAT_VOICE_SCOPE): boolean {
  return Boolean(lastSpokenByScope.get(scope)?.trim());
}

/**
 * Re-reads the previous assistant reply aloud with ZERO LLM calls / ZERO tokens.
 * Returns true if there was a previous message to replay, false otherwise.
 */
export async function repeatLastReplyAloud(
  fallbackReply?: string,
  scope: VoiceScope = CHAT_VOICE_SCOPE,
): Promise<boolean> {
  const cached = lastSpokenByScope.get(scope)?.trim() || "";
  let words = cached;
  if (!words && fallbackReply?.trim()) {
    // Pure local speech cleanup — pass no summarizer so 0 LLM tokens are spent.
    words = await spokenReply(fallbackReply, undefined);
  }
  if (!words) return false;
  logSpeech("repeat", { scope, chars: words.length, zeroTokens: true, voiceMode: isVoiceModeOpen() });
  await speechQueue.say(SPEECH_RANK.main, words, {
    scope,
    opening: true,
    allowReadAloud: true,
    leadIn: leadInFor,
  });
  return true;
}

/**
 * Why a finished reply may be said now, or null when it may not: voice mode
 * is open, or the owner turned "Read replies aloud" on. Asked before the
 * reply is summarized and again just before it is said, since the summary
 * takes up to `SUMMARY_TIMEOUT_MS` and voice mode may end, or the switch be
 * turned off, meanwhile.
 */
function replyAllowedBy(): "voice-mode" | "read-aloud" | null {
  if (isVoiceModeOpen()) return "voice-mode";
  if (loadVoicePreferences().readAloud) return "read-aloud";
  return null;
}

/**
 * Whether a session's finished reply is said (app/hooks/useSubmitSession.ts):
 * the session on screen speaks; a session working in the background does
 * not, it would talk over the one in front. Except voice mode's own session:
 * its replies are the conversation, said wherever the owner is in the app and
 * whether or not the microphone is muted (the owner, 2026-10-30: mute is the
 * microphone only). Before, only the session on screen spoke, so a coding
 * agent that finished while the owner, muted, was on another page or session
 * was never heard.
 */
export function speaksSessionReply(sessionId: string, onScreen: boolean): boolean {
  return onScreen || (isVoiceModeOpen() && voiceModeSessionId() === sessionId);
}

/**
 * The words of each reply as it starts to be said: the VRoid character
 * gestures by them (voice/model/gestures.ts, through VoiceMode.tsx); `clip`
 * is the gesture's clip when a lead-in chose it (`setReplyLeadIn`).
 */
const spokenListeners = new Set<(words: string, clip: string | null) => void>();
export function subscribeSpokenReply(listener: (words: string, clip: string | null) => void) {
  spokenListeners.add(listener);
  return () => {
    spokenListeners.delete(listener);
  };
}

/**
 * A sentence of a reply is starting to be said: the character gestures with `clip`
 * (clipSounds.ts `sentenceGesture`, chosen by its tone), silent, since no sound
 * goes with a sentence's gesture. Called by clipSounds.ts for each sentence.
 */
export function announceSpoken(words: string, clip: string) {
  for (const listener of spokenListeners) listener(words, clip);
}

/**
 * Each sentence of a reply gestures by its tone as it starts to be said: the clip its
 * words call for (clipSounds.ts `sentenceGesture`), told to the character. The reply's
 * first sentence has its own gesture (`leadInFor`); this is every sentence after it,
 * and the whole of a side answer, in a reply of any length and for any model's words,
 * with no tags asked of the model. (The owner, 2026-11-05: the character stood in one
 * pose through a whole chat and through the news.)
 */
setSpokenPartListener((part) => {
  const clip = sentenceGesture(part);
  if (clip) announceSpoken(part, clip);
});

/** A finished reply is being summarized for speech: the voice mode shows it thinking. */
let preparing = 0;
const preparingListeners = new Set<(preparing: boolean) => void>();
function setPreparing(delta: number) {
  const was = preparing > 0;
  preparing = Math.max(0, preparing + delta);
  if (was !== preparing > 0) for (const listener of preparingListeners) listener(preparing > 0);
}
/** A finished reply is being made ready to be said: voice/model/clipSounds.ts starts no sound meanwhile. */
export const isPreparingReply = () => preparing > 0;

/**
 * Before a reply is said, its gesture's sound (voice/model/clipSounds.ts
 * `replyLeadIn`): the clip to gesture with, and a sound the reply waits for,
 * at most `LEAD_IN_MS`, so it is never talked over or cut. Set by
 * ui/avatar/VoiceAvatar.tsx while the character stands; null otherwise.
 */
export type ReplyLeadIn = (words: string) => { clip: string; done: Promise<void> } | null;
let leadIn: ReplyLeadIn | null = null;
export function setReplyLeadIn(next: ReplyLeadIn | null) {
  leadIn = next;
}
const LEAD_IN_MS = 2500;

export function subscribePreparing(listener: (preparing: boolean) => void) {
  preparingListeners.add(listener);
  return () => {
    preparingListeners.delete(listener);
  };
}

/**
 * The gesture for `words`, and its sound before them, never over them: at most
 * `LEAD_IN_MS`. Skipped when `interrupted` says the owner stopped speech meanwhile.
 * Answers what is left to say: a laugh the clip performed is not read out too.
 */
async function leadInFor(words: string, interrupted: () => boolean): Promise<string> {
  let lead: ReturnType<ReplyLeadIn> = null;
  try {
    lead = leadIn?.(words) ?? null;
  } catch {
    lead = null;
  }
  // Words the lead-in found no moment for may still call for a tone (a win, a surprise, a thought):
  // gestured silently, as every sentence after the first is.
  const clip = lead?.clip ?? sentenceGesture(words);
  for (const listener of spokenListeners) listener(words, clip);
  if (lead && !interrupted()) {
    await Promise.race([lead.done, new Promise<void>((resolve) => setTimeout(resolve, LEAD_IN_MS))]);
  }
  return afterClip(words, lead?.clip);
}

/**
 * A sentence of a reply, in its turn in voice mode's line (speechQueue.ts). The
 * first of a message (`opening`) brings the character's gesture; the rest would
 * make it wave at every full stop. Tagged with `scope` so switching pages pauses
 * and pre-records hidden audio in its own page queue.
 */
export function sayInOrder(
  words: string,
  rank: SpeechRank,
  opening: boolean,
  scope?: VoiceScope,
): Promise<void> {
  if (rank === SPEECH_RANK.main && words.trim()) {
    rememberSpokenReply(scope ?? CHAT_VOICE_SCOPE, words, !opening);
  }
  return speechQueue.say(rank, words, {
    scope,
    opening,
    leadIn: opening ? leadInFor : undefined,
  });
}

/**
 * The moment a message is sent with hands-free open, a short line by the
 * person's name ("Okay <name>, let me find that for you", voice/model/
 * acknowledgements.ts): the line made ahead in the engine's voice when it is
 * ready, else at once in the system's voice — the engine takes seconds to
 * make one, and a pause is what the line is there to fill. Nothing when
 * hands-free is closed. Called by chat/ui/ChatPage.tsx's send and app/App.tsx's
 * onSubmit, after the composer has stopped any speech (Composer.tsx submit).
 */
export function acknowledgeSend(kind: AckKind): void {
  if (!isVoiceModeOpen() || isWhiteboardSpeechOnly()) return;
  logSpeech("acknowledge", { kind, voiceMode: true, voiceModeSession: voiceModeSessionId() });
  const name = firstName(profileSnapshot());
  const picked =
    typeof pickPreparedAcknowledgement === "function"
      ? pickPreparedAcknowledgement(kind, name)
      : (() => {
          const line = nextAcknowledgement(kind, name);
          return { line, audio: preparedAcknowledgement(line) };
        })();
  if (picked.audio) {
    setAcknowledging(playPrepared(picked.audio, "acknowledgement"));
    return;
  }
  const prefs = loadVoicePreferences();
  if (prefs.voiceSource === "system") {
    setAcknowledging(
      speak(picked.line, {
        source: "system",
        voiceName: prefs.speechVoice || undefined,
        lang: prefs.language || undefined,
        what: "acknowledgement",
      }),
    );
    return;
  }
  // Never fall back to robotic OS system voice while engine (Kokoro) voice is active.
  setAcknowledging(
    speak(picked.line, {
      source: "engine",
      engineVoice: prefs.engineVoice || undefined,
      systemFallback: false,
      what: "acknowledgement",
    }),
  );
}

/**
 * Hands-free opened: make the lines ahead, with the person's name read first,
 * so the first message is acknowledged at once. Called by VoiceButton.tsx.
 */
export function prepareAcknowledgements(): void {
  warmAcknowledgements();
  loadProfile().then(warmAcknowledgements, () => undefined);
}

/**
 * Says a finished reply out loud, when the owner turned that on. A long reply
 * is summarized by the same small, read-only helper that writes titles; the
 * full reply stays in the transcript.
 */
export async function readReplyAloud(input: {
  reply: string;
  harness: HarnessId;
  cwd: string;
  /** Who asks, for the log (speechLog.ts): "session" (useSubmitSession.ts) or "chat" (ChatPage.tsx). */
  from?: string;
  sessionId?: string;
  /**
   * Asked again right before the reply is said: whether its session should
   * still speak (useSubmitSession.ts: on screen, or voice mode's own). A
   * session left, or whose voice mode ended while it was summarized, is quiet.
   */
  stillWanted?: () => boolean;
}): Promise<void> {
  const state = () => ({
    from: input.from,
    session: input.sessionId,
    voiceMode: isVoiceModeOpen(),
    voiceModeSession: voiceModeSessionId(),
  });
  const allowed = replyAllowedBy();
  logSpeech("reply", { ...state(), step: "finished", allowedBy: allowed });
  if (!allowed || isWhiteboardSpeechOnly()) return;
  setPreparing(1);
  let words: string;
  // No installed agent writes text: the reply's own opening is said, unsummarised.
  const summarizer = pickTextHarness(input.harness);
  try {
    words = await spokenReply(
      input.reply,
      summarizer
        ? (prompt) =>
            runHarnessTextPrompt({
              harness: summarizer,
              cwd: input.cwd,
              // At the lowest effort unless the owner chose one in Settings › Agents (2026-11-20: a background job).
              modelSettings: backgroundModelSettings(summarizer),
              prompt,
              intent: "plan",
              timeoutMs: SUMMARY_TIMEOUT_MS,
            })
        : undefined,
    );
  } finally {
    setPreparing(-1);
  }
  if (!words) return;
  // In line behind any reply being said: never cut one off for another (two
  // sessions can finish together, voice mode's own and the one on screen).
  // Tagged with its page scope so a reply arriving while the owner is on another
  // page pre-records in the background and plays as soon as they return.
  const scope: VoiceScope = input.sessionId ? sessionVoiceScope(input.sessionId) : CHAT_VOICE_SCOPE;
  rememberSpokenReply(scope, words, false);
  await speechQueue.say(SPEECH_RANK.main, words, {
    scope,
    opening: true,
    allowReadAloud: true,
    leadIn: leadInFor,
    stillWanted: () => {
      const still = replyAllowedBy();
      const wanted = input.stillWanted?.() ?? true;
      logSpeech("reply", { ...state(), step: "speak", allowedBy: wanted ? still : null, chars: words.length });
      return Boolean(still && wanted);
    },
  });
}

/**
 * Says an approval request's main line. As a notification (notificationSpeech.ts),
 * which keeps quiet while voice mode is open; in voice mode's own session it is
 * said in voice mode's line instead, with how to answer, so a hands-free owner
 * hears it and can say "approve" or "deny" (turnSpeech.ts). `fromProxy` is set
 * when the memory proxy reviewed it and handed it back. Called by
 * app/hooks/useHarnessPipeline.ts.
 */
export async function readApprovalAloud(
  harness: HarnessId,
  request: { title: string; preview?: ToolPreview },
  fromProxy = false,
  /** Voice mode's own session is asking: said aloud with how to answer. */
  inVoiceMode = false,
): Promise<void> {
  // Whole, and said as words: `speak` would otherwise cut a path to its file name.
  const line = pathsAsWords(spokenApproval(HARNESS_TITLE[harness] ?? harness, request, fromProxy));
  if (inVoiceMode) {
    await speechQueue.say(SPEECH_RANK.approval, `${line} Say approve or deny.`);
    return;
  }
  await speakNotification(line, "approval");
}
