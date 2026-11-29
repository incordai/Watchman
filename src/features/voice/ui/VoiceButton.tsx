// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject, type RefObject } from "react";
import { ChevronDown, LoaderCircle, Mic } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { Switch } from "../../memory/ui/Switch";
import { isWebClient } from "../../../platform/web/mode";
import { Dictation, spokenSend, type DictationState } from "../model/dictation";
import { speechUnavailableText } from "../model/modelDownloads";
import { languageCode, type VoiceStatus } from "../model/voiceEngine";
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

const SPEECH_TAIL_MS = 1000;
const ECHO_AFTER_MS = 3000;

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

let voicePanelOwner: { end: () => void } | null = null;

export function onShownPage(el: Element | null): boolean {
  return !!el && el.isConnected && !el.closest(".hidden, [hidden]");
}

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

const prefsSnapshot = () => JSON.stringify(loadVoicePreferences());
type VoicePrefs = ReturnType<typeof loadVoicePreferences>;

function unavailableText(status: VoiceStatus | null): string | null {
  if (!status) return "Checking voice…";
  if (status.unreachable) return `Couldn't reach the Incord engine for voice: ${status.unreachable}`;
  if (!status.available)
    return "Voice needs the Incord engine's voice support, which isn't installed yet. Updating Watchman brings it.";
  if (!status.installed) return speechUnavailableText(status.download);
  return null;
}

function runWhenVoiceReady(ready: boolean, status: VoiceStatus | null, go: () => void) {
  if (ready) return go();
  const explain = (now: VoiceStatus | null) =>
    reportError("voice:unavailable", "Voice isn't available", {
      say: "Voice is not ready yet. Check that Incord is running and voice is installed, then try again.",
      details: unavailableText(now) ?? "",
    });
  if (!status?.unreachable) return explain(status);
  void recheckVoiceStatus().then((now) => (voiceReady(now) ? go() : explain(now)));
}

function isSendWordOnly(text: string): boolean {
  if (!loadVoicePreferences().spokenSend) return false;
  const spoken = spokenSend(text);
  return spoken.send && !spoken.text.trim() && !isOwnEcho(text, wordsBeingSaid());
}

type VoiceHandlers = {
  onText: (text: string) => void;
  onSend?: () => void;
  onAside?: (text: string) => boolean;
};

type DictationFlowDeps = {
  handlers: MutableRefObject<VoiceHandlers>;
  routerRef: MutableRefObject<VoiceRouter | null>;
  dictationRef: MutableRefObject<Dictation | null>;
  voiceModeRef: MutableRefObject<boolean>;
  autoRef: MutableRefObject<boolean>;
  unsent: MutableRefObject<boolean>;
  speaking: MutableRefObject<boolean>;
  transcribing: MutableRefObject<boolean>;
  voiceTalking: MutableRefObject<boolean>;
  sendWhenDone: MutableRefObject<boolean>;
  voiceDoneAt: MutableRefObject<number>;
  pausedForSpeech: MutableRefObject<boolean>;
  micLevel: MutableRefObject<number>;
  cwdRef: MutableRefObject<string>;
  showSendHold: () => void;
  cancelSend: () => void;
  armSend: () => void;
  updateOwnerTalking: () => void;
  setState: (next: DictationState) => void;
  setAuto: (next: boolean) => void;
  setVoiceError: (message: string | null) => void;
};

