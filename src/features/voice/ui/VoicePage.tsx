// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { LoaderCircle } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { InfoTooltip, InsideSettingsTab, SettingsTabs } from "../../settings/ui/settingsControls";
import { Switch } from "../../memory/ui/Switch";
import { speechUnavailableText } from "../model/modelDownloads";
import { fetchVoiceStatus, type VoiceStatus } from "../model/voiceEngine";
import { EngineModelRows } from "./EngineModelRows";
import {
  AUTO_SEND_CHOICES,
  loadVoicePreferences,
  saveAutoSend,
  saveAutoSendMs,
  saveEngineVoice,
  saveMediaPipeTtsModel,
  saveMediaPipeTtsVoice,
  saveReadAloud,
  saveSpeechVoice,
  saveVoiceSource,
  saveSpokenSend,
  saveVoiceLanguage,
  subscribeVoicePreferences,
  VOICE_LANGUAGES,
  type MediaPipeTtsModelPref,
  type VoiceSource,
} from "../model/voicePreferences";
import {
  clearMediaPipeTtsCache,
  getMediaPipeTtsState,
  MEDIAPIPE_TTS_MODEL_LIST,
  MEDIAPIPE_TTS_MODELS,
  preloadMediaPipeTts,
  refreshCachedMediaPipeTtsModels,
  subscribeMediaPipeTtsState,
  supportsMediaPipeAudioWasm,
} from "../model/mediapipeTts";
import {
  ensureHandLandmarker,
  getHandTrackerState,
  HAND_LANDMARKER_APPROX_MB,
  refreshCachedHandModel,
  subscribeHandTrackerState,
} from "../../spatial/model/mediapipeHandGesture";
import {
  loadSpatialHudPrefs,
  openSpatialHud,
  saveSpatialHudPrefs,
  subscribeSpatialHudPrefs,
} from "../../spatial/model/spatialHudCatalog";
import { speak, speechAvailable, speechVoices } from "../model/speech";
import { logSpeech } from "../model/speechLog";
import { DEFAULT_ENGINE_VOICE, fetchEngineVoices } from "../model/engineSpeech";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { announceVoiceStatus } from "./useVoiceStatus";
import { VoiceAvatarSetting } from "./VoiceAvatarSetting";
import { TeachVoiceModal } from "./TeachVoiceModal";
import { WakeWordTrainerCard } from "./WakeWordTrainerCard";
import {
  fetchApiPool,
  updateApiPoolConfig,
  type ApiPoolSnapshot,
} from "../../providers/model/apiKeyPool";

const preferencesSnapshot = () => JSON.stringify(loadVoicePreferences());

type VoicePrefs = ReturnType<typeof loadVoicePreferences>;

function DictationSection({ prefs, onTeach }: { prefs: VoicePrefs; onTeach: () => void }) {
  return (
    <div className="space-y-6">
      <Card title="Dictation" description="How the microphone in the chat box behaves.">
        <SettingRow label="Language" description="What you will speak. System uses this computer's language.">
          <SearchableSelect
            variant="pill"
            align="end"
            label="Dictation language"
            value={prefs.language}
            options={VOICE_LANGUAGES}
            onChange={saveVoiceLanguage}
          />
        </SettingRow>
        <SettingRow
          label="Say “send” or “go” to send"
          description="Saying “send”, “send it”, “go”, “go ahead” or “submit” on its own, after a short pause, sends the message. “Send” also works at the end of what you say. A sentence that just ends in “go”, such as “let's go”, is typed."
        >
          <Switch label="Say send or go to send" on={prefs.spokenSend} onChange={saveSpokenSend} />
        </SettingRow>
        <SettingRow
          label="Hands-free: send after a pause"
          description="Off: hands-free sends only when you say “send” or “go”, or press send. On: it also sends once you have been quiet this long. It never sends while you are talking, while your words are still being written, or while the voice is speaking."
        >
          <div className="flex items-center gap-2">
            {prefs.autoSend ? (
              <SearchableSelect
                variant="pill"
                align="end"
                label="Pause before sending"
                value={String(prefs.autoSendMs)}
                options={AUTO_SEND_CHOICES}
                onChange={saveAutoSendMs}
              />
            ) : null}
            <Switch label="Hands-free sends after a pause" on={prefs.autoSend} onChange={saveAutoSend} />
          </div>
        </SettingRow>
      </Card>

      <Card title="Voice commands" description="Short spoken commands such as “sleep” and “stop”.">
        <SettingRow
          label="Teach your voice"
          description="If a command is not heard the way you say it, say it three times here. Watchman keeps the words it heard, on this device, as your own way to say it."
        >
          <button type="button" onClick={onTeach} className="btn btn-sm">
            Teach…
          </button>
        </SettingRow>
        <WakeWordTrainerCard />
      </Card>
    </div>
  );
}

