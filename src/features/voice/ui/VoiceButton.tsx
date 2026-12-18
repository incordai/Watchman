// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject, type RefObject } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { ChevronDown, LoaderCircle, Mic } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { Switch } from "../../memory/ui/Switch";
import { isWebClient } from "../../../platform/web/mode";
import { windowIsServing } from "../../../platform/tauri/serving";
import { Dictation, openMicrophone, spokenSend, type DictationState, type OpenCapture } from "../model/dictation";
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
import { setOwnerTalking, sayVoiceLine, speechQueue } from "../model/speechQueue";
import {
  activeVoiceSurface,
  CHAT_VOICE_SCOPE,
  isConversationSurface,
  isVoiceSurfaceManaged,
  OTHER_VOICE_SCOPE,
  sessionVoiceScope,
  subscribeActiveVoiceSurface,
  type ActiveVoiceSurface,
  type VoiceScope,
} from "../model/voiceSurface";
import {
  hasLiveDecodedAudioSource,
  isUmaLiveActive,
  notifyUmaLiveVoiceState,
  openUmaLiveDecodedAudio,
  registerChatVoiceControls,
  subscribeUmaLiveActive,
} from "../../live/model/umaLiveVoiceBridge";
import { WALK_OFF_MS } from "../model/gestures";
import { answerApprovalByVoice, setChatMode, setWakeCanBeHeard, subscribeWorkDone } from "../model/turnSpeech";
import { extractBtwVoicePrefix, isOwnEcho, matchVoiceCommand, normalisePhrase, personalApprovalEcho, voiceCommandGuide, type VoiceCommand } from "../model/voiceCommands";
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
  saveHaruVoiceFilter,
  saveLiveWorkNarration,
  saveNoiseSuppression,
  saveSpokenSend,
  saveWakeWordEnabled,
  subscribeVoicePreferences,
} from "../model/voicePreferences";
import {
  assessSemanticEndOfTurn,
  evaluateVoiceInputForAutoSend,
  isInvalidAmbientUtterance,
  recordUserVoiceContext,
} from "../model/haruVoiceFilter";
import {
  loadWakeIdentity,
  matchWakeWord,
  subscribeWakeIdentity,
  WakeWordListener,
  type WakeWordMatch,
} from "../model/wakeWord";
import { workNarrator } from "../model/workNarration";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { heardOverTheVoice, isFillerOnly, isVoiceEcho } from "../model/voiceEcho";
import {
  beginDuplexTurn,
  consumeInterruptedCorrection,
  installDuplexTakeoverListeners,
  interruptDuplexTurn,
  isIncuActivelyDriving,
  onDuplexInterrupt,
  recordTurnSpokenSnippet,
} from "../model/duplexTurnFence";
import { isComputerUseRequest, tryFastIncuPlan } from "../../chat/model/incuClient";
import { isWatchmanOperatorVoiceCommand } from "../../agent-app/model/watchmanOperatorBridge";
import {
  applyGestureToggleVoice,
  closeSpatialHud,
  extractPostOpenSpatialCommands,
  isGestureToggleVoicePhrase,
  isMinimizeAppVoicePhrase,
  isRunningInSpatialHudWindow,
  isSpatialHudOpen,
  isSpatialHudOpenVoicePhrase,
  matchGestureToggleVoicePhrase,
  openSpatialHud,
  SPATIAL_HUD_VOICE_EVENT,
  subscribeSpatialHudUiState,
  tryHandleSpatialHudVoice,
  WATCHMAN_MINIBAR_VOICE_TEXT_EVENT,
  WATCHMAN_WAKE_VOICE_MODE_EVENT,
} from "../../spatial/model/spatialHudCatalog";
import { goToBar } from "../../minibar/model/minibar";
import {
  getSpatialTourState,
  isSpatialTourStartPhrase,
  tryHandleSpatialTourVoice,
} from "../../spatial/model/spatialVoiceTour";
import { prewarmQueuedTurn } from "../../chat/model/haruQueuePrewarm";
import { greetedBefore, greetingLine } from "../model/voiceGreeting";
import { firstName } from "../model/acknowledgements";
import { profileSnapshot } from "../../profile/model/userProfile";
import { appLog } from "../../../shared/appLog";
import { recheckVoiceStatus, useVoiceStatus, voiceReady } from "./useVoiceStatus";
import { VoiceWaves } from "./VoiceWaves";

const SPEECH_TAIL_MS = 350;
const ECHO_AFTER_MS = 1200;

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

type VoiceSurfaceParticipant = {
  panelOwner: { end: () => void };
  scope: () => VoiceScope | null;
  isShown: () => boolean;
  isListening: () => boolean;
  isReady: () => boolean;
  openFromWake: (remainder: string) => void;
  ensureForSpatial: (hudOpening?: boolean) => void;
  adopt: (muted: boolean) => void;
  yieldToTransfer: () => void;
  pauseForOtherPage: () => void;
  resumeOnPage: (muted: boolean) => void;
};

/**
 * Hands-free follow state across pages (Chat <-> Station, and paused on any other page):
 * stays true while the owner has hands-free enabled, and clears only when they explicitly
 * end voice mode (or the owning composer unmounts in an unmanaged standalone view).
 */
let handsFreeFollow: { active: boolean; muted: boolean } = { active: false, muted: false };
const voiceParticipants = new Set<VoiceSurfaceParticipant>();
let standbyWakeListener: WakeWordListener | null = null;

function pickWakeTargetParticipant(): VoiceSurfaceParticipant | null {
  const surface = activeVoiceSurface();
  const bySurface = surface ? findParticipantForSurface(surface) : null;
  if (bySurface && bySurface.isShown()) return bySurface;
  for (const participant of voiceParticipants) {
    if (participant.isShown()) return participant;
  }
  return bySurface ?? [...voiceParticipants][0] ?? null;
}

function handleStandbyWake(match: WakeWordMatch): void {
  const target = pickWakeTargetParticipant();
  if (!target) return;
  const rem = match.remainder.trim();
  // "Open items" / "Open menu" / "Show menu" / "Brief me" spoken in standby:
  // turn ON default Voice Mode (so the 3D Blob sits on the minimized bar listening),
  // minimize Watchman onto the bar, and open the transparent desktop Air Menu!
  if (isGestureToggleVoicePhrase(rem)) {
    const mode = matchGestureToggleVoicePhrase(rem);
    if (mode) applyGestureToggleVoice(mode);
    return;
  }
  if (isMinimizeAppVoicePhrase(rem)) {
    appLog("voice.minimize_app_standby", rem);
    closeSpatialHud();
    if (!isWebClient()) void goToBar().catch(() => undefined);
    return;
  }
  if (isSpatialTourStartPhrase(rem) || isSpatialHudOpenVoicePhrase(rem)) {
    openSpatialHud(null);
    if (isSpatialTourStartPhrase(rem) && !isWebClient()) {
      window.setTimeout(() => {
        void emit(SPATIAL_HUD_VOICE_EVENT, { startTour: true }).catch(() => undefined);
      }, 650);
    } else if (!isWebClient()) {
      const followUp = extractPostOpenSpatialCommands(rem);
      if (followUp) {
        window.setTimeout(() => {
          void emit(SPATIAL_HUD_VOICE_EVENT, { text: followUp }).catch(() => undefined);
        }, 700);
      }
    }
    return;
  }
  target.openFromWake(match.remainder);
}

// Unified single Voice Agent sync across Main App <-> MiniBar <-> Air Menu:
// When MiniBar hears "Hey Uma" or Air Menu opens, ensure Watchman's ONE VoiceMode is active
// (without spawning a second voice agent or stealing the mic while Air Menu is open).
if (typeof window !== "undefined") {
  window.addEventListener("watchman:spatial-ensure-voice-mode", () => {
    if (voicePanelOwner || handsFreeFollow.active) return;
    const target = pickWakeTargetParticipant();
    if (target) target.ensureForSpatial();
  });
  if (!isWebClient() && !isRunningInSpatialHudWindow()) {
    void listen<{ remainder?: string; ensureOnly?: boolean; hudOpening?: boolean }>(
      WATCHMAN_WAKE_VOICE_MODE_EVENT,
      ({ payload }) => {
        const target = pickWakeTargetParticipant();
        if (!target) return;
        if (payload?.ensureOnly) {
          if (voicePanelOwner || handsFreeFollow.active) return;
          target.ensureForSpatial(Boolean(payload.hudOpening));
          return;
        }
        target.openFromWake((payload?.remainder ?? "").trim());
      },
    ).catch(() => undefined);
  }
}

