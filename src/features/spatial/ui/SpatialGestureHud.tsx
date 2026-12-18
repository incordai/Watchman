// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Module 2 — Spatial Air-HUD Overlay (MediaPipe Hand Pointing + Voice Menu)
 *
 * Full-bleed mirrored webcam HUD with floating curved Left & Right glossy app arcs,
 * glowing white fingertip cursor with radial dwell-to-open ring, drill-down Sub-Menus
 * (Projects folder, X Post/Search, Chat, Gmail, Apple TV, YouTube, Spotify, GitHub, Drive),
 * top frosted notification / Option A-B-C pill, subtle animated wave dock, and bottom-right
 * Pause / Sound / Customize / Fullscreen / Close controls.
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { appLog } from "../../../shared/appLog";
import { updateUserGazePresence } from "../../voice/model/haruVoiceFilter";
import { isSpeaking, speak, speechLevel, stopSpeaking, subscribeSpeaking } from "../../voice/model/speech";
import { loadVoicePreferences } from "../../voice/model/voicePreferences";
import { listEmailItems } from "../../inbox/model/agentMailInbox";
import type { InboxItem } from "../../inbox/model/githubTasks";
import type { ExpressiveEmotionId } from "../../voice/ui/blob/expressiveBlobShaders";

const ExpressiveBlobAvatar = lazy(() => import("../../voice/ui/blob/ExpressiveBlobAvatar"));
import {
  DwellTracker,
  ensureHandLandmarker,
  getHandTrackerState,
  openSpatialCameraStream,
  refreshCachedHandModel,
  SpatialHandSession,
  subscribeHandTrackerState,
  type HandFrameObservation,
  type SpatialGestureKind,
} from "../model/mediapipeHandGesture";
import {
  ensureFaceLandmarker,
  extractHeadPose,
  HeadNodShakeDetector,
  type FaceLandmarkerLike,
  type HeadGestureKind,
} from "../model/mediapipeHeadGesture";
import { goToBar, MINIBAR_VOICE_EVENT, MINIBAR_VOICE_LEVEL_EVENT, type BarVoice } from "../../minibar/model/minibar";
import {
  addCustomSpatialTile,
  closeNativeSpatialTile,
  closeSpatialHud,
  executeSpatialSubAction,
  executeSpatialTile,
  executeSpatialTileMainPage,
  getAllSpatialTiles,
  getSpatialHudUiState,
  loadSpatialHudPrefs,
  minimizeNativeSpatialTile,
  openSpatialSubmenu,
  registerSpatialHudCommandHandler,
  resolveRailTiles,
  resolveSubActionsForTile,
  saveSpatialHudPrefs,
  setSpatialHudBanner,
  SPATIAL_HUD_CONTROL_EVENT,
  SPATIAL_HUD_CONTROL_STATE_EVENT,
  subscribeSpatialHudPrefs,
  subscribeSpatialHudUiState,
  type SpatialHudCommand,
  type SpatialHudMiniBarControlAction,
  type SpatialSubAction,
  type SpatialTile,
} from "../model/spatialHudCatalog";
import {
  configureSpatialTourDeps,
  getSpatialTourState,
  stopSpatialVoiceTour,
  subscribeSpatialTourState,
} from "../model/spatialVoiceTour";
import { SpatialTileGlyph } from "./SpatialTileGlyph";

/** Silent UI interaction — zero synthetic MIDI/WebAudio beeps. */
function playSpatialChime(_kind: "open" | "back" | "gesture"): void {
  // Intentionally silent per owner preference ("no midi").
}

/** Speaks a crisp hands-free voice prompt via Watchman's real `inmem` TTS pipeline. */
function speakSpatialPrompt(text: string): void {
  if (!text.trim()) return;
  stopSpeaking();
  const prefs = loadVoicePreferences();
  void speak(text, {
    source: prefs.voiceSource,
    engineVoice: prefs.engineVoice,
    voiceName: prefs.speechVoice || undefined,
    lang: prefs.language || undefined,
    what: "spatial-submenu",
  });
}

const ARC_OFFSETS_LEFT = [28, 10, 0, 0, 10, 28];
const ARC_OFFSETS_RIGHT = [-28, -10, 0, 0, -10, -28];
const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
const LEFT_BESIDE_SINGLE = "left-[96px] top-1/2 -translate-y-1/2 max-h-[72%]";
const LEFT_BESIDE_SLOTS = ["left-[96px] top-5 max-h-[44%]", "left-[96px] bottom-5 max-h-[44%]"] as const;
const RIGHT_BESIDE_SINGLE = "right-[96px] top-1/2 -translate-y-1/2 max-h-[72%]";
const RIGHT_BESIDE_SLOTS = ["right-[96px] top-5 max-h-[44%]", "right-[96px] bottom-5 max-h-[44%]"] as const;
const DEFAULT_DASHBOARD_IDS = ["projects", "gmail", "x", "spotify"] as const;

function prefsSnapshot(): string {
  return JSON.stringify(loadSpatialHudPrefs());
}

export function SpatialGestureHud({ standalone = false }: { standalone?: boolean } = {}) {
  const uiState = useSyncExternalStore(
    subscribeSpatialHudUiState,
    getSpatialHudUiState,
    getSpatialHudUiState,
  );
  const trackerState = useSyncExternalStore(
    subscribeHandTrackerState,
    getHandTrackerState,
    getHandTrackerState,
  );
  const tourState = useSyncExternalStore(
    subscribeSpatialTourState,
    getSpatialTourState,
    getSpatialTourState,
  );
  const prefs = JSON.parse(
    useSyncExternalStore(subscribeSpatialHudPrefs, prefsSnapshot, prefsSnapshot),
  ) as ReturnType<typeof loadSpatialHudPrefs>;

  if (!standalone && !uiState.open) return null;

  return (
    <SpatialGestureHudActive
      standalone={standalone}
      activeSubmenuTileId={uiState.activeSubmenuTileId}
      statusBanner={uiState.statusBanner}
      tourActive={tourState.active}
      tourTileId={tourState.tileId}
      tourSpokenLine={tourState.spokenLine}
      trackerStatus={trackerState.status}
      trackerDelegate={trackerState.delegate}
      trackerProgress={trackerState.progressPct}
      trackerError={trackerState.error}
      prefs={prefs}
    />
  );
}