function RepliesSection({
  prefs,
  voices,
  engineVoices,
}: {
  prefs: VoicePrefs;
  voices: string[];
  engineVoices: string[];
}) {
  const mpState = useSyncExternalStore(
    subscribeMediaPipeTtsState,
    getMediaPipeTtsState,
    getMediaPipeTtsState,
  );
  const mpSpec = MEDIAPIPE_TTS_MODELS[prefs.mediapipeTtsModel] ?? MEDIAPIPE_TTS_MODELS.kokoro;
  const mpVoices = mpState.modelId === prefs.mediapipeTtsModel && mpState.voices.length > 0
    ? mpState.voices
    : [...mpSpec.fallbackVoices];

  const voiceDesc =
    prefs.voiceSource === "mediapipe"
      ? `Which MediaPipe ${mpSpec.id} voice reads replies locally on this device (0 API cost, streaming).`
      : prefs.voiceSource === "engine"
        ? engineVoices.length
          ? "Which Incord voice reads replies. American (a…) and British (b…) English; f and m for female and male."
          : "The Incord engine offers no voices yet."
        : "Which of this computer's voices reads replies.";

  return (
    <Card
      title="Replies"
      description="Hear the open conversation's replies. Long replies are summarized; code and paths are left on screen. Approval requests and decisions have their own voice, under Settings › General › Spoken notifications."
    >
      <SettingRow
        label="Read replies aloud"
        description={
          speechAvailable()
            ? "Hands-free stops listening while a reply is read, then listens again. Press the microphone to interrupt."
            : "This computer offers no voices to Watchman."
        }
      >
        <Switch label="Read replies aloud" on={prefs.readAloud} onChange={saveReadAloud} />
      </SettingRow>
      <SettingRow
        label="Speaker"
        description="Incord engine voice, MediaPipe on-device neural TTS (free, fast, streaming via WebGPU/WASM), or this computer's system voice."
      >
        <SearchableSelect
          variant="pill"
          align="end"
          label="Who reads replies"
          value={prefs.voiceSource}
          options={[
            { value: "engine", label: "Incord voice" },
            { value: "mediapipe", label: "MediaPipe Local TTS (Free · Fast)" },
            { value: "system", label: "This computer's voices" },
          ]}
          onChange={(value) => {
            const next: VoiceSource =
              value === "system" || value === "mediapipe" ? value : "engine";
            saveVoiceSource(next);
          }}
        />
      </SettingRow>
      <SettingRow label="Voice" description={voiceDesc}>
        <span className="flex items-center gap-2">
          {prefs.voiceSource === "mediapipe" ? (
            <SearchableSelect
              variant="pill"
              align="end"
              label="MediaPipe voice"
              value={prefs.mediapipeTtsVoice}
              options={[
                { value: "", label: `Default (${mpSpec.defaultVoice})` },
                ...mpVoices.map((name) => ({ value: name, label: name })),
              ]}
              onChange={saveMediaPipeTtsVoice}
            />
          ) : prefs.voiceSource === "engine" ? (
            <SearchableSelect
              variant="pill"
              align="end"
              label="Incord voice"
              value={prefs.engineVoice}
              options={[
                { value: "", label: `Default (${DEFAULT_ENGINE_VOICE})` },
                ...engineVoices.map((name) => ({ value: name, label: name })),
              ]}
              onChange={saveEngineVoice}
            />
          ) : (
            <SearchableSelect
              variant="pill"
              align="end"
              label="Reply voice"
              value={prefs.speechVoice}
              options={[
                { value: "", label: "System voice" },
                ...voices.map((name) => ({ value: name, label: name })),
              ]}
              onChange={saveSpeechVoice}
            />
          )}
          <button
            type="button"
            disabled={prefs.voiceSource === "system" && !speechAvailable()}
            onClick={() => {
              logSpeech("try", { what: "reply-voice", allowedBy: "settings-try" });
              const useMp = prefs.voiceSource === "mediapipe" && supportsMediaPipeAudioWasm();
              void speak("This is how replies will sound. Do you want me to go on?", {
                voiceName: prefs.speechVoice || undefined,
                source: useMp ? "mediapipe" : prefs.voiceSource === "mediapipe" ? "engine" : prefs.voiceSource,
                engineVoice: useMp ? prefs.mediapipeTtsVoice || mpSpec.defaultVoice : prefs.engineVoice,
                mediapipeModel: prefs.mediapipeTtsModel,
              });
            }}
            className="h-7 rounded-md border border-content/15 px-3 text-[12px] text-content/80 hover:border-content/30 hover:bg-content/10 hover:text-content disabled:opacity-40"
          >
            Try
          </button>
        </span>
      </SettingRow>
    </Card>
  );
}