function handleDictationText(text: string, deps: DictationFlowDeps) {
  clearError("voice:dictation");
  const recent = deps.voiceTalking.current || Date.now() - deps.voiceDoneAt.current < ECHO_AFTER_MS;
  if (recent && !isSendWordOnly(text)) {
    const handsFree = deps.voiceModeRef.current && deps.autoRef.current;
    if (heardOverTheVoice(text, handsFree, wordsBeingSaid(), loadPersonalPhrases()) === "command") {
      deps.routerRef.current?.heard(text);
      return;
    }
    const echo = isVoiceEcho(text, saidRecently(), wordsBeingSaid());
    appLog("voice.over_voice_dropped", `chars=${text.length} talking=${deps.voiceTalking.current} mic=${!deps.autoRef.current} echo=${echo}`);
    return;
  }
  if (deps.voiceModeRef.current && deps.autoRef.current) {
    deps.routerRef.current?.heard(text);
    return;
  }
  const spoken = loadVoicePreferences().spokenSend ? spokenSend(text) : { text, send: false };
  if (spoken.text) {
    deps.handlers.current.onText(spoken.text);
    deps.unsent.current = true;
  }
  if (spoken.send) {
    deps.cancelSend();
    if (deps.voiceTalking.current) {
      deps.sendWhenDone.current = true;
      deps.showSendHold();
      return;
    }
    deps.unsent.current = false;
    if (!deps.autoRef.current) deps.dictationRef.current?.stop();
    deps.handlers.current.onSend?.();
    return;
  }
  deps.armSend();
}

function createVoiceDictation(deps: DictationFlowDeps): Dictation {
  return new Dictation(
    {
      onText: (text) => handleDictationText(text, deps),
      onState: (next) => {
        deps.setState(next);
        const wasTranscribing = deps.transcribing.current;
        deps.transcribing.current = next === "transcribing";
        if (wasTranscribing && !deps.transcribing.current) deps.armSend();
        deps.updateOwnerTalking();
      },
      onError: (message) => {
        deps.cancelSend();
        deps.setAuto(false);
        if (deps.voiceModeRef.current) deps.setVoiceError(message);
        reportError("voice:dictation", "Dictation stopped", {
          say: "Dictation stopped, so your last words may not be written. Press the microphone to start again.",
          details: message,
        });
      },
      onLevel: (level) => {
        deps.micLevel.current = level;
      },
      onSpeaking: (now) => {
        deps.speaking.current = now;
        duckMusic(now);
        if (now) deps.cancelSend();
        else deps.armSend();
        deps.updateOwnerTalking();
      },
      deaf: effectPlaying,
      commandWords: () => deps.voiceModeRef.current && deps.autoRef.current,
    },
    () => languageCode(dictationLanguage()),
    undefined,
    undefined,
    () => deps.cwdRef.current,
  );
}

function createVoiceRouterInstance(
  deps: DictationFlowDeps,
  commandRef: MutableRefObject<(command: VoiceCommand, heard: string) => boolean>,
): VoiceRouter {
  return new VoiceRouter({
    write: (text) => {
      deps.handlers.current.onText(text);
      deps.unsent.current = true;
    },
    send: () => {
      deps.cancelSend();
      if (deps.voiceTalking.current) {
        deps.sendWhenDone.current = true;
        deps.showSendHold();
        return;
      }
      deps.unsent.current = false;
      deps.handlers.current.onSend?.();
    },
    askAside: (text) => {
      deps.cancelSend();
      deps.unsent.current = false;
      stopSpeaking();
      const asked = deps.handlers.current.onAside?.(text) ?? false;
      if (asked) acknowledgeSend("answer");
      return asked;
    },
    asideRefused: () => void sayVoiceLine(ASIDE_REFUSED_LINE),
    command: (command, heard) => commandRef.current(command, heard),
    armSend: () => {
      deps.unsent.current = true;
      deps.armSend();
    },
    spokenSend: (text) => (loadVoicePreferences().spokenSend ? spokenSend(text) : { text, send: false }),
  });
}

function handleSpeakingFinished(deps: DictationFlowDeps) {
  deps.pausedForSpeech.current = false;
  deps.voiceTalking.current = false;
  deps.voiceDoneAt.current = Date.now();
  deps.showSendHold();
  if (!deps.autoRef.current) {
    if (deps.sendWhenDone.current) {
      deps.sendWhenDone.current = false;
      deps.showSendHold();
      deps.unsent.current = false;
      deps.dictationRef.current?.stop();
      deps.handlers.current.onSend?.();
    }
    return;
  }
  deps.dictationRef.current?.start();
  if (deps.sendWhenDone.current) {
    deps.sendWhenDone.current = false;
    deps.showSendHold();
    deps.routerRef.current?.sendNow();
  } else {
    deps.armSend();
  }
}