function SpatialGestureHudActive({
  standalone,
  activeSubmenuTileId,
  statusBanner,
  tourActive,
  tourTileId,
  tourSpokenLine,
  trackerStatus,
  trackerDelegate,
  trackerProgress,
  trackerError,
  prefs,
}: {
  standalone: boolean;
  activeSubmenuTileId: string | null;
  statusBanner: string;
  tourActive: boolean;
  tourTileId: string | null;
  tourSpokenLine: string;
  trackerStatus: string;
  trackerDelegate: string | null;
  trackerProgress: number;
  trackerError: string;
  prefs: ReturnType<typeof loadSpatialHudPrefs>;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const targetRefs = useRef(new Map<string, HTMLElement>());

  const [paused, setPaused] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [openCornerIds, setOpenCornerIds] = useState<string[]>([]);
  const [minimizedCornerIds, setMinimizedCornerIds] = useState<string[]>([]);
  const [closeCycleIndex, setCloseCycleIndex] = useState<number | null>(null);
  const [subCycleIndex, setSubCycleIndex] = useState(0);
  const [, setHeadGestureBadge] = useState<HeadGestureKind | null>(null);
  const [zoomingTile, setZoomingTile] = useState<SpatialTile | null>(null);
  const [dragVisual, setDragVisual] = useState<{
    tile: SpatialTile;
    x: number;
    y: number;
    inCenter: boolean;
  } | null>(null);
  const [liveEmails, setLiveEmails] = useState<InboxItem[]>([]);
  const [liveBtc, setLiveBtc] = useState<{ usd: number; change24h: number } | null>(null);
  const [cameraError, setCameraError] = useState("");
  const [hudSpeaking, setHudSpeaking] = useState<boolean>(() => isSpeaking());
  const [mainVoiceState, setMainVoiceState] = useState<BarVoice | null>(null);
  const mainVoiceLevelRef = useRef(0);
  useEffect(() => subscribeSpeaking(setHudSpeaking), []);
  // Mirror Watchman's ONE Voice Agent speaking state & live audio level on the Air Menu center blob!
  useEffect(() => {
    let live = true;
    let unsubVoice: (() => void) | null = null;
    let unsubLevel: (() => void) | null = null;
    void listen<BarVoice | null>(MINIBAR_VOICE_EVENT, ({ payload }) => {
      if (live) setMainVoiceState(payload);
    }).then((fn) => (live ? (unsubVoice = fn) : fn()), () => undefined);
    void listen<number>(MINIBAR_VOICE_LEVEL_EVENT, ({ payload }) => {
      mainVoiceLevelRef.current = Number.isFinite(payload) ? Math.min(1, Math.max(0, payload)) : 0;
    }).then((fn) => (live ? (unsubLevel = fn) : fn()), () => undefined);
    return () => {
      live = false;
      unsubVoice?.();
      unsubLevel?.();
    };
  }, []);
  const [, setFps] = useState(0);
  void cameraError;

  // Sync voice-triggered sub-menus (`open x`, `open chat`, `projects`) straight into a docked corner slot
  // AND read aloud the available options asking in crisp Yes / No / Pass style!
  const lastAnnouncedSubmenuRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeSubmenuTileId) {
      lastAnnouncedSubmenuRef.current = null;
      return;
    }
    setMinimizedCornerIds((prev) => prev.filter((id) => id !== activeSubmenuTileId));
    setOpenCornerIds((prev) => {
      if (prev.includes(activeSubmenuTileId)) return prev;
      return [...prev.slice(-3), activeSubmenuTileId];
    });
    setSubCycleIndex(0);
    // Lock out lingering hand/head gestures while the sub-menu opens and Uma asks for confirmation!
    const nowMs = performance.now();
    lastActionTriggeredAtRef.current = nowMs;
    submenuConfirmReadyAtRef.current = nowMs + 2_600;
    dwellRef.current.reset();
    sessionRef.current.reset();
    headDetectorRef.current.reset();
    setDwellProgress(0);
    if (lastAnnouncedSubmenuRef.current !== activeSubmenuTileId) {
      lastAnnouncedSubmenuRef.current = activeSubmenuTileId;
      const tile = getAllSpatialTiles(latestRef.current.prefs).find((t) => t.id === activeSubmenuTileId);
      if (tile) {
        const subs = resolveSubActionsForTile(tile).slice(0, 4);
        if (subs.length > 0) {
          const names = subs.map((s) => s.label).join(", ");
          const first = subs[0]!;
          speakSpatialPrompt(
            `${tile.label}. Options are: ${names}. Do you want ${first.label}? Say yes, no for next, or pass to exit.`,
          );
        }
      }
    }
  }, [activeSubmenuTileId]);

  // Live cursor + dwell state (rendered at tracking cadence)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dwellProgress, setDwellProgress] = useState(0);
  const [pinching, setPinching] = useState(false);
  const [, setGestureLabel] = useState<SpatialGestureKind>("None");
  const [flashId, setFlashId] = useState<string | null>(null);

  // Custom tile form state
  const [customLabel, setCustomLabel] = useState("");
  const [customTarget, setCustomTarget] = useState("");
  const [customKind, setCustomKind] = useState<"site" | "app">("site");

  const allTiles = useMemo(() => getAllSpatialTiles(prefs), [prefs]);
  const leftTiles = useMemo(() => resolveRailTiles(prefs.leftIds, prefs), [prefs]);
  const rightTiles = useMemo(() => resolveRailTiles(prefs.rightIds, prefs), [prefs]);
  const activeSubmenuTile = useMemo(
    () => (activeSubmenuTileId ? allTiles.find((t) => t.id === activeSubmenuTileId) ?? null : null),
    [activeSubmenuTileId, allTiles],
  );
  const openCornerTiles = useMemo(
    () =>
      openCornerIds
        .map((id) => allTiles.find((t) => t.id === id))
        .filter((t): t is SpatialTile => Boolean(t))
        .slice(0, 4),
    [allTiles, openCornerIds],
  );
  const minimizedCornerTiles = useMemo(
    () =>
      minimizedCornerIds
        .map((id) => allTiles.find((t) => t.id === id))
        .filter((t): t is SpatialTile => Boolean(t)),
    [allTiles, minimizedCornerIds],
  );
  const allCornerSubActions = useMemo(
    () => openCornerTiles.flatMap((t) => resolveSubActionsForTile(t)),
    [openCornerTiles],
  );
  // Focused corner tile for blinking sub-menu confirmation cycling (active submenu or most recently opened corner card)
  const focusedCornerTile = useMemo(
    () => activeSubmenuTile ?? openCornerTiles[openCornerTiles.length - 1] ?? null,
    [activeSubmenuTile, openCornerTiles],
  );
  const focusedSubActions = useMemo(
    () => (focusedCornerTile ? resolveSubActionsForTile(focusedCornerTile).slice(0, 4) : []),
    [focusedCornerTile],
  );
  const activeSubActions = useMemo(
    () => (activeSubmenuTile ? resolveSubActionsForTile(activeSubmenuTile) : allCornerSubActions),
    [activeSubmenuTile, allCornerSubActions],
  );
  const hasDockedWindows = openCornerTiles.length > 0;

  // Auto-exit blinking close mode when fewer than 2 windows remain open
  useEffect(() => {
    if (openCornerTiles.length < 2 && closeCycleIndex !== null) {
      setCloseCycleIndex(null);
    } else if (closeCycleIndex !== null && closeCycleIndex >= openCornerTiles.length) {
      setCloseCycleIndex(0);
    }
  }, [closeCycleIndex, openCornerTiles.length]);

  useEffect(() => {
    setSubCycleIndex(0);
  }, [focusedCornerTile?.id]);

  // Preload live Inbox emails + Bitcoin pulse for Orbit 4-card Spatial Dashboard
  useEffect(() => {
    let alive = true;
    void listEmailItems()
      .then((items) => {
        if (alive && Array.isArray(items)) setLiveEmails(items.slice(0, 3));
      })
      .catch(() => undefined);
    void fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true",
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { bitcoin?: { usd?: number; usd_24h_change?: number } } | null) => {
        if (alive && typeof d?.bitcoin?.usd === "number" && typeof d?.bitcoin?.usd_24h_change === "number") {
          setLiveBtc({ usd: d.bitcoin.usd, change24h: d.bitcoin.usd_24h_change });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Keep latest values accessible inside rAF loop without restarting the camera
  const latestRef = useRef({
    paused,
    prefs,
    leftTiles,
    rightTiles,
    activeSubmenuTile,
    activeSubActions,
    allCornerSubActions,
    openCornerTiles,
    minimizedCornerIds,
    focusedCornerTile,
    focusedSubActions,
    closeCycleIndex,
    subCycleIndex,
    hasDockedWindows,
    customizeOpen,
  });
  latestRef.current = {
    paused,
    prefs,
    leftTiles,
    rightTiles,
    activeSubmenuTile,
    activeSubActions,
    allCornerSubActions,
    openCornerTiles,
    minimizedCornerIds,
    focusedCornerTile,
    focusedSubActions,
    closeCycleIndex,
    subCycleIndex,
    hasDockedWindows,
    customizeOpen,
  };

  // Deliberate 850 ms hold for Peace Sign (✌️ Close) / Thumb Down (👎 Minimize) inside Air Menu
  const sessionRef = useRef(new SpatialHandSession(850, 2_000, 550));
  const headDetectorRef = useRef(new HeadNodShakeDetector());
  const lastActionTriggeredAtRef = useRef(0);
  const lastHoverOrPinchAtRef = useRef(0);
  const lastHoveredTileRef = useRef<{ tile: SpatialTile; at: number } | null>(null);
  const submenuConfirmReadyAtRef = useRef(0);
  const lastTargetTriggerRef = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const pinchDragRef = useRef<{
    tile: SpatialTile;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    dragged: boolean;
    releaseStartedAt: number;
  } | null>(null);
  // Root-icon dwell uses at least 1100 ms so bringing thumb+index together to Pinch-Drag NEVER
  // accidentally fires dwell and opens the sub-menu first!
  const dwellRef = useRef(new DwellTracker(Math.max(1_100, prefs.dwellMs), 1_800));
  useEffect(() => {
    dwellRef.current.setDwellMs(Math.max(1_100, prefs.dwellMs));
  }, [prefs.dwellMs]);

  useEffect(() => {
    configureSpatialTourDeps({
      playStepChime: () => {
        if (latestRef.current.prefs.soundEnabled) playSpatialChime("open");
      },
    });
    return () => {
      stopSpatialVoiceTour(false);
    };
  }, []);

  const registerTarget = useCallback((id: string) => {
    return (el: HTMLElement | null) => {
      if (el) targetRefs.current.set(id, el);
      else targetRefs.current.delete(id);
    };
  }, []);

  const flashTarget = useCallback((id: string) => {
    setFlashId(id);
    window.setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 420);
  }, []);

  const triggerTile = useCallback(
    async (tile: SpatialTile) => {
      lastActionTriggeredAtRef.current = performance.now();
      flashTarget(`tile:${tile.id}`);
      if (latestRef.current.prefs.soundEnabled) playSpatialChime("open");
      // Orbit signature zoom-to-center morph animation before docking into a corner card!
      setZoomingTile(tile);
      await new Promise((r) => window.setTimeout(r, 240));
      setZoomingTile(null);
      const subs = resolveSubActionsForTile(tile);
      if (tile.kind === "submenu" || subs.length > 0) {
        setOpenCornerIds((prev) => (prev.includes(tile.id) ? prev : [...prev.slice(-3), tile.id]));
        openSpatialSubmenu(tile.id);
        setSpatialHudBanner(`${tile.label} docked in corner — pick an option or open another app`);
        return;
      }
      const res = await executeSpatialTile(tile, latestRef.current.prefs);
      setSpatialHudBanner(res.summary);
      if (res.shouldCloseHud) {
        window.setTimeout(() => closeSpatialHud(), 240);
      }
    },
    [flashTarget],
  );

  /** Drag-to-Center direct launcher: opens the app's main page immediately without stopping at its sub-menu. */
  const triggerTileMainPage = useCallback(
    async (tile: SpatialTile) => {
      lastActionTriggeredAtRef.current = performance.now();
      appLog("spatial.drag_to_center_open", `tile=${tile.id}`);
      flashTarget(`tile:${tile.id}`);
      if (latestRef.current.prefs.soundEnabled) playSpatialChime("open");
      setZoomingTile(tile);
      await new Promise((r) => window.setTimeout(r, 220));
      setZoomingTile(null);
      const res = await executeSpatialTileMainPage(tile, latestRef.current.prefs);
      setSpatialHudBanner(res.summary);
      if (res.shouldCloseHud) {
        window.setTimeout(() => closeSpatialHud(), 240);
      }
    },
    [flashTarget],
  );

  const triggerSubAction = useCallback(
    async (action: SpatialSubAction, source = "ui") => {
      lastActionTriggeredAtRef.current = performance.now();
      appLog("spatial.subaction_source", `id=${action.id} source=${source}`);
      flashTarget(`sub:${action.id}`);
      if (latestRef.current.prefs.soundEnabled) playSpatialChime("open");
      const res = await executeSpatialSubAction(action, latestRef.current.prefs);
      setSpatialHudBanner(res.summary);
      if (res.shouldCloseHud) {
        window.setTimeout(() => closeSpatialHud(), 240);
      }
    },
    [flashTarget],
  );

  const triggerBack = useCallback(() => {
    if (latestRef.current.prefs.soundEnabled) playSpatialChime("back");
    setCloseCycleIndex(null);
    setOpenCornerIds([]);
    openSpatialSubmenu(null);
    setSpatialHudBanner("All corner windows closed — point, pinch, or say an item");
  }, []);

  const closeCornerTile = useCallback((tile: SpatialTile) => {
    setOpenCornerIds((prev) => {
      const next = prev.filter((x) => x !== tile.id);
      if (latestRef.current.activeSubmenuTile?.id === tile.id) {
        openSpatialSubmenu(next[next.length - 1] ?? null);
      }
      return next;
    });
    void closeNativeSpatialTile(tile).catch(() => undefined);
  }, []);

  /**
   * Smart Stacked Close (triggered identically by ✊ Closed Fist in Air Menu OR Voice "close" / "close app"):
   *   - 0 corner apps open -> close Air Menu
   *   - 1 corner app open -> close that app immediately
   *   - 2+ corner apps open -> enter Blinking Close-Target mode (Head Shake No / "no" cycles, Head Nod Yes / "yes" closes)
   */
  const handleSmartClose = useCallback((): { handled: boolean; summary: string } => {
    const cur = latestRef.current;
    lastActionTriggeredAtRef.current = performance.now();
    if (cur.openCornerTiles.length === 0) {
      appLog("spatial.smart_close", "mode=close_menu");
      closeSpatialHud();
      return { handled: true, summary: "Closed Air Menu" };
    }
    if (cur.openCornerTiles.length === 1) {
      const only = cur.openCornerTiles[0]!;
      appLog("spatial.smart_close", `mode=close_single tile=${only.id}`);
      setCloseCycleIndex(null);
      closeCornerTile(only);
      setSpatialHudBanner(`Closed ${only.label}`);
      return { handled: true, summary: `Closed ${only.label}` };
    }
    // 2+ corner apps open -> start blinking close selection!
    const targetIdx = cur.closeCycleIndex ?? 0;
    const target = cur.openCornerTiles[targetIdx % cur.openCornerTiles.length]!;
    setCloseCycleIndex(targetIdx % cur.openCornerTiles.length);
    headDetectorRef.current.reset();
    appLog("spatial.smart_close", `mode=blink_select count=${cur.openCornerTiles.length} target=${target.id}`);
    const msg = `Close ${target.label}? Nod Yes ↕️ / Say “Yes” · Shake No ↔️ / Say “No”`;
    setSpatialHudBanner(msg);
    return { handled: true, summary: msg };
  }, [closeCornerTile]);

  /**
   * Minimize Last Opened App (triggered identically by 👎 Thumb Down in Air Menu OR Voice "minimize" / "minimize app"):
   *   - 1+ corner apps open -> tuck the last opened app into the bottom dock (restorable chip)
   *   - 0 corner apps open -> minimize Watchman to bar
   */
  const handleMinimizeLastApp = useCallback((): { handled: boolean; summary: string } => {
    const cur = latestRef.current;
    lastActionTriggeredAtRef.current = performance.now();
    setCloseCycleIndex(null);
    if (cur.openCornerTiles.length > 0) {
      const last = cur.openCornerTiles[cur.openCornerTiles.length - 1]!;
      appLog("spatial.minimize_last_app", `tile=${last.id}`);
      setOpenCornerIds((prev) => {
        const next = prev.filter((x) => x !== last.id);
        if (cur.activeSubmenuTile?.id === last.id) {
          openSpatialSubmenu(next[next.length - 1] ?? null);
        }
        return next;
      });
      setMinimizedCornerIds((prev) => (prev.includes(last.id) ? prev : [...prev, last.id]));
      void minimizeNativeSpatialTile(last).catch(() => undefined);
      const msg = `Minimized ${last.label} to dock — click or point its chip to restore`;
      setSpatialHudBanner(msg);
      return { handled: true, summary: msg };
    }
    appLog("spatial.minimize_last_app", "mode=watchman_to_bar");
    closeSpatialHud();
    void goToBar().catch(() => undefined);
    return { handled: true, summary: "Minimized Watchman to bar" };
  }, []);

  /** Confirm Yes (Head Nod ↕️ OR Voice "yes" / "confirm") — closes blinking window OR runs blinking sub-menu option! */
  const handleConfirmYes = useCallback((): { handled: boolean; summary?: string } => {
    const cur = latestRef.current;
    lastActionTriggeredAtRef.current = performance.now();
    if (cur.closeCycleIndex !== null && cur.openCornerTiles.length > 0) {
      const target = cur.openCornerTiles[cur.closeCycleIndex % cur.openCornerTiles.length]!;
      appLog("spatial.confirm_yes", `mode=close_window tile=${target.id}`);
      setCloseCycleIndex(null);
      closeCornerTile(target);
      const msg = `Closed ${target.label}`;
      setSpatialHudBanner(msg);
      return { handled: true, summary: msg };
    }
    if (cur.focusedSubActions.length > 0) {
      const sub = cur.focusedSubActions[cur.subCycleIndex % cur.focusedSubActions.length]!;
      appLog("spatial.confirm_yes", `mode=submenu sub=${sub.id}`);
      void triggerSubAction(sub, "confirm_yes");
      return { handled: true, summary: `Selected ${sub.label}` };
    }
    return { handled: false };
  }, [closeCornerTile, triggerSubAction]);

  /** Cycle No / Next (Head Shake ↔️ OR Voice "no" / "next" / "skip") — moves blinking focus to next window or next sub-menu item! */
  const handleCycleNo = useCallback((): { handled: boolean; summary?: string } => {
    const cur = latestRef.current;
    if (cur.closeCycleIndex !== null && cur.openCornerTiles.length > 1) {
      const nextIdx = (cur.closeCycleIndex + 1) % cur.openCornerTiles.length;
      const nextTile = cur.openCornerTiles[nextIdx]!;
      setCloseCycleIndex(nextIdx);
      submenuConfirmReadyAtRef.current = performance.now() + 1_400;
      headDetectorRef.current.reset();
      appLog("spatial.cycle_no", `mode=close_window next=${nextTile.id}`);
      const msg = `Close ${nextTile.label}? Nod Yes ↕️ / Say “Yes” · Shake No ↔️ / Say “No”`;
      setSpatialHudBanner(msg);
      return { handled: true, summary: msg };
    }
    if (cur.focusedSubActions.length > 1) {
      const nextIdx = (cur.subCycleIndex + 1) % cur.focusedSubActions.length;
      const nextSub = cur.focusedSubActions[nextIdx]!;
      const letter = OPTION_LETTERS[nextIdx] ?? String(nextIdx + 1);
      setSubCycleIndex(nextIdx);
      submenuConfirmReadyAtRef.current = performance.now() + 1_800;
      headDetectorRef.current.reset();
      appLog("spatial.cycle_no", `mode=submenu next=${nextSub.id}`);
      const msg = `Option ${letter}: ${nextSub.label}? Nod Yes ↕️ / Say “Yes” · Shake No ↔️ / Say “No” · “Pass” to exit`;
      setSpatialHudBanner(msg);
      speakSpatialPrompt(`Do you want ${nextSub.label}? Say yes, no for next, or pass to exit.`);
      return { handled: true, summary: msg };
    }
    return { handled: false };
  }, []);

  /** Exit active sub-menu ("pass" / "go back" / "back") back to previous card or main Air Menu! */
  const handleExitSubmenu = useCallback((): { handled: boolean; summary?: string } => {
    const cur = latestRef.current;
    stopSpeaking();
    stopSpatialVoiceTour(false);
    const target = cur.focusedCornerTile;
    if (!target) return { handled: false };
    appLog("spatial.exit_submenu", `tile=${target.id}`);
    setCloseCycleIndex(null);
    closeCornerTile(target);
    const msg = `Went back from ${target.label} — say any app name or point`;
    setSpatialHudBanner(msg);
    return { handled: true, summary: msg };
  }, [closeCornerTile]);

  /** Go Back ("go back" / "back"): steps back one level cleanly (close-cycle -> open sub-menu -> restore minimized -> main menu). */
  const handleGoBack = useCallback((): { handled: boolean; summary?: string } => {
    const cur = latestRef.current;
    stopSpeaking();
    stopSpatialVoiceTour(false);
    if (cur.closeCycleIndex !== null) {
      setCloseCycleIndex(null);
      const msg = "Cancelled close mode — back to open apps";
      setSpatialHudBanner(msg);
      return { handled: true, summary: msg };
    }
    if (cur.focusedCornerTile) {
      return handleExitSubmenu();
    }
    if (cur.minimizedCornerIds.length > 0) {
      const lastMinId = cur.minimizedCornerIds[cur.minimizedCornerIds.length - 1]!;
      setMinimizedCornerIds((prev) => prev.filter((id) => id !== lastMinId));
      setOpenCornerIds((prev) => (prev.includes(lastMinId) ? prev : [...prev.slice(-3), lastMinId]));
      openSpatialSubmenu(lastMinId);
      const msg = "Restored previous app";
      setSpatialHudBanner(msg);
      return { handled: true, summary: msg };
    }
    setSpatialHudBanner("Main menu — say any app name or close menu");
    return { handled: true, summary: "Back at main menu" };
  }, [handleExitSubmenu]);

  /** Stop ("stop" / "stop talking" / "quiet"): immediately silences Uma & stops any active tour without losing your place! */
  const handleStopSpeech = useCallback((): { handled: boolean; summary?: string } => {
    stopSpeaking();
    stopSpatialVoiceTour(false);
    headDetectorRef.current.reset();
    dwellRef.current.reset();
    setDwellProgress(0);
    appLog("spatial.stop_speech");
    const msg = "Stopped — say go back, close app, or any item";
    setSpatialHudBanner(msg);
    return { handled: true, summary: msg };
  }, []);

  /** Close Named App ("close x", "close spotify", "close brave") */
  const handleCloseNamedApp = useCallback(
    (name?: string): { handled: boolean; summary?: string } => {
      const q = (name ?? "").trim().toLowerCase();
      if (!q) return handleSmartClose();
      const cur = latestRef.current;
      const match =
        cur.openCornerTiles.find(
          (t) =>
            t.id === q ||
            t.label.toLowerCase().includes(q) ||
            (t.voiceAliases ?? []).some((a) => a.toLowerCase() === q),
        ) ??
        getAllSpatialTiles(cur.prefs).find(
          (t) =>
            t.id === q ||
            t.label.toLowerCase().includes(q) ||
            (t.voiceAliases ?? []).some((a) => a.toLowerCase() === q),
        );
      if (match) {
        closeCornerTile(match);
        const msg = `Closed ${match.label}`;
        setSpatialHudBanner(msg);
        return { handled: true, summary: msg };
      }
      return { handled: false };
    },
    [closeCornerTile, handleSmartClose],
  );

  // Register unified command handler so Voice ("stop", "go back", "yes", "no", "pass", "close", "close app", "minimize", "cancel", "four corners", "clear corners") drives identical Air-HUD logic!
  useEffect(() => {
    return registerSpatialHudCommandHandler((cmd: SpatialHudCommand, payload?: string) => {
      if (cmd === "stop_speech") return handleStopSpeech();
      if (cmd === "go_back") return handleGoBack();
      if (cmd === "close") return handleSmartClose();
      if (cmd === "close_named_app") return handleCloseNamedApp(payload);
      if (cmd === "minimize_last") return handleMinimizeLastApp();
      if (cmd === "confirm_yes") return handleConfirmYes();
      if (cmd === "cycle_no") return handleCycleNo();
      if (cmd === "exit_submenu") return handleExitSubmenu();
      if (cmd === "dashboard_4corners") {
        setCloseCycleIndex(null);
        setMinimizedCornerIds([]);
        setOpenCornerIds([...DEFAULT_DASHBOARD_IDS]);
        setSpatialHudBanner("Opened 4-Corner Dashboard — say “Close” or “Brief me”");
        return { handled: true, summary: "Opened 4-Corner Dashboard" };
      }
      if (cmd === "clear_corners") {
        setCloseCycleIndex(null);
        setOpenCornerIds([]);
        openSpatialSubmenu(null);
        setSpatialHudBanner("Cleared all corner windows");
        return { handled: true, summary: "Cleared all corner windows" };
      }
      if (cmd === "cancel_mode") {
        if (latestRef.current.closeCycleIndex !== null) {
          setCloseCycleIndex(null);
          setSpatialHudBanner("Cancelled close selection");
          return { handled: true, summary: "Cancelled close selection" };
        }
        return { handled: false };
      }
      return { handled: false };
    });
  }, [
    handleCloseNamedApp,
    handleConfirmYes,
    handleCycleNo,
    handleExitSubmenu,
    handleGoBack,
    handleMinimizeLastApp,
    handleSmartClose,
    handleStopSpeech,
  ]);

  // Listen to controls from Watchman's SINGLE expanded MiniBar (no second bar!)
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<SpatialHudMiniBarControlAction>(SPATIAL_HUD_CONTROL_EVENT, ({ payload }) => {
      if (disposed) return;
      if (payload === "toggle_pause") setPaused((p) => !p);
      else if (payload === "toggle_customize") setCustomizeOpen((o) => !o);
      else if (payload === "close") closeSpatialHud();
    }).then(
      (fn) => (disposed ? fn() : (unlisten = fn)),
      () => undefined,
    );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    void emit(SPATIAL_HUD_CONTROL_STATE_EVENT, { paused, customizeOpen }).catch(() => undefined);
  }, [customizeOpen, paused]);

  const triggerTargetById = useCallback(
    (targetId: string) => {
      const now = performance.now();
      // Per-target 2.5 s debounce so hovering/pinching an icon never fires 3 duplicate tabs!
      if (lastTargetTriggerRef.current.id === targetId && now - lastTargetTriggerRef.current.at < 2_500) {
        return;
      }
      lastTargetTriggerRef.current = { id: targetId, at: now };
      dwellRef.current.reset();
      const cur = latestRef.current;
      if (targetId === "back") {
        triggerBack();
        return;
      }
      if (targetId.startsWith("goback:")) {
        handleGoBack();
        return;
      }
      if (targetId.startsWith("closeapp:")) {
        const id = targetId.slice(9);
        const tile = cur.openCornerTiles.find((t) => t.id === id);
        if (tile) closeCornerTile(tile);
        return;
      }
      if (targetId.startsWith("close-corner:")) {
        const id = targetId.slice(13);
        const tile = cur.openCornerTiles.find((t) => t.id === id);
        if (tile) closeCornerTile(tile);
        return;
      }
      if (targetId.startsWith("restore-min:")) {
        const id = targetId.slice(12);
        setMinimizedCornerIds((prev) => prev.filter((x) => x !== id));
        setOpenCornerIds((prev) => (prev.includes(id) ? prev : [...prev.slice(-3), id]));
        openSpatialSubmenu(id);
        setSpatialHudBanner("Restored app window");
        return;
      }
      if (targetId.startsWith("tile:")) {
        const id = targetId.slice(5);
        const tile = [...cur.leftTiles, ...cur.rightTiles].find((t) => t.id === id);
        if (tile) void triggerTile(tile);
        return;
      }
      if (targetId.startsWith("sub:")) {
        const id = targetId.slice(4);
        const sub =
          cur.activeSubActions.find((s) => s.id === id) ??
          cur.allCornerSubActions.find((s) => s.id === id);
        if (sub) void triggerSubAction(sub, "pinch");
      }
    },
    [closeCornerTile, handleGoBack, triggerBack, triggerSubAction, triggerTile],
  );

  const handleConfirmedGesture = useCallback(
    (gesture: SpatialGestureKind) => {
      // 1.8 s post-action lockout: lowering or relaxing your hand right after opening an app
      // or sub-action can NEVER accidentally close the app or trigger a second gesture!
      if (performance.now() - lastActionTriggeredAtRef.current < 1_800) {
        return;
      }
      // Never fire Close / Minimize right after hovering, pointing at, or pinching an icon!
      if (
        (gesture === "Two_Fingers" || gesture === "Thumb_Down") &&
        performance.now() - lastHoverOrPinchAtRef.current < 1_400
      ) {
        return;
      }
      // STRICT 1 GESTURE = 1 TASK inside Air Menu (zero geometric collision with pointing or pinching!):
      //   - ✌️ Two_Fingers (Peace Sign, held 0.85 s) -> Smart Stacked Close (0 apps -> close menu, 1 -> close app, 2+ -> blink cycle)
      //   - 👎 Thumb_Down  (held 0.85 s)             -> Minimize Last Opened App
      //   - ☝️ Index Point (hold steady on icon)     -> Open Sub-Menu beside icon rail
      //   - 🤏 Pinch & Drag to Center                -> Launch App Main Page directly
      //   - ↕️ / ↔️ Head Nod / Shake                  -> Confirm Yes / Cycle No
      //   - ✊ Closed_Fist / 🪷 Open_Palm             -> Do NOTHING inside Air Menu!
      if (gesture === "Two_Fingers") {
        handleSmartClose();
      } else if (gesture === "Thumb_Down") {
        handleMinimizeLastApp();
      }
    },
    [handleMinimizeLastApp, handleSmartClose],
  );

  // Keyboard shortcuts: Esc closes sub-menu first, then HUD
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (latestRef.current.customizeOpen) {
          setCustomizeOpen(false);
        } else if (latestRef.current.activeSubmenuTile) {
          triggerBack();
        } else {
          closeSpatialHud();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [triggerBack]);

  // Camera + MediaPipe HandLandmarker lifecycle (stops cleanly on close/unmount,
  // and stays 100% OFF when Hand Gestures are turned off so Voice-only Air Menu uses zero camera!)
  useEffect(() => {
    if (!prefs.gestureWakeEnabled) {
      setCursor(null);
      setHoveredId(null);
      setDwellProgress(0);
      setGestureLabel("None");
      setCameraError("");
      return;
    }
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId = 0;
    const abort = new AbortController();

    void refreshCachedHandModel();

    const start = async () => {
      try {
        if (typeof navigator.mediaDevices?.getUserMedia === "function") {
          stream = await openSpatialCameraStream();
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            await videoRef.current.play().catch(() => undefined);
          }
          setCameraError("");
        } else {
          setCameraError("Camera unavailable — click or use voice commands to drive the menu.");
        }
      } catch (err) {
        if (!cancelled) {
          appLog("spatial.hud_camera_error", String(err).slice(0, 140));
          setCameraError(
            `Camera access blocked (${err instanceof Error ? err.message : "check macOS Camera permission"}). Voice & mouse still work.`,
          );
        }
      }

      if (cancelled || !stream) return;

      let landmarker: Awaited<ReturnType<typeof ensureHandLandmarker>> | null = null;
      try {
        landmarker = await ensureHandLandmarker(abort.signal);
      } catch {
        return;
      }
      if (cancelled) return;

      let lastInferAt = 0;
      let lastFaceInferAt = 0;
      let lastTs = 0;
      let faceLandmarker: FaceLandmarkerLike | null = null;
      let faceLoadStarted = false;
      let frameCount = 0;
      let fpsWindowStart = performance.now();
      let handPresent = false;
      let loggedFirstHand = false;
      let loggedFirstFace = false;
      let loggedError = false;
      let switchingToCpu = false;

      // Offscreen 320x180 2D canvas guarantees reliable pixel delivery on macOS WKWebView
      // even when the live <video> sensor stays visually hidden for a transparent desktop HUD.
      const inferCanvas = document.createElement("canvas");
      inferCanvas.width = 320;
      inferCanvas.height = 180;
      const inferCtx = inferCanvas.getContext("2d", { willReadFrequently: true });

      const tick = (now: number) => {
        if (cancelled) return;
        rafId = requestAnimationFrame(tick);

        if (document.hidden || latestRef.current.paused || latestRef.current.customizeOpen || switchingToCpu) {
          return;
        }
        // Adaptive cadence: 20 FPS when hand is active, 8 FPS idle searching
        const minInterval = handPresent ? 50 : 125;
        if (now - lastInferAt < minInterval) return;

        const video = videoRef.current;
        if (!video || video.readyState < 2 || video.videoWidth === 0) return;
        lastInferAt = now;

        const ts = Math.max(lastTs + 1, Math.round(now));
        lastTs = ts;

        let obs: HandFrameObservation;
        let inputEl: HTMLVideoElement | HTMLCanvasElement = video;
        try {
          if (inferCtx) {
            inferCtx.drawImage(video, 0, 0, inferCanvas.width, inferCanvas.height);
            inputEl = inferCanvas;
          }
          const result = landmarker!.detectForVideo(inputEl, ts);
          const hand = result.landmarks?.[0] ?? null;
          obs = sessionRef.current.update(hand, now);
          if (obs.detected && !loggedFirstHand) {
            loggedFirstHand = true;
            appLog("spatial.hand_first_detected", `gesture=${obs.gesture}`);
          }
        } catch (err) {
          if (!loggedError) {
            loggedError = true;
            appLog("spatial.detect_error", String(err).slice(0, 180));
          }
          if (!switchingToCpu && getHandTrackerState().delegate === "GPU") {
            switchingToCpu = true;
            void ensureHandLandmarker(abort.signal, { forceCpu: true })
              .then((cpuModel) => {
                if (!cancelled) landmarker = cpuModel;
              })
              .catch(() => undefined)
              .finally(() => {
                switchingToCpu = false;
              });
          }
          return;
        }

        // Lazy low-CPU Head Nod (Yes ↕️) / Head Shake (No ↔️) tracking (~7.5 FPS)
        // ONLY runs when a corner sub-menu or Blinking Close-Target selection is active!
        const curState = latestRef.current;
        const needsHeadConfirm = curState.closeCycleIndex !== null || curState.hasDockedWindows;
        if (needsHeadConfirm) {
          if (!faceLandmarker && !faceLoadStarted) {
            faceLoadStarted = true;
            void ensureFaceLandmarker(abort.signal)
              .then((fl) => {
                if (!cancelled) faceLandmarker = fl;
              })
              .catch(() => {
                faceLoadStarted = false;
              });
          } else if (faceLandmarker && now - lastFaceInferAt >= 135) {
            lastFaceInferAt = now;
            // Respect spoken prompt grace window so Uma finishes asking "Do you want ...?"
            // before Head Nod Yes / Shake No can confirm or cycle!
            if (now < submenuConfirmReadyAtRef.current) {
              headDetectorRef.current.reset();
            } else {
              try {
                const faceRes = faceLandmarker.detectForVideo(inputEl, ts);
                const faceLm = faceRes.faceLandmarks?.[0] ?? null;
                const pose = faceLm ? extractHeadPose(faceLm) : null;
                if (pose && !loggedFirstFace) {
                  loggedFirstFace = true;
                  appLog(
                    "spatial.face_first_detected",
                    `landmarks=${faceLm?.length ?? 0} yaw=${pose.yaw.toFixed(3)} pitch=${pose.pitch.toFixed(3)}`,
                  );
                }
                updateUserGazePresence(
                  pose ? { facePresent: true, yawAbs: Math.abs(pose.yaw) } : { facePresent: false, yawAbs: 0 },
                );
                const headGesture = headDetectorRef.current.update(pose, now);
                if (headGesture) {
                  const spans = headDetectorRef.current.getDebugSpans();
                  appLog(
                    "spatial.head_gesture",
                    `${headGesture} yawSpan=${spans.yawSpan.toFixed(3)} pitchSpan=${spans.pitchSpan.toFixed(3)}`,
                  );
                  setHeadGestureBadge(headGesture);
                  window.setTimeout(
                    () => setHeadGestureBadge((cur) => (cur === headGesture ? null : cur)),
                    1_300,
                  );
                  if (headGesture === "Nod_Yes") {
                    handleConfirmYes();
                  } else {
                    handleCycleNo();
                  }
                }
              } catch {
                // ignore transient face frame errors
              }
            }
          }
        } else {
          headDetectorRef.current.reset();
        }

        handPresent = obs.detected;
        frameCount++;
        if (now - fpsWindowStart >= 1000) {
          setFps(Math.round((frameCount * 1000) / Math.max(1, now - fpsWindowStart)));
          frameCount = 0;
          fpsWindowStart = now;
        }

        setCursor(obs.cursor);
        setPinching(obs.pinching);
        setGestureLabel(obs.gesture);

        // Hit-test mirrored cursor against all mounted target tiles / sub-menu cards
        let hitId: string | null = null;
        if (obs.cursor && containerRef.current) {
          const box = containerRef.current.getBoundingClientRect();
          const cx = box.left + obs.cursor.x * box.width;
          const cy = box.top + obs.cursor.y * box.height;
          // Generous 14px magnetic halo so air-pointing feels effortless
          const pad = 14;
          for (const [id, el] of targetRefs.current.entries()) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            if (cx >= r.left - pad && cx <= r.right + pad && cy >= r.top - pad && cy <= r.bottom + pad) {
              hitId = id;
              break;
            }
          }
        }

        setHoveredId(hitId);
        if (hitId || obs.pinching) {
          lastHoverOrPinchAtRef.current = now;
        }
        if (hitId && hitId.startsWith("tile:")) {
          const hoveredTile = [...latestRef.current.leftTiles, ...latestRef.current.rightTiles].find(
            (t) => t.id === hitId.slice(5),
          );
          if (hoveredTile) {
            lastHoveredTileRef.current = { tile: hoveredTile, at: now };
          }
        }

        // 2-Finger Pinch-and-Drag to Center: grab any root app icon with a pinch, drag it smoothly
        // at 1.0x speed into the center drop zone around Uma, and release to open its main page directly!
        // Uses a 350 ms hover grace so curling thumb+index onto an icon ALWAYS grabs THAT icon,
        // and a 320 ms release grace so a 1-frame webcam flicker mid-drag NEVER drops the icon!
        const activeDrag = pinchDragRef.current;
        if (obs.pinching && obs.cursor) {
          if (!activeDrag) {
            let grabTile: SpatialTile | null = null;
            if (hitId && hitId.startsWith("tile:")) {
              grabTile =
                [...latestRef.current.leftTiles, ...latestRef.current.rightTiles].find(
                  (t) => t.id === hitId.slice(5),
                ) ?? null;
            } else if (lastHoveredTileRef.current && now - lastHoveredTileRef.current.at <= 350) {
              grabTile = lastHoveredTileRef.current.tile;
            }
            if (grabTile) {
              appLog("spatial.pinch_drag_start", `tile=${grabTile.id} ratio=${obs.pinchRatio.toFixed(2)}`);
              pinchDragRef.current = {
                tile: grabTile,
                startX: obs.cursor.x,
                startY: obs.cursor.y,
                curX: obs.cursor.x,
                curY: obs.cursor.y,
                dragged: false,
                releaseStartedAt: 0,
              };
              setDragVisual({
                tile: grabTile,
                x: obs.cursor.x,
                y: obs.cursor.y,
                inCenter: false,
              });
              dwellRef.current.reset();
              setDwellProgress(0);
              return;
            }
          } else {
            activeDrag.releaseStartedAt = 0;
            activeDrag.curX = obs.cursor.x;
            activeDrag.curY = obs.cursor.y;
            const moved = Math.hypot(activeDrag.curX - activeDrag.startX, activeDrag.curY - activeDrag.startY);
            if (moved >= 0.035) {
              activeDrag.dragged = true;
            }
            const inCenter = Math.hypot(activeDrag.curX - 0.5, activeDrag.curY - 0.5) <= 0.28;
            setDragVisual({
              tile: activeDrag.tile,
              x: activeDrag.curX,
              y: activeDrag.curY,
              inCenter,
            });
            dwellRef.current.reset();
            setDwellProgress(0);
            return;
          }
        } else if (!obs.pinching && activeDrag) {
          if (obs.cursor) {
            activeDrag.curX = obs.cursor.x;
            activeDrag.curY = obs.cursor.y;
          }
          if (activeDrag.releaseStartedAt === 0) {
            activeDrag.releaseStartedAt = now;
            return;
          }
          if (now - activeDrag.releaseStartedAt < 280) {
            return;
          }
          pinchDragRef.current = null;
          setDragVisual(null);
          const inCenter = Math.hypot(activeDrag.curX - 0.5, activeDrag.curY - 0.5) <= 0.28;
          appLog(
            "spatial.pinch_drag_drop",
            `tile=${activeDrag.tile.id} dragged=${activeDrag.dragged} inCenter=${inCenter}`,
          );
          // STRICT 1 GESTURE = 1 TASK: Pinch on a root app icon is EXCLUSIVELY for Drag-to-Center
          // direct launch (zero confusion with Index Point hold which opens the sub-menu!).
          if (activeDrag.dragged && inCenter) {
            void triggerTileMainPage(activeDrag.tile);
          }
          return;
        }

        if (obs.pinchClick && hitId && !hitId.startsWith("tile:")) {
          // Enforce prompt grace window on sub-menu items so opening a sub-menu never auto-clicks it!
          if (hitId.startsWith("sub:") && now < submenuConfirmReadyAtRef.current) {
            return;
          }
          dwellRef.current.reset();
          setDwellProgress(0);
          triggerTargetById(hitId);
          return;
        }

        // ZERO CONTRADICTION between Pick/Pinch and Sub-Menu Dwell:
        // The instant thumb approaches index (`pinchRatio < 0.72`), reset dwell immediately so
        // preparing to pinch an icon NEVER accidentally opens its sub-menu!
        if (obs.pinchRatio < 0.72) {
          dwellRef.current.reset();
          setDwellProgress(0);
          return;
        }

        // Never blind-dwell auto-click sub-menu action buttons (`sub:*`): require explicit Pinch,
        // Voice ("yes"/"option A"/name), Click, or deliberate Head Nod Yes after prompt grace!
        const dwellTargetId = hitId && hitId.startsWith("sub:") ? null : hitId;
        const dwell = dwellRef.current.update(dwellTargetId, now, obs.pinching);
        setDwellProgress(dwell.progress);
        if (dwell.triggeredId) {
          appLog("spatial.dwell_open", `target=${dwell.triggeredId} ratio=${obs.pinchRatio.toFixed(2)}`);
          triggerTargetById(dwell.triggeredId);
          return;
        }

        if (obs.confirmedGesture && !hitId) {
          handleConfirmedGesture(obs.confirmedGesture);
        }
      };

      rafId = requestAnimationFrame(tick);
    };

    void start();

    return () => {
      cancelled = true;
      abort.abort();
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      pinchDragRef.current = null;
      setDragVisual(null);
      sessionRef.current.reset();
      headDetectorRef.current.reset();
      dwellRef.current.reset();
    };
  }, [
    handleConfirmYes,
    handleConfirmedGesture,
    handleCycleNo,
    prefs.gestureWakeEnabled,
    triggerTargetById,
    triggerTile,
    triggerTileMainPage,
  ]);

  const toggleRailTile = (tileId: string, side: "left" | "right") => {
    const key = side === "left" ? "leftIds" : "rightIds";
    const otherKey = side === "left" ? "rightIds" : "leftIds";
    const list = prefs[key];
    if (list.includes(tileId)) {
      if (list.length <= 1) return;
      saveSpatialHudPrefs({ [key]: list.filter((id) => id !== tileId) });
    } else {
      saveSpatialHudPrefs({
        [key]: [...list, tileId],
        [otherKey]: prefs[otherKey].filter((id) => id !== tileId),
      });
    }
  };

  void statusBanner;
  void tourSpokenLine;
  void trackerStatus;
  void trackerDelegate;
  void trackerProgress;
  void trackerError;

  const ringCircumference = 2 * Math.PI * 19;

  // Smooth bar -> center glide: on initial open, the SINGLE blob starts at the bottom bar
  // position (matching MiniBar right as MiniBar hides its blob) and rises into the center!
  const [blobEntered, setBlobEntered] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setBlobEntered(true));
    return () => cancelAnimationFrame(id);
  }, []);

  // Living 3D Uma Choreography inside the Spatial Air-HUD:
  //   1. Active in CENTER of the Air Menu -> FULL colorful living 3D Blob (`morph: 1.0`)!
  //      (Half-Human `morph: 0.0` is strictly for idle/resting, NOT the active center blob.)
  //   2. App opened in a corner box -> active 3D Blob flies over and perches right below that opened app box!
  //   3. Guided Voice Tour -> active 3D Blob glides toward the currently spoken icon rail!
  const umaStage = useMemo((): {
    left: string;
    top: string;
    size: number;
    morph: number;
    emotion: ExpressiveEmotionId;
  } => {
    if (!blobEntered) {
      return {
        left: "50%",
        top: "90%",
        size: 92,
        morph: 1.0,
        emotion: "calm",
      };
    }
    if (zoomingTile) {
      return { left: "50%", top: "50%", size: 120, morph: 1.0, emotion: "delighted" };
    }
    if (openCornerTiles.length > 0) {
      return {
        left: "50%",
        top: "50%",
        size: 136,
        morph: 1.0,
        emotion: closeCycleIndex !== null ? "curious" : pinching ? "delighted" : "warm",
      };
    }
    if (tourActive && tourTileId) {
      const onLeft = leftTiles.some((t) => t.id === tourTileId);
      return {
        left: onLeft ? "26%" : "74%",
        top: "52%",
        size: 152,
        morph: 1.0,
        emotion: "warm",
      };
    }
    if (cursor) {
      return {
        left: "50%",
        top: "50%",
        size: 184,
        morph: 1.0,
        emotion: pinching ? "delighted" : hoveredId ? "curious" : "listening",
      };
    }
    // Air Menu open in center (voice or gesture) -> active colorful 3D Blob!
    return {
      left: "50%",
      top: "50%",
      size: 176,
      morph: 1.0,
      emotion: "calm",
    };
  }, [blobEntered, closeCycleIndex, cursor, hoveredId, leftTiles, openCornerTiles.length, pinching, tourActive, tourTileId, zoomingTile]);

  const umaLookAt = useMemo(() => {
    if (!cursor) return null;
    return { x: cursor.x * 2 - 1, y: -(cursor.y * 2 - 1) };
  }, [cursor]);

  return (
    <div
      className={
        standalone
          ? "fixed inset-0 z-[120] bg-transparent select-none"
          : "fixed inset-0 z-[120] flex items-center justify-center bg-transparent p-4 select-none"
      }
      role="dialog"
      aria-label="Spatial Air-HUD Gesture & Voice Menu"
    >
      <div
        ref={containerRef}
        className={`relative overflow-hidden transition-all duration-300 ${
          standalone
            ? "h-full w-full rounded-none bg-transparent"
            : "aspect-[16/10] max-h-[90vh] w-full max-w-[1200px] rounded-[26px] border border-white/15 bg-black/15 backdrop-blur-[2px]"
        }`}
      >
        {/* Invisible live camera sensor feeding MediaPipe Hand + Head Tracking */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="pointer-events-none fixed left-0 top-0 h-px w-px -scale-x-100 opacity-0"
        />

        {/* Clean transparent desktop Air Menu — no top bar, no second bottom bar! */}

        {/* Pinch-Drag-to-Center Target Ring + Floating Apple Liquid Glass Ghost Icon */}
        {dragVisual ? (
          <div className="pointer-events-none absolute inset-0 z-40">
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
              <div
                className={`liquid-glass edge-light flex size-52 flex-col items-center justify-center rounded-full border-2 backdrop-blur-xl transition-all duration-150 ${
                  dragVisual.inCenter
                    ? "scale-110 border-emerald-400 bg-emerald-500/20 shadow-[0_0_55px_rgba(52,211,153,0.65)]"
                    : "border-cyan-300/60 bg-white/10 shadow-[0_0_38px_rgba(34,211,238,0.35)]"
                }`}
              >
                <span className="mt-24 rounded-full bg-black/65 px-3 py-1 text-[11.5px] font-semibold text-white backdrop-blur-md">
                  {dragVisual.inCenter ? `Release to open ${dragVisual.tile.label}` : `Drag to center to open`}
                </span>
              </div>
            </div>
            <div
              style={{
                left: `${dragVisual.x * 100}%`,
                top: `${dragVisual.y * 100}%`,
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2"
            >
              <div className="liquid-glass edge-light flex size-[70px] items-center justify-center overflow-hidden rounded-[22px] bg-white/25 text-white shadow-[0_22px_50px_rgba(0,0,0,0.6)] ring-2 ring-white/80 backdrop-blur-2xl">
                <span
                  aria-hidden
                  style={{ background: dragVisual.tile.bg }}
                  className="pointer-events-none absolute inset-1.5 rounded-[16px] opacity-40 blur-[6px]"
                />
                <span
                  style={{ color: dragVisual.tile.bg === "#FFFFFF" ? dragVisual.tile.fg : "#FFFFFF" }}
                  className="relative z-10 scale-110 drop-shadow-[0_2px_6px_rgba(0,0,0,0.45)]"
                >
                  <SpatialTileGlyph tile={dragVisual.tile} />
                </span>
              </div>
            </div>
          </div>
        ) : null}

        {/* Orbit Signature Center Zoom Morph Overlay (Frame 13 -> 15) */}
        {zoomingTile ? (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/15 backdrop-blur-[2px] transition-opacity">
            <div className="liquid-glass edge-light relative flex size-36 scale-110 items-center justify-center overflow-hidden rounded-[34px] text-white shadow-[0_24px_80px_rgba(0,0,0,0.65)] ring-1 ring-white/40 backdrop-blur-2xl transition-transform duration-200">
              <span
                aria-hidden
                style={{ background: zoomingTile.bg }}
                className="pointer-events-none absolute inset-2.5 rounded-[24px] opacity-30 blur-md"
              />
              <span
                aria-hidden
                className="pointer-events-none absolute inset-x-3 top-1.5 h-4 rounded-full bg-gradient-to-b from-white/45 to-transparent"
              />
              <div className="relative z-10 scale-[2] drop-shadow-[0_4px_12px_rgba(0,0,0,0.4)]">
                <SpatialTileGlyph tile={zoomingTile} />
              </div>
            </div>
          </div>
        ) : null}

        {/* Sub-menu cards open BESIDE their app icon rail (never covering the app icons or center!) */}
        {openCornerTiles.length > 0 ? (
          <div className="pointer-events-none absolute inset-0 z-20">
            {(() => {
              const leftTotal = openCornerTiles.filter((t) => !rightTiles.some((rt) => rt.id === t.id)).length;
              const rightTotal = openCornerTiles.length - leftTotal;
              let leftCount = 0;
              let rightCount = 0;
              return openCornerTiles.map((tile, slotIdx) => {
                const isRightRailTile = rightTiles.some((t) => t.id === tile.id);
                const slotClass = isRightRailTile
                  ? rightTotal === 1
                    ? RIGHT_BESIDE_SINGLE
                    : RIGHT_BESIDE_SLOTS[rightCount++ % RIGHT_BESIDE_SLOTS.length]!
                  : leftTotal === 1
                    ? LEFT_BESIDE_SINGLE
                    : LEFT_BESIDE_SLOTS[leftCount++ % LEFT_BESIDE_SLOTS.length]!;
                const subs = resolveSubActionsForTile(tile);
                const isLightCard = tile.id === "gmail" || tile.id === "github" || tile.id === "drive";
                const closeTargetId = `close-corner:${tile.id}`;
                const isCloseBlinkTarget =
                  closeCycleIndex !== null && closeCycleIndex % openCornerTiles.length === slotIdx;
                const isFocusedSubmenuCard =
                  closeCycleIndex === null && focusedCornerTile?.id === tile.id && subs.length > 0;
                return (
                  <div
                    key={tile.id}
                    className={`pointer-events-auto absolute ${slotClass} w-[272px]`}
                  >
                  <div
                    className={`liquid-glass edge-light max-h-full w-full overflow-y-auto rounded-[24px] border p-3.5 shadow-[0_24px_60px_rgba(0,0,0,0.48)] backdrop-blur-2xl transition-all duration-200 ${
                    isCloseBlinkTarget
                      ? "border-red-400 ring-2 ring-red-400 shadow-[0_0_38px_rgba(248,113,113,0.75)] animate-pulse"
                      : isLightCard
                        ? "border-white/45"
                        : "border-white/22"
                  } ${isLightCard ? "bg-white/78 text-zinc-900" : "bg-[#12151E]/68 text-white"}`}
                >
                  {isCloseBlinkTarget ? (
                    <div className="mb-2 flex items-center justify-between rounded-xl bg-red-500/90 px-2.5 py-1 text-[11px] font-semibold text-white shadow">
                      <span>Close {tile.label}?</span>
                      <span>Yes ↕️ · No ↔️</span>
                    </div>
                  ) : null}
                  <div
                    className={`mx-auto mb-2 h-1 w-9 rounded-full ${
                      isLightCard ? "bg-zinc-300" : "bg-white/25"
                    }`}
                  />
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        style={{ background: tile.bg, color: tile.fg }}
                        className="flex size-7 shrink-0 items-center justify-center rounded-lg shadow-sm"
                      >
                        <span className="scale-[0.65]">
                          <SpatialTileGlyph tile={tile} />
                        </span>
                      </span>
                      <div className="truncate text-[13.5px] font-bold tracking-tight">{tile.label}</div>
                    </div>
                    <button
                      ref={registerTarget(closeTargetId)}
                      type="button"
                      title={`Close ${tile.label} card`}
                      onClick={() => closeCornerTile(tile)}
                      className={`flex size-6 shrink-0 items-center justify-center rounded-full text-[13px] transition-colors ${
                        hoveredId === closeTargetId || isCloseBlinkTarget
                          ? "bg-red-500 text-white"
                          : isLightCard
                            ? "text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800"
                            : "text-white/55 hover:bg-white/15 hover:text-white"
                      }`}
                    >
                      ×
                    </button>
                  </div>

                  {/* Live status strip for X (live Bitcoin price) or Email (real unread preview) */}
                  {tile.id === "x" && liveBtc ? (
                    <div className="mb-2 flex items-center justify-between rounded-xl bg-white/10 px-2.5 py-1.5 text-[12px]">
                      <span className="text-white/70">BTC Live</span>
                      <span className="font-bold">
                        ${Math.round(liveBtc.usd).toLocaleString("en-US")}{" "}
                        <span className={liveBtc.change24h >= 0 ? "text-emerald-400" : "text-red-400"}>
                          {liveBtc.change24h >= 0 ? "▲" : "▼"}
                          {Math.abs(liveBtc.change24h).toFixed(1)}%
                        </span>
                      </span>
                    </div>
                  ) : null}
                  {tile.id === "gmail" && liveEmails.length > 0 ? (
                    <div className="mb-2 space-y-1">
                      {liveEmails.slice(0, 2).map((em) => (
                        <div key={em.id} className="rounded-lg bg-zinc-100/95 px-2.5 py-1">
                          <div className="truncate text-[11.5px] font-semibold">
                            {em.assignees?.[0]?.login || em.identifier}
                          </div>
                          <div className="truncate text-[10.5px] text-zinc-600">{em.title}</div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {/* Compact pointable, head-nod/shake-confirmable & voice-selectable sub-menu items (Option A/B/C/D) */}
                  <div className="space-y-1.5">
                    {subs.slice(0, 4).map((sub, idx) => {
                      const targetId = `sub:${sub.id}`;
                      const isHover = hoveredId === targetId;
                      const isFlash = flashId === targetId;
                      const visibleCount = Math.min(4, subs.length);
                      const isBlinkFocus =
                        isFocusedSubmenuCard && subCycleIndex % Math.max(1, visibleCount) === idx;
                      const letter = OPTION_LETTERS[idx] ?? String(idx + 1);
                      return (
                        <button
                          key={sub.id}
                          ref={registerTarget(targetId)}
                          type="button"
                          onClick={() => void triggerSubAction(sub)}
                          className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-all duration-150 ${
                            isFlash
                              ? "bg-emerald-500/35 text-emerald-100 ring-1 ring-emerald-400"
                              : isHover
                                ? isLightCard
                                  ? "bg-zinc-900 text-white ring-1 ring-zinc-900"
                                  : "bg-white/25 text-white ring-1 ring-white"
                                : isBlinkFocus
                                  ? isLightCard
                                    ? "bg-cyan-50 text-zinc-900 ring-2 ring-cyan-500 shadow-[0_0_16px_rgba(6,182,212,0.45)] animate-pulse"
                                    : "bg-cyan-500/20 text-white ring-2 ring-cyan-400 shadow-[0_0_18px_rgba(34,211,238,0.55)] animate-pulse"
                                  : isLightCard
                                    ? "bg-zinc-100/90 text-zinc-900 hover:bg-zinc-200/90"
                                    : "bg-white/8 text-white/90 hover:bg-white/15"
                          }`}
                        >
                          <span
                            className={`flex size-5 shrink-0 items-center justify-center rounded-md text-[10.5px] font-bold ${
                              isBlinkFocus
                                ? "bg-cyan-500 text-white"
                                : isLightCard
                                  ? isHover
                                    ? "bg-white/20 text-white"
                                    : "bg-zinc-200 text-zinc-700"
                                  : "bg-white/15 text-white"
                            }`}
                          >
                            {letter}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-[12px] font-semibold">{sub.label}</span>
                              {isBlinkFocus ? (
                                <span
                                  className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-semibold ${
                                    isLightCard
                                      ? "bg-cyan-100 text-cyan-800"
                                      : "bg-cyan-400/25 text-cyan-200"
                                  }`}
                                >
                                  Yes ↕️
                                </span>
                              ) : null}
                            </div>
                            {sub.subtitle ? (
                              <div
                                className={`truncate text-[10px] ${
                                  isLightCard ? (isHover ? "text-white/75" : "text-zinc-500") : "text-white/55"
                                }`}
                              >
                                {sub.subtitle}
                              </div>
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  <div
                    className={`mt-2 flex items-center justify-between gap-1.5 border-t pt-2 ${
                      isLightCard ? "border-zinc-200/80" : "border-white/10"
                    }`}
                  >
                    <button
                      ref={registerTarget(`goback:${tile.id}`)}
                      type="button"
                      onClick={() => void handleGoBack()}
                      className={`flex-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                        hoveredId === `goback:${tile.id}`
                          ? "bg-cyan-500 text-white"
                          : isLightCard
                            ? "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
                            : "bg-white/10 text-white/80 hover:bg-white/20"
                      }`}
                    >
                      ← Go Back
                    </button>
                    <button
                      ref={registerTarget(`closeapp:${tile.id}`)}
                      type="button"
                      onClick={() => closeCornerTile(tile)}
                      className={`flex-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                        hoveredId === `closeapp:${tile.id}`
                          ? "bg-red-500 text-white"
                          : isLightCard
                            ? "bg-red-50 text-red-700 hover:bg-red-100"
                            : "bg-red-500/20 text-red-200 hover:bg-red-500/35"
                      }`}
                    >
                      ✕ Close App
                    </button>
                  </div>
                </div>
                </div>
                );
              });
            })()}
          </div>
        ) : null}

        {/* Minimized Corner App Chips (tucked via 👎 Thumb Down or Voice "minimize" — point or click to restore!) */}
        {minimizedCornerTiles.length > 0 ? (
          <div className="absolute bottom-5 left-5 z-20 flex flex-wrap items-center gap-2">
            {minimizedCornerTiles.map((tile) => {
              const targetId = `restore-min:${tile.id}`;
              const isHover = hoveredId === targetId;
              return (
                <button
                  key={tile.id}
                  ref={registerTarget(targetId)}
                  type="button"
                  title={`Restore ${tile.label}`}
                  onClick={() => triggerTargetById(targetId)}
                  className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11.5px] font-medium text-white shadow-lg backdrop-blur-xl transition-all ${
                    isHover
                      ? "border-cyan-400 bg-cyan-500/35 ring-2 ring-cyan-400"
                      : "border-white/20 bg-black/65 hover:bg-black/80"
                  }`}
                >
                  <span
                    style={{ background: tile.bg, color: tile.fg }}
                    className="flex size-5 items-center justify-center rounded-md"
                  >
                    <span className="scale-[0.5]">
                      <SpatialTileGlyph tile={tile} />
                    </span>
                  </span>
                  <span>{tile.label}</span>
                  <span className="text-[10px] text-white/55">↑</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Left & Right Curved Icon Rails (always on top z-30 — sub-menus open cleanly BESIDE them, never on top!) */}
        <>
            {/* Left Curved Icon Rail: strictly 58px icon width (hover label is absolute & pointer-events-none so it NEVER inflates rail width or overlaps sub-menus!) */}
            <div
              className={`absolute top-1/2 z-30 flex -translate-y-1/2 flex-col transition-all duration-300 ${
                zoomingTile
                  ? "left-[15%] gap-3.5 opacity-20"
                  : hasDockedWindows
                    ? "left-5 gap-2.5 opacity-100"
                    : "left-[15%] gap-3.5 opacity-100"
              }`}
            >
              {leftTiles.map((tile, idx) => {
                const targetId = `tile:${tile.id}`;
                const isHover = hoveredId === targetId;
                const isFlash = flashId === targetId;
                const isTourFocus = tourActive && tourTileId === tile.id;
                const isDocked = openCornerIds.includes(tile.id);
                const offsetX = hasDockedWindows ? 0 : (ARC_OFFSETS_LEFT[idx % ARC_OFFSETS_LEFT.length] ?? 0);
                return (
                  <button
                    key={tile.id}
                    ref={registerTarget(targetId)}
                    type="button"
                    onClick={() => void triggerTile(tile)}
                    style={{
                      transform: `translateX(${offsetX}px) scale(${isFlash ? 1.16 : isTourFocus ? 1.12 : isHover ? 1.1 : 1})`,
                    }}
                    className="group relative flex size-[58px] items-center justify-center transition-transform duration-200 focus:outline-none"
                  >
                    <div
                      className={`liquid-glass edge-light relative flex size-[58px] shrink-0 items-center justify-center overflow-hidden rounded-[18px] bg-white/[0.14] text-white shadow-[0_14px_34px_rgba(0,0,0,0.42),inset_0_1px_1px_rgba(255,255,255,0.55)] ring-1 backdrop-blur-2xl transition-all duration-200 ${
                        isFlash
                          ? "ring-2 ring-emerald-400 shadow-[0_0_28px_rgba(52,211,153,0.75)]"
                          : isTourFocus
                            ? "ring-2 ring-cyan-300 shadow-[0_0_32px_rgba(34,211,238,0.85)]"
                            : isDocked
                              ? "ring-2 ring-indigo-300/90"
                              : isHover
                                ? "ring-2 ring-white/90 shadow-[0_0_28px_rgba(255,255,255,0.55)]"
                                : "ring-white/30"
                      }`}
                    >
                      <span
                        aria-hidden
                        style={{ background: tile.bg }}
                        className="pointer-events-none absolute inset-1.5 rounded-[14px] opacity-35 blur-[6px]"
                      />
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-x-2 top-1 h-3 rounded-full bg-gradient-to-b from-white/50 to-transparent"
                      />
                      <span
                        style={{ color: tile.bg === "#FFFFFF" ? tile.fg : "#FFFFFF" }}
                        className="relative z-10 drop-shadow-[0_2px_6px_rgba(0,0,0,0.4)]"
                      >
                        <SpatialTileGlyph tile={tile} />
                      </span>
                      {tile.subActions?.length || tile.dynamicSubmenu ? (
                        <span className="absolute bottom-1 right-1 z-10 flex size-4 items-center justify-center rounded-full bg-white/25 text-[9px] font-bold text-white backdrop-blur-md ring-1 ring-white/40">
                          +
                        </span>
                      ) : null}
                    </div>
                    {!hasDockedWindows ? (
                      <div
                        className={`pointer-events-none absolute left-full top-1/2 ml-3 -translate-y-1/2 transition-opacity duration-150 ${
                          isHover || isTourFocus ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                        }`}
                      >
                        <span className="liquid-glass edge-light block whitespace-nowrap rounded-xl px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur-xl">
                          {tile.label}
                        </span>
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* Right Curved Icon Rail: strictly 58px icon width, always safely inset inside screen */}
            <div
              className={`absolute top-1/2 z-30 flex -translate-y-1/2 flex-col items-end transition-all duration-300 ${
                zoomingTile
                  ? "right-[15%] gap-3.5 opacity-20"
                  : hasDockedWindows
                    ? "right-5 gap-2.5 opacity-100"
                    : "right-[15%] gap-3.5 opacity-100"
              }`}
            >
              {rightTiles.map((tile, idx) => {
                const targetId = `tile:${tile.id}`;
                const isHover = hoveredId === targetId;
                const isFlash = flashId === targetId;
                const isTourFocus = tourActive && tourTileId === tile.id;
                const isDocked = openCornerIds.includes(tile.id);
                const offsetX = hasDockedWindows ? 0 : (ARC_OFFSETS_RIGHT[idx % ARC_OFFSETS_RIGHT.length] ?? 0);
                return (
                  <button
                    key={tile.id}
                    ref={registerTarget(targetId)}
                    type="button"
                    onClick={() => void triggerTile(tile)}
                    style={{
                      transform: `translateX(${offsetX}px) scale(${isFlash ? 1.16 : isTourFocus ? 1.12 : isHover ? 1.1 : 1})`,
                    }}
                    className="group relative flex size-[58px] items-center justify-center transition-transform duration-200 focus:outline-none"
                  >
                    <div
                      className={`liquid-glass edge-light relative flex size-[58px] shrink-0 items-center justify-center overflow-hidden rounded-[18px] bg-white/[0.14] text-white shadow-[0_14px_34px_rgba(0,0,0,0.42),inset_0_1px_1px_rgba(255,255,255,0.55)] ring-1 backdrop-blur-2xl transition-all duration-200 ${
                        isFlash
                          ? "ring-2 ring-emerald-400 shadow-[0_0_28px_rgba(52,211,153,0.75)]"
                          : isTourFocus
                            ? "ring-2 ring-cyan-300 shadow-[0_0_32px_rgba(34,211,238,0.85)]"
                            : isDocked
                              ? "ring-2 ring-indigo-300/90"
                              : isHover
                                ? "ring-2 ring-white/90 shadow-[0_0_28px_rgba(255,255,255,0.55)]"
                                : "ring-white/30"
                      }`}
                    >
                      <span
                        aria-hidden
                        style={{ background: tile.bg }}
                        className="pointer-events-none absolute inset-1.5 rounded-[14px] opacity-35 blur-[6px]"
                      />
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-x-2 top-1 h-3 rounded-full bg-gradient-to-b from-white/50 to-transparent"
                      />
                      <span
                        style={{ color: tile.bg === "#FFFFFF" ? tile.fg : "#FFFFFF" }}
                        className="relative z-10 drop-shadow-[0_2px_6px_rgba(0,0,0,0.4)]"
                      >
                        <SpatialTileGlyph tile={tile} />
                      </span>
                      {tile.subActions?.length || tile.dynamicSubmenu ? (
                        <span className="absolute bottom-1 left-1 z-10 flex size-4 items-center justify-center rounded-full bg-white/25 text-[9px] font-bold text-white backdrop-blur-md ring-1 ring-white/40">
                          +
                        </span>
                      ) : null}
                    </div>
                    {!hasDockedWindows ? (
                      <div
                        className={`pointer-events-none absolute right-full top-1/2 mr-3 -translate-y-1/2 transition-opacity duration-150 ${
                          isHover || isTourFocus ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                        }`}
                      >
                        <span className="liquid-glass edge-light block whitespace-nowrap rounded-xl px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur-xl">
                          {tile.label}
                        </span>
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>
        </>

        {/* Living 3D Expressive Uma Companion — ALWAYS visible in the center of the Air Menu
            (both voice-only and gesture modes), gliding up from the MiniBar on open and perching
            below any opened corner app window! */}
        <div
          className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 transition-[left,top,width,height] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            left: umaStage.left,
            top: umaStage.top,
            width: umaStage.size,
            height: umaStage.size,
          }}
        >
          <Suspense fallback={null}>
            <ExpressiveBlobAvatar
              emotion={umaStage.emotion}
              morph={umaStage.morph}
              speaking={tourActive || hudSpeaking || Boolean(mainVoiceState?.speaking)}
              level={() => Math.max(speechLevel(), mainVoiceLevelRef.current)}
              lookAt={umaLookAt}
              compact
              width={umaStage.size}
              height={umaStage.size}
            />
          </Suspense>
        </div>

        {/* Glowing White Fingertip Pointer Dot + Radial Dwell Ring (exact look from screenshot!) */}
        {cursor ? (
          <div
            className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 transition-[left,top] duration-75"
            style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}
          >
            <svg width="46" height="46" viewBox="0 0 46 46" className="overflow-visible">
              {dwellProgress > 0 ? (
                <>
                  <circle
                    cx="23"
                    cy="23"
                    r="19"
                    fill="none"
                    stroke="rgba(255,255,255,0.22)"
                    strokeWidth="3"
                  />
                  <circle
                    cx="23"
                    cy="23"
                    r="19"
                    fill="none"
                    stroke={dwellProgress >= 0.99 ? "#34D399" : "#FFFFFF"}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringCircumference * (1 - dwellProgress)}
                    transform="rotate(-90 23 23)"
                  />
                </>
              ) : null}
              <circle
                cx="23"
                cy="23"
                r={pinching ? 9 : hoveredId ? 8 : 6.5}
                fill={pinching ? "#34D399" : "#FFFFFF"}
                style={{
                  filter: pinching
                    ? "drop-shadow(0 0 14px rgba(52,211,153,0.95))"
                    : "drop-shadow(0 0 12px rgba(255,255,255,0.95))",
                }}
              />
            </svg>
          </div>
        ) : null}

        {/* Inline Customize Drawer (toggled from Watchman's single expanded MiniBar — zero second bar!) */}
        {customizeOpen ? (
          <div className="absolute bottom-4 left-1/2 z-30 w-[340px] max-h-[70%] -translate-x-1/2 overflow-y-auto rounded-2xl border border-white/15 bg-[#0D101B]/95 p-4 text-white shadow-2xl backdrop-blur-2xl">
            <div className="mb-3 flex items-center justify-between">
              <div className="text-[13px] font-semibold">Customize Air-HUD Menu</div>
              <button
                type="button"
                onClick={() => setCustomizeOpen(false)}
                className="rounded-md px-2 py-0.5 text-[11px] text-white/65 hover:bg-white/10 hover:text-white"
              >
                Done
              </button>
            </div>

            <div className="mb-3 flex items-center justify-between text-[12px]">
              <span className="text-white/75">Hold-to-open dwell</span>
              <div className="flex gap-1">
                {[450, 650, 900].map((ms) => (
                  <button
                    key={ms}
                    type="button"
                    onClick={() => saveSpatialHudPrefs({ dwellMs: ms })}
                    className={`rounded-md px-2 py-0.5 text-[11px] ${
                      prefs.dwellMs === ms ? "bg-indigo-500 text-white" : "bg-white/10 text-white/75"
                    }`}
                  >
                    {ms}ms
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-white/50">
              Left & Right Rail Tiles
            </div>
            <div className="mb-3 grid max-h-[180px] grid-cols-1 gap-1.5 overflow-y-auto pr-1">
              {allTiles.map((tile) => {
                const onLeft = prefs.leftIds.includes(tile.id);
                const onRight = prefs.rightIds.includes(tile.id);
                return (
                  <div
                    key={tile.id}
                    className="flex items-center justify-between rounded-lg bg-white/5 px-2.5 py-1.5 text-[12px]"
                  >
                    <span className="truncate">{tile.label}</span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => toggleRailTile(tile.id, "left")}
                        className={`rounded px-2 py-0.5 text-[10.5px] ${
                          onLeft ? "bg-indigo-500 text-white" : "bg-white/10 text-white/60"
                        }`}
                      >
                        Left
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleRailTile(tile.id, "right")}
                        className={`rounded px-2 py-0.5 text-[10.5px] ${
                          onRight ? "bg-indigo-500 text-white" : "bg-white/10 text-white/60"
                        }`}
                      >
                        Right
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-white/10 pt-3">
              <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-white/50">
                Add Custom App or Site
              </div>
              <div className="flex gap-1.5 mb-1.5">
                <input
                  value={customLabel}
                  onChange={(e) => setCustomLabel(e.target.value)}
                  placeholder="Name (e.g. Notion)"
                  className="w-1/2 rounded-lg border border-white/15 bg-black/40 px-2 py-1 text-[12px] text-white outline-none"
                />
                <select
                  value={customKind}
                  onChange={(e) => setCustomKind(e.target.value === "app" ? "app" : "site")}
                  className="w-1/2 rounded-lg border border-white/15 bg-black/60 px-2 py-1 text-[12px] text-white outline-none"
                >
                  <option value="site">Website URL</option>
                  <option value="app">Mac/PC App</option>
                </select>
              </div>
              <div className="flex gap-1.5">
                <input
                  value={customTarget}
                  onChange={(e) => setCustomTarget(e.target.value)}
                  placeholder={customKind === "site" ? "notion.so" : "Notion"}
                  className="flex-1 rounded-lg border border-white/15 bg-black/40 px-2 py-1 text-[12px] text-white outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!customTarget.trim()) return;
                    addCustomSpatialTile(customLabel || customTarget, customKind, customTarget, "right");
                    setCustomLabel("");
                    setCustomTarget("");
                  }}
                  className="rounded-lg bg-indigo-500 px-3 py-1 text-[12px] font-medium text-white hover:bg-indigo-400"
                >
                  Add
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