function SpatialAirHudCard() {
  const tracker = useSyncExternalStore(
    subscribeHandTrackerState,
    getHandTrackerState,
    getHandTrackerState,
  );
  const hudPrefs = JSON.parse(
    useSyncExternalStore(
      subscribeSpatialHudPrefs,
      () => JSON.stringify(loadSpatialHudPrefs()),
      () => JSON.stringify(loadSpatialHudPrefs()),
    ),
  ) as ReturnType<typeof loadSpatialHudPrefs>;
  const isBusy = tracker.status === "downloading" || tracker.status === "loading";

  useEffect(() => {
    void refreshCachedHandModel();
  }, []);

  const statusText =
    tracker.status === "downloading"
      ? `Downloading ${tracker.progressPct}% (~${HAND_LANDMARKER_APPROX_MB} MB)`
      : tracker.status === "loading"
        ? `Loading ${tracker.delegate ?? "Vision"}…`
        : tracker.status === "ready"
          ? `Ready · ${tracker.delegate ?? "CPU"}`
          : tracker.status === "error"
            ? `Error: ${tracker.error.slice(0, 90)}`
            : tracker.cached
              ? "Cached offline (~7.5 MB)"
              : `Not downloaded (~${HAND_LANDMARKER_APPROX_MB} MB)`;

  return (
    <Card
      title="Spatial Air-Menu (Transparent Desktop Overlay · Gesture + Voice)"
      description="Raise your Open Palm anywhere to summon transparent floating app icons directly over your Mac screen (no buttons needed), or say “show menu” / “brief me”."
    >
      <SettingRow
        label="Raise hand to open Air Menu automatically"
        description="Watches quietly in standby (~5 FPS) so raising an Open Palm opens the transparent desktop Air Menu with zero clicks."
      >
        <Switch
          label="Raise hand to open Air Menu automatically"
          on={hudPrefs.gestureWakeEnabled}
          onChange={(on) => saveSpatialHudPrefs({ gestureWakeEnabled: on })}
        />
      </SettingRow>
      <SettingRow
        label="Hand tracking model"
        description="Local 7.5 MB MediaPipe HandLandmarker (cached offline). Voice phrases: “show menu”, “brief me”, “pass”, “read”, “draft”, “close menu”."
      >
        <span className="flex flex-wrap items-center gap-2">
          <span
            title={tracker.error || undefined}
            className={`rounded-sm px-2 py-0.5 text-[11px] font-medium ${
              tracker.status === "ready"
                ? "bg-emerald-500/15 text-emerald-400"
                : tracker.status === "error"
                  ? "bg-red-500/15 text-red-400"
                  : "bg-content/10 text-content/70"
            }`}
          >
            {statusText}
          </span>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void ensureHandLandmarker().catch(() => undefined)}
            className="h-7 rounded-md border border-content/15 px-2.5 text-[12px] text-content/85 hover:border-content/30 hover:bg-content/10 disabled:opacity-40"
          >
            {tracker.status === "ready" ? "Reload" : tracker.cached ? "Load Model" : "Download Model"}
          </button>
          <button
            type="button"
            onClick={() => openSpatialHud()}
            className="h-7 rounded-md bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90"
          >
            Open Air Menu
          </button>
        </span>
      </SettingRow>
      <SettingRow
        label="Point hold-to-open speed"
        description="How long to point your index finger at an icon to open it without pinching or speaking."
      >
        <span className="flex items-center gap-1.5">
          {[450, 650, 900].map((ms) => (
            <button
              key={ms}
              type="button"
              onClick={() => saveSpatialHudPrefs({ dwellMs: ms })}
              className={`h-7 rounded-md border px-2.5 text-[12px] ${
                hudPrefs.dwellMs === ms
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-content/15 text-content/75 hover:bg-content/10"
              }`}
            >
              {ms}ms
            </button>
          ))}
        </span>
      </SettingRow>
    </Card>
  );
}