function useSpeakingHoldSubscription(deps: DictationFlowDeps) {
  useEffect(() => {
    let resume: number | null = null;
    const off = subscribeSpeaking((now) => {
      if (resume !== null) window.clearTimeout(resume);
      resume = null;
      if (now) {
        if (!deps.autoRef.current) {
          deps.voiceTalking.current = true;
          deps.showSendHold();
          return;
        }
        deps.cancelSend();
        deps.voiceTalking.current = true;
        deps.pausedForSpeech.current = true;
        deps.showSendHold();
        if (isWebClient()) deps.dictationRef.current?.abort();
        deps.updateOwnerTalking();
      } else if (deps.pausedForSpeech.current || deps.voiceTalking.current) {
        resume = window.setTimeout(() => {
          resume = null;
          handleSpeakingFinished(deps);
        }, SPEECH_TAIL_MS + outputDelayMs());
      }
    });
    return () => {
      if (resume !== null) window.clearTimeout(resume);
      off();
    };
  }, []);
}

function useCharacterSleepState(voiceModeRef: MutableRefObject<boolean>, busy: boolean) {
  const [asleep, setAsleep] = useState(false);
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

  const sendCharacterAway = () => {
    ownerSentAway.current = true;
    leftAfterWork.current = false;
    setAsleep(true);
  };
  const resetCharacterAway = () => {
    ownerSentAway.current = false;
    leftAfterWork.current = false;
    setAsleep(false);
  };
  return { asleep, sendCharacterAway, resetCharacterAway };
}

type CommandContext = {
  router: VoiceRouter;
  dictation: Dictation | null;
  handlers: VoiceHandlers;
  dancing: boolean;
  stopped: boolean;
  setDancing: (next: boolean) => void;
  setStopped: (next: boolean) => void;
  setChat: (next: boolean) => void;
  cancelSend: () => void;
  clearStopped: () => void;
  sendCharacterAway: () => void;
  wakeCharacter: () => void;
  endVoiceMode: () => void;
  sayGoodbye: () => void;
};

function handleStopOrQuietCommand(command: "stop" | "quiet", heard: string, ctx: CommandContext): boolean {
  if (command === "quiet") {
    const wasDancing = ctx.dancing;
    ctx.setDancing(false);
    stopSpeaking();
    if (!ctx.stopped) ctx.dictation?.setCommandsOnly(false);
    if (wasDancing) void sayVoiceLine(DANCE_STOPPED_LINE);
    return true;
  }
  const phrase = normalisePhrase(heard);
  const stopDanceOnly =
    ctx.dancing && !ctx.stopped && (phrase === "stop" || phrase === "pause" || phrase === "hold on");
  ctx.setDancing(false);
  stopSpeaking();
  ctx.cancelSend();
  if (stopDanceOnly) {
    ctx.dictation?.setCommandsOnly(false);
    void sayVoiceLine(DANCE_STOPPED_LINE);
    return true;
  }
  ctx.router.stop();
  ctx.setStopped(true);
  ctx.dictation?.setCommandsOnly(true);
  void sayVoiceLine(COMMAND_LINES.stop!);
  return true;
}

function switchSessionChatMode(chatOn: boolean, ctx: CommandContext) {
  if (chatOn && !ctx.handlers.onAside) {
    void sayVoiceLine(NO_ASIDE_LINE);
    return;
  }
  ctx.setDancing(false);
  ctx.router.stopped = false;
  ctx.setStopped(false);
  ctx.dictation?.setCommandsOnly(false);
  ctx.cancelSend();
  ctx.router.setChat(chatOn);
  ctx.setChat(chatOn);
  setChatMode(chatOn);
  const line = COMMAND_LINES[chatOn ? "chat" : "work"];
  if (line) void sayVoiceLine(line);
}

function startDanceCommand(ctx: CommandContext) {
  ctx.wakeCharacter();
  stopSpeaking();
  ctx.cancelSend();
  ctx.router.stopped = false;
  ctx.router.setChat(false);
  ctx.setStopped(false);
  ctx.setChat(false);
  setChatMode(false);
  ctx.setDancing(true);
  ctx.dictation?.setCommandsOnly(true);
}

