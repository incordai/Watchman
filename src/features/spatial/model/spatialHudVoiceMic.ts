// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Direct Microphone Voice Command Listener for the standalone Spatial Air-HUD window (`air-hud.html`).
 *
 * Why this runs inside `spatial-hud` itself:
 *   When the Air Menu opens, Watchman minimizes its main window onto the floating bar (`goToBar()`).
 *   On macOS, hiding the main WKWebView window causes Apple WebKit to throttle/suspend that hidden
 *   window's `AudioWorklet` microphone thread. Running this lightweight listener directly inside
 *   the visible, focused `spatial-hud` overlay guarantees 100% responsive voice commands ("Brief me",
 *   "Pass", "Read", "Draft", "Projects", "X", "YouTube", "Option A", "Back", "Close menu") via the
 *   exact same `inmem` STT pipeline as the main app, even when the main window is minimized!
 */

import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { isWebClient } from "../../../platform/web/mode";
import { appLog } from "../../../shared/appLog";
import { MINIBAR_VOICE_EVENT, type BarVoice } from "../../minibar/model/minibar";
import { openMicrophone, type Capture } from "../../voice/model/dictation";
import { isInvalidAmbientUtterance } from "../../voice/model/haruVoiceFilter";
import { denoiseVoicePcm } from "../../voice/model/sonoraAudio";
import { isSpeaking, saidRecently, speak, stopSpeaking, wordsBeingSaid } from "../../voice/model/speech";
import { isVoiceEcho } from "../../voice/model/voiceEcho";
import { languageCode, transcribePhrase } from "../../voice/model/voiceEngine";
import { dictationLanguage, loadVoicePreferences } from "../../voice/model/voicePreferences";
import { isNonSpeech, PhraseSegmenter, toPcm16 } from "../../voice/model/voiceSegmenter";
import { loadWakeIdentity, matchWakeWord } from "../../voice/model/wakeWord";
import {
  closeSpatialHud,
  setSpatialHudBanner,
  tryHandleSpatialHudVoice,
  WATCHMAN_MINIBAR_VOICE_TEXT_EVENT,
} from "./spatialHudCatalog";
import { stopSpatialVoiceTour, tryHandleSpatialTourVoice } from "./spatialVoiceTour";

const HUD_VOICE_KEEP_WORDS: readonly string[] = [
  "hey uma",
  "uma",
  "open watchman",
  "show watchman",
  "stop",
  "stop talking",
  "yes",
  "no",
  "confirm",
  "cancel",
  "brief",
  "brief me",
  "read all",
  "four corners",
  "dashboard",
  "clear corners",
  "pass",
  "next",
  "skip",
  "read",
  "draft",
  "reply",
  "post",
  "search",
  "projects",
  "open projects",
  "chat",
  "open chat",
  "x",
  "open x",
  "twitter",
  "open twitter",
  "youtube",
  "open youtube",
  "spotify",
  "open spotify",
  "github",
  "open github",
  "gmail",
  "email",
  "open email",
  "open gmail",
  "apple tv",
  "open apple tv",
  "drive",
  "google drive",
  "open drive",
  "instagram",
  "open instagram",
  "tiktok",
  "open tiktok",
  "notepad",
  "open notepad",
  "notes",
  "pages",
  "open notes",
  "whiteboard",
  "open whiteboard",
  "memory graph",
  "graph",
  "option a",
  "option b",
  "option c",
  "option d",
  "back",
  "go back",
  "exit",
  "close",
  "close app",
  "close menu",
  "minimize",
  "minimize app",
  "gesture off",
  "gestures off",
  "close gesture",
  "stop gesture",
  "turn off gestures",
  "disable gestures",
  "voice only",
  "only voice",
  "gesture on",
  "turn on gestures",
  "open",
];

export const HUD_VOICE_PROMPT =
  "Hey Uma, open Watchman, open air menu, stop, go back, back, close app, close, gesture off, voice only, gesture on, yes, no, pass, next, brief me, projects, chat, notes, notepad, memory, whiteboard, inbox, settings, browser, Codex, Claude, Gemini, Grok, X, Instagram, TikTok, YouTube, Spotify, GitHub, Gmail, Apple TV, option A, option B, option C, close menu, minimize.";

