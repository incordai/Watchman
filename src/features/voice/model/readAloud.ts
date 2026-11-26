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
  preparedAcknowledgement,
  warmAcknowledgements,
  type AckKind,
} from "./acknowledgements";
import { afterClip } from "./gestures";
import { pathsAsWords } from "./speakable";
import { playPrepared, speak, speechInterrupts } from "./speech";
import { spokenApproval, spokenReply } from "./spokenReply";
import { loadVoicePreferences } from "./voicePreferences";
import { isVoiceModeOpen, isWhiteboardSpeechOnly, speakNotification, voiceModeSessionId } from "./notificationSpeech";
import { logSpeech } from "./speechLog";
import {
  SPEECH_RANK,
  acknowledgementDone,
  setAcknowledging,
  setSpokenPartListener,
  speechQueue,
  tellSpokenPart,
  type SpeechRank,
} from "./speechQueue";
import { sentenceGesture } from "./clipSounds";
// A reply that could not be heard is told in the chat, once (unspokenReplies.ts listens from loading).
import "./unspokenReplies";

/** The voice mode's flag lives with the notifications that keep quiet while it is open. */
export { setVoiceModeOpen } from "./notificationSpeech";

const SUMMARY_TIMEOUT_MS = 30_000;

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
 * `words` in the owner's voice. The first part has its gesture from the lead-in already
 * (`leadInFor`); every part after it gestures by its own tone as it starts, so a long
 * reply moves through the clips as it is said, not once at the start.
 */
function speakWithPreferences(words: string) {
  const prefs = loadVoicePreferences();
  return speak(words, {
    voiceName: prefs.speechVoice || undefined,
    lang: prefs.language || undefined,
    source: prefs.voiceSource,
    engineVoice: prefs.engineVoice,
    onPart: (part, index) => {
      if (index >= 1) tellSpokenPart(part);
    },
    what: "reply",
  });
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
 * make it wave at every full stop.
 */
export function sayInOrder(words: string, rank: SpeechRank, opening: boolean): Promise<void> {
  if (!opening) return speechQueue.say(rank, words);
  const interrupts = speechInterrupts();
  return speechQueue.run(rank, async () => {
    const interrupted = () => speechInterrupts() !== interrupts;
    await acknowledgementDone();
    if (!isVoiceModeOpen() || interrupted()) return;
    const left = await leadInFor(words, interrupted);
    if (left && !interrupted()) await speakWithPreferences(left);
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
  const line = nextAcknowledgement(kind, firstName(profileSnapshot()));
  const made = preparedAcknowledgement(line);
  if (made) {
    setAcknowledging(playPrepared(made, "acknowledgement"));
    return;
  }
  const prefs = loadVoicePreferences();
  setAcknowledging(
    speak(line, {
      source: "system",
      voiceName: prefs.speechVoice || undefined,
      lang: prefs.language || undefined,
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
  // The owner stopping speech (a tap on the figure, starting to talk) drops
  // what was waiting too (speech.ts `speechInterrupts`).
  const interrupts = speechInterrupts();
  await speechQueue.run(SPEECH_RANK.main, async () => {
    if (speechInterrupts() !== interrupts) return;
    // A reply that came quickly waits for the acknowledgement to end.
    await acknowledgementDone();
    // Asked again: voice mode may have ended, the switch been turned off, or
    // the owner left the session, while it was summarized or waiting its turn.
    const still = replyAllowedBy();
    const wanted = input.stillWanted?.() ?? true;
    logSpeech("reply", { ...state(), step: "speak", allowedBy: wanted ? still : null, chars: words.length });
    if (!still || !wanted || speechInterrupts() !== interrupts) return;
    // The gesture's sound first, with its clip; the reply after it, never over it.
    const left = await leadInFor(words, () => false);
    if (!left || speechInterrupts() !== interrupts) return;
    await speakWithPreferences(left);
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