function handleVoiceButtonCommand(command: VoiceCommand, heard: string, ctx: CommandContext): boolean {
  if (isSpeaking() && isOwnEcho(heard, wordsBeingSaid())) return true;
  if (command === "stop" || command === "quiet") return handleStopOrQuietCommand(command, heard, ctx);
  if (command === "approve" || command === "deny") {
    const answered = answerApprovalByVoice(command === "approve" ? "allow" : "deny");
    const echo = answered ? personalApprovalEcho(command, heard, loadPersonalPhrases()) : null;
    if (echo) void sayVoiceLine(echo);
    return answered;
  }
  if (command === "chat" || command === "work") {
    switchSessionChatMode(command === "chat", ctx);
    return true;
  }
  if (command === "dance") {
    startDanceCommand(ctx);
    return true;
  }
  if (command === "end") {
    ctx.endVoiceMode();
    return true;
  }
  if (command === "bye") {
    ctx.sayGoodbye();
    return true;
  }
  if (command === "sleep") {
    ctx.setDancing(false);
    ctx.sendCharacterAway();
  } else if (command === "wake") {
    ctx.wakeCharacter();
  } else if (command === "start") {
    ctx.setDancing(false);
    ctx.clearStopped();
  }
  const line = COMMAND_LINES[command];
  if (line) void sayVoiceLine(line);
  return true;
}

function VoiceHandsFreePopover({
  anchor,
  prefs,
  onDismiss,
}: {
  anchor: RefObject<HTMLSpanElement | null>;
  prefs: VoicePrefs;
  onDismiss: () => void;
}) {
  return (
    <Popover
      anchor={anchor}
      side="top"
      align="end"
      gap={6}
      width={300}
      maxHeight={480}
      role="menu"
      aria-label="Hands-free options"
      onDismiss={onDismiss}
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
  );
}

type VoiceButtonTriggersProps = {
  state: DictationState;
  listening: boolean;
  auto: boolean;
  voiceMode: boolean;
  stopped: boolean;
  disabled: boolean;
  unavailable: string | null;
  sendHold: { talking: boolean; queued: boolean };
  menuOpen: boolean;
  menuAnchor: RefObject<HTMLSpanElement | null>;
  onToggleMic: () => void;
  onToggleVoiceMode: () => void;
  onToggleMenu: () => void;
};

function VoiceHoldStatus({ holdLabel, transcribing }: { holdLabel: string | null; transcribing: boolean }) {
  if (holdLabel) {
    return (
      <span
        role="status"
        data-send-light-label=""
        className="pointer-events-none absolute right-full mr-2 max-w-[40vw] truncate whitespace-nowrap text-[11px] text-red-600 dark:text-red-400"
      >
        {holdLabel}
      </span>
    );
  }
  if (!transcribing) return null;
  return (
    <span
      role="status"
      className="pointer-events-none absolute right-full mr-2 max-w-[40vw] truncate whitespace-nowrap text-[11px] text-content/45"
    >
      Writing what you said…
    </span>
  );
}

function withSendLight(label: string, light: SendLight): string {
  return light === "off" ? label : `${label} · ${SEND_LIGHT_LABEL[light]}`;
}

function VoiceMicButton({
  micActive,
  transcribing,
  micLabel,
  micLight,
  disabled,
  onToggleMic,
}: {
  micActive: boolean;
  transcribing: boolean;
  micLabel: string;
  micLight: SendLight;
  disabled: boolean;
  onToggleMic: () => void;
}) {
  const micPulse = micActive || micLight === "wait" || micLight === "queued";
  return (
    <button
      type="button"
      aria-label={micLabel}
      title={withSendLight(micLabel, micLight)}
      aria-pressed={micActive}
      data-send-light={micLight === "off" ? undefined : micLight}
      disabled={disabled}
      onMouseDown={keepFocus}
      onClick={onToggleMic}
      className={`relative grid size-7 shrink-0 place-items-center rounded-md transition-colors disabled:cursor-default disabled:opacity-50 ${
        micActive ? "text-amber-400" : "text-content hover:bg-content/10"
      }`}
    >
      {transcribing ? (
        <LoaderCircle className={`size-4 animate-spin ${sendLightIconClass(micLight)}`} />
      ) : (
        <Mic
          className={`size-[18px] ${sendLightIconClass(micLight)} ${micPulse ? "motion-safe:animate-pulse" : ""}`}
          strokeWidth={2}
        />
      )}
      <SendQueuedDot light={micLight} />
    </button>
  );
}