function MediaPipeLocalTtsCard({ prefs }: { prefs: VoicePrefs }) {
  const mp = useSyncExternalStore(
    subscribeMediaPipeTtsState,
    getMediaPipeTtsState,
    getMediaPipeTtsState,
  );
  const wasmSupported = supportsMediaPipeAudioWasm();
  const spec = MEDIAPIPE_TTS_MODELS[prefs.mediapipeTtsModel] ?? MEDIAPIPE_TTS_MODELS.kokoro;
  const isCached = mp.cachedModels.includes(prefs.mediapipeTtsModel);
  const isLoaded = !wasmSupported || (mp.status === "ready" && mp.modelId === prefs.mediapipeTtsModel);
  const isBusy = wasmSupported && (mp.status === "downloading" || mp.status === "loading");

  useEffect(() => {
    if (wasmSupported) void refreshCachedMediaPipeTtsModels();
  }, [wasmSupported]);

  const statusText = !wasmSupported
    ? "Ready · Native Local Kokoro-82M (macOS Rust Engine)"
    : mp.status === "downloading"
      ? `Downloading ${mp.progressPct}% (${mp.downloadedMB}/${mp.totalMB} MB)`
      : mp.status === "loading"
        ? `Loading ${mp.delegate ?? "WASM"}…`
        : isLoaded
          ? `Ready · ${mp.delegate ?? "WASM"}${mp.lastRtf !== null ? ` · ${mp.lastRtf}× RTF` : ""}${mp.lastLatencyMs !== null ? ` · ${mp.lastLatencyMs}ms` : ""}`
          : mp.status === "error"
            ? `Error: ${mp.error.slice(0, 110)}`
            : isCached
              ? "Cached offline"
              : `Not downloaded (~${spec.approxMB} MB)`;

  return (
    <Card
      title="Local Neural TTS (Free · On-Device · Streaming)"
      description={
        wasmSupported
          ? "Runs Google AI Edge / MediaPipe open-weight .litertlm speech models directly in Watchman via WebGPU/WASM — zero cloud cost, zero 30s limit, cached once for offline use."
          : "macOS WebKit does not support Wasm Relaxed-SIMD yet, so Watchman automatically runs your already-installed native Rust Kokoro-82M engine (zero duplicate download, zero cloud cost)."
      }
    >
      <SettingRow
        label="Use MediaPipe Local TTS for replies"
        description="Speaks replies directly on this device using MediaPipe streaming neural TTS (auto-falls back to Incord engine if not loaded)."
      >
        <Switch
          label="Use MediaPipe Local TTS for replies"
          on={prefs.voiceSource === "mediapipe"}
          onChange={(on) => saveVoiceSource(on ? "mediapipe" : "engine")}
        />
      </SettingRow>
      <SettingRow label="Neural TTS model" description={spec.description}>
        <SearchableSelect
          variant="pill"
          align="end"
          label="MediaPipe TTS model"
          value={prefs.mediapipeTtsModel}
          options={MEDIAPIPE_TTS_MODEL_LIST.map((m) => ({
            value: m.id,
            label: m.label,
          }))}
          onChange={(value) => {
            const next: MediaPipeTtsModelPref =
              value === "phonon" || value === "pocket-tts" ? value : "kokoro";
            saveMediaPipeTtsModel(next);
            saveMediaPipeTtsVoice("");
          }}
        />
      </SettingRow>
      <SettingRow label="Model status & test" description="Download once into local offline cache, then test live streaming latency.">
        <span className="flex flex-wrap items-center gap-2">
          <span
            title={mp.error || undefined}
            className={`rounded-sm px-2 py-0.5 text-[11px] font-medium ${
              isLoaded
                ? "bg-emerald-500/15 text-emerald-400"
                : mp.status === "error"
                  ? "bg-red-500/15 text-red-400"
                  : "bg-content/10 text-content/70"
            }`}
          >
            {statusText}
          </span>
          {wasmSupported ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                void preloadMediaPipeTts(prefs.mediapipeTtsModel).catch(() => undefined);
              }}
              className="h-7 rounded-md border border-content/15 px-2.5 text-[12px] text-content/85 hover:border-content/30 hover:bg-content/10 disabled:opacity-40"
            >
              {isLoaded ? "Reload" : isCached ? "Load" : "Download & Load"}
            </button>
          ) : null}
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              logSpeech("try", { what: "mediapipe-tts-test", allowedBy: "settings-try" });
              void speak("Local neural voice is live and streaming right on your device.", {
                source: wasmSupported ? "mediapipe" : "engine",
                engineVoice: wasmSupported ? prefs.mediapipeTtsVoice || spec.defaultVoice : prefs.engineVoice || "af_heart",
                mediapipeModel: prefs.mediapipeTtsModel,
              });
            }}
            className="h-7 rounded-md border border-content/15 px-2.5 text-[12px] text-content/85 hover:border-content/30 hover:bg-content/10 disabled:opacity-40"
          >
            Test Voice
          </button>
          {isCached ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void clearMediaPipeTtsCache()}
              className="h-7 rounded-md border border-content/10 px-2 text-[11.5px] text-content/55 hover:border-content/25 hover:text-content disabled:opacity-40"
            >
              Clear cache
            </button>
          ) : null}
        </span>
      </SettingRow>
    </Card>
  );
}