let wakeStandbyRun = 0;

function syncWakeWordStandby(): void {
  const prefs = loadVoicePreferences();
  const anyListening = [...voiceParticipants].some((p) => p.isListening());
  const anyReady = [...voiceParticipants].some((p) => p.isReady());
  const hasMic = typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
  const shouldListen =
    prefs.wakeWordEnabled &&
    hasMic &&
    !isWebClient() &&
    anyReady &&
    !voicePanelOwner &&
    !handsFreeFollow.active &&
    !anyListening &&
    voiceParticipants.size > 0;

  const run = ++wakeStandbyRun;
  if (!shouldListen) {
    standbyWakeListener?.stop();
    standbyWakeListener = null;
    return;
  }
  void windowIsServing().then((serving) => {
    if (serving || run !== wakeStandbyRun) return;
    if (voicePanelOwner || handsFreeFollow.active) return;
    if (!standbyWakeListener) {
      standbyWakeListener = new WakeWordListener({
        language: () => languageCode(dictationLanguage()),
        identity: loadWakeIdentity,
        onWake: handleStandbyWake,
      });
    }
    if (!standbyWakeListener.isRunning()) {
      void standbyWakeListener.start();
    }
  });
}

function findParticipantForSurface(surface: ActiveVoiceSurface): VoiceSurfaceParticipant | null {
  if (!isConversationSurface(surface)) return null;
  let fallback: VoiceSurfaceParticipant | null = null;
  for (const participant of voiceParticipants) {
    const scope = participant.scope();
    if (!scope) continue;
    if (scope === surface) {
      if (participant.isShown()) return participant;
      fallback ??= participant;
    } else if (surface === "station" && scope.startsWith("station")) {
      if (participant.isShown()) fallback ??= participant;
    }
  }
  return fallback;
}

function currentParticipant(): VoiceSurfaceParticipant | null {
  if (!voicePanelOwner) return null;
  for (const participant of voiceParticipants) {
    if (participant.panelOwner === voicePanelOwner) return participant;
  }
  return null;
}

function syncHandsFreeToSurface(surface: ActiveVoiceSurface): void {
  if (!handsFreeFollow.active || surface === null) return;
  const current = currentParticipant();
  if (surface === OTHER_VOICE_SCOPE) {
    current?.pauseForOtherPage();
    return;
  }
  const target = findParticipantForSurface(surface);
  if (!target) {
    current?.pauseForOtherPage();
    return;
  }
  if (target === current) {
    target.resumeOnPage(handsFreeFollow.muted);
    return;
  }
  current?.yieldToTransfer();
  target.adopt(handsFreeFollow.muted);
}

subscribeActiveVoiceSurface((next) => {
  syncHandsFreeToSurface(next);
});

/** Tests only: resets hands-free page-follow state between tests. */
export function resetHandsFreeFollowForTests(): void {
  handsFreeFollow = { active: false, muted: false };
  standbyWakeListener?.stop();
  standbyWakeListener = null;
}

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
  readDraft?: () => string;
  clearDraft?: () => void;
};

type DictationFlowDeps = {
  handlers: MutableRefObject<VoiceHandlers>;
  routerRef: MutableRefObject<VoiceRouter | null>;
  dictationRef: MutableRefObject<Dictation | null>;
  voiceModeRef: MutableRefObject<boolean>;
  autoRef: MutableRefObject<boolean>;
  asleepRef: MutableRefObject<boolean>;
  unsent: MutableRefObject<boolean>;
  speaking: MutableRefObject<boolean>;
  transcribing: MutableRefObject<boolean>;
  voiceTalking: MutableRefObject<boolean>;
  sendWhenDone: MutableRefObject<boolean>;
  voiceDoneAt: MutableRefObject<number>;
  pausedForSpeech: MutableRefObject<boolean>;
  heldByHaruRef: MutableRefObject<boolean>;
  micLevel: MutableRefObject<number>;
  cwdRef: MutableRefObject<string>;
  dictatedDraftRef: MutableRefObject<string>;
  showSendHold: () => void;
  cancelSend: () => void;
  armSend: () => void;
  triggerGuardedAutoSend: () => void;
  clearHeldNotice: () => void;
  updateOwnerTalking: () => void;
  setState: (next: DictationState) => void;
  setAuto: (next: boolean) => void;
  setVoiceError: (message: string | null) => void;
};

const HARU_HELD_SEND_RE =
  /^\s*(?:yes|yeah|yep|yup|sure|ok|okay|send|send\s+it|send\s+anyway|go\s+ahead|do\s+it|keep\s+it|submit)[.!?,]*\s*$/i;

const HARU_HELD_CLEAR_RE =
  /^\s*(?:no|nope|nah|clear|clear\s+it|cancel|delete|delete\s+it|drop|drop\s+it|discard|never\s*mind|forget\s+it|remove|remove\s+it)[.!?,]*\s*$/i;