function VoiceButtonTriggers(props: VoiceButtonTriggersProps) {
  const {
    state, listening, auto, voiceMode, stopped, disabled, unavailable, sendHold,
    menuOpen, menuAnchor, onToggleMic, onToggleVoiceMode, onToggleMenu,
  } = props;
  const micActive = listening && !auto;
  const micLabel = micActive ? "Stop dictating" : (unavailable ?? "Dictate (say “send” or “go” to send)");
  const autoLabel = voiceMode
    ? stopped
      ? "Stopped: listening, nothing is written. End voice mode"
      : "End voice mode"
    : (unavailable ?? "Hands-free voice: talk, it sends when you pause and speaks the answer");
  const hold = { stopped: auto && stopped, voiceTalking: sendHold.talking, sendQueued: sendHold.queued };
  const micLight = sendLight({ on: micActive, ...hold });
  const autoLight = sendLight({ on: auto, ...hold });
  const lit = micLight !== "off" ? micLight : autoLight;
  const holdLabel = lit === "wait" || lit === "queued" ? SEND_LIGHT_LABEL[lit] : null;

  return (
    <>
      <VoiceHoldStatus holdLabel={holdLabel} transcribing={state === "transcribing"} />
      <VoiceMicButton
        micActive={micActive}
        transcribing={state === "transcribing" && !auto}
        micLabel={micLabel}
        micLight={micLight}
        disabled={disabled}
        onToggleMic={onToggleMic}
      />
      <span ref={menuAnchor} className="flex shrink-0 items-center">
        <button
          type="button"
          aria-label={autoLabel}
          title={withSendLight(autoLabel, autoLight)}
          aria-pressed={voiceMode}
          data-send-light={autoLight === "off" ? undefined : autoLight}
          disabled={disabled && !voiceMode}
          onMouseDown={keepFocus}
          onClick={onToggleVoiceMode}
          className={`group relative grid h-7 w-7 place-items-center rounded-l-md transition-colors disabled:cursor-default disabled:opacity-50 ${
            auto ? "text-accent" : "text-content hover:bg-content/10"
          }`}
        >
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
          onClick={onToggleMenu}
          className="grid h-6.5 w-4 place-items-center rounded-r-md text-content/70 transition-colors hover:bg-content/10 hover:text-content"
        >
          <ChevronDown className="size-3" strokeWidth={2} />
        </button>
      </span>
    </>
  );
}

function useVoiceSendHold(
  routerRef: MutableRefObject<VoiceRouter | null>,
  voiceModeRef: MutableRefObject<boolean>,
  autoRef: MutableRefObject<boolean>,
) {
  const sendTimer = useRef<number | null>(null);
  const unsent = useRef(false);
  const speaking = useRef(false);
  const transcribing = useRef(false);
  const voiceTalking = useRef(false);
  const sendWhenDone = useRef(false);
  const voiceDoneAt = useRef(0);
  const pausedForSpeech = useRef(false);
  const [sendHold, setSendHold] = useState({ talking: false, queued: false });
  const showSendHold = () => setSendHold({ talking: voiceTalking.current, queued: sendWhenDone.current });

  const updateOwnerTalking = () => {
    const handsFree = autoRef.current && voiceModeRef.current && !routerRef.current?.stopped;
    setOwnerTalking(!!handsFree && (speaking.current || transcribing.current || sendTimer.current !== null));
  };
  const cancelSend = () => {
    if (sendTimer.current !== null) window.clearTimeout(sendTimer.current);
    sendTimer.current = null;
    updateOwnerTalking();
  };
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

  return {
    unsent, speaking, transcribing, voiceTalking, sendWhenDone, voiceDoneAt, pausedForSpeech,
    sendHold, showSendHold, updateOwnerTalking, cancelSend, armSend,
  };
}

