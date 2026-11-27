// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { ChevronDown, LoaderCircle, Mic } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { Switch } from "../../memory/ui/Switch";
import { isWebClient } from "../../../platform/web/mode";
import { Dictation, spokenSend, type DictationState } from "../model/dictation";
import { speechUnavailableText } from "../model/modelDownloads";
import { languageCode } from "../model/voiceEngine";
import {
  duckMusic,
  effectPlaying,
  isSpeaking,
  outputDelayMs,
  saidRecently,
  stopSpeaking,
  subscribeSpeaking,
  unlockSpeech,
  wordsBeingSaid,
} from "../model/speech";
import { acknowledgeSend, prepareAcknowledgements, setVoiceModeOpen } from "../model/readAloud";
import { resetClipSoundTurns } from "../model/clipSounds";
import { markCharacterLeft } from "../model/characterPresence";
import { setOwnerTalking, sayVoiceLine } from "../model/speechQueue";
import { WALK_OFF_MS } from "../model/gestures";
import { answerApprovalByVoice, setChatMode, setWakeCanBeHeard, subscribeWorkDone } from "../model/turnSpeech";
import { isOwnEcho, normalisePhrase, personalApprovalEcho, voiceCommandGuide, type VoiceCommand } from "../model/voiceCommands";
import { loadPersonalPhrases } from "../model/personalPhrases";
import { VoiceRouter } from "../model/voiceRouter";
import { MicStoppedMark } from "./MicStoppedMark";
import { SEND_LIGHT_LABEL, sendLight, type SendLight } from "../model/sendLight";
import { SendQueuedDot, sendLightIconClass } from "./SendLightMark";
import { VoiceMode, keepFocus } from "./VoiceMode";

/**
 * How long after the voice's last line ends (plus the output's own delay, speech.ts
 * `outputDelayMs`) before the voice counts as done: what the owner said meanwhile may be
 * sent then. 1000, was 400 (the owner, 2026-11-11: the voice's tail was typed and sent).
 */
const SPEECH_TAIL_MS = 1000;
/** How long after the voice is done a phrase heard is still over the voice (`heardOverTheVoice`): never typed. */
const ECHO_AFTER_MS = 3000;

/** What is said back to a spoken command: hands-free, the owner may not be looking. */
const COMMAND_LINES: Partial<Record<VoiceCommand, string>> = {
  sleep: "Okay, I'll step away. Say wake when you need me.",
  wake: "I'm back.",
  stop: "Stopped. Nothing gets written until you say start.",
  start: "Listening again.",
  chat: "Chat mode. Your words go to the side thread, and the agent keeps working.",
  work: "Work mode. Your words go to the agent again.",
};
const NO_ASIDE_LINE = "Chat mode needs a coding session with an agent.";
const DANCE_STOPPED_LINE = "Okay, done dancing.";
const GOODBYE_LINE = "Bye, take care.";
const ASIDE_REFUSED_LINE = "I can't ask on the side right now. It needs a finished turn to ask beside, and an agent that takes side questions.";

/**
 * The chat box whose voice panel is open. Every chat box has its own
 * VoiceButton (a session's, the Chat page's, a side sheet's), but there is
 * one microphone and one voice: opening the panel in one closes it in another.
 */
let voicePanelOwner: { end: () => void } | null = null;

/**
 * Whether `el` is on the page showing. App.tsx keeps other pages, the tabs
 * not in front and the chats (shell/KeptOpen.tsx) mounted under `hidden`, so a
 * chat box on a page left behind is still in the document, only hidden.
 */
export function onShownPage(el: Element | null): boolean {
  return !!el && el.isConnected && !el.closest(".hidden, [hidden]");
}

/**
 * `onShownPage` for `ref`, kept current while `watching`: looked at again
 * (once a frame at most) whenever a class or `hidden` changes in the page,
 * which is how App.tsx shows and hides its pages.
 */
export function useOnShownPage(ref: RefObject<Element | null>, watching: boolean): boolean {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    if (!watching) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setShown(onShownPage(ref.current));
    };
    check();
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(check);
    });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [watching]);
  return shown;
}
import {
  AUTO_SEND_CHOICES,
  dictationLanguage,
  loadVoicePreferences,
  saveAutoSend,
  saveAutoSendMs,
  saveLiveWorkNarration,
  saveSpokenSend,
  subscribeVoicePreferences,
} from "../model/voicePreferences";
import { workNarrator } from "../model/workNarration";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { heardOverTheVoice, isVoiceEcho } from "../model/voiceEcho";
import { greetedBefore, greetingLine } from "../model/voiceGreeting";
import { firstName } from "../model/acknowledgements";
import { profileSnapshot } from "../../profile/model/userProfile";
import { appLog } from "../../../shared/appLog";
import { recheckVoiceStatus, useVoiceStatus, voiceReady } from "./useVoiceStatus";
import { VoiceWaves } from "./VoiceWaves";
import type { VoiceStatus } from "../model/voiceEngine";