function handleDictationText(text: string, deps: DictationFlowDeps, opts?: { fromAirHud?: boolean }) {
  clearError("voice:dictation");
  // Drop pure ambient STT noise ("The.", "I.", "Uh.", "Thank you for watching.") BEFORE routing
  // into the text input box in hands-free mode, while keeping real user replies ("yes", "yeah", "no") intact!
  if (
    deps.voiceModeRef.current &&
    deps.autoRef.current &&
    !deps.dictatedDraftRef.current &&
    !deps.heldByHaruRef.current &&
    !isSendWordOnly(text) &&
    isInvalidAmbientUtterance(text)
  ) {
    appLog("voice.noise_dropped", `gate=hands_free_prewrite chars=${text.length}`);
    return;
  }
  // Hands-free voice resolution for a Haru-held draft ("Should I send that, or clear it?"):
  // Saying "send"/"yes" immediately sends the held message; saying "clear"/"no"/"cancel" wipes it cleanly!
  if (deps.heldByHaruRef.current && !deps.voiceTalking.current) {
    const cleanReply = text.trim();
    if (HARU_HELD_SEND_RE.test(cleanReply)) {
      appLog("voice.haru_held_resolved", "action=send");
      deps.clearHeldNotice();
      deps.cancelSend();
      const heldDraft = (deps.handlers.current.readDraft?.() || deps.dictatedDraftRef.current).trim();
      if (heldDraft) recordUserVoiceContext(heldDraft);
      deps.dictatedDraftRef.current = "";
      deps.unsent.current = false;
      deps.routerRef.current?.sendNow();
      return;
    }
    if (HARU_HELD_CLEAR_RE.test(cleanReply)) {
      appLog("voice.haru_held_resolved", "action=clear");
      deps.clearHeldNotice();
      deps.cancelSend();
      deps.unsent.current = false;
      deps.dictatedDraftRef.current = "";
      deps.handlers.current.clearDraft?.();
      return;
    }
  }
  // Voice gesture toggle ("close gesture", "turn off gestures", "voice only", "turn on gestures"):
  if (isGestureToggleVoicePhrase(text)) {
    const mode = matchGestureToggleVoicePhrase(text);
    stopSpeaking();
    if (mode) applyGestureToggleVoice(mode);
    return;
  }
  // Voice minimize command ("minimize app", "minimize watchman", "go to bar", "hide app"):
  if (isMinimizeAppVoicePhrase(text)) {
    appLog("voice.minimize_app", text);
    stopSpeaking();
    closeSpatialHud();
    if (!isWebClient()) void goToBar().catch(() => undefined);
    return;
  }
  // Unified Spatial Air-HUD + Guided Voice Briefing:
  // Skip bouncing back to Air Menu when `opts.fromAirHud` is true — Air Menu already checked its
  // own navigation commands and is relaying an AI / Computer Use / chat turn straight to the ONE Voice Agent!
  if (
    !opts?.fromAirHud &&
    (isSpatialTourStartPhrase(text) ||
      getSpatialTourState().active ||
      isSpatialHudOpenVoicePhrase(text) ||
      isSpatialHudOpen())
  ) {
    // On desktop main window, forward voice straight into the transparent desktop `spatial-hud` overlay!
    if (!isWebClient() && !isRunningInSpatialHudWindow()) {
      if (isSpatialTourStartPhrase(text)) {
        openSpatialHud(null);
        window.setTimeout(() => {
          void emit(SPATIAL_HUD_VOICE_EVENT, { startTour: true }).catch(() => undefined);
        }, 450);
        stopSpeaking();
        return;
      }
      if (isSpatialHudOpenVoicePhrase(text)) {
        openSpatialHud(null);
        const followUp = extractPostOpenSpatialCommands(text);
        if (followUp) {
          window.setTimeout(() => {
            void emit(SPATIAL_HUD_VOICE_EVENT, { text: followUp }).catch(() => undefined);
          }, 700);
        }
        stopSpeaking();
        return;
      }
      if (isSpatialHudOpen()) {
        void emit(SPATIAL_HUD_VOICE_EVENT, { text }).catch(() => undefined);
        stopSpeaking();
        return;
      }
    }
    void (async () => {
      const tourRes = await tryHandleSpatialTourVoice(text);
      if (tourRes.handled) {
        appLog("voice.spatial_tour_command", `summary=${tourRes.summary ?? "ok"}`);
        return;
      }
      const hudRes = await tryHandleSpatialHudVoice(text);
      if (hudRes.handled) {
        appLog("voice.spatial_hud_command", `summary=${hudRes.summary ?? "ok"}`);
        stopSpeaking();
        return;
      }
      // If Air-HUD is open but the user spoke a normal non-menu phrase, fall through to router.
      deps.routerRef.current?.heard(text);
    })();
    return;
  }
  // On non-conversation pages (Memory, Settings, Notes, Graph, Projects, Inbox, Browser, etc.):
  // ONLY action/navigation/operator/voice commands are honored — silently (no TTS explanation,
  // zero text recorded into the hidden Chat/Station composer). Everything else is dropped!
  if (activeVoiceSurface() === OTHER_VOICE_SCOPE && !opts?.fromAirHud) {
    if (isWatchmanOperatorVoiceCommand(text) || isComputerUseRequest(text)) {
      appLog("voice.other_page_action", `chars=${text.length}`);
      void tryFastIncuPlan(text).catch(() => undefined);
      return;
    }
    if (matchVoiceCommand(text, loadPersonalPhrases())) {
      deps.routerRef.current?.heard(text);
      return;
    }
    appLog("voice.other_page_dropped", `chars=${text.length}`);
    return;
  }
  const recent = deps.voiceTalking.current || Date.now() - deps.voiceDoneAt.current < ECHO_AFTER_MS;
  if (recent && !isSendWordOnly(text)) {
    const handsFree = deps.voiceModeRef.current && deps.autoRef.current;
    if (heardOverTheVoice(text, handsFree, wordsBeingSaid(), loadPersonalPhrases()) === "command") {
      deps.routerRef.current?.heard(text);
      return;
    }
    const echo = isVoiceEcho(text, saidRecently(), wordsBeingSaid());
    // Full-duplex text-box dictation: when the owner explicitly clicked the composer
    // microphone (!handsFree), allow non-echo dictation directly into the text input
    // simultaneously while TTS is speaking (echo of Uma's own voice is still dropped).
    if (!handsFree) {
      if (echo) {
        appLog("voice.over_voice_dropped", `chars=${text.length} talking=${deps.voiceTalking.current} mic=true echo=true`);
        return;
      }
      // Fall through to normal text-box dictation below so TTS + dictation work together.
    } else {
      // Full-duplex non-echo barge-in & Haru background queuing while Uma is speaking:
      // 1. Computer-use follow-ups ("open YouTube", "search xyz movie", "undo") immediately
      //    barge in, silence non-essential speech, and run in the FIFO Incu queue.
      // 2. Non-echo multi-word follow-up questions pre-warm Haru + DNA/topic context in the
      //    background right away and queue cleanly to send the moment speech finishes.
      if (!echo && !isFillerOnly(text)) {
        const currentSpoken = wordsBeingSaid();
        if (currentSpoken) recordTurnSpokenSnippet(currentSpoken);
        const isImmediateCorrection =
          /^(?:wait|hold\s+on|no\b|nope|actually|instead|scratch\s+that|never\s*mind|keep\s+the|only\s+change|change\s+only|change\s+that|don'?t\s+)/i.test(
            text.trim(),
          );
        if (isComputerUseRequest(text) || isImmediateCorrection) {
          appLog(
            isImmediateCorrection ? "voice.barge_in_correction" : "voice.barge_in_computer_use",
            `chars=${text.length}`,
          );
          interruptDuplexTurn("barge_in_command", text);
          stopSpeaking();
          deps.voiceTalking.current = false;
          deps.pausedForSpeech.current = false;
          deps.voiceDoneAt.current = 0;
          deps.showSendHold();
          const merged = isImmediateCorrection
            ? consumeInterruptedCorrection(text)
            : { applied: false, prompt: text };
          const outgoing = merged.applied ? merged.prompt : text;
          beginDuplexTurn({ summary: text, source: "voice" });
          deps.handlers.current.onText(outgoing);
          deps.unsent.current = false;
          deps.handlers.current.onSend?.();
          return;
        }
        if (deps.handlers.current.onAside && extractBtwVoicePrefix(text)) {
          appLog("voice.barge_in_btw", `chars=${text.length}`);
          interruptDuplexTurn("barge_in_command", text);
          stopSpeaking();
          deps.voiceTalking.current = false;
          deps.pausedForSpeech.current = false;
          deps.voiceDoneAt.current = 0;
          deps.showSendHold();
          deps.routerRef.current?.heard(text);
          return;
        }
        // Drop partial/garbled system-voice bleed while Uma speaks (>= 40% word overlap with
        // what Uma is saying or just said), while still allowing genuine zero-overlap multi-word
        // follow-ups (and explicit "Hey Uma" interrupts) to queue cleanly for full-duplex speech!
        const wakeIdDuringTts = loadWakeIdentity();
        const addressedDuringTts = matchWakeWord(text, {
          name: wakeIdDuringTts.name,
          pronunciations: wakeIdDuringTts.pronunciations,
          mode: "standby",
        });
        if (addressedDuringTts && addressedDuringTts.remainder.trim().length > 0) {
          const cmd = addressedDuringTts.remainder.trim();
          appLog("voice.barge_in_addressed", `chars=${cmd.length}`);
          stopSpeaking();
          deps.voiceTalking.current = false;
          deps.pausedForSpeech.current = false;
          deps.voiceDoneAt.current = 0;
          deps.showSendHold();
          deps.routerRef.current?.heard(cmd);
          return;
        }
        const spokenWords = text
          .toLowerCase()
          .replace(/[^a-z0-9\s]+/g, " ")
          .split(/\s+/)
          .filter(Boolean);
        const ttsPool = new Set(
          `${saidRecently()} ${wordsBeingSaid()}`
            .toLowerCase()
            .replace(/[^a-z0-9\s]+/g, " ")
            .split(/\s+/)
            .filter((w) => w.length >= 3),
        );
        const contentSpoken = spokenWords.filter((w) => w.length >= 3);
        const overlapCount = contentSpoken.filter((w) => ttsPool.has(w)).length;
        const partialSystemBleed =
          contentSpoken.length > 0 &&
          ttsPool.size > 0 &&
          overlapCount / contentSpoken.length >= 0.4;
        if (!partialSystemBleed && spokenWords.length >= 3) {
          appLog("voice.queue_over_speech_haru", `words=${spokenWords.length}`);
          prewarmQueuedTurn(text);
          deps.clearHeldNotice();
          deps.dictatedDraftRef.current = deps.dictatedDraftRef.current
            ? `${deps.dictatedDraftRef.current} ${text}`
            : text;
          deps.handlers.current.onText(text);
          deps.unsent.current = true;
          deps.sendWhenDone.current = true;
          deps.showSendHold();
          return;
        }
      }
      appLog("voice.over_voice_dropped", `chars=${text.length} talking=${deps.voiceTalking.current} mic=false echo=${echo}`);
      return;
    }
  }
  // Both Hands-Free and Mic-only dictation route through VoiceRouter so action words,
  // "by the way" / "btw", spoken send, auto-send pause timer, and Haru side-conversation
  // filtering behave identically — Mic-only simply keeps TTS completely silent.
  deps.routerRef.current?.heard(text);
}

