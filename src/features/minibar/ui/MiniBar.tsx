// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Eye, GripVertical, Pause, Play, SlidersHorizontal, X } from "../../../shared/ui/icons";
import {
  applyGestureToggleVoice,
  closeSpatialHud,
  extractPostOpenSpatialCommands,
  isGestureToggleVoicePhrase,
  isSpatialHudOpenCrossWindow,
  isSpatialHudOpenVoicePhrase,
  loadSpatialHudPrefs,
  matchGestureToggleVoicePhrase,
  openSpatialHud,
  saveSpatialHudPrefs,
  SPATIAL_HUD_CONTROL_EVENT,
  SPATIAL_HUD_CONTROL_STATE_EVENT,
  SPATIAL_HUD_OPEN_STATE_EVENT,
  SPATIAL_HUD_OPEN_STORAGE_KEY,
  SPATIAL_HUD_VOICE_EVENT,
  subscribeSpatialHudPrefs,
  syncSpatialHudClosedFromOverlay,
  WATCHMAN_MINIBAR_VOICE_TEXT_EVENT,
  WATCHMAN_WAKE_VOICE_MODE_EVENT,
  type SpatialHudControlState,
  type SpatialHudMiniBarControlAction,
} from "../../spatial/model/spatialHudCatalog";
import { mountSpatialGestureWake } from "../../spatial/model/spatialGestureWake";
import { isSpatialTourStartPhrase } from "../../spatial/model/spatialVoiceTour";
import { loadWakeIdentity, matchWakeWord, WakeWordListener } from "../../voice/model/wakeWord";
import { openMicrophone, type Capture } from "../../voice/model/dictation";
import { denoiseVoicePcm } from "../../voice/model/sonoraAudio";
import { isFillerOnly } from "../../voice/model/voiceEcho";
import { isInvalidAmbientUtterance } from "../../voice/model/haruVoiceFilter";
import { matchVoiceCommand } from "../../voice/model/voiceCommands";
import { isNonSpeech, PhraseSegmenter, toPcm16 } from "../../voice/model/voiceSegmenter";
import { dictationLanguage, loadVoicePreferences } from "../../voice/model/voicePreferences";
import { languageCode, transcribePhrase } from "../../voice/model/voiceEngine";
import { appLog } from "../../../shared/appLog";
import {
  loadMinibarButton,
  loadMinibarPet,
  MINIBAR_PET_CHANGE_EVENT,
  saveMinibarPet,
} from "../../settings/model/settings";
import { IncordMark } from "../../../shared/ui/IncordLogo";
import {
  MINIBAR_HELLO_EVENT,
  MINIBAR_STATUS_EVENT,
  MINIBAR_VOICE_EVENT,
  agentsLive,
  barPets,
  barLabel,
  fitBar,
  restoreFromBar,
  saveBarPosition,
  type BarVoice as BarVoiceState,
  type LiveAgent,
  type MinibarStatus,
} from "../model/minibar";
import { BarPet } from "./BarPet";
import { BarPopups, barPopups } from "./BarPopups";
import { BarVoiceBlob, BarVoiceControls } from "./BarVoice";

/** The bar's window width with popups above the pill, in logical px. */
const POPUP_WIDTH = 380;
/** Without popups: as narrow as the bar goes (minibar.rs keeps it to the pill's own width). */
const PILL_WIDTH = 0;
/** The pill's own width, px: minibar.rs's WIDTH less this page's padding. */
const PILL_PX = 322;
/** When Air Menu is open, the SAME single MiniBar expands its width cleanly to hold tiny Air-HUD utilities (zero 2nd bar!). */
const AIR_HUD_PILL_PX = 420;
const AIR_HUD_WINDOW_WIDTH = 428;
/** The column's gap between what it holds (`gap-2`), px. */
const GAP_PX = 8;
/** How often the bar looks for agents at work outside Watchman. */
const OUTSIDE_MS = 1500;

const IDLE: MinibarStatus = { working: 0, agents: [], doing: "", own: [], attention: false, asks: [], cards: [], replies: [] };

/**
 * The bar's own buttons as Settings › Appearance has them (the owner,
 * 2026-10-29): its drag grip, its show/hide-pet button, and whether the pet
 * shows. Read again when changed here or, through storage, in another window.
 */