const OPEN_WATCHMAN_RE =
  /^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar|oman)\s*,?\s*)?(?:open|show|bring\s+back|back\s+to|return\s+to|focus|restore)\s+(?:watchman|the\s+app|main\s+app|full\s+app)\s*[.!?]*$/i;

function speakHudReply(line: string): void {
  const prefs = loadVoicePreferences();
  void speak(line, {
    source: prefs.voiceSource,
    engineVoice: prefs.engineVoice,
    voiceName: prefs.speechVoice || undefined,
    lang: prefs.language || undefined,
    what: "spatial-wake-reply",
  });
}

export interface SpatialHudVoiceMicDeps {
  openMic?: typeof openMicrophone;
  transcribe?: typeof transcribePhrase;
  denoise?: typeof denoiseVoicePcm;
  handleTour?: typeof tryHandleSpatialTourVoice;
  handleHud?: typeof tryHandleSpatialHudVoice;
  speakingNow?: () => boolean;
  stopSpeech?: () => void;
  isEcho?: (text: string) => boolean;
}

/**
 * Explicit Air Menu barge-in STOP/NAVIGATION control words that bypass `isVoiceEcho` so you can
 * cut Uma off mid-speech with "stop", "next", "pass", "exit", "back", or "close".
 * CRITICAL: NEVER include "yes"/"yeah"/"yep"/"no"/"nope" here — Uma's own sub-menu prompt literally
 * says "Say yes, no for next, or pass to exit", so bypassing echo for "yes" caused Uma's own speaker
 * to self-confirm and auto-open Projects!
 */
const BARGE_IN_CONTROL_RE =
  /^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar)\s*,?\s*)?(?:stop|stop\s+talking|stop\s+speaking|quiet|be\s+quiet|silence|shut\s+up|hold\s+on|back|go\s+back|return|previous|next|pass|pass\s+it|paas|pars|bus|bass|past|path|pause|exit|skip|close|close\s+app|close\s+menu|cancel|minimize|minimize\s+app|close\s+gesture|close\s+gestures|stop\s+gesture|gesture\s+off|voice\s+only|turn\s+off\s+gestures?|brief\s+me|open\s+(?:air\s+menu|items|menu|projects|chat|notes|notepad|pages|memory|whiteboard|inbox|settings|browser|x|twitter|instagram|tiktok|youtube|spotify|github|gmail|email|apple\s+tv|drive))\s*[.!?]*$/i;

/**
 * Starts a self-contained microphone listener for the visible `spatial-hud` window.
 * Supports real-time barge-in: even while Uma is speaking an explanation or briefing,
 * saying "stop", "go back", "next", "pass", "close app", or any other command immediately
 * interrupts TTS and runs your command right away (never starving the segmenter of silence frames!).
 * Returns a synchronous stop function that immediately releases the microphone tracks.
 */