const openVoiceOrLiveDecodedAudio: OpenCapture = (onSamples) => {
  if (isUmaLiveActive() && hasLiveDecodedAudioSource()) {
    return openUmaLiveDecodedAudio(onSamples);
  }
  return openMicrophone(onSamples);
};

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
      onSpeechOnset: (voicedMs) => {
        // Full-duplex 90 ms voice-onset guard: if Incu is actively driving desktop
        // input (and Uma is not currently speaking, avoiding speaker echo), revoke
        // the active Incu turn immediately before the next click/keystroke lands.
        if (deps.voiceModeRef.current && deps.autoRef.current && !deps.voiceTalking.current && isIncuActivelyDriving()) {
          appLog("voice.barge_in_onset_incu", `voicedMs=${voicedMs}`);
          interruptDuplexTurn("barge_in_onset", `voicedMs=${voicedMs}`);
        }
      },
      deaf: () => effectPlaying(),
      commandWords: () => deps.voiceModeRef.current && deps.autoRef.current,
    },
    () => languageCode(dictationLanguage()),
    openVoiceOrLiveDecodedAudio,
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
      // If the previous phrase was held by Haru as off-topic/phone-call speech, replace it
      // cleanly instead of concatenating a phone call into the next real AI command.
      if (deps.heldByHaruRef.current) {
        deps.heldByHaruRef.current = false;
        deps.dictatedDraftRef.current = "";
        deps.handlers.current.clearDraft?.();
      }
      deps.clearHeldNotice();
      const isCorrectionPhrase =
        /^(?:wait|hold\s+on|no\b|nope|actually|instead|scratch\s+that|never\s*mind|keep\s+the|only\s+change|change\s+only|change\s+that|don'?t\s+)/i.test(
          text.trim(),
        );
      const merged =
        !deps.dictatedDraftRef.current && isCorrectionPhrase
          ? consumeInterruptedCorrection(text)
          : { applied: false, interrupted: null, prompt: text };
      const finalText = merged.applied ? merged.prompt : text;
      if (!deps.dictatedDraftRef.current) {
        beginDuplexTurn({ summary: text, source: "voice" });
      }
      deps.dictatedDraftRef.current = deps.dictatedDraftRef.current
        ? `${deps.dictatedDraftRef.current} ${finalText}`
        : finalText;
      deps.handlers.current.onText(finalText);
      deps.unsent.current = true;
    },
    send: () => {
      deps.cancelSend();
      if (deps.voiceTalking.current) {
        deps.sendWhenDone.current = true;
        deps.showSendHold();
        return;
      }
      deps.clearHeldNotice();
      const sentText = (deps.handlers.current.readDraft?.() || deps.dictatedDraftRef.current).trim();
      if (sentText) recordUserVoiceContext(sentText);
      deps.dictatedDraftRef.current = "";
      deps.unsent.current = false;
      deps.handlers.current.onSend?.();
    },
    askAside: (text) => {
      deps.cancelSend();
      deps.unsent.current = false;
      stopSpeaking();
      const asked = deps.handlers.current.onAside?.(text) ?? false;
      if (asked && deps.voiceModeRef.current) acknowledgeSend("answer");
      return asked;
    },
    canAskAside: () => Boolean(deps.handlers.current.onAside),
    asideRefused: () => {
      if (deps.voiceModeRef.current) void sayVoiceLine(ASIDE_REFUSED_LINE);
    },
    command: (command, heard) => commandRef.current(command, heard),
    armSend: () => {
      deps.unsent.current = true;
      deps.armSend();
    },
    spokenSend: (text) => (loadVoicePreferences().spokenSend ? spokenSend(text) : { text, send: false }),
    isSleeping: () => deps.asleepRef.current,
  });
}

