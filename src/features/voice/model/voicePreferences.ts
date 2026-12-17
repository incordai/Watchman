// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The owner's voice choices, kept on this machine: which language to expect,
 * whether a last spoken "send" sends the message, and whether replies are
 * read aloud, in which voice, and whether notifications are spoken, in theirs.
 */

const LANGUAGE_KEY = "watchman.voice.language";
const SPOKEN_SEND_KEY = "watchman.voice.spokenSend";
const AUTO_SEND_KEY = "watchman.voice.autoSendMs";
const AUTO_SEND_ON_KEY = "watchman.voice.autoSend";
const READ_ALOUD_KEY = "watchman.voice.readAloud";
const SPEECH_VOICE_KEY = "watchman.voice.speechVoice";
const VOICE_SOURCE_KEY = "watchman.voice.source";
const ENGINE_VOICE_KEY = "watchman.voice.engineVoice";
const NOTIFY_SPEAK_KEY = "watchman.voice.notify";
const NOTIFY_SOURCE_KEY = "watchman.voice.notifySource";
const NOTIFY_ENGINE_VOICE_KEY = "watchman.voice.notifyEngineVoice";
const NOTIFY_SPEECH_VOICE_KEY = "watchman.voice.notifySpeechVoice";
const CLIP_SOUNDS_KEY = "watchman.voice.clipSounds";
const LIVE_WORK_NARRATION_KEY = "watchman.voice.liveNarration";
const WAKE_WORD_KEY = "watchman.voice.wakeWord";
const NOISE_SUPPRESSION_KEY = "watchman.voice.noiseSuppression";
const HARU_VOICE_FILTER_KEY = "watchman.voice.haruFilter";
const MEDIAPIPE_TTS_MODEL_KEY = "watchman.voice.mediapipeTtsModel";
const MEDIAPIPE_TTS_VOICE_KEY = "watchman.voice.mediapipeTtsVoice";

/** Who speaks replies: the Incord engine's voice, MediaPipe on-device neural TTS, or this computer's own. */
export type VoiceSource = "engine" | "mediapipe" | "system";
export type MediaPipeTtsModelPref = "kokoro" | "phonon" | "pocket-tts";

/**
 * Hands-free sends the message once the speaker has been quiet this long, while
 * `autoSend` is on (off by default, the owner, 2026-11-11: with it off a message goes
 * only on a spoken "send"/"go" or the send button).
 */
export const AUTO_SEND_CHOICES = [
  { value: "1000", label: "1 second" },
  { value: "2000", label: "2 seconds" },
  { value: "3000", label: "3 seconds" },
  { value: "5000", label: "5 seconds" },
] as const;
/** The pause chosen when none is, or one no longer offered (1.5 s was) is stored. */
const AUTO_SEND_DEFAULT_MS = 2000;
const CHANGE_EVENT = "watchman:voice-preferences";