export function startSpatialHudVoiceMic(deps: SpatialHudVoiceMicDeps = {}): () => void {
  const openMic = deps.openMic ?? openMicrophone;
  const transcribe = deps.transcribe ?? transcribePhrase;
  const denoise = deps.denoise ?? denoiseVoicePcm;
  const handleTour = deps.handleTour ?? tryHandleSpatialTourVoice;
  const handleHud = deps.handleHud ?? tryHandleSpatialHudVoice;
  const speakingNow = deps.speakingNow ?? isSpeaking;
  const stopSpeech = deps.stopSpeech ?? stopSpeaking;
  const checkEcho =
    deps.isEcho ??
    ((t: string, sayingSnapshot = "") =>
      isVoiceEcho(t, saidRecently(), `${sayingSnapshot} ${wordsBeingSaid()}`.trim()));

  let stopped = false;
  let capture: Capture | null = null;
  let inFlight = 0;
  let mainVoiceSpeaking = false;
  let lastSayingSnapshot = "";
  let lastSayingAt = 0;
  let ttsActiveUntil = 0;
  let unlistenMainVoice: (() => void) | null = null;
  if (!isWebClient() && typeof window !== "undefined") {
    void listen<BarVoice | null>(MINIBAR_VOICE_EVENT, ({ payload }) => {
      mainVoiceSpeaking = Boolean(payload?.speaking);
    })
      .then((fn) => {
        if (stopped) fn();
        else unlistenMainVoice = fn;
      })
      .catch(() => undefined);
  }
  const anyVoiceSpeaking = () => speakingNow() || mainVoiceSpeaking;

  // Match main-app PhraseSegmenter acoustic quality (minLevel 0.008, aboveFloor 2.9, voicing 0.48)
  // so room noise / TV audio doesn't trigger phantom words, while keeping fast 340 ms command silence!
  const segmenter = new PhraseSegmenter({
    minLevel: 0.008,
    aboveFloor: 2.9,
    voicing: 0.48,
    minVoicedMs: 180,
    minCommandMs: 90,
    preRollMs: 420,
    silenceMs: 340,
    maxMs: 6_000,
  });

  const handleSamples = async (
    samples: Float32Array,
    capturedWhileSpeaking: boolean,
    sayingAtCapture: string,
  ) => {
    if (stopped || inFlight >= 1) return;
    inFlight += 1;
    try {
      const rawPcm = toPcm16(samples);
      const cleaned = await denoise(rawPcm).catch(() => ({ pcm: rawPcm, denoised: false }));
      if (stopped) return;
      const lang = languageCode(dictationLanguage());
      const rawText = await transcribe(
        cleaned.pcm,
        lang,
        HUD_VOICE_PROMPT,
        "",
        HUD_VOICE_KEEP_WORDS,
      ).catch((err) => {
        appLog("spatial.hud_voice_stt_err", String(err).slice(0, 140));
        return "";
      });
      if (stopped) return;
      const text = rawText.trim();
      if (!text || isNonSpeech(text) || isInvalidAmbientUtterance(text)) return;

      const isBargeControl = BARGE_IN_CONTROL_RE.test(text);
      if (!isBargeControl && checkEcho(text, sayingAtCapture)) {
        appLog("spatial.hud_voice_echo_dropped", `chars=${text.length}`);
        return;
      }
      // While Uma is actively speaking an explanation or sub-menu prompt, block short 1-2 word
      // ambient/speaker-bleed fragments ("Yes.", "Yeah.", "Okay.", "No.") unless they are explicit
      // barge-in control commands (`stop`, `next`, `pass`, `back`, `open X`, `brief me`) or
      // addressed with "Hey Uma" — while allowing genuine non-echo >=3-word user questions to
      // interrupt immediately!
      const wordsInText = text.split(/\s+/).filter(Boolean).length;
      if (
        (capturedWhileSpeaking || anyVoiceSpeaking()) &&
        !isBargeControl &&
        !OPEN_WATCHMAN_RE.test(text) &&
        wordsInText < 3
      ) {
        const wakeIdEarly = loadWakeIdentity();
        const addressedEarly = matchWakeWord(text, {
          name: wakeIdEarly.name,
          pronunciations: wakeIdEarly.pronunciations,
          mode: "standby",
        });
        if (!addressedEarly) {
          appLog("spatial.hud_voice_tts_dropped", `text=${JSON.stringify(text.slice(0, 60))}`);
          return;
        }
      }
      appLog(
        "spatial.hud_voice_heard",
        `text=${JSON.stringify(text.slice(0, 80))}${capturedWhileSpeaking ? " barge_in=1" : ""}`,
      );

      // Immediate barge-in: the moment the user speaks ANY control or non-echo command while Uma is
      // talking, cut off current TTS right away instead of making them wait for the full explanation!
      if (capturedWhileSpeaking || anyVoiceSpeaking() || isBargeControl) {
        stopSpeech();
      }

      // "Open Watchman" / "Show Watchman" / "Back to Watchman" -> close Air Menu & bring the ONE Voice Agent back into the app!
      if (OPEN_WATCHMAN_RE.test(text)) {
        stopSpatialVoiceTour(false);
        appLog("spatial.hud_voice_handled", "kind=open_watchman");
        if (!isWebClient()) {
          void invoke("spatial_hud_focus_main").catch(() => closeSpatialHud());
        } else {
          closeSpatialHud();
        }
        return;
      }

      // Strip optional "Hey Uma" prefix; if bare "Hey Uma", acknowledge immediately!
      const wakeId = loadWakeIdentity();
      const wakeMatch = matchWakeWord(text, {
        name: wakeId.name,
        pronunciations: wakeId.pronunciations,
        mode: "standby",
      });
      const effectiveText = wakeMatch ? wakeMatch.remainder.trim() : text;
      if (wakeMatch && !effectiveText) {
        appLog("spatial.hud_voice_handled", `kind=wake_ack phrase=${JSON.stringify(wakeMatch.matchedPhrase)}`);
        setSpatialHudBanner("Yes, I'm here — ask anything, say an app name, or brief me");
        speakHudReply("Yes, I'm here.");
        return;
      }

      const tourRes = await handleTour(effectiveText);
      if (tourRes.handled) {
        appLog("spatial.hud_voice_handled", `kind=tour summary=${tourRes.summary ?? "ok"}`);
        return;
      }
      const hudRes = await handleHud(effectiveText);
      if (hudRes.handled) {
        // Switching to a direct HUD command ("go back", "close app", "open X", "stop") interrupts any running tour cleanly
        stopSpatialVoiceTour(false);
        appLog("spatial.hud_voice_handled", `kind=hud summary=${hudRes.summary ?? "ok"}`);
        if (hudRes.summary) setSpatialHudBanner(hudRes.summary);
        return;
      }

      // UNIFIED SINGLE VOICE AGENT RELAY:
      // Any speech that isn't an Air Menu tap/navigation command (AI questions, coding tasks,
      // Computer Use like "open YouTube and search...", model switching, etc.) flows straight
      // into Watchman's ONE Voice Agent (`VoiceButton` -> `handleDictationText` -> `VoiceRouter`)!
      // Ignore tiny 1-word ambient fragments unless addressed with "Hey Uma" so background room
      // noise never spams the AI chat while Air Menu is open.
      const wordCount = effectiveText.split(/\s+/).filter(Boolean).length;
      if (!isWebClient() && (wakeMatch || wordCount >= 2)) {
        stopSpatialVoiceTour(false);
        appLog("spatial.hud_voice_relay_uma", `words=${wordCount} chars=${effectiveText.length}`);
        void emit(WATCHMAN_MINIBAR_VOICE_TEXT_EVENT, {
          text: effectiveText,
          fromAirHud: true,
        }).catch(() => undefined);
      }
    } finally {
      inFlight = Math.max(0, inFlight - 1);
    }
  };

  void openMic((samples) => {
    if (stopped) return;
    const nowMs = Date.now();
    const isTtsActiveNow = anyVoiceSpeaking();
    if (isTtsActiveNow) {
      // Keep a 900 ms post-TTS tail so Uma's final spoken words recorded before silence closes
      // the segmenter are ALWAYS marked `capturedWhileSpeaking = true` and dropped as system voice!
      ttsActiveUntil = nowMs + 900;
    }
    const capturedDuringOrRightAfterTts = isTtsActiveNow || nowMs < ttsActiveUntil;
    const currentWords = wordsBeingSaid();
    if (currentWords) {
      lastSayingSnapshot = currentWords;
      lastSayingAt = nowMs;
    }
    const sayingSnapshot = currentWords || (nowMs - lastSayingAt <= 900 ? lastSayingSnapshot : "");
    // CRITICAL: ALWAYS push EVERY audio frame (speech AND trailing silence!) into `segmenter`
    // so explicit barge-in commands ("stop", "next", "pass", "exit", "back", "close") close & fire
    // in ~320 ms while TTS is playing, while ALL system-voice echo/bleed is dropped!
    for (const phrase of segmenter.push(samples)) {
      void handleSamples(phrase.samples, capturedDuringOrRightAfterTts, sayingSnapshot);
    }
  })
    .then((cap) => {
      if (stopped) {
        cap.stop();
        return;
      }
      capture = cap;
      appLog("spatial.hud_voice_ready");
    })
    .catch((err) => {
      appLog("spatial.hud_voice_unavailable", String(err).slice(0, 140));
    });

  return () => {
    stopped = true;
    unlistenMainVoice?.();
    unlistenMainVoice = null;
    if (capture) {
      try {
        capture.stop();
      } catch {
        // ignore teardown errors
      }
      capture = null;
    }
  };
}