const prefsSnapshot = () => JSON.stringify(loadVoicePreferences());

/** What stops voice now, in words; null when it is ready. */
function unavailableText(status: VoiceStatus | null): string | null {
  if (!status) return "Checking voice…";
  if (status.unreachable) return `Couldn't reach the Incord engine for voice: ${status.unreachable}`;
  if (!status.available)
    return "Voice needs the Incord engine's voice support, which isn't installed yet. Updating Watchman brings it.";
  if (!status.installed) return speechUnavailableText(status.download);
  return null;
}

/**
 * Voice in the chat box, in two parts, as Claude's web composer has them:
 *
 * - the MICROPHONE dictates — what you say is written into the message, and a
 *   last spoken "send" sends it;
 * - the WAVES are hands-free — they open the voice panel (VoiceMode.tsx),
 *   which keeps listening, writes as you speak, sends by itself once you have
 *   been quiet for a moment, and speaks each reply's summary. Pressed again,
 *   they end it. The chevron beside them holds the hands-free options.
 *
 * The Incord engine does the listening, so both wait until it has a voice
 * model, and say what is missing when it has not.
 *
 * Rendered by Composer.tsx, which is the chat box of both session and chat
 * pages.
 */
export function VoiceButton({
  onText,
  onSend,
  onAside,
  disabled = false,
  busy = false,
  sessionId,
  cwd = "",
}: {
  onText: (text: string) => void;
  onSend?: () => void;
  /**
   * Chat mode's way to the session's /btw side thread, with the chat box and the
   * main agent left alone; false when it can't take the question now. None where
   * there is no agent to talk beside (the Chat page).
   */
  onAside?: (text: string) => boolean;
  disabled?: boolean;
  /**
   * The session this chat box belongs to (none on the Chat page): its replies
   * are voice mode's, said wherever the owner is (readAloud.ts `speaksSessionReply`).
   */
  sessionId?: string;
  /** A turn is running (the voice mode shows the agent thinking). */
  busy?: boolean;
  /**
   * The folder this chat box works in: the engine puts that project's own words before the prompt, so
   * a word of the project ("pool") is heard as itself (Incord-STT-Small only).
   */
  cwd?: string;
}) {
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const status = useVoiceStatus();
  const prefs = JSON.parse(
    useSyncExternalStore(subscribeVoicePreferences, prefsSnapshot, prefsSnapshot),
  ) as ReturnType<typeof loadVoicePreferences>;
  const [state, setState] = useState<DictationState>("idle");
  const [auto, setAuto] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLSpanElement>(null);
  const [voiceMode, setVoiceMode] = useState(false);
  // The voice panel's figure shows only on this chat box's own page (the
  // owner, 2026-10-30): the session it was opened from, or the Chat page.
  // Elsewhere voice mode goes on, unseen, and is there again on the way back.
  const root = useRef<HTMLSpanElement | null>(null);
  const shownHere = useOnShownPage(root, voiceMode);
  const voiceModeRef = useRef(false);
  voiceModeRef.current = voiceMode;
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const micLevel = useRef(0);

  const [stopped, setStopped] = useState(false);
  const [chat, setChat] = useState(false);
  const [dancing, setDancing] = useState(false);
  const [asleep, setAsleep] = useState(false);
  // Real work ended and its closing line was said whole: the character walks off,
  // and the microphone stays open for "wake up" (turnSpeech.ts). A new turn brings
  // it back. Never while a turn runs, and the owner's own sleep or bye always wins:
  // it stays away until they call it back (`wakeCharacter`).
  const leftAfterWork = useRef(false);
  const ownerSentAway = useRef(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(
    () =>
      subscribeWorkDone(() => {
        if (!voiceModeRef.current || busyRef.current || ownerSentAway.current) return;
        leftAfterWork.current = true;
        setAsleep(true);
      }),
    [],
  );
  useEffect(() => {
    if (!busy || !leftAfterWork.current) return;
    leftAfterWork.current = false;
    setAsleep(false);
  }, [busy]);
  /** The owner sends it away: "sleep", "bye", the figure's own button, or its timer asking in their name. */
  const sendCharacterAway = () => {
    ownerSentAway.current = true;
    leftAfterWork.current = false;
    setAsleep(true);
  };

  const handlers = useRef({ onText, onSend, onAside });
  handlers.current = { onText, onSend, onAside };
  const autoRef = useRef(false);
  autoRef.current = auto;

  // Hands-free: send once the speaker has been quiet for the chosen pause, and
  // never while they are still talking.
  const sendTimer = useRef<number | null>(null);
  const unsent = useRef(false);
  const speaking = useRef(false);
  const transcribing = useRef(false);
  /** The voice is speaking, or within its tail: nothing is sent meanwhile, what the owner says is written. */
  const voiceTalking = useRef(false);
  /** A spoken "send"/"go" heard while the voice spoke: the message goes once it is done. */
  const sendWhenDone = useRef(false);
  /** When the voice was last done (0: not yet): a phrase soon after is still checked for its echo. */
  const voiceDoneAt = useRef(0);
  /**
   * `voiceTalking` and `sendWhenDone` as last drawn: the send light on the icons (SendLightMark.tsx)
   * follows them. Not a state of its own; `showSendHold` copies the two after each change.
   */
  const [sendHold, setSendHold] = useState({ talking: false, queued: false });
  const showSendHold = () => setSendHold({ talking: voiceTalking.current, queued: sendWhenDone.current });
  /**
   * Whether the owner is talking or has words on the way to being sent: voice
   * mode's line (speechQueue.ts) waits meanwhile, because starting speech closes
   * the microphone on them and cancels what was waiting to be sent.
   */
  const updateOwnerTalking = () => {
    const router = routerRef.current;
    const handsFree = autoRef.current && voiceModeRef.current && !router?.stopped;
    setOwnerTalking(!!handsFree && (speaking.current || transcribing.current || sendTimer.current !== null));
  };
  const cancelSend = () => {
    if (sendTimer.current !== null) window.clearTimeout(sendTimer.current);
    sendTimer.current = null;
    updateOwnerTalking();
  };
  /**
   * Starts the pause that sends what was written, when everything allows it: hands-free
   * on, the owner's "send after a pause" on (voicePreferences.ts `autoSend`, off by
   * default), words waiting, and nobody busy: the owner not talking, no phrase still
   * being written (`transcribing`; the owner, 2026-11-11: half sentences were sent while
   * the rest was being transcribed), the voice not speaking (`voiceTalking`). Called by
   * the router after a phrase is written, when the owner falls silent, when the last
   * transcription is written (`onState`), and when the voice is done.
   */
  const armSend = () => {
    cancelSend();
    if (!autoRef.current || !unsent.current || speaking.current) return;
    if (transcribing.current || voiceTalking.current || !loadVoicePreferences().autoSend) return;
    sendTimer.current = window.setTimeout(() => {
      sendTimer.current = null;
      unsent.current = false;
      routerRef.current?.sendNow();
      updateOwnerTalking();
    }, loadVoicePreferences().autoSendMs);
    updateOwnerTalking();
  };

  const routerRef = useRef<VoiceRouter | null>(null);
  const commandRef = useRef<(command: VoiceCommand, heard: string) => boolean>(() => false);
  if (!routerRef.current) {
    routerRef.current = new VoiceRouter({
      write: (text) => {
        handlers.current.onText(text);
        unsent.current = true;
      },
      send: () => {
        cancelSend();
        // Never while the voice speaks (the owner, 2026-11-11): it goes once the voice is done.
        if (voiceTalking.current) {
          sendWhenDone.current = true;
          showSendHold();
          return;
        }
        unsent.current = false;
        handlers.current.onSend?.();
      },
      askAside: (text) => {
        // The side thread's question is a message of its own: what was being said gives way.
        cancelSend();
        unsent.current = false;
        stopSpeaking();
        const asked = handlers.current.onAside?.(text) ?? false;
        if (asked) acknowledgeSend("answer");
        return asked;
      },
      asideRefused: () => void sayVoiceLine(ASIDE_REFUSED_LINE),
      command: (command, heard) => commandRef.current(command, heard),
      armSend: () => {
        unsent.current = true;
        armSend();
      },
      spokenSend: (text) => (loadVoicePreferences().spokenSend ? spokenSend(text) : { text, send: false }),
    });
  }

  const dictation = useRef<Dictation | null>(null);
  if (!dictation.current) {
    dictation.current = new Dictation(
      {
        onText: (text) => {
          clearError("voice:dictation");
          // Heard while the voice speaks or just after: NEVER typed and never a send (the owner,
          // 2026-11-18: the AI's spoken reply was written into the text input; a misheard echo is not
          // the voice's words, so no likeness test catches it). In hands-free a command still goes
          // through, so the owner can stop the voice over it (`heardOverTheVoice`).
          const recent = voiceTalking.current || Date.now() - voiceDoneAt.current < ECHO_AFTER_MS;
          // A send word alone types nothing: it still queues the send for when the voice is done (2026-11-17).
          const sendWordOnly = (() => {
            if (!loadVoicePreferences().spokenSend) return false;
            const spoken = spokenSend(text);
            return spoken.send && !spoken.text.trim() && !isOwnEcho(text, wordsBeingSaid());
          })();
          if (recent && !sendWordOnly) {
            const handsFree = voiceModeRef.current && autoRef.current;
            if (heardOverTheVoice(text, handsFree, wordsBeingSaid(), loadPersonalPhrases()) === "command") {
              routerRef.current?.heard(text);
              return;
            }
            const echo = isVoiceEcho(text, saidRecently(), wordsBeingSaid());
            appLog("voice.over_voice_dropped", `chars=${text.length} talking=${voiceTalking.current} mic=${!autoRef.current} echo=${echo}`);
            return;
          }
          if (voiceModeRef.current && autoRef.current) {
            routerRef.current?.heard(text);
            return;
          }
          const spoken = loadVoicePreferences().spokenSend ? spokenSend(text) : { text, send: false };
          if (spoken.text) {
            handlers.current.onText(spoken.text);
            unsent.current = true;
          }
          if (spoken.send) {
            cancelSend();
            // Not while the voice speaks, at the mic too (the owner, 2026-11-17): it goes once the
            // voice is done (the speaking listener below), and the mic keeps recording meanwhile.
            if (voiceTalking.current) {
              sendWhenDone.current = true;
              showSendHold();
              return;
            }
            unsent.current = false;
            if (!autoRef.current) dictation.current?.stop();
            handlers.current.onSend?.();
            return;
          }
          armSend();
        },
        onState: (next) => {
          setState(next);
          const wasTranscribing = transcribing.current;
          transcribing.current = next === "transcribing";
          // The last phrase is written: the pause to send starts now, not before.
          if (wasTranscribing && !transcribing.current) armSend();
          updateOwnerTalking();
        },
        onError: (message) => {
          cancelSend();
          setAuto(false);
          if (voiceModeRef.current) setVoiceError(message);
          reportError("voice:dictation", "Dictation stopped", {
            say: "Dictation stopped, so your last words may not be written. Press the microphone to start again.",
            details: message,
          });
        },
        onLevel: (level) => {
          micLevel.current = level;
        },
        onSpeaking: (now) => {
          speaking.current = now;
          // Dance music dips while the owner speaks, so "stop" is heard without shouting (speech.ts `duckMusic`).
          duckMusic(now);
          if (now) cancelSend();
          else armSend();
          updateOwnerTalking();
        },
        deaf: effectPlaying,
        commandWords: () => voiceModeRef.current && autoRef.current,
      },
      () => languageCode(dictationLanguage()),
      undefined,
      undefined,
      () => cwdRef.current,
    );
  }

  /** This chat box is on the page: a voice mode that becomes ready after it is gone must not open. */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      goodbyeRun.current += 1;
      cancelSend();
      dictation.current?.abort();
      if (voicePanelOwner === panelOwner.current) voicePanelOwner = null;
      if (voiceModeRef.current) {
        setOwnerTalking(false);
        setVoiceModeOpen(false);
        setChatMode(false);
      }
    };
  }, []);

  // Hands-free hears the room, and a spoken reply is in the room. SPEC CHANGED (the owner,
  // 2026-11-11): listening went to commands only while a reply was spoken, which threw away
  // a sentence the owner started meanwhile, and between two lines it listened normally and
  // typed the voice's own words. Now it keeps listening: what the owner says over the voice
  // is written in the chat box, the voice heard back is dropped (`isVoiceEcho`, onText
  // above), commands still work, and nothing is sent until the voice is done — its last
  // line ended, `SPEECH_TAIL_MS` plus the output's delay later, with no line in between —
  // then a spoken "send" heard meanwhile sends, or the pause starts (`armSend`). The phone
  // has no echo control to count on, so there the microphone still closes meanwhile.
  const pausedForSpeech = useRef(false);
  useEffect(() => {
    let resume: number | null = null;
    const off = subscribeSpeaking((now) => {
      if (resume !== null) window.clearTimeout(resume);
      resume = null;
      if (now) {
        // The mic alone records on and holds a spoken send (`sendWhenDone`) until the voice is done.
        if (!autoRef.current) {
          voiceTalking.current = true;
          showSendHold();
          return;
        }
        cancelSend();
        voiceTalking.current = true;
        pausedForSpeech.current = true;
        showSendHold();
        if (isWebClient()) dictation.current?.abort();
        updateOwnerTalking();
      } else if (pausedForSpeech.current || voiceTalking.current) {
        // A moment for the speaker to fall silent; a next line within it keeps the voice talking.
        resume = window.setTimeout(() => {
          resume = null;
          pausedForSpeech.current = false;
          voiceTalking.current = false;
          voiceDoneAt.current = Date.now();
          showSendHold();
          if (!autoRef.current) {
            // The mic alone: a send word heard over the voice goes now, as one said after it would.
            if (sendWhenDone.current) {
              sendWhenDone.current = false;
              showSendHold();
              unsent.current = false;
              dictation.current?.stop();
              handlers.current.onSend?.();
            }
            return;
          }
          dictation.current?.start();
          if (sendWhenDone.current) {
            sendWhenDone.current = false;
            showSendHold();
            routerRef.current?.sendNow();
          } else {
            armSend();
          }
        }, SPEECH_TAIL_MS + outputDelayMs());
      }
    });
    return () => {
      if (resume !== null) window.clearTimeout(resume);
      off();
    };
  }, []);

  const ready = voiceReady(status);
  const unavailable = unavailableText(status);
  const listening = state !== "idle";
  // Without a model the buttons still look and move like themselves; a press
  // says what is missing, in a notification card, instead of doing nothing.
  // An engine that couldn't be reached is asked again first: it may be back
  // (a restart or an update) since this box last heard (`useVoiceStatus.ts`).
  const whenReady = (go: () => void) => {
    if (ready) return go();
    const explain = (now: VoiceStatus | null) =>
      reportError("voice:unavailable", "Voice isn't available", {
        say: "Voice is not ready yet. Check that Incord is running and voice is installed, then try again.",
        details: unavailableText(now) ?? "",
      });
    if (!status?.unreachable) return explain(status);
    void recheckVoiceStatus().then((now) => (voiceReady(now) ? go() : explain(now)));
  };
  useEffect(() => {
    if (ready) clearError("voice:unavailable");
  }, [ready]);

  const startDictation = () => {
    setAuto(false);
    unsent.current = false;
    dictation.current?.start();
  };
  const toggleMic = () => {
    // Pressing to talk interrupts a reply being read out.
    stopSpeaking();
    pausedForSpeech.current = false;
    if (listening && !auto) {
      cancelSend();
      dictation.current?.stop();
    } else {
      // The press interrupted the voice: nothing is held for it now.
      voiceTalking.current = false;
      sendWhenDone.current = false;
      showSendHold();
      whenReady(startDictation);
    }
  };
  const startHandsFree = () => {
    unsent.current = false;
    setVoiceError(null);
    setAuto(true);
    setWakeCanBeHeard(true);
    dictation.current?.start();
  };
  /** Out of "stopped", back to normal listening. */
  const clearStopped = () => {
    routerRef.current!.stopped = false;
    setStopped(false);
    if (!pausedForSpeech.current) dictation.current?.setCommandsOnly(false);
  };
  /** The button: the real off switch, from normal or from stopped. Only it, or a click, turns it on again. */
  const toggleAuto = () => {
    cancelGoodbye();
    stopSpeaking();
    pausedForSpeech.current = false;
    clearStopped();
    dictation.current?.setCommandsOnly(false);
    if (auto) {
      closeMic();
      return;
    }
    // Turned on again after "bye": it comes back with the microphone.
    ownerSentAway.current = false;
    leftAfterWork.current = false;
    setAsleep(false);
    whenReady(startHandsFree);
  };
  /** The microphone really closes: only the button opens it again. */
  const closeMic = () => {
    cancelSend();
    setAuto(false);
    setOwnerTalking(false);
    setWakeCanBeHeard(false);
    dictation.current?.stop();
  };
  /**
   * "Bye" (the owner, 2026-11-04): it says so and walks off (VoiceMode.tsx), what
   * is heard meanwhile goes nowhere, and once both are over the microphone closes.
   * "Wake" or a button in that moment calls it off (`cancelGoodbye`). A closing
   * line would tell them to say "wake up" to a closed microphone, so none comes.
   */
  const goodbyeRun = useRef(0);
  const cancelGoodbye = () => {
    goodbyeRun.current += 1;
    if (autoRef.current) setWakeCanBeHeard(true);
  };
  /** "Wake" or the figure's button: it comes back, and a goodbye under way is called off. */
  const wakeCharacter = () => {
    cancelGoodbye();
    if (!stopped) clearStopped();
    ownerSentAway.current = false;
    leftAfterWork.current = false;
    setAsleep(false);
  };
  const sayGoodbye = () => {
    const run = ++goodbyeRun.current;
    setWakeCanBeHeard(false);
    setDancing(false);
    stopSpeaking();
    cancelSend();
    routerRef.current!.stop();
    dictation.current?.setCommandsOnly(true);
    sendCharacterAway();
    const walked = new Promise((resolve) => window.setTimeout(resolve, WALK_OFF_MS));
    void Promise.all([sayVoiceLine(GOODBYE_LINE), walked]).then(() => {
      if (goodbyeRun.current !== run) return;
      clearStopped();
      closeMic();
    });
  };

  /** The waves button: hands-free in the voice panel, with every reply's summary spoken. */
  const openVoiceMode = () =>
    whenReady(() => {
      // Ready only after the engine was asked again (`whenReady`), by which
      // time this box may be gone: opening then would leave voice mode's flag
      // on with no panel and no way to end it, and every reply spoken.
      if (!mounted.current) return;
      // One voice panel in the whole app: another chat box's closes first.
      if (voicePanelOwner && voicePanelOwner !== panelOwner.current) voicePanelOwner.end();
      voicePanelOwner = panelOwner.current;
      setVoiceError(null);
      setVoiceModeOpen(true, sessionId);
      setVoiceMode(true);
      // One greeting, said with the wave once the voice is ready (`voiceGreeting.ts`): the owner's
      // name, hi or welcome back, then the next task in a coding session or a conversation in chat.
      resetClipSoundTurns(greetingLine(firstName(profileSnapshot()), greetedBefore(), sessionId ? "code" : "chat"));
      // Sound may start from this tap, and the lines said as each message
      // is sent are made now, so the first one plays at once.
      unlockSpeech();
      prepareAcknowledgements();
      if (!auto) {
        stopSpeaking();
        pausedForSpeech.current = false;
        startHandsFree();
      }
    });
  const endVoiceMode = () => {
    if (voicePanelOwner === panelOwner.current) voicePanelOwner = null;
    cancelGoodbye();
    leftAfterWork.current = false;
    ownerSentAway.current = false;
    setWakeCanBeHeard(true);
    stopSpeaking();
    pausedForSpeech.current = false;
    cancelSend();
    setAuto(false);
    setOwnerTalking(false);
    routerRef.current!.stopped = false;
    routerRef.current!.setChat(false);
    setStopped(false);
    setChat(false);
    setDancing(false);
    setAsleep(false);
    dictation.current?.setCommandsOnly(false);
    dictation.current?.stop();
    micLevel.current = 0;
    setVoiceModeOpen(false);
    setChatMode(false);
    setVoiceMode(false);
    // Voice mode really ended (not a page change): the next start walks the character in again.
    markCharacterLeft();
  };

  // This chat box's entry in `voicePanelOwner`: the object stays the same,
  // its `end` is this render's.
  const panelOwner = useRef({ end: endVoiceMode });
  panelOwner.current.end = endVoiceMode;

  /** A spoken command (model/voiceCommands.ts). False: it doesn't apply now, so the words are ordinary speech. */
  commandRef.current = (command, heard) => {
    // The character's own voice coming back through the microphone is not the owner.
    if (isSpeaking() && isOwnEcho(heard, wordsBeingSaid())) return true;
    const router = routerRef.current!;
    switch (command) {
      case "sleep":
        setDancing(false);
        sendCharacterAway();
        break;
      case "wake":
        wakeCharacter();
        break;
      case "stop": {
        const phrase = normalisePhrase(heard);
        const stopDanceOnly =
          dancing && !stopped && (phrase === "stop" || phrase === "pause" || phrase === "hold on");
        if (stopDanceOnly) {
          setDancing(false);
          stopSpeaking();
          cancelSend();
          dictation.current?.setCommandsOnly(false);
          void sayVoiceLine(DANCE_STOPPED_LINE);
          return true;
        }
        setDancing(false);
        stopSpeaking();
        cancelSend();
        router.stop();
        setStopped(true);
        dictation.current?.setCommandsOnly(true);
        break;
      }
      case "start":
        setDancing(false);
        clearStopped();
        break;
      case "quiet": {
        const wasDancing = dancing;
        setDancing(false);
        stopSpeaking();
        if (!stopped) dictation.current?.setCommandsOnly(false);
        if (wasDancing) {
          void sayVoiceLine(DANCE_STOPPED_LINE);
          return true;
        }
        break;
      }
      case "approve":
      case "deny": {
        const answered = answerApprovalByVoice(command === "approve" ? "allow" : "deny");
        // A phrase the owner taught is repeated back, so a misheard word is heard to have acted.
        const echo = answered ? personalApprovalEcho(command, heard, loadPersonalPhrases()) : null;
        if (echo) void sayVoiceLine(echo);
        return answered;
      }
      case "chat":
        if (!handlers.current.onAside) {
          void sayVoiceLine(NO_ASIDE_LINE);
          return true;
        }
        setDancing(false);
        router.stopped = false;
        setStopped(false);
        dictation.current?.setCommandsOnly(false);
        cancelSend();
        router.setChat(true);
        setChat(true);
        setChatMode(true);
        break;
      case "work":
        setDancing(false);
        router.stopped = false;
        setStopped(false);
        dictation.current?.setCommandsOnly(false);
        cancelSend();
        router.setChat(false);
        setChat(false);
        setChatMode(false);
        break;
      case "dance":
        wakeCharacter();
        stopSpeaking();
        cancelSend();
        router.stopped = false;
        router.setChat(false);
        setStopped(false);
        setChat(false);
        setChatMode(false);
        setDancing(true);
        dictation.current?.setCommandsOnly(true);
        return true;
      case "end":
        endVoiceMode();
        return true;
      case "bye":
        sayGoodbye();
        return true;
    }
    const line = COMMAND_LINES[command];
    if (line) void sayVoiceLine(line);
    return true;
  };

  const micLabel = listening && !auto ? "Stop dictating" : (unavailable ?? "Dictate (say “send” or “go” to send)");
  const autoLabel = voiceMode
    ? stopped
      ? "Stopped: listening, nothing is written. End voice mode"
      : "End voice mode"
    : (unavailable ?? "Hands-free voice: talk, it sends when you pause and speaks the answer");
  // Whether a spoken send works now (model/sendLight.ts): the same hold for the mic and hands-free.
  const hold = { stopped: auto && stopped, voiceTalking: sendHold.talking, sendQueued: sendHold.queued };
  // The mic is speech-to-text alone (the owner, 2026-11-18): it lights only while IT records, never with hands-free
  // on, so the two icons never show one colour together; the AI's speaking shows on the hands-free waves.
  const micLight = sendLight({ on: listening && !auto, ...hold });
  const autoLight = sendLight({ on: auto, ...hold });
  const withLight = (label: string, light: SendLight) => (light === "off" ? label : `${label} · ${SEND_LIGHT_LABEL[light]}`);
  // The wait or queued line, from whichever control is lit: the mic while it dictates, the waves in hands-free.
  const lit = micLight !== "off" ? micLight : autoLight;
  const holdLabel = lit === "wait" || lit === "queued" ? SEND_LIGHT_LABEL[lit] : null;

  return (
    <span ref={root} className="relative flex items-center gap-0.5">
      {holdLabel ? (
        <span
          role="status"
          data-send-light-label=""
          className="pointer-events-none absolute right-full mr-2 max-w-[40vw] truncate whitespace-nowrap text-[11px] text-red-600 dark:text-red-400"
        >
          {holdLabel}
        </span>
      ) : state === "transcribing" ? (
        <span
          role="status"
          className="pointer-events-none absolute right-full mr-2 max-w-[40vw] truncate whitespace-nowrap text-[11px] text-content/45"
        >
          Writing what you said…
        </span>
      ) : null}

      <button
        type="button"
        aria-label={micLabel}
        title={withLight(micLabel, micLight)}
        aria-pressed={listening && !auto}
        data-send-light={micLight === "off" ? undefined : micLight}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={toggleMic}
        className={`relative grid size-7 shrink-0 place-items-center rounded-md transition-colors disabled:cursor-default disabled:opacity-50 ${
          listening && !auto ? "text-amber-400" : "text-content hover:bg-content/10"
        }`}
      >
        {state === "transcribing" && !auto ? (
          <LoaderCircle className={`size-4 animate-spin ${sendLightIconClass(micLight)}`} />
        ) : (
          // Listening, or the AI speaking with a send held, the glyph pulses (motion-safe: still for
          // reduced motion), in the send light's colour: green now, red while the AI speaks.
          <Mic
            className={`size-[18px] ${sendLightIconClass(micLight)} ${
              (listening && !auto) || micLight === "wait" || micLight === "queued" ? "motion-safe:animate-pulse" : ""
            }`}
            strokeWidth={2}
          />
        )}
        <SendQueuedDot light={micLight} />
      </button>

      <span ref={menuAnchor} className="flex shrink-0 items-center">
        <button
          type="button"
          aria-label={autoLabel}
          title={withLight(autoLabel, autoLight)}
          aria-pressed={voiceMode}
          data-send-light={autoLight === "off" ? undefined : autoLight}
          disabled={disabled && !voiceMode}
          onMouseDown={keepFocus}
          onClick={voiceMode ? endVoiceMode : openVoiceMode}
          className={`group relative grid h-7 w-7 place-items-center rounded-l-md transition-colors disabled:cursor-default disabled:opacity-50 ${
            auto ? "text-accent" : "text-content hover:bg-content/10"
          }`}
        >
          {/* The waves keep moving in the send light's colour: red while the AI speaks. */}
          <VoiceWaves moving={auto} className={`size-[18px] ${sendLightIconClass(autoLight)}`} />
          {stopped && auto ? <MicStoppedMark /> : null}
          <SendQueuedDot light={autoLight} />
        </button>
        <button
          type="button"
          aria-label="Hands-free options"
          title="Hands-free options"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
          className="grid h-6.5 w-4 place-items-center rounded-r-md text-content/70 transition-colors hover:bg-content/10 hover:text-content"
        >
          <ChevronDown className="size-3" strokeWidth={2} />
        </button>
      </span>

      {menuOpen ? (
        <Popover
          anchor={menuAnchor}
          side="top"
          align="end"
          gap={6}
          width={300}
          maxHeight={480}
          role="menu"
          aria-label="Hands-free options"
          onDismiss={() => setMenuOpen(false)}
          // Taller now it lists the commands: it scrolls rather than leave the window.
          className="overflow-y-auto overscroll-contain p-1"
        >
          <div className="flex items-center gap-3 px-2 py-1.5">
            <span className="min-w-0 flex-1 text-[12.5px] text-content/75">Send after a pause</span>
            <Switch label="Hands-free sends after a pause" on={prefs.autoSend} onChange={saveAutoSend} />
          </div>
          {prefs.autoSend ? (
            <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-content/45">Sends after a pause of</div>
          ) : null}
          {(prefs.autoSend ? AUTO_SEND_CHOICES : []).map((choice) => {
            const selected = Number(choice.value) === prefs.autoSendMs;
            return (
              <button
                key={choice.value}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => saveAutoSendMs(choice.value)}
                className={`flex h-8 w-full items-center rounded-lg px-2 text-left text-[12.5px] ${
                  selected ? "bg-selection text-content" : "text-content/75 hover:bg-content/5 hover:text-content"
                }`}
              >
                {choice.label}
              </button>
            );
          })}
          <div className="my-1 border-t border-stroke" />
          <div className="flex items-center gap-3 px-2 py-1.5">
            <span className="min-w-0 flex-1 text-[12.5px] text-content/75">Say “send” or “go” to send</span>
            <Switch label="Say send or go to send" on={prefs.spokenSend} onChange={saveSpokenSend} />
          </div>
          <div className="flex items-center gap-3 px-2 py-1.5">
            <span className="min-w-0 flex-1 text-[12.5px] text-content/75">Explain work live</span>
            <Switch
              label="Explain work live"
              on={prefs.liveWorkNarration}
              onChange={(on) => {
                saveLiveWorkNarration(on);
                if (!on) workNarrator.clearDisabled();
              }}
            />
          </div>
          <div className="my-1 border-t border-stroke" />
          <div role="group" aria-label="What you can say" data-voice-command-guide="">
            <div className="px-2 pt-1 text-[11px] font-medium text-content/45">What you can say</div>
            <p className="px-2 pb-1 text-[11px] leading-snug text-content/45">
              Say it on its own. Inside a sentence it goes to the agent.
            </p>
            {voiceCommandGuide().map((row) => (
              <div key={row.command} className="px-2 py-1 text-[12px] leading-snug">
                <div className="font-medium text-content/85">{row.say.map((phrase) => `“${phrase}”`).join(" or ")}</div>
                <div className="text-content/55">{row.does}</div>
              </div>
            ))}
          </div>
        </Popover>
      ) : null}

      {voiceMode ? (
        <VoiceMode
          shown={shownHere}
          anchor={root}
          dictation={state}
          muted={!auto}
          busy={busy}
          error={voiceError}
          micLevel={() => micLevel.current}
          onToggleMic={toggleAuto}
          onEnd={endVoiceMode}
          stopped={stopped}
          chat={chat}
          dancing={dancing}
          asleep={asleep}
          onSleep={sendCharacterAway}
          onWake={wakeCharacter}
        />
      ) : null}
    </span>
  );
}