type VoiceModeControllerOpts = {
  ready: boolean;
  status: VoiceStatus | null;
  listening: boolean;
  auto: boolean;
  stopped: boolean;
  sessionId?: string;
  autoRef: MutableRefObject<boolean>;
  voiceModeRef: MutableRefObject<boolean>;
  routerRef: MutableRefObject<VoiceRouter | null>;
  dictationRef: MutableRefObject<Dictation | null>;
  micLevel: MutableRefObject<number>;
  hold: ReturnType<typeof useVoiceSendHold>;
  setAuto: (next: boolean) => void;
  setVoiceMode: (next: boolean) => void;
  setVoiceError: (message: string | null) => void;
  setStopped: (next: boolean) => void;
  setChat: (next: boolean) => void;
  setDancing: (next: boolean) => void;
  sendCharacterAway: () => void;
  resetCharacterAway: () => void;
};

function openVoicePanelSession(
  opts: VoiceModeControllerOpts,
  panelOwner: MutableRefObject<{ end: () => void }>,
  startHandsFree: () => void,
) {
  if (voicePanelOwner && voicePanelOwner !== panelOwner.current) voicePanelOwner.end();
  voicePanelOwner = panelOwner.current;
  opts.setVoiceError(null);
  setVoiceModeOpen(true, opts.sessionId);
  opts.setVoiceMode(true);
  resetClipSoundTurns(greetingLine(firstName(profileSnapshot()), greetedBefore(), opts.sessionId ? "code" : "chat"));
  unlockSpeech();
  prepareAcknowledgements();
  if (!opts.auto) {
    stopSpeaking();
    opts.hold.pausedForSpeech.current = false;
    startHandsFree();
  }
}

function closeVoicePanelSession(
  opts: VoiceModeControllerOpts,
  panelOwner: MutableRefObject<{ end: () => void }>,
  cancelGoodbye: () => void,
) {
  if (voicePanelOwner === panelOwner.current) voicePanelOwner = null;
  cancelGoodbye();
  opts.resetCharacterAway();
  setWakeCanBeHeard(true);
  stopSpeaking();
  opts.hold.pausedForSpeech.current = false;
  opts.hold.cancelSend();
  opts.setAuto(false);
  setOwnerTalking(false);
  opts.routerRef.current!.stopped = false;
  opts.routerRef.current!.setChat(false);
  opts.setStopped(false);
  opts.setChat(false);
  opts.setDancing(false);
  opts.dictationRef.current?.setCommandsOnly(false);
  opts.dictationRef.current?.stop();
  opts.micLevel.current = 0;
  setVoiceModeOpen(false);
  setChatMode(false);
  opts.setVoiceMode(false);
  markCharacterLeft();
}

function runVoiceGoodbyeSequence(
  opts: VoiceModeControllerOpts,
  goodbyeRun: MutableRefObject<number>,
  clearStopped: () => void,
  closeMic: () => void,
) {
  const run = ++goodbyeRun.current;
  setWakeCanBeHeard(false);
  opts.setDancing(false);
  stopSpeaking();
  opts.hold.cancelSend();
  opts.routerRef.current!.stop();
  opts.dictationRef.current?.setCommandsOnly(true);
  opts.sendCharacterAway();
  const walked = new Promise((resolve) => window.setTimeout(resolve, WALK_OFF_MS));
  void Promise.all([sayVoiceLine(GOODBYE_LINE), walked]).then(() => {
    if (goodbyeRun.current !== run) return;
    clearStopped();
    closeMic();
  });
}