function GoogleCloudVoiceCard({
  pool,
  onToggleGeminiTts,
}: {
  pool: ApiPoolSnapshot | null;
  onToggleGeminiTts: (on: boolean) => void;
}) {
  const services = pool?.google_voice_services ?? [];
  return (
    <Card
      title="Google Realtime Voice, STT, TTS & Live (Auto Local Fallback)"
      description="Uses your free or paid Gemini API keys from Settings › Providers › API keys first, rotating across keys and automatically falling back to local on-device Incord STT/TTS when quota hits or offline."
    >
      <SettingRow
        label="Prefer Gemini Cloud TTS (with local fallback)"
        description="Speaks replies with fast studio-quality Gemini Cloud TTS when a Gemini key is ready, and silently falls back to local Incord-TTS when free daily/RPM limits are reached or offline."
      >
        <Switch
          label="Prefer Gemini Cloud TTS with local fallback"
          on={pool?.prefer_gemini_tts ?? true}
          onChange={onToggleGeminiTts}
        />
      </SettingRow>
      {services.length === 0 ? (
        <SettingRow
          label="Google Live / STT / TTS status"
          description="Waiting for the Incord memory engine to report Gemini Voice services."
        />
      ) : (
        services.map((svc) => (
          <SettingRow
            key={svc.id}
            label={`${svc.name} (${svc.model})`}
            description={`${svc.use_case ? `${svc.use_case} ` : ""}Free: ${svc.free_limit} · Fallback: ${svc.fallback}`}
          >
            <span
              className={`rounded-sm px-2 py-0.5 text-[11px] font-medium ${
                svc.ready
                  ? "bg-emerald-500/15 text-emerald-400"
                  : "bg-content/10 text-content/55"
              }`}
            >
              {svc.ready
                ? `Ready (${svc.active_keys} Gemini key${svc.active_keys === 1 ? "" : "s"})`
                : "Add Gemini key (Local fallback active)"}
            </span>
          </SettingRow>
        ))
      )}
    </Card>
  );
}