function handleSpeakingFinished(deps: DictationFlowDeps) {
  deps.pausedForSpeech.current = false;
  deps.voiceTalking.current = false;
  deps.voiceDoneAt.current = Date.now();
  deps.dictationRef.current?.setCommandsOnly(Boolean(deps.routerRef.current?.stopped || deps.asleepRef.current));
  deps.showSendHold();
  if (!deps.autoRef.current) {
    if (deps.sendWhenDone.current) {
      deps.sendWhenDone.current = false;
      deps.showSendHold();
      deps.dictationRef.current?.stop();
      deps.triggerGuardedAutoSend();
    }
    return;
  }
  deps.dictationRef.current?.start();
  if (deps.sendWhenDone.current) {
    deps.sendWhenDone.current = false;
    deps.showSendHold();
    deps.triggerGuardedAutoSend();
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
        // On web/mobile clients without strong desktop AEC, abort mic during TTS.
        // On desktop hands-free, keep dictation listening (protected by hardware AEC +
        // `isVoiceEcho` in `handleDictationText`) so the owner can barge in with chained
        // computer-use commands or queue follow-ups into Haru while Uma is speaking.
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
  /** True only in full Hands-Free voice mode; false for silent Mic-only STT (zero TTS). */
  speakBack: boolean;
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

function sayIfVoiceMode(ctx: CommandContext, line: string | undefined) {
  if (ctx.speakBack && line) void sayVoiceLine(line);
}

function handleStopOrQuietCommand(command: "stop" | "quiet", heard: string, ctx: CommandContext): boolean {
  if (command === "quiet") {
    const wasDancing = ctx.dancing;
    ctx.setDancing(false);
    stopSpeaking();
    if (!ctx.stopped) ctx.dictation?.setCommandsOnly(false);
    if (wasDancing) sayIfVoiceMode(ctx, DANCE_STOPPED_LINE);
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
    sayIfVoiceMode(ctx, DANCE_STOPPED_LINE);
    return true;
  }
  ctx.router.stop();
  ctx.setStopped(true);
  ctx.dictation?.setCommandsOnly(true);
  sayIfVoiceMode(ctx, COMMAND_LINES.stop);
  return true;
}

function switchSessionChatMode(chatOn: boolean, ctx: CommandContext) {
  if (chatOn && !ctx.handlers.onAside) {
    sayIfVoiceMode(ctx, NO_ASIDE_LINE);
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
  sayIfVoiceMode(ctx, COMMAND_LINES[chatOn ? "chat" : "work"]);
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

function stopSilentMic(ctx: CommandContext) {
  ctx.cancelSend();
  ctx.router.stopped = false;
  ctx.router.setChat(false);
  ctx.setStopped(false);
  ctx.setChat(false);
  setChatMode(false);
  ctx.dictation?.setCommandsOnly(false);
  ctx.dictation?.stop();
}

function handleVoiceButtonCommand(command: VoiceCommand, heard: string, ctx: CommandContext): boolean {
  if (isSpeaking() && isOwnEcho(heard, wordsBeingSaid())) return true;
  if (command === "stop" || command === "quiet") return handleStopOrQuietCommand(command, heard, ctx);
  if (command === "approve" || command === "deny") {
    const answered = answerApprovalByVoice(command === "approve" ? "allow" : "deny");
    const echo = answered ? personalApprovalEcho(command, heard, loadPersonalPhrases()) : null;
    if (echo) sayIfVoiceMode(ctx, echo);
    return answered;
  }
  if (command === "chat" || command === "work") {
    switchSessionChatMode(command === "chat", ctx);
    return true;
  }
  if (command === "dance") {
    if (!ctx.speakBack) return false;
    startDanceCommand(ctx);
    return true;
  }
  if (command === "end" || command === "bye") {
    if (!ctx.speakBack) {
      stopSilentMic(ctx);
      return true;
    }
    if (command === "end") ctx.endVoiceMode();
    else ctx.sayGoodbye();
    return true;
  }
  if (command === "sleep") {
    if (!ctx.speakBack) return false;
    ctx.setDancing(false);
    ctx.sendCharacterAway();
  } else if (command === "wake") {
    if (!ctx.speakBack) return false;
    ctx.wakeCharacter();
  } else if (command === "start") {
    ctx.setDancing(false);
    ctx.clearStopped();
  }
  sayIfVoiceMode(ctx, COMMAND_LINES[command]);
  return true;
}

const wakeIdentitySnapshot = () => JSON.stringify(loadWakeIdentity());

function VoiceHandsFreePopover({
  anchor,
  prefs,
  onDismiss,
}: {
  anchor: RefObject<HTMLSpanElement | null>;
  prefs: VoicePrefs;
  onDismiss: () => void;
}) {
  const wakeIdentity = JSON.parse(
    useSyncExternalStore(subscribeWakeIdentity, wakeIdentitySnapshot, wakeIdentitySnapshot),
  ) as ReturnType<typeof loadWakeIdentity>;
  const wakeName = wakeIdentity.name || "Uma";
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
        <span className="min-w-0 flex-1 text-[12.5px] text-content/75">
          Wake word (“Hey {wakeName}”)
        </span>
        <Switch
          label={`Wake word Hey ${wakeName}`}
          on={prefs.wakeWordEnabled}
          onChange={(on) => {
            saveWakeWordEnabled(on);
            syncWakeWordStandby();
          }}
        />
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
      <div className="flex items-center gap-3 px-2 py-1.5">
        <span className="min-w-0 flex-1 text-[12.5px] text-content/75">Noise suppression (Sonora)</span>
        <Switch
          label="Noise suppression (Sonora)"
          on={prefs.noiseSuppression}
          onChange={saveNoiseSuppression}
        />
      </div>
      <div className="flex items-center gap-3 px-2 py-1.5">
        <span className="min-w-0 flex-1 text-[12.5px] text-content/75">Hold phone calls &amp; side talk (Haru)</span>
        <Switch
          label="Hold phone calls and side conversations with Haru"
          on={prefs.haruVoiceFilter}
          onChange={saveHaruVoiceFilter}
        />
      </div>
      <div className="my-1 border-t border-stroke" />
      <div role="group" aria-label="What you can say" data-voice-command-guide="">
        <div className="px-2 pt-1 text-[11px] font-medium text-content/45">What you can say</div>
        <p className="px-2 pb-1 text-[11px] leading-snug text-content/45">
          Say “Hey {wakeName}” to start hands-free, or just “{wakeName}” while sleeping.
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
  // Visual status lives purely on the Mic / Waves / Live icons (color, pulse, spinner, dot) —
  // never clutter chat input boxes with floating status text; keep screen-reader status only.
  if (holdLabel) {
    return (
      <span role="status" data-send-light-label="" className="sr-only">
        {holdLabel}
      </span>
    );
  }
  if (!transcribing) return null;
  return (
    <span role="status" className="sr-only">
      Writing what you said…
    </span>
  );
}

function withSendLight(label: string, light: SendLight): string {
  return light === "off" ? label : `${label} · ${SEND_LIGHT_LABEL[light]}`;
}

function VoiceMicButton({
  micActive,
  stopped,
  transcribing,
  micLabel,
  micLight,
  disabled,
  onToggleMic,
}: {
  micActive: boolean;
  stopped: boolean;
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
      {stopped && micActive ? <MicStoppedMark /> : null}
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
  const micLabel = micActive
    ? stopped
      ? "Stopped: listening, nothing is written. Stop dictating"
      : "Stop dictating"
    : (unavailable ?? "Dictate (action words, /btw & auto-send — silent, no TTS)");
  const autoLabel = voiceMode
    ? stopped
      ? "Stopped: listening, nothing is written. End voice mode"
      : "End voice mode"
    : (unavailable ?? "Hands-free voice: talk, it sends when you pause and speaks the answer");
  const hold = { stopped: (auto || micActive) && stopped, voiceTalking: sendHold.talking, sendQueued: sendHold.queued };
  const micLight = sendLight({ on: micActive, ...hold });
  const autoLight = sendLight({ on: auto, ...hold });
  const lit = micLight !== "off" ? micLight : autoLight;
  const holdLabel = lit === "wait" || lit === "queued" ? SEND_LIGHT_LABEL[lit] : null;

  return (
    <>
      <VoiceHoldStatus holdLabel={holdLabel} transcribing={state === "transcribing"} />
      <VoiceMicButton
        micActive={micActive}
        stopped={stopped}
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
  dictationRef: MutableRefObject<Dictation | null>,
  voiceModeRef: MutableRefObject<boolean>,
  autoRef: MutableRefObject<boolean>,
  handlers: MutableRefObject<VoiceHandlers>,
  dictatedDraftRef: MutableRefObject<string>,
  scopeRef: MutableRefObject<string | null>,
) {
  const sendTimer = useRef<number | null>(null);
  const filterSeq = useRef(0);
  const unsent = useRef(false);
  const speaking = useRef(false);
  const transcribing = useRef(false);
  const voiceTalking = useRef(false);
  const sendWhenDone = useRef(false);
  const voiceDoneAt = useRef(0);
  const pausedForSpeech = useRef(false);
  const heldByHaruRef = useRef(false);
  const [sendHold, setSendHold] = useState({ talking: false, queued: false });
  const [heldNotice, setHeldNotice] = useState<{ label: string } | null>(null);
  const showSendHold = () => setSendHold({ talking: voiceTalking.current, queued: sendWhenDone.current });
  const clearHeldNotice = () => {
    heldByHaruRef.current = false;
    setHeldNotice(null);
  };

  const updateOwnerTalking = () => {
    const handsFree = autoRef.current && voiceModeRef.current && !routerRef.current?.stopped;
    setOwnerTalking(!!handsFree && (speaking.current || transcribing.current || sendTimer.current !== null));
  };
  const cancelSend = () => {
    filterSeq.current += 1;
    if (sendTimer.current !== null) window.clearTimeout(sendTimer.current);
    sendTimer.current = null;
    updateOwnerTalking();
  };
  const triggerGuardedAutoSend = () => {
    const seq = ++filterSeq.current;
    const draft = (handlers.current.readDraft?.() || dictatedDraftRef.current).trim();
    const isChatAside = Boolean(routerRef.current?.pendingAside);
    if (!draft || isChatAside) {
      unsent.current = false;
      routerRef.current?.sendNow();
      updateOwnerTalking();
      return;
    }
    // CRITICAL: Keep `unsent.current = true` while Haru evaluates! Clearing it BEFORE the async
    // Haru check caused any mic sound/cancelSend during evaluation to kill the send timer forever.
    void evaluateVoiceInputForAutoSend(draft, { scope: scopeRef.current ?? undefined })
      .then((decision) => {
        if (filterSeq.current !== seq) return;
        if (speaking.current || transcribing.current || voiceTalking.current) {
          // Owner started speaking again or Uma started talking — keep `unsent = true` so the
          // timer re-arms automatically once audio settles instead of abandoning the draft!
          unsent.current = true;
          return;
        }
        const latestDraft = (handlers.current.readDraft?.() || dictatedDraftRef.current).trim();
        if (!latestDraft) {
          unsent.current = false;
          return;
        }
        unsent.current = false;
        if (decision.allow) {
          heldByHaruRef.current = false;
          setHeldNotice(null);
          recordUserVoiceContext(latestDraft, scopeRef.current ?? undefined);
          dictatedDraftRef.current = "";
          routerRef.current?.sendNow();
        } else if (decision.reason === "invalid_audio") {
          // Ambient STT junk ("The.", "I.") should NEVER sit in the text box — clear it cleanly!
          heldByHaruRef.current = false;
          setHeldNotice(null);
          dictatedDraftRef.current = "";
          handlers.current.clearDraft?.();
        } else {
          // Hold suspected phone-call / side-talk speech inside the input box AND ask the user
          // by voice in hands-free mode ("Should I send that, or clear it?") so hands-free NEVER
          // gets silently stuck waiting for a mouse click!
          heldByHaruRef.current = true;
          const baseLabel = decision.label ?? "Held — sounds like a side conversation";
          const handsFreeNow = voiceModeRef.current && autoRef.current;
          setHeldNotice({
            label: handsFreeNow ? `${baseLabel} · Say “send” or “clear”` : baseLabel,
          });
          if (handsFreeNow) {
            appLog("voice.haru_held_ask_voice", `reason=${decision.reason}`);
            void sayVoiceLine("Should I send that, or clear it?");
          }
        }
      })
      .finally(() => {
        if (filterSeq.current === seq) updateOwnerTalking();
      });
  };
  const armSend = () => {
    cancelSend();
    const listeningNow = autoRef.current || Boolean(dictationRef.current?.listening);
    if (!listeningNow || !unsent.current || speaking.current) return;
    if (transcribing.current || voiceTalking.current || !loadVoicePreferences().autoSend) return;
    const draftNow = (handlers.current.readDraft?.() || dictatedDraftRef.current).trim();
    const eot = assessSemanticEndOfTurn(draftNow);
    const delayMs = loadVoicePreferences().autoSendMs + eot.holdMs;
    sendTimer.current = window.setTimeout(() => {
      sendTimer.current = null;
      triggerGuardedAutoSend();
    }, delayMs);
    updateOwnerTalking();
  };

  return {
    unsent, speaking, transcribing, voiceTalking, sendWhenDone, voiceDoneAt, pausedForSpeech, heldByHaruRef,
    sendHold, heldNotice, clearHeldNotice, showSendHold, updateOwnerTalking, cancelSend, armSend, triggerGuardedAutoSend,
  };
}

type VoiceModeControllerOpts = {
  ready: boolean;
  wakeWordEnabled: boolean;
  status: VoiceStatus | null;
  listening: boolean;
  auto: boolean;
  stopped: boolean;
  sessionId?: string;
  handlers: MutableRefObject<VoiceHandlers>;
  autoRef: MutableRefObject<boolean>;
  voiceModeRef: MutableRefObject<boolean>;
  routerRef: MutableRefObject<VoiceRouter | null>;
  dictationRef: MutableRefObject<Dictation | null>;
  micLevel: MutableRefObject<number>;
  hold: ReturnType<typeof useVoiceSendHold>;
  flowDeps: DictationFlowDeps;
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
  handsFreeFollow = { active: true, muted: false };
  standbyWakeListener?.stop();
  standbyWakeListener = null;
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

function adoptVoicePanelSession(
  opts: VoiceModeControllerOpts,
  panelOwner: MutableRefObject<{ end: () => void }>,
  startHandsFree: () => void,
  muted: boolean,
) {
  voicePanelOwner = panelOwner.current;
  opts.setVoiceError(null);
  opts.resetCharacterAway();
  setVoiceModeOpen(true, opts.sessionId);
  opts.setVoiceMode(true);
  unlockSpeech();
  prepareAcknowledgements();
  opts.hold.pausedForSpeech.current = false;
  if (muted) {
    opts.setAuto(false);
    setOwnerTalking(false);
    opts.dictationRef.current?.stop();
  } else {
    opts.dictationRef.current?.setCommandsOnly(Boolean(opts.routerRef.current?.stopped));
    startHandsFree();
  }
  speechQueue.pump();
}

function yieldVoicePanelSession(
  opts: VoiceModeControllerOpts,
  panelOwner: MutableRefObject<{ end: () => void }>,
  cancelGoodbye: () => void,
) {
  if (voicePanelOwner === panelOwner.current) voicePanelOwner = null;
  cancelGoodbye();
  opts.resetCharacterAway();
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
  setChatMode(false);
  opts.setVoiceMode(false);
}

function pauseVoicePanelForOtherPage(opts: VoiceModeControllerOpts) {
  opts.hold.pausedForSpeech.current = false;
  opts.hold.cancelSend();
  setOwnerTalking(false);
  opts.micLevel.current = 0;
  // On non-conversation pages (Memory, Settings, Notes, Projects, Inbox, etc.), explanations stay
  // completely silent and free-form dictation is disabled, BUT keep Dictation in strict action/command-only
  // mode (`setCommandsOnly(true)`) so navigation & operator commands ("go back to chat", "open settings",
  // "open items", "minimize") work from EVERY page while all non-action speech is dropped!
  const canListenActions =
    !handsFreeFollow.muted &&
    opts.autoRef.current &&
    !isSpatialHudOpen() &&
    !(typeof document !== "undefined" && document.hidden);
  if (canListenActions) {
    opts.dictationRef.current?.setCommandsOnly(true);
    opts.dictationRef.current?.start();
  } else {
    opts.dictationRef.current?.stop();
  }
}

function closeVoicePanelSession(
  opts: VoiceModeControllerOpts,
  panelOwner: MutableRefObject<{ end: () => void }>,
  cancelGoodbye: () => void,
) {
  if (voicePanelOwner === panelOwner.current) voicePanelOwner = null;
  handsFreeFollow = { active: false, muted: false };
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
  queueMicrotask(syncWakeWordStandby);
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

function useVoiceModeController(
  opts: VoiceModeControllerOpts,
  participantMeta: { root: RefObject<Element | null>; voiceScope?: VoiceScope },
) {
  const mounted = useRef(true);
  const goodbyeRun = useRef(0);
  const panelOwner = useRef({ end: () => {} });
  const latestOpts = useRef(opts);
  latestOpts.current = opts;
  const scopeRef = useRef<VoiceScope | null>(null);
  scopeRef.current = participantMeta.voiceScope ?? (opts.sessionId ? sessionVoiceScope(opts.sessionId) : null);

  const whenReady = (go: () => void) => runWhenVoiceReady(latestOpts.current.ready, latestOpts.current.status, go);
  const cancelGoodbye = () => {
    goodbyeRun.current += 1;
    if (latestOpts.current.autoRef.current) setWakeCanBeHeard(true);
  };
  const closeMic = () => {
    latestOpts.current.hold.cancelSend();
    latestOpts.current.setAuto(false);
    setOwnerTalking(false);
    setWakeCanBeHeard(false);
    latestOpts.current.dictationRef.current?.stop();
  };
  const clearStopped = () => {
    latestOpts.current.routerRef.current!.stopped = false;
    latestOpts.current.setStopped(false);
    if (!latestOpts.current.hold.pausedForSpeech.current) latestOpts.current.dictationRef.current?.setCommandsOnly(false);
  };
  const startHandsFree = () => {
    latestOpts.current.hold.unsent.current = false;
    latestOpts.current.setVoiceError(null);
    latestOpts.current.setAuto(true);
    setWakeCanBeHeard(true);
    latestOpts.current.dictationRef.current?.start();
  };
  const wakeCharacter = () => {
    cancelGoodbye();
    if (!latestOpts.current.stopped) clearStopped();
    latestOpts.current.resetCharacterAway();
  };
  const sayGoodbye = () => runVoiceGoodbyeSequence(latestOpts.current, goodbyeRun, clearStopped, closeMic);
  const toggleMic = () => {
    stopSpeaking();
    latestOpts.current.hold.pausedForSpeech.current = false;
    if (latestOpts.current.listening && !latestOpts.current.auto) {
      latestOpts.current.hold.cancelSend();
      latestOpts.current.routerRef.current!.stopped = false;
      latestOpts.current.routerRef.current!.setChat(false);
      latestOpts.current.setStopped(false);
      latestOpts.current.setChat(false);
      setChatMode(false);
      latestOpts.current.dictationRef.current?.setCommandsOnly?.(false);
      latestOpts.current.dictationRef.current?.stop();
      return;
    }
    latestOpts.current.hold.voiceTalking.current = false;
    latestOpts.current.hold.sendWhenDone.current = false;
    latestOpts.current.hold.showSendHold();
    whenReady(() => {
      latestOpts.current.setAuto(false);
      latestOpts.current.routerRef.current!.stopped = false;
      latestOpts.current.setStopped(false);
      latestOpts.current.dictationRef.current?.setCommandsOnly?.(false);
      latestOpts.current.hold.unsent.current = false;
      latestOpts.current.dictationRef.current?.start();
    });
  };
  const toggleAuto = () => {
    cancelGoodbye();
    stopSpeaking();
    latestOpts.current.hold.pausedForSpeech.current = false;
    clearStopped();
    latestOpts.current.dictationRef.current?.setCommandsOnly(false);
    if (latestOpts.current.auto) {
      if (handsFreeFollow.active) handsFreeFollow.muted = true;
      return closeMic();
    }
    if (handsFreeFollow.active) handsFreeFollow.muted = false;
    latestOpts.current.resetCharacterAway();
    whenReady(startHandsFree);
  };
  const openVoiceMode = () =>
    whenReady(() => {
      if (mounted.current) openVoicePanelSession(latestOpts.current, panelOwner, startHandsFree);
    });
  const openVoiceModeFromWake = (remainder: string) =>
    whenReady(() => {
      if (!mounted.current) return;
      openVoicePanelSession(latestOpts.current, panelOwner, startHandsFree);
      const clean = remainder.trim();
      if (clean) {
        latestOpts.current.handlers.current.onText(clean);
        latestOpts.current.handlers.current.onSend?.();
      }
    });
  const ensureVoiceModeForSpatial = (hudOpening = false) =>
    whenReady(() => {
      if (!mounted.current) return;
      // Keep the ONE unified VoiceMode active (so the single blob lives in Air Menu -> MiniBar -> App),
      // but if the desktop Air Menu is opening or currently owns the microphone, defer starting Main Dictation until it closes!
      const startMicIfNotHud = () => {
        if ((hudOpening || isSpatialHudOpen()) && !isWebClient() && !isRunningInSpatialHudWindow()) {
          latestOpts.current.hold.unsent.current = false;
          latestOpts.current.setVoiceError(null);
          latestOpts.current.setAuto(true);
          setWakeCanBeHeard(true);
          return;
        }
        startHandsFree();
      };
      openVoicePanelSession(latestOpts.current, panelOwner, startMicIfNotHud);
    });
  const endVoiceMode = () => closeVoicePanelSession(latestOpts.current, panelOwner, cancelGoodbye);
  panelOwner.current.end = endVoiceMode;

  useEffect(() => {
    mounted.current = true;
    const participant: VoiceSurfaceParticipant = {
      panelOwner: panelOwner.current,
      scope: () => scopeRef.current,
      isShown: () => onShownPage(participantMeta.root.current),
      isListening: () => latestOpts.current.listening,
      isReady: () => latestOpts.current.ready,
      openFromWake: openVoiceModeFromWake,
      ensureForSpatial: ensureVoiceModeForSpatial,
      adopt: (muted) => adoptVoicePanelSession(latestOpts.current, panelOwner, startHandsFree, muted),
      yieldToTransfer: () => yieldVoicePanelSession(latestOpts.current, panelOwner, cancelGoodbye),
      pauseForOtherPage: () => pauseVoicePanelForOtherPage(latestOpts.current),
      resumeOnPage: (muted) => {
        setVoiceModeOpen(true, latestOpts.current.sessionId);
        if (!muted) {
          latestOpts.current.dictationRef.current?.setCommandsOnly(
            Boolean(latestOpts.current.routerRef.current?.stopped || latestOpts.current.flowDeps.asleepRef.current),
          );
          startHandsFree();
        }
        speechQueue.pump();
      },
    };
    voiceParticipants.add(participant);
    syncHandsFreeToSurface(activeVoiceSurface());
    syncWakeWordStandby();
    return () => {
      mounted.current = false;
      voiceParticipants.delete(participant);
      goodbyeRun.current += 1;
      latestOpts.current.hold.cancelSend();
      latestOpts.current.dictationRef.current?.abort();
      const wasOwner = voicePanelOwner === panelOwner.current;
      if (wasOwner) voicePanelOwner = null;
      if (latestOpts.current.voiceModeRef.current) {
        setOwnerTalking(false);
        setChatMode(false);
        if (!isVoiceSurfaceManaged() || !handsFreeFollow.active) {
          handsFreeFollow = { active: false, muted: false };
          setVoiceModeOpen(false);
        } else {
          queueMicrotask(() => {
            if (!handsFreeFollow.active || voicePanelOwner) return;
            const next = findParticipantForSurface(activeVoiceSurface());
            if (next) {
              next.adopt(handsFreeFollow.muted);
            } else {
              handsFreeFollow = { active: false, muted: false };
              setVoiceModeOpen(false);
            }
          });
        }
      }
      queueMicrotask(syncWakeWordStandby);
    };
  }, []);

  useEffect(() => {
    syncWakeWordStandby();
  }, [opts.ready, opts.listening, opts.auto, opts.wakeWordEnabled]);

  useEffect(() => {
    if (handsFreeFollow.active && scopeRef.current) {
      syncHandsFreeToSurface(activeVoiceSurface());
    }
  }, [participantMeta.voiceScope, opts.sessionId]);

  // Strict single-microphone visible-window handoff across Main App <-> MiniBar <-> Air Menu:
  // On macOS WKWebView, a hidden window's AudioContext suspends; so ONLY the currently visible
  // window owns the microphone at any instant:
  //   - Air Menu open -> `spatial-hud` owns the mic
  //   - Main window hidden on MiniBar -> `MiniBar` owns the mic and forwards voice turns here
  //   - Main window visible & Air Menu closed -> Main's `Dictation` owns the mic!
  useEffect(() => {
    if (isWebClient() || isRunningInSpatialHudWindow()) return;
    const syncMainDictationMic = (reason: string) => {
      if (voicePanelOwner !== panelOwner.current) return;
      if (!latestOpts.current.voiceModeRef.current || !latestOpts.current.autoRef.current) return;
      const shouldYield = isSpatialHudOpen() || (typeof document !== "undefined" && document.hidden);
      if (shouldYield) {
        if (latestOpts.current.dictationRef.current?.listening) {
          appLog("voice", `yielding main mic (${reason})`);
          latestOpts.current.hold.cancelSend();
          latestOpts.current.dictationRef.current?.stop();
        }
      } else if (!latestOpts.current.dictationRef.current?.listening) {
        const onOtherPage = activeVoiceSurface() === OTHER_VOICE_SCOPE;
        latestOpts.current.dictationRef.current?.setCommandsOnly(
          onOtherPage ||
            Boolean(latestOpts.current.routerRef.current?.stopped || latestOpts.current.flowDeps.asleepRef.current),
        );
        appLog("voice", `resuming main mic (${reason}${onOtherPage ? ":actions-only" : ""})`);
        latestOpts.current.dictationRef.current?.start();
      }
    };
    let wasHudOpen = isSpatialHudOpen();
    const unsubHud = subscribeSpatialHudUiState(() => {
      const nowOpen = isSpatialHudOpen();
      if (nowOpen === wasHudOpen) return;
      wasHudOpen = nowOpen;
      syncMainDictationMic(nowOpen ? "air-menu-open" : "air-menu-closed");
    });
    const onVisibility = () => {
      syncMainDictationMic(document.hidden ? "window-hidden" : "window-visible");
    };
    const onFocus = () => {
      if (!document.hidden) syncMainDictationMic("window-focus");
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);

    let live = true;
    let unlistenMiniBarText: (() => void) | null = null;
    void listen<{ text?: string; fromAirHud?: boolean }>(WATCHMAN_MINIBAR_VOICE_TEXT_EVENT, ({ payload }) => {
      if (!live || voicePanelOwner !== panelOwner.current) return;
      const spoken = payload?.text?.trim();
      if (!spoken) return;
      appLog(
        payload?.fromAirHud ? "voice.airhud_forward" : "voice.minibar_forward",
        `chars=${spoken.length}`,
      );
      handleDictationText(spoken, latestOpts.current.flowDeps, {
        fromAirHud: Boolean(payload?.fromAirHud),
      });
    }).then(
      (fn) => (live ? (unlistenMiniBarText = fn) : fn()),
      () => undefined,
    );

    return () => {
      live = false;
      unsubHud();
      unlistenMiniBarText?.();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  return { clearStopped, wakeCharacter, sayGoodbye, toggleMic, toggleAuto, openVoiceMode, endVoiceMode };
}

type VoiceButtonProps = {
  onText: (text: string) => void;
  onSend?: () => void;
  onAside?: (text: string) => boolean;
  readDraft?: () => string;
  clearDraft?: () => void;
  disabled?: boolean;
  sessionId?: string;
  /** Conversation surface this composer belongs to (`"chat"` or `"station:<id>"`), for hands-free auto-follow. */
  voiceScope?: VoiceScope;
  busy?: boolean;
  cwd?: string;
};

function useVoicePipeline({
  cwd,
  scopeKey,
  auto,
  voiceModeRef,
  asleepRef,
  handlers,
  setState,
  setAuto,
  setVoiceError,
}: {
  cwd: string;
  scopeKey: string | null;
  auto: boolean;
  voiceModeRef: MutableRefObject<boolean>;
  asleepRef: MutableRefObject<boolean>;
  handlers: MutableRefObject<VoiceHandlers>;
  setState: (next: DictationState) => void;
  setAuto: (next: boolean) => void;
  setVoiceError: (message: string | null) => void;
}) {
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const scopeKeyRef = useRef<string | null>(scopeKey);
  scopeKeyRef.current = scopeKey;
  const dictatedDraftRef = useRef("");
  const autoRef = useRef(false);
  autoRef.current = auto;
  const micLevel = useRef(0);
  const routerRef = useRef<VoiceRouter | null>(null);
  const dictationRef = useRef<Dictation | null>(null);
  const commandRef = useRef<(command: VoiceCommand, heard: string) => boolean>(() => false);
  const hold = useVoiceSendHold(routerRef, dictationRef, voiceModeRef, autoRef, handlers, dictatedDraftRef, scopeKeyRef);
  const flowDeps: DictationFlowDeps = {
    handlers, routerRef, dictationRef, voiceModeRef, autoRef, asleepRef, micLevel, cwdRef, dictatedDraftRef,
    ...hold, setState, setAuto, setVoiceError,
  };
  if (!routerRef.current) routerRef.current = createVoiceRouterInstance(flowDeps, commandRef);
  if (!dictationRef.current) dictationRef.current = createVoiceDictation(flowDeps);
  useSpeakingHoldSubscription(flowDeps);
  useEffect(() => {
    const releaseTakeover = installDuplexTakeoverListeners();
    const unsubInterrupt = onDuplexInterrupt((ev) => {
      if (ev.reason === "physical_takeover_esc" || ev.reason === "physical_takeover_mouse") {
        stopSpeaking();
      }
    });
    return () => {
      unsubInterrupt();
      releaseTakeover();
    };
  }, []);
  return { autoRef, micLevel, routerRef, dictationRef, commandRef, hold, flowDeps, dictatedDraftRef };
}

export function VoiceButton(props: VoiceButtonProps) {
  const { onText, onSend, onAside, readDraft, clearDraft, disabled = false, busy = false, sessionId, voiceScope, cwd = "" } = props;
  const status = useVoiceStatus();
  const prefs = JSON.parse(useSyncExternalStore(subscribeVoicePreferences, prefsSnapshot, prefsSnapshot)) as VoicePrefs;
  const surface = useSyncExternalStore(subscribeActiveVoiceSurface, activeVoiceSurface, activeVoiceSurface);
  const umaLiveActive = useSyncExternalStore(subscribeUmaLiveActive, isUmaLiveActive, isUmaLiveActive);
  const [state, setState] = useState<DictationState>("idle");
  const [auto, setAuto] = useState(false);
  const autoRef = useRef(false);
  autoRef.current = auto;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLSpanElement>(null);
  const [voiceMode, setVoiceMode] = useState(false);
  const root = useRef<HTMLSpanElement | null>(null);
  const shownHere = useOnShownPage(root, voiceMode);
  const resolvedScope = voiceScope ?? (sessionId ? sessionVoiceScope(sessionId) : null);
  const panelShown =
    shownHere &&
    surface !== OTHER_VOICE_SCOPE &&
    (surface === null || resolvedScope === null || surface === resolvedScope);
  const voiceModeRef = useRef(false);
  voiceModeRef.current = voiceMode;
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [chat, setChat] = useState(false);
  const [dancing, setDancing] = useState(false);

  const { asleep, sendCharacterAway, resetCharacterAway } = useCharacterSleepState(voiceModeRef, busy);
  const asleepRef = useRef(false);
  asleepRef.current = asleep;
  const handlers = useRef<VoiceHandlers>({ onText, onSend, onAside, readDraft, clearDraft });
  handlers.current = { onText, onSend, onAside, readDraft, clearDraft };
  const pipe = useVoicePipeline({
    cwd,
    scopeKey: resolvedScope ?? sessionId ?? null,
    auto,
    voiceModeRef,
    asleepRef,
    handlers,
    setState,
    setAuto,
    setVoiceError,
  });

  const ready = voiceReady(status);
  const listening = state !== "idle";
  useEffect(() => {
    if (ready) clearError("voice:unavailable");
  }, [ready]);

  const ctrl = useVoiceModeController(
    {
      ready, wakeWordEnabled: prefs.wakeWordEnabled, status, listening, auto, stopped, sessionId, handlers, voiceModeRef, ...pipe,
      setAuto, setVoiceMode, setVoiceError, setStopped, setChat, setDancing,
      sendCharacterAway, resetCharacterAway,
    },
    { root, voiceScope },
  );

  const liveCtrlRef = useRef(ctrl);
  liveCtrlRef.current = ctrl;
  useEffect(() => {
    if (resolvedScope !== CHAT_VOICE_SCOPE) return;
    registerChatVoiceControls({
      open: () => liveCtrlRef.current.openVoiceMode(),
      end: () => liveCtrlRef.current.endVoiceMode(),
      toggleMute: () => liveCtrlRef.current.toggleAuto(),
      isMuted: () => !autoRef.current,
      isVoiceActive: () => voiceModeRef.current,
      micLevel: () => pipe.micLevel.current,
    });
    return () => registerChatVoiceControls(null);
  }, [resolvedScope, pipe.micLevel]);

  useEffect(() => {
    if (resolvedScope === CHAT_VOICE_SCOPE) notifyUmaLiveVoiceState();
  }, [resolvedScope, auto, voiceMode]);

  pipe.commandRef.current = (command, heard) =>
    handleVoiceButtonCommand(command, heard, {
      router: pipe.routerRef.current!,
      dictation: pipe.dictationRef.current,
      handlers: handlers.current,
      speakBack: voiceModeRef.current,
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
      {pipe.hold.heldNotice ? (
        <div
          role="status"
          data-haru-voice-held=""
          className="absolute right-0 bottom-full z-30 mb-2 flex items-center gap-2 rounded-lg border border-amber-400/35 bg-surface px-2.5 py-1.5 text-[11.5px] whitespace-nowrap text-content shadow-lg"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-amber-400" />
          <span className="text-content/85">{pipe.hold.heldNotice.label}</span>
          <button
            type="button"
            onMouseDown={keepFocus}
            onClick={() => {
              pipe.hold.clearHeldNotice();
              pipe.routerRef.current?.sendNow();
            }}
            className="rounded bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent transition-colors hover:bg-accent/25"
          >
            Send anyway
          </button>
          <button
            type="button"
            onMouseDown={keepFocus}
            onClick={() => {
              pipe.hold.clearHeldNotice();
              pipe.hold.cancelSend();
              pipe.hold.unsent.current = false;
              pipe.dictatedDraftRef.current = "";
              handlers.current.clearDraft?.();
            }}
            className="rounded px-1.5 py-0.5 text-[11px] text-content/60 transition-colors hover:bg-content/10 hover:text-content"
          >
            Clear
          </button>
        </div>
      ) : null}
      {voiceMode && !(umaLiveActive && resolvedScope === CHAT_VOICE_SCOPE) ? (
        <VoiceMode
          shown={panelShown}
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