function useVoiceModeController(opts: VoiceModeControllerOpts) {
  const mounted = useRef(true);
  const goodbyeRun = useRef(0);
  const panelOwner = useRef({ end: () => {} });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      goodbyeRun.current += 1;
      opts.hold.cancelSend();
      opts.dictationRef.current?.abort();
      if (voicePanelOwner === panelOwner.current) voicePanelOwner = null;
      if (opts.voiceModeRef.current) {
        setOwnerTalking(false);
        setVoiceModeOpen(false);
        setChatMode(false);
      }
    };
  }, []);

  const whenReady = (go: () => void) => runWhenVoiceReady(opts.ready, opts.status, go);
  const cancelGoodbye = () => {
    goodbyeRun.current += 1;
    if (opts.autoRef.current) setWakeCanBeHeard(true);
  };
  const closeMic = () => {
    opts.hold.cancelSend();
    opts.setAuto(false);
    setOwnerTalking(false);
    setWakeCanBeHeard(false);
    opts.dictationRef.current?.stop();
  };
  const clearStopped = () => {
    opts.routerRef.current!.stopped = false;
    opts.setStopped(false);
    if (!opts.hold.pausedForSpeech.current) opts.dictationRef.current?.setCommandsOnly(false);
  };
  const startHandsFree = () => {
    opts.hold.unsent.current = false;
    opts.setVoiceError(null);
    opts.setAuto(true);
    setWakeCanBeHeard(true);
    opts.dictationRef.current?.start();
  };
  const wakeCharacter = () => {
    cancelGoodbye();
    if (!opts.stopped) clearStopped();
    opts.resetCharacterAway();
  };
  const sayGoodbye = () => runVoiceGoodbyeSequence(opts, goodbyeRun, clearStopped, closeMic);
  const toggleMic = () => {
    stopSpeaking();
    opts.hold.pausedForSpeech.current = false;
    if (opts.listening && !opts.auto) {
      opts.hold.cancelSend();
      opts.dictationRef.current?.stop();
      return;
    }
    opts.hold.voiceTalking.current = false;
    opts.hold.sendWhenDone.current = false;
    opts.hold.showSendHold();
    whenReady(() => {
      opts.setAuto(false);
      opts.hold.unsent.current = false;
      opts.dictationRef.current?.start();
    });
  };
  const toggleAuto = () => {
    cancelGoodbye();
    stopSpeaking();
    opts.hold.pausedForSpeech.current = false;
    clearStopped();
    opts.dictationRef.current?.setCommandsOnly(false);
    if (opts.auto) return closeMic();
    opts.resetCharacterAway();
    whenReady(startHandsFree);
  };
  const openVoiceMode = () =>
    whenReady(() => {
      if (mounted.current) openVoicePanelSession(opts, panelOwner, startHandsFree);
    });
  const endVoiceMode = () => closeVoicePanelSession(opts, panelOwner, cancelGoodbye);
  panelOwner.current.end = endVoiceMode;

  return { clearStopped, wakeCharacter, sayGoodbye, toggleMic, toggleAuto, openVoiceMode, endVoiceMode };
}

type VoiceButtonProps = {
  onText: (text: string) => void;
  onSend?: () => void;
  onAside?: (text: string) => boolean;
  disabled?: boolean;
  sessionId?: string;
  busy?: boolean;
  cwd?: string;
};

function useVoicePipeline({
  cwd,
  auto,
  voiceModeRef,
  handlers,
  setState,
  setAuto,
  setVoiceError,
}: {
  cwd: string;
  auto: boolean;
  voiceModeRef: MutableRefObject<boolean>;
  handlers: MutableRefObject<VoiceHandlers>;
  setState: (next: DictationState) => void;
  setAuto: (next: boolean) => void;
  setVoiceError: (message: string | null) => void;
}) {
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const autoRef = useRef(false);
  autoRef.current = auto;
  const micLevel = useRef(0);
  const routerRef = useRef<VoiceRouter | null>(null);
  const dictationRef = useRef<Dictation | null>(null);
  const commandRef = useRef<(command: VoiceCommand, heard: string) => boolean>(() => false);
  const hold = useVoiceSendHold(routerRef, voiceModeRef, autoRef);
  const flowDeps: DictationFlowDeps = {
    handlers, routerRef, dictationRef, voiceModeRef, autoRef, micLevel, cwdRef,
    ...hold, setState, setAuto, setVoiceError,
  };
  if (!routerRef.current) routerRef.current = createVoiceRouterInstance(flowDeps, commandRef);
  if (!dictationRef.current) dictationRef.current = createVoiceDictation(flowDeps);
  useSpeakingHoldSubscription(flowDeps);
  return { autoRef, micLevel, routerRef, dictationRef, commandRef, hold };
}