/**
 * Settings › Voice: where each model the Incord engine keeps stands (the
 * engine downloads them itself, in the background, so there is nothing to
 * download here; `EngineModelRows.tsx`), and how dictation behaves.
 */
export function VoicePage() {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [apiPool, setApiPool] = useState<ApiPoolSnapshot | null>(null);
  /** The engine did not answer: there is no state to show until it does. */
  const [unreachable, setUnreachable] = useState(false);
  const [teaching, setTeaching] = useState(false);
  const prefs = JSON.parse(
    useSyncExternalStore(subscribeVoicePreferences, preferencesSnapshot, preferencesSnapshot),
  ) as VoicePrefs;
  const voices = useSpeechVoices();
  const engineVoices = useEngineVoices();

  useEffect(() => {
    void fetchApiPool().then(setApiPool).catch(() => undefined);
    void fetchVoiceStatus()
      .then((next) => {
        setStatus(next);
        setUnreachable(false);
        clearError("voice:engine");
      })
      .catch((reason: unknown) => {
        setUnreachable(true);
        reportError("voice:engine", "Couldn't reach the Incord engine", {
          say: "Voice settings could not be loaded. Check that Incord is running, then try again.",
          details: reasonText(reason),
        });
      });
  }, []);

  useEffect(() => {
    if (status) announceVoiceStatus();
  }, [status?.installed]);

  const handleToggleGeminiTts = (on: boolean) => {
    if (apiPool) setApiPool({ ...apiPool, prefer_gemini_tts: on });
    void updateApiPoolConfig({ prefer_gemini_tts: on }).then((next) => {
      if (next) setApiPool(next);
    });
  };

  return (
    <>
      <SettingsTabs
        label="Voice sections"
        tabs={[
          {
            id: "models",
            label: "Models",
            description: "Google Realtime Voice, STT, TTS & Live (Free API with automatic local fallback) plus on-device Incord voice models.",
            content: (
              <div className="space-y-6">
                <SpatialAirHudCard />
                <MediaPipeLocalTtsCard prefs={prefs} />
                <GoogleCloudVoiceCard pool={apiPool} onToggleGeminiTts={handleToggleGeminiTts} />
                <Card
                  title="Local on-device models (offline fallback)"
                  description="The Incord engine downloads its local STT and TTS models by itself, one at a time, in the background. They take over automatically whenever Google free limits hit or you are offline."
                >
                  <SettingRow label="Microphone" description={modelDescription(status, unreachable)}>
                    {!status ? (
                      unreachable ? null : <LoaderCircle className="size-4 animate-spin text-content/45" />
                    ) : null}
                  </SettingRow>
                  <EngineModelRows Row={SettingRow} onSpeechReady={announceVoiceStatus} />
                </Card>
              </div>
            ),
          },
          {
            id: "dictation",
            label: "Dictation",
            description: "How the microphone in the chat box behaves and short spoken commands.",
            content: <DictationSection prefs={prefs} onTeach={() => setTeaching(true)} />,
          },
          {
            id: "replies",
            label: "Replies",
            description: "Hear the open conversation's replies with Gemini Cloud TTS or local Incord voice fallback.",
            content: (
              <div className="space-y-6">
                <RepliesSection prefs={prefs} voices={voices} engineVoices={engineVoices} />
                <MediaPipeLocalTtsCard prefs={prefs} />
                <GoogleCloudVoiceCard pool={apiPool} onToggleGeminiTts={handleToggleGeminiTts} />
              </div>
            ),
          },
          {
            id: "voice-mode",
            label: "Mode",
            description: "Who you talk to in hands-free voice mode.",
            content: (
              <Card title="Voice mode" description="Who you talk to in hands-free voice mode.">
                <VoiceAvatarSetting Row={SettingRow} />
              </Card>
            ),
          },
        ]}
      />
      {teaching ? (
        <TeachVoiceModal status={status} unreachable={unreachable} onClose={() => setTeaching(false)} />
      ) : null}
    </>
  );
}