export interface VoicePreferences {
  /** A BCP-47 tag, or "" for the system's language. */
  language: string;
  spokenSend: boolean;
  /** Hands-free: a pause sends the message. Off by default: only "send"/"go" or the button sends. */
  autoSend: boolean;
  /** Hands-free, with `autoSend` on: how long a pause sends the message. */
  autoSendMs: number;
  /** Speak the open session's replies. Off by default. */
  readAloud: boolean;
  /** A system voice by name, or "" for the system's default. */
  speechVoice: string;
  /** The engine's voice by default; the system's when chosen (speech.ts falls back to it anyway). */
  voiceSource: VoiceSource;
  /** An engine voice (engineSpeech.ts `fetchEngineVoices`), or "" for the engine's default. */
  engineVoice: string;
  /**
   * Say approval requests and decision cards aloud (readAloud.ts). Until the
   * owner sets it, it follows `readAloud`, which used to cover them.
   */
  notifySpeak: boolean;
  /** Notifications' own speaker and voices, apart from the replies'. */
  notifySource: VoiceSource;
  notifyEngineVoice: string;
  notifySpeechVoice: string;
  /** The character's short sounds with its animations (model/clipSounds.ts). On by default. */
  clipSounds: boolean;
  /** Stream live mid-task explanations while the agent builds and tests in hands-free mode. On by default. */
  liveWorkNarration: boolean;
  /** Local standby wake-word listener ("Hey Uma" / "Hi Uma" / "OK Uma") turns Hands-Free ON. On by default. */
  wakeWordEnabled: boolean;
  /** Pure-Rust WebRTC (`sonora`) high-pass + noise suppression + AGC2 before Rustpotter and STT. On by default. */
  noiseSuppression: boolean;
  /** Local Haru side-conversation guard: holds phone calls / talking to others in the input box instead of auto-sending. On by default. */
  haruVoiceFilter: boolean;
  /** MediaPipe local neural TTS `.litertlm` model choice (`"kokoro"` | `"phonon"` | `"pocket-tts"`). */
  mediapipeTtsModel: MediaPipeTtsModelPref;
  /** Selected MediaPipe local TTS voice ID (or "" for model default e.g. `"af_heart"`). */
  mediapipeTtsVoice: string;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: the choice lasts for this run only.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function parseVoiceSource(raw: string | null): VoiceSource {
  if (raw === "system") return "system";
  if (raw === "mediapipe") return "mediapipe";
  return "engine";
}

function parseMediaPipeModel(raw: string | null): MediaPipeTtsModelPref {
  if (raw === "phonon" || raw === "pocket-tts") return raw;
  return "kokoro";
}

export function loadVoicePreferences(): VoicePreferences {
  const readAloud = read(READ_ALOUD_KEY) === "true";
  const notifySpeak = read(NOTIFY_SPEAK_KEY);
  return {
    language: read(LANGUAGE_KEY) ?? "",
    spokenSend: read(SPOKEN_SEND_KEY) !== "false",
    autoSend: read(AUTO_SEND_ON_KEY) === "true",
    autoSendMs: AUTO_SEND_CHOICES.some((c) => c.value === read(AUTO_SEND_KEY))
      ? Number(read(AUTO_SEND_KEY))
      : AUTO_SEND_DEFAULT_MS,
    readAloud,
    speechVoice: read(SPEECH_VOICE_KEY) ?? "",
    voiceSource: parseVoiceSource(read(VOICE_SOURCE_KEY)),
    engineVoice: read(ENGINE_VOICE_KEY) ?? "",
    notifySpeak: notifySpeak == null ? readAloud : notifySpeak === "true",
    notifySource: parseVoiceSource(read(NOTIFY_SOURCE_KEY)),
    notifyEngineVoice: read(NOTIFY_ENGINE_VOICE_KEY) ?? "",
    notifySpeechVoice: read(NOTIFY_SPEECH_VOICE_KEY) ?? "",
    clipSounds: read(CLIP_SOUNDS_KEY) !== "false",
    liveWorkNarration: read(LIVE_WORK_NARRATION_KEY) !== "false",
    wakeWordEnabled: read(WAKE_WORD_KEY) !== "false",
    noiseSuppression: read(NOISE_SUPPRESSION_KEY) !== "false",
    haruVoiceFilter: read(HARU_VOICE_FILTER_KEY) !== "false",
    mediapipeTtsModel: parseMediaPipeModel(read(MEDIAPIPE_TTS_MODEL_KEY)),
    mediapipeTtsVoice: read(MEDIAPIPE_TTS_VOICE_KEY) ?? "",
  };
}

export const saveVoiceLanguage = (language: string) => write(LANGUAGE_KEY, language);
export const saveSpokenSend = (on: boolean) => write(SPOKEN_SEND_KEY, String(on));
export const saveAutoSendMs = (ms: string) => write(AUTO_SEND_KEY, ms);
export const saveAutoSend = (on: boolean) => write(AUTO_SEND_ON_KEY, String(on));
export const saveReadAloud = (on: boolean) => write(READ_ALOUD_KEY, String(on));
export const saveSpeechVoice = (name: string) => write(SPEECH_VOICE_KEY, name);
export const saveVoiceSource = (source: VoiceSource) => write(VOICE_SOURCE_KEY, source);
export const saveEngineVoice = (name: string) => write(ENGINE_VOICE_KEY, name);
export const saveNotifySpeak = (on: boolean) => write(NOTIFY_SPEAK_KEY, String(on));
export const saveNotifySource = (source: VoiceSource) => write(NOTIFY_SOURCE_KEY, source);
export const saveNotifyEngineVoice = (name: string) => write(NOTIFY_ENGINE_VOICE_KEY, name);
export const saveNotifySpeechVoice = (name: string) => write(NOTIFY_SPEECH_VOICE_KEY, name);
export const saveClipSounds = (on: boolean) => write(CLIP_SOUNDS_KEY, String(on));
export const saveLiveWorkNarration = (on: boolean) => write(LIVE_WORK_NARRATION_KEY, String(on));
export const saveWakeWordEnabled = (on: boolean) => write(WAKE_WORD_KEY, String(on));
export const saveNoiseSuppression = (on: boolean) => write(NOISE_SUPPRESSION_KEY, String(on));
export const saveHaruVoiceFilter = (on: boolean) => write(HARU_VOICE_FILTER_KEY, String(on));
export const saveMediaPipeTtsModel = (model: MediaPipeTtsModelPref) => write(MEDIAPIPE_TTS_MODEL_KEY, model);
export const saveMediaPipeTtsVoice = (voice: string) => write(MEDIAPIPE_TTS_VOICE_KEY, voice);

/** The language the model is told: the owner's choice, else the system's. */
export const dictationLanguage = () =>
  loadVoicePreferences().language || (typeof navigator !== "undefined" ? navigator.language : "") || "en";

export function subscribeVoicePreferences(listener: () => void) {
  window.addEventListener(CHANGE_EVENT, listener);
  return () => window.removeEventListener(CHANGE_EVENT, listener);
}

/** Languages offered in Settings; any other system language still works through "System". */
export const VOICE_LANGUAGES = [
  { value: "", label: "System language" },
  { value: "en", label: "English" },
  { value: "hi", label: "Hindi" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
  { value: "pt", label: "Portuguese" },
  { value: "it", label: "Italian" },
  { value: "ja", label: "Japanese" },
  { value: "zh", label: "Chinese" },
  { value: "ko", label: "Korean" },
  { value: "ar", label: "Arabic" },
  { value: "ru", label: "Russian" },
] as const;