export function VoiceButton(props: VoiceButtonProps) {
  const { onText, onSend, onAside, disabled = false, busy = false, sessionId, cwd = "" } = props;
  const status = useVoiceStatus();
  const prefs = JSON.parse(useSyncExternalStore(subscribeVoicePreferences, prefsSnapshot, prefsSnapshot)) as VoicePrefs;
  const [state, setState] = useState<DictationState>("idle");
  const [auto, setAuto] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLSpanElement>(null);
  const [voiceMode, setVoiceMode] = useState(false);
  const root = useRef<HTMLSpanElement | null>(null);
  const shownHere = useOnShownPage(root, voiceMode);
  const voiceModeRef = useRef(false);
  voiceModeRef.current = voiceMode;
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [chat, setChat] = useState(false);
  const [dancing, setDancing] = useState(false);

  const { asleep, sendCharacterAway, resetCharacterAway } = useCharacterSleepState(voiceModeRef, busy);
  const handlers = useRef<VoiceHandlers>({ onText, onSend, onAside });
  handlers.current = { onText, onSend, onAside };
  const pipe = useVoicePipeline({ cwd, auto, voiceModeRef, handlers, setState, setAuto, setVoiceError });

  const ready = voiceReady(status);
  const listening = state !== "idle";
  useEffect(() => {
    if (ready) clearError("voice:unavailable");
  }, [ready]);

  const ctrl = useVoiceModeController({
    ready, status, listening, auto, stopped, sessionId, voiceModeRef, ...pipe,
    setAuto, setVoiceMode, setVoiceError, setStopped, setChat, setDancing,
    sendCharacterAway, resetCharacterAway,
  });

  pipe.commandRef.current = (command, heard) =>
    handleVoiceButtonCommand(command, heard, {
      router: pipe.routerRef.current!,
      dictation: pipe.dictationRef.current,
      handlers: handlers.current,
      dancing, stopped, setDancing, setStopped, setChat,
      cancelSend: pipe.hold.cancelSend,
      clearStopped: ctrl.clearStopped,
      sendCharacterAway,
      wakeCharacter: ctrl.wakeCharacter,
      endVoiceMode: ctrl.endVoiceMode,
      sayGoodbye: ctrl.sayGoodbye,
    });

  return (
    <span ref={root} className="relative flex items-center gap-0.5">
      <VoiceButtonTriggers
        state={state}
        listening={listening}
        auto={auto}
        voiceMode={voiceMode}
        stopped={stopped}
        disabled={disabled}
        unavailable={unavailableText(status)}
        sendHold={pipe.hold.sendHold}
        menuOpen={menuOpen}
        menuAnchor={menuAnchor}
        onToggleMic={ctrl.toggleMic}
        onToggleVoiceMode={voiceMode ? ctrl.endVoiceMode : ctrl.openVoiceMode}
        onToggleMenu={() => setMenuOpen((open) => !open)}
      />
      {menuOpen ? <VoiceHandsFreePopover anchor={menuAnchor} prefs={prefs} onDismiss={() => setMenuOpen(false)} /> : null}
      {voiceMode ? (
        <VoiceMode
          shown={shownHere}
          anchor={root}
          dictation={state}
          muted={!auto}
          busy={busy}
          error={voiceError}
          micLevel={() => pipe.micLevel.current}
          onToggleMic={ctrl.toggleAuto}
          onEnd={ctrl.endVoiceMode}
          stopped={stopped}
          chat={chat}
          dancing={dancing}
          asleep={asleep}
          onSleep={sendCharacterAway}
          onWake={ctrl.wakeCharacter}
        />
      ) : null}
    </span>
  );
}