/**
 * The Incord engine's voices; none while it has no speech model or cannot be
 * reached. Also used by NotificationVoiceSetting.tsx.
 */
export function useEngineVoices(): string[] {
  const [voices, setVoices] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    fetchEngineVoices().then(
      (found) => live && setVoices(found.voices),
      () => live && setVoices([]),
    );
    return () => {
      live = false;
    };
  }, []);
  return voices;
}

/** The system's voices, which some systems only list after a moment. Also used by NotificationVoiceSetting.tsx. */
export function useSpeechVoices(): string[] {
  const [voices, setVoices] = useState<string[]>(speechVoices);
  useEffect(() => {
    if (!speechAvailable()) return;
    const synth = typeof window !== "undefined" ? window.speechSynthesis : null;
    if (!synth) return;
    const update = () => setVoices(speechVoices());
    update();
    if (typeof synth.addEventListener !== "function") return;
    synth.addEventListener("voiceschanged", update);
    return () => synth.removeEventListener?.("voiceschanged", update);
  }, []);
  return voices;
}

function modelDescription(status: VoiceStatus | null, unreachable: boolean): string {
  if (!status) return unreachable ? "Shown once the Incord engine answers." : "Checking the Incord engine…";
  if (!status.available) {
    return "This Incord engine has no voice support yet. Updating Watchman brings it.";
  }
  if (!status.installed) {
    return `The microphone in the chat box is off. ${speechUnavailableText(status.download)}`;
  }
  const where =
    status.servedBy === "shared"
      ? "Runs on the shared speech service."
      : status.device
        ? `Runs on ${status.device} on this computer; nothing leaves the machine.`
        : "Runs on this computer; nothing leaves the machine.";
  return `${where} The microphone in the chat box is ready. The first phrase after a while takes a few seconds longer, while the model loads.`;
}

function Card({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const insideTab = useContext(InsideSettingsTab);
  return (
    <section>
      {!insideTab ? (
        <div className="flex items-center gap-1.5 pb-2.5">
          <h2 className="text-[13px] font-semibold text-content">{title}</h2>
          <InfoTooltip text={description} />
        </div>
      ) : null}
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">{children}</div>
    </section>
  );
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-6 border-b border-content/5 px-4 py-3.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-content">
          <span className="min-w-0">{label}</span>
          <InfoTooltip text={description} />
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