function useBarButtons() {
  const read = () => ({
    grip: loadMinibarButton("grip"),
    petToggle: loadMinibarButton("petToggle"),
    pet: loadMinibarPet(),
  });
  const [buttons, setButtons] = useState(read);
  useEffect(() => {
    const refresh = () => setButtons(read());
    window.addEventListener(MINIBAR_PET_CHANGE_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(MINIBAR_PET_CHANGE_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return buttons;
}

/**
 * The floating bar Watchman minimizes to (`minibar.html`, opened by
 * src-tauri/src/minibar.rs): Incord's turbine (turning while agents work),
 * the name, what is going on (`barLabel`: voice mode's state, what the busy
 * agent is doing — in Watchman or a Claude Code chat outside it, which it
 * polls for (`agentsLive`) — or how many are working) and a dot when one waits on the
 * owner. The grip drags it (its place is kept for next time); anywhere else
 * brings Watchman back. Above it pop up what waits on the owner, answered in
 * place (BarPopups.tsx); while voice mode is on its blob floats on the bar's
 * top edge and its buttons sit in the bar (BarVoice.tsx); otherwise the owner's
 * pet runs along that edge (BarPet.tsx). The window grows
 * upward to hold them (`fitBar`), and its pill size is minibar.rs's
 * WIDTH x HEIGHT less this page's padding. Its status
 * comes from the hidden workspace window (hooks/useMinimizeToBar.ts) and its
 * voice from VoiceMode (hooks/useVoiceOnBar.ts), which it asks for on load.
 */
export function MiniBar() {
  const buttons = useBarButtons();
  const [status, setStatus] = useState<MinibarStatus>(IDLE);
  const [voice, setVoice] = useState<BarVoiceState | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const [setAside, setSetAside] = useState<ReadonlySet<string>>(new Set());
  const [outside, setOutside] = useState<LiveAgent[]>([]);
  const content = useRef<HTMLDivElement | null>(null);
  const own = useRef<string[]>([]);
  own.current = status.own;

  useEffect(() => {
    let live = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => (live ? stops.push(stop) : stop());
    const listening = [
      listen<MinibarStatus>(MINIBAR_STATUS_EVENT, (event) => {
        setStatus({ ...IDLE, ...event.payload });
        // The workspace's word is final: what it applied is gone from here, and
        // an answer it turned down (already decided, say) shows its popup again.
        setAnswered(new Set());
      }),
      listen<BarVoiceState | null>(MINIBAR_VOICE_EVENT, (event) => setVoice(event.payload)),
    ].map((pending) => pending.then(keep));
    // Asked once both are heard, so neither answer is missed.
    void Promise.all(listening).then(() => emit(MINIBAR_HELLO_EVENT), () => undefined);
    void getCurrentWindow()
      .onMoved(async ({ payload }) => {
        // Kept as the bar's bottom centre, which stays put while popups grow it upward.
        const size = await getCurrentWindow().outerSize();
        saveBarPosition(payload.x + size.width / 2, payload.y + size.height);
      })
      .then(keep, () => undefined);
    return () => {
      live = false;
      for (const stop of stops) stop();
    };
  }, []);

  // Claude Code chats at work in a terminal or an editor, for as long as the bar is up.
  useEffect(() => {
    let live = true;
    let asking = false;
    const look = () => {
      if (asking) return;
      asking = true;
      agentsLive(own.current)
        .then((agents) => live && setOutside((prev) => (JSON.stringify(prev) === JSON.stringify(agents) ? prev : agents)))
        .catch(() => undefined)
        .finally(() => (asking = false));
    };
    look();
    const timer = window.setInterval(look, OUTSIDE_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);

  const popups = useMemo(() => barPopups(status, answered, setAside), [status, answered, setAside]);
  const hasPopups = Boolean(popups.ask || popups.card || popups.replies.length > 0 || popups.more > 0);

  // While the transparent Air-HUD is open, the SINGLE 3D blob moves from this bar into
  // the center of the Air Menu (never rendering two blobs at once) and THIS SAME BAR
  // expands its length to host minimal Air-HUD utility controls (Pause, Customize, Close).
  const [airHudOpen, setAirHudOpen] = useState<boolean>(() => isSpatialHudOpenCrossWindow());
  const [airHudState, setAirHudState] = useState<SpatialHudControlState>({
    paused: false,
    customizeOpen: false,
  });

  // The window takes the size of what it holds, growing upward for popups and widening smoothly when Air Menu is open.
  useEffect(() => {
    const el = content.current;
    if (!el) return;
    const wantWidth = airHudOpen
      ? Math.max(AIR_HUD_WINDOW_WIDTH, hasPopups ? POPUP_WIDTH : 0)
      : hasPopups
        ? POPUP_WIDTH
        : PILL_WIDTH;
    const fit = () => void fitBar(wantWidth, Math.ceil(el.offsetHeight)).catch(() => undefined);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [airHudOpen, hasPopups]);

  const add = (id: string) => (prev: ReadonlySet<string>) => new Set(prev).add(id);
  const gestureOn = useSyncExternalStore(
    subscribeSpatialHudPrefs,
    () => loadSpatialHudPrefs().gestureWakeEnabled,
    () => loadSpatialHudPrefs().gestureWakeEnabled,
  );
  useEffect(() => {
    let live = true;
    let unlistenOpen: (() => void) | null = null;
    let unlistenClosed: (() => void) | null = null;
    let unlistenCtrlState: (() => void) | null = null;
    void listen<boolean>(SPATIAL_HUD_OPEN_STATE_EVENT, ({ payload }) => {
      if (!live) return;
      const isOpen = Boolean(payload);
      if (!isOpen) syncSpatialHudClosedFromOverlay();
      setAirHudOpen(isOpen);
    }).then(
      (fn) => (live ? (unlistenOpen = fn) : fn()),
      () => undefined,
    );
    void listen("spatial-hud:closed", () => {
      if (live) {
        syncSpatialHudClosedFromOverlay();
        setAirHudOpen(false);
        setAirHudState({ paused: false, customizeOpen: false });
      }
    }).then(
      (fn) => (live ? (unlistenClosed = fn) : fn()),
      () => undefined,
    );
    void listen<SpatialHudControlState>(SPATIAL_HUD_CONTROL_STATE_EVENT, ({ payload }) => {
      if (live && payload) setAirHudState(payload);
    }).then(
      (fn) => (live ? (unlistenCtrlState = fn) : fn()),
      () => undefined,
    );
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === SPATIAL_HUD_OPEN_STORAGE_KEY) {
        setAirHudOpen(ev.newValue === "1");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      live = false;
      unlistenOpen?.();
      unlistenClosed?.();
      unlistenCtrlState?.();
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  // On macOS WKWebView, a hidden main window's AudioContext suspends; so whenever MiniBar is visible
  // and Air Menu is closed (`!airHudOpen`), MiniBar is the single visible microphone owner:
  //   - Voice Mode OFF (`!voiceActive`): runs lightweight standby WakeWordListener ("Hey Uma", "Open items", "Brief me")
  //   - Voice Mode ON  (`voiceActive` && !muted): listens directly for "Open items", "Brief me", "Open Watchman",
  //     gesture toggles, AND forwards normal speech straight into Watchman's ONE active Voice Agent!
  const voiceActive = voice !== null;
  const voiceMuted = Boolean(voice?.muted);
  const voiceSpeakingRef = useRef(false);
  voiceSpeakingRef.current = Boolean(voice?.speaking);

  useEffect(() => {
    if (airHudOpen || voiceActive) return;
    const voicePrefs = loadVoicePreferences();
    if (!voicePrefs.wakeWordEnabled) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;

    const listener = new WakeWordListener({
      language: () => languageCode(dictationLanguage()),
      identity: loadWakeIdentity,
      onWake: (match) => {
        const rem = match.remainder.trim();
        appLog("minibar.wake_word", `phrase=${JSON.stringify(match.matchedPhrase)} rem=${JSON.stringify(rem.slice(0, 60))}`);
        if (isGestureToggleVoicePhrase(rem)) {
          const mode = matchGestureToggleVoicePhrase(rem);
          if (mode) applyGestureToggleVoice(mode);
          return;
        }
        if (isSpatialTourStartPhrase(rem) || isSpatialHudOpenVoicePhrase(rem)) {
          listener.stop();
          openSpatialHud(null);
          if (isSpatialTourStartPhrase(rem)) {
            window.setTimeout(() => {
              void emit(SPATIAL_HUD_VOICE_EVENT, { startTour: true }).catch(() => undefined);
            }, 650);
          } else {
            const followUp = extractPostOpenSpatialCommands(rem);
            if (followUp) {
              window.setTimeout(() => {
                void emit(SPATIAL_HUD_VOICE_EVENT, { text: followUp }).catch(() => undefined);
              }, 700);
            }
          }
          return;
        }
        // "Hey Uma" spoken on MiniBar -> wake the ONE unified Voice Agent in Watchman and bring the app back!
        listener.stop();
        void emit(WATCHMAN_WAKE_VOICE_MODE_EVENT, { remainder: rem }).catch(() => undefined);
        void restoreFromBar().catch(() => undefined);
      },
    });
    const timer = window.setTimeout(() => {
      void listener.start();
    }, 350);
    return () => {
      window.clearTimeout(timer);
      listener.stop();
    };
  }, [airHudOpen, voiceActive]);

  useEffect(() => {
    if (airHudOpen || !voiceActive || voiceMuted) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;

    let cancelled = false;
    let capture: Capture | null = null;
    let inFlight = 0;
    // Use the exact proven main-app PhraseSegmenter acoustic defaults (minLevel 0.008, aboveFloor 2.9,
    // voicing 0.48, minVoicedMs 200) so room hum / TV bleed / micro-clicks never emit garbage clips!
    const segmenter = new PhraseSegmenter({
      silenceMs: 480,
      maxMs: 8_000,
    });
    const OPEN_WATCHMAN_RE =
      /^(?:(?:hey|hi|ok|okay)\s+(?:uma|ooma|omar|oman)\s*,?\s*)?(?:open|show|restore|bring\s+back)\s+(?:watchman|the\s+app|main\s+app)\s*[.!?]*$/i;
    const MINIBAR_KEEP_WORDS = [
      "open items",
      "open menu",
      "show menu",
      "brief me",
      "open watchman",
      "show watchman",
      "hey uma",
      "uma",
      "close gesture",
      "gesture off",
      "turn on gestures",
      "air menu",
      "open air menu",
    ];
    const MINIBAR_PROMPT =
      "Hey Uma, open air menu, air menu, open items, open menu, brief me, open Watchman, close gesture, turn on gestures.";

    const handlePhrase = async (samples: Float32Array, isShort: boolean) => {
      if (cancelled || inFlight >= 1) return;
      if (voiceSpeakingRef.current) return;
      inFlight += 1;
      try {
        const rawPcm = toPcm16(samples);
        const cleaned = await denoiseVoicePcm(rawPcm).catch(() => ({ pcm: rawPcm, denoised: false }));
        if (cancelled) return;
        const rawText = await transcribePhrase(
          cleaned.pcm,
          languageCode(dictationLanguage()),
          MINIBAR_PROMPT,
          "",
          MINIBAR_KEEP_WORDS,
        ).catch((err) => {
          appLog("minibar.voice_stt_err", String(err).slice(0, 140));
          return "";
        });
        if (cancelled) return;
        const text = rawText.trim();
        if (!text || isNonSpeech(text) || isInvalidAmbientUtterance(text)) return;
        // Same signal-level rule as main-app Dictation: short (<200 ms voiced) clips ONLY fire if
        // they are a real command — never forward 100 ms ambient blips into the composer input box!
        const isSpatialOrControl =
          isGestureToggleVoicePhrase(text) ||
          OPEN_WATCHMAN_RE.test(text) ||
          isSpatialTourStartPhrase(text) ||
          isSpatialHudOpenVoicePhrase(text);
        if (isShort && !isSpatialOrControl && !matchVoiceCommand(text)) {
          appLog("minibar.voice_short_dropped", `chars=${text.length}`);
          return;
        }
        appLog("minibar.voice_heard", `text=${JSON.stringify(text.slice(0, 80))}`);
        if (isGestureToggleVoicePhrase(text)) {
          const mode = matchGestureToggleVoicePhrase(text);
          if (mode) applyGestureToggleVoice(mode);
          return;
        }
        if (OPEN_WATCHMAN_RE.test(text)) {
          void restoreFromBar().catch(() => undefined);
          return;
        }
        if (isSpatialTourStartPhrase(text) || isSpatialHudOpenVoicePhrase(text)) {
          openSpatialHud(null);
          if (isSpatialTourStartPhrase(text)) {
            window.setTimeout(() => {
              void emit(SPATIAL_HUD_VOICE_EVENT, { startTour: true }).catch(() => undefined);
            }, 650);
          } else {
            const followUp = extractPostOpenSpatialCommands(text);
            if (followUp) {
              window.setTimeout(() => {
                void emit(SPATIAL_HUD_VOICE_EVENT, { text: followUp }).catch(() => undefined);
              }, 700);
            }
          }
          return;
        }
        // Same lone-word room-noise guard as main-app Dictation: require >= 2 words, an explicit
        // "Hey Uma" address, or a real voice command before forwarding to the composer input box!
        const wordCount = text.split(/\s+/).filter(Boolean).length;
        const wakeId = loadWakeIdentity();
        const isAddressed = Boolean(matchWakeWord(text, { ...wakeId, mode: "standby" }));
        const isVoiceCmd = Boolean(matchVoiceCommand(text));
        if ((wordCount < 2 || isFillerOnly(text)) && !isAddressed && !isVoiceCmd) {
          appLog("minibar.voice_noise_dropped", `chars=${text.length}`);
          return;
        }
        // Forward normal conversation/commands directly into Watchman's ONE active Voice Agent!
        void emit(WATCHMAN_MINIBAR_VOICE_TEXT_EVENT, { text }).catch(() => undefined);
      } finally {
        inFlight = Math.max(0, inFlight - 1);
      }
    };

    let ttsMutedUntil = 0;
    const timer = window.setTimeout(() => {
      void openMicrophone((samples) => {
        if (cancelled) return;
        const nowMs = Date.now();
        // GOLDEN RULE: System voice (Uma's own TTS) MUST ALWAYS BE DROPPED — never feed
        // audio frames into MiniBar's segmenter while Uma is speaking or during her 900 ms
        // acoustic tail, so Uma's own speaker voice can NEVER be captured and typed!
        if (voiceSpeakingRef.current) {
          ttsMutedUntil = nowMs + 900;
          segmenter.flush();
          return;
        }
        if (nowMs < ttsMutedUntil) {
          segmenter.flush();
          return;
        }
        for (const phrase of segmenter.push(samples)) {
          void handlePhrase(phrase.samples, phrase.short);
        }
      })
        .then((cap) => {
          if (cancelled) {
            cap.stop();
            return;
          }
          capture = cap;
          appLog("minibar.voice_ready");
        })
        .catch(() => undefined);
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      try {
        capture?.stop();
      } catch {
        // ignore teardown errors
      }
      capture = null;
    };
  }, [airHudOpen, voiceActive, voiceMuted]);

  // Keep the standby hand-raise camera alive while Watchman is minimized on the MiniBar!
  // On macOS, hiding the Main window suspends its camera stream, so the visible MiniBar takes
  // exclusive ownership of standby gesture wake (and immediately yields when Air Menu opens or
  // Gestures are toggled OFF).
  useEffect(() => {
    if (airHudOpen || !gestureOn) return;
    const unmount = mountSpatialGestureWake();
    return () => {
      unmount();
    };
  }, [airHudOpen, gestureOn]);

  const sendAirControl = (action: SpatialHudMiniBarControlAction) => {
    if (action === "close") {
      closeSpatialHud();
      return;
    }
    void emit(SPATIAL_HUD_CONTROL_EVENT, action).catch(() => undefined);
  };
  const label = barLabel(status, voice, outside);
  const busy = status.working + outside.length > 0 || (voice != null && voice.state !== "idle");
  return (
    <div ref={content} className="fixed inset-x-0 bottom-0 flex flex-col items-center gap-2 p-1">
      {hasPopups ? (
        <BarPopups
          popups={popups}
          onAnswered={(id) => setAnswered(add(id))}
          onSetAside={(id) => setSetAside(add(id))}
        />
      ) : null}
      {/* Standing on the bar: the figure's feet on the pill's top edge (the
          column's gap taken back, as BarPet does). When the transparent Air Menu
          is open, the blob moves off the bar into the center of the Air Menu so
          there is only ever ONE blob on screen. */}
      {voice ? (
        airHudOpen ? null : (
          <div className="flex justify-center" style={{ marginBottom: -GAP_PX }}>
            <BarVoiceBlob voice={voice} />
          </div>
        )
      ) : (
        <BarPet
          width={PILL_PX}
          attention={status.attention}
          doing={status.doing}
          agents={barPets(status.agents, outside)}
          gap={GAP_PX}
        />
      )}
      <div
        style={{ width: airHudOpen ? AIR_HUD_PILL_PX : PILL_PX }}
        className="liquid-glass edge-light flex h-11 shrink-0 items-center gap-1 rounded-2xl pr-2 text-content transition-[width] duration-200"
      >
        {buttons.grip ? (
          <div
            data-tauri-drag-region
            data-bar-grip
            title="Drag to move"
            className="grid h-full w-8 shrink-0 cursor-grab place-items-center rounded-l-xl text-content/35 hover:text-content/60"
          >
            <GripVertical aria-hidden className="pointer-events-none size-4" />
          </div>
        ) : (
          <div className="w-3 shrink-0" />
        )}
        <button
          type="button"
          onClick={() => {
            if (airHudOpen) closeSpatialHud();
            void restoreFromBar();
          }}
          aria-label={`Open Watchman, ${label}${status.attention ? ", something needs you" : ""}`}
          className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
        >
          {/* Always turning: slowly at rest, faster while agents or voice mode work. */}
          <IncordMark
            className={`size-[22px] shrink-0 animate-spin text-logo motion-reduce:animate-none ${
              busy ? "[animation-duration:1.4s]" : "[animation-duration:6s]"
            }`}
          />
          <span className="font-brand text-[12px] uppercase">Watchman</span>
          <span className="min-w-0 truncate text-[12px] text-content/55">{label}</span>
          {status.attention ? (
            <span aria-hidden className="ml-auto mr-1 size-[9px] shrink-0 rounded-full bg-accent" />
          ) : null}
        </button>
        {/* Hands-free has the pet's place (the figure stands there), so its eye goes until voice ends. */}
        {buttons.petToggle && !voice ? (
          <button
            type="button"
            onClick={() => saveMinibarPet(!buttons.pet)}
            aria-label={buttons.pet ? "Hide the pet" : "Show the pet"}
            aria-pressed={buttons.pet}
            title={buttons.pet ? "Hide the pet" : "Show the pet"}
            className={`grid size-7 shrink-0 place-items-center rounded-md hover:bg-content/10 ${
              buttons.pet ? "text-content/60" : "text-content/25"
            }`}
          >
            <Eye aria-hidden className="size-3.5" />
          </button>
        ) : null}
        {/* Tiny Hand Gesture ON/OFF switch: turns camera gesture wake on/off without disabling voice "open items". */}
        <button
          type="button"
          onClick={() => saveSpatialHudPrefs({ gestureWakeEnabled: !gestureOn })}
          aria-label={gestureOn ? "Turn hand gestures off" : "Turn hand gestures on"}
          aria-pressed={gestureOn}
          title={
            gestureOn
              ? "Hand gestures ON (raise palm for Air Menu) — click to turn off; voice 'open items' still works"
              : "Hand gestures OFF (camera off; voice 'open items' still works) — click to turn on"
          }
          className={`grid size-7 shrink-0 place-items-center rounded-md hover:bg-content/10 ${
            gestureOn ? "text-accent" : "text-content/30"
          }`}
        >
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            className="size-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M18 11V6a2 2 0 0 0-4 0v4" />
            <path d="M14 10V4a2 2 0 0 0-4 0v6" />
            <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
            <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-5.9-2.3L3.3 16.9a2 2 0 0 1 2.8-2.8L8 16" />
            {!gestureOn ? <line x1="3" y1="3" x2="21" y2="21" /> : null}
          </svg>
        </button>
        {voice ? <BarVoiceControls voice={voice} /> : null}
        {/* When Air Menu is open, the SAME MiniBar widens cleanly to hold minimal utility controls (no 2nd bar; Brief Me / 4 Corners are voice/gesture commands!). */}
        {airHudOpen ? (
          <div className="ml-0.5 flex shrink-0 items-center gap-0.5 border-l border-content/15 pl-1.5">
            <button
              type="button"
              onClick={() => sendAirControl("toggle_pause")}
              aria-label={airHudState.paused ? "Resume hand tracking" : "Pause hand tracking"}
              title={airHudState.paused ? "Resume hand tracking" : "Pause hand tracking"}
              className="grid size-7 shrink-0 place-items-center rounded-md text-content/70 hover:bg-content/10 hover:text-content"
            >
              {airHudState.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => sendAirControl("toggle_customize")}
              aria-label="Customize Air Menu apps"
              title="Customize Air Menu apps & dwell speed"
              className={`grid size-7 shrink-0 place-items-center rounded-md hover:bg-content/10 ${
                airHudState.customizeOpen ? "bg-content/15 text-accent" : "text-content/70 hover:text-content"
              }`}
            >
              <SlidersHorizontal className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => sendAirControl("close")}
              aria-label="Close Air Menu"
              title="Close Air Menu (or Peace Sign ✌️ / say 'Close')"
              className="grid size-7 shrink-0 place-items-center rounded-md text-content/70 hover:bg-red-500/20 hover:text-red-400"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
