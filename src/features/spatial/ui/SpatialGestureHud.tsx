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
import { Maximize2, Minimize2, Pause, Play, SlidersHorizontal, X } from "../../../shared/ui/icons";
import { appLog } from "../../../shared/appLog";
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
import { goToBar } from "../../minibar/model/minibar";
import {
  addCustomSpatialTile,
  closeNativeSpatialTile,
  closeSpatialHud,
  executeSpatialSubAction,
  executeSpatialTile,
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
  subscribeSpatialHudPrefs,
  subscribeSpatialHudUiState,
  type SpatialHudCommand,
  type SpatialSubAction,
  type SpatialTile,
} from "../model/spatialHudCatalog";
import {
  configureSpatialTourDeps,
  getSpatialTourState,
  nextSpatialTourStep,
  startSpatialVoiceTour,
  stopSpatialVoiceTour,
  subscribeSpatialTourState,
} from "../model/spatialVoiceTour";
import { SpatialTileGlyph } from "./SpatialTileGlyph";

/** Silent UI interaction — zero synthetic MIDI/WebAudio beeps. */
function playSpatialChime(_kind: "open" | "back" | "gesture"): void {
  // Intentionally silent per owner preference ("no midi").
}

const ARC_OFFSETS_LEFT = [34, 10, 0, 10, 34];
const ARC_OFFSETS_RIGHT = [-34, -10, 0, -10, -34];
const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
const CORNER_SLOTS = [
  "left-12 top-16",
  "bottom-16 left-12",
  "right-12 top-16",
  "bottom-16 right-12",
] as const;
/** Where the 3D Uma Blob smoothly flies and perches right below each opened corner app window. */
const CORNER_UMA_PERCH: readonly { left: string; top: string }[] = [
  { left: "21%", top: "59%" }, // right below Top-Left corner box
  { left: "21%", top: "90%" }, // right below Bottom-Left corner box
  { left: "79%", top: "59%" }, // right below Top-Right corner box
  { left: "79%", top: "90%" }, // right below Bottom-Right corner box
];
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
  const [fullscreen, setFullscreen] = useState(standalone);
  const [showCameraPreview, setShowCameraPreview] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [openCornerIds, setOpenCornerIds] = useState<string[]>([]);
  const [minimizedCornerIds, setMinimizedCornerIds] = useState<string[]>([]);
  const [closeCycleIndex, setCloseCycleIndex] = useState<number | null>(null);
  const [subCycleIndex, setSubCycleIndex] = useState(0);
  const [headGestureBadge, setHeadGestureBadge] = useState<HeadGestureKind | null>(null);
  const [zoomingTile, setZoomingTile] = useState<SpatialTile | null>(null);
  const [liveEmails, setLiveEmails] = useState<InboxItem[]>([]);
  const [liveBtc, setLiveBtc] = useState<{ usd: number; change24h: number } | null>(null);
  const [cameraError, setCameraError] = useState("");
  const [fps, setFps] = useState(0);

  // Sync voice-triggered sub-menus (`open x`, `projects`) straight into a docked corner slot!
  useEffect(() => {
    if (!activeSubmenuTileId) return;
    setMinimizedCornerIds((prev) => prev.filter((id) => id !== activeSubmenuTileId));
    setOpenCornerIds((prev) => {
      if (prev.includes(activeSubmenuTileId)) return prev;
      return [...prev.slice(-3), activeSubmenuTileId];
    });
    setSubCycleIndex(0);
  }, [activeSubmenuTileId]);

  // Live cursor + dwell state (rendered at tracking cadence)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dwellProgress, setDwellProgress] = useState(0);
  const [pinching, setPinching] = useState(false);
  const [gestureLabel, setGestureLabel] = useState<SpatialGestureKind>("None");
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
    focusedCornerTile,
    focusedSubActions,
    closeCycleIndex,
    subCycleIndex,
    hasDockedWindows,
    customizeOpen,
  };

  const sessionRef = useRef(new SpatialHandSession(650, 1800, 550));
  const headDetectorRef = useRef(new HeadNodShakeDetector());
  const lastActionTriggeredAtRef = useRef(0);
  const lastTargetTriggerRef = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const dwellRef = useRef(new DwellTracker(prefs.dwellMs, 1800));
  useEffect(() => {
    dwellRef.current.setDwellMs(prefs.dwellMs);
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

  const triggerSubAction = useCallback(
    async (action: SpatialSubAction) => {
      lastActionTriggeredAtRef.current = performance.now();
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
      void triggerSubAction(sub);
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
      appLog("spatial.cycle_no", `mode=submenu next=${nextSub.id}`);
      const msg = `Option ${letter}: ${nextSub.label}? Nod Yes ↕️ / Say “Yes” · Shake No ↔️ / Say “No”`;
      setSpatialHudBanner(msg);
      return { handled: true, summary: msg };
    }
    return { handled: false };
  }, []);

  // Register unified command handler so Voice ("yes", "no", "close", "minimize", "cancel") drives identical Air-HUD logic!
  useEffect(() => {
    return registerSpatialHudCommandHandler((cmd: SpatialHudCommand) => {
      if (cmd === "close") return handleSmartClose();
      if (cmd === "minimize_last") return handleMinimizeLastApp();
      if (cmd === "confirm_yes") return handleConfirmYes();
      if (cmd === "cycle_no") return handleCycleNo();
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
  }, [handleConfirmYes, handleCycleNo, handleMinimizeLastApp, handleSmartClose]);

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
        if (sub) void triggerSubAction(sub);
      }
    },
    [closeCornerTile, triggerBack, triggerSubAction, triggerTile],
  );

  const handleConfirmedGesture = useCallback(
    (gesture: SpatialGestureKind) => {
      // 1.8 s post-action lockout: lowering or relaxing your hand right after opening an app
      // or sub-action can NEVER accidentally close the app or trigger a second gesture!
      if (performance.now() - lastActionTriggeredAtRef.current < 1_800) {
        return;
      }
      const cur = latestRef.current;
      // STRICT 1 GESTURE = 1 TASK inside Air Menu:
      //   - ✊ Closed_Fist  -> Smart Stacked Close (0 apps -> close menu, 1 app -> close app, 2+ -> blinking close cycle)
      //   - 👎 Thumb_Down   -> Minimize Last Opened App (or minimize Watchman to bar when 0 apps open)
      //   - 👍 / ✌️ / 🤟    -> Direct Option A / B / C in active sub-menu (when not in close mode)
      //   - 🖐️ Open_Palm    -> Does NOTHING here (only wakes Air Menu from standby)
      if (gesture === "Closed_Fist") {
        handleSmartClose();
      } else if (gesture === "Thumb_Down") {
        handleMinimizeLastApp();
      } else if (cur.closeCycleIndex === null) {
        if (gesture === "Thumb_Up" && cur.focusedSubActions[0]) {
          void triggerSubAction(cur.focusedSubActions[0]);
        } else if (gesture === "Two_Fingers" && cur.focusedSubActions[1]) {
          void triggerSubAction(cur.focusedSubActions[1]);
        } else if (gesture === "Three_Fingers" && cur.focusedSubActions[2]) {
          void triggerSubAction(cur.focusedSubActions[2]);
        }
      }
    },
    [handleMinimizeLastApp, handleSmartClose, triggerSubAction],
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
            try {
              const faceRes = faceLandmarker.detectForVideo(inputEl, ts);
              const faceLm = faceRes.faceLandmarks?.[0] ?? null;
              const pose = faceLm ? extractHeadPose(faceLm) : null;
              const headGesture = headDetectorRef.current.update(pose, now);
              if (headGesture) {
                appLog("spatial.head_gesture", headGesture);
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

        if (obs.pinchClick && hitId) {
          dwellRef.current.reset();
          setDwellProgress(0);
          triggerTargetById(hitId);
          return;
        }

        const dwell = dwellRef.current.update(hitId, now, obs.pinching);
        setDwellProgress(dwell.progress);
        if (dwell.triggeredId) {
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
      sessionRef.current.reset();
      headDetectorRef.current.reset();
      dwellRef.current.reset();
    };
  }, [handleConfirmYes, handleConfirmedGesture, handleCycleNo, prefs.gestureWakeEnabled, triggerTargetById]);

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

  const statusPillText =
    (tourActive && tourSpokenLine) ||
    statusBanner ||
    (activeSubmenuTile
      ? `${activeSubmenuTile.label} — Point, pinch, or say Option A / B / C`
      : trackerStatus === "downloading"
        ? `Downloading MediaPipe Hand model (${trackerProgress}%)…`
        : trackerStatus === "loading"
          ? "Loading on-device MediaPipe Hand tracking…"
          : trackerError
            ? `Hand model error: ${trackerError.slice(0, 80)}`
            : cameraError || "Point at any icon, pinch, or say “Brief me”, “Projects”, “X”");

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
      const latestSlotIdx = (openCornerTiles.length - 1) % CORNER_UMA_PERCH.length;
      const perch = CORNER_UMA_PERCH[latestSlotIdx]!;
      return {
        left: perch.left,
        top: perch.top,
        size: 108,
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
          standalone || fullscreen
            ? "h-full w-full rounded-none bg-transparent"
            : "aspect-[16/10] max-h-[90vh] w-full max-w-[1200px] rounded-[26px] border border-white/15 bg-black/15 backdrop-blur-[2px]"
        }`}
      >
        {/* Invisible live camera sensor feeding MediaPipe Hand Tracking (optional corner preview via 'Cam' toggle) */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={
            showCameraPreview
              ? "fixed bottom-16 left-5 z-30 h-[112px] w-[198px] -scale-x-100 rounded-2xl border border-white/25 object-cover shadow-2xl"
              : "pointer-events-none fixed left-0 top-0 h-px w-px -scale-x-100 opacity-0"
          }
        />

        {/* Top-left telemetry badge (`1.00` / FPS / Delegate style from screenshot) */}
        <div className="pointer-events-none absolute left-4 top-4 flex items-center gap-2">
          <span className="rounded-md bg-black/45 px-2 py-0.5 font-mono text-[11px] font-medium text-white/80 backdrop-blur-md">
            {trackerStatus === "ready" ? `${fps || 20} fps · ${trackerDelegate ?? "CPU"}` : "AIR HUD"}
          </span>
          {gestureLabel !== "None" ? (
            <span className="rounded-md bg-indigo-500/30 px-2 py-0.5 text-[11px] font-medium text-indigo-100 backdrop-blur-md">
              {gestureLabel.replace("_", " ")}
            </span>
          ) : null}
          {headGestureBadge ? (
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-semibold backdrop-blur-md ${
                headGestureBadge === "Nod_Yes"
                  ? "bg-emerald-500/35 text-emerald-100"
                  : "bg-amber-500/35 text-amber-100"
              }`}
            >
              {headGestureBadge === "Nod_Yes" ? "↕️ Nod Yes" : "↔️ Shake No"}
            </span>
          ) : null}
        </div>

        {/* Top Center Floating Frosted Notification / Active Menu Pill (exact screenshot style) */}
        <div className="pointer-events-none absolute left-1/2 top-5 z-20 w-[min(560px,74%)] -translate-x-1/2">
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/15 bg-black/65 px-4 py-2.5 text-white shadow-2xl backdrop-blur-xl">
            <div className="flex min-w-0 items-center gap-3">
              <div
                className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white shadow-inner"
                style={{
                  background: activeSubmenuTile
                    ? activeSubmenuTile.bg
                    : "linear-gradient(135deg, #6366F1, #8B5CF6)",
                  color: activeSubmenuTile?.fg ?? "#FFFFFF",
                }}
              >
                {activeSubmenuTile ? (
                  <div className="scale-75">
                    <SpatialTileGlyph tile={activeSubmenuTile} />
                  </div>
                ) : (
                  <span className="text-[12px] font-bold">U</span>
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate text-[12px] font-semibold tracking-tight text-white">
                  {activeSubmenuTile ? `${activeSubmenuTile.label} Menu` : "Watchman Spatial Air-Menu"}
                </div>
                <div className="truncate text-[11.5px] text-white/75">{statusPillText}</div>
              </div>
            </div>
            <span className="shrink-0 text-[11px] text-white/45">
              {activeSubmenuTile ? "← Back" : "Voice + Hand"}
            </span>
          </div>
        </div>

        {/* Orbit Signature Center Zoom Morph Overlay (Frame 13 -> 15) */}
        {zoomingTile ? (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-black/25 backdrop-blur-[2px] transition-opacity">
            <div
              style={{ background: zoomingTile.bg, color: zoomingTile.fg }}
              className="flex size-36 scale-110 items-center justify-center rounded-[34px] shadow-[0_24px_80px_rgba(0,0,0,0.75)] ring-2 ring-white/40 transition-transform duration-200"
            >
              <div className="scale-[2]">
                <SpatialTileGlyph tile={zoomingTile} />
              </div>
            </div>
          </div>
        ) : null}

        {/* Orbit 4-Corner Docked Spatial App Windows (every opened app docks in a corner — never covers center!) */}
        {openCornerTiles.length > 0 ? (
          <div className="pointer-events-none absolute inset-0 z-20">
            {openCornerTiles.map((tile, slotIdx) => {
              const slotClass = CORNER_SLOTS[slotIdx % CORNER_SLOTS.length]!;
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
                  className={`pointer-events-auto absolute ${slotClass} w-[276px] max-h-[38%] overflow-y-auto rounded-[22px] border p-3.5 shadow-[0_24px_60px_rgba(0,0,0,0.55)] backdrop-blur-2xl transition-all duration-200 ${
                    isCloseBlinkTarget
                      ? "border-red-400 ring-2 ring-red-400 shadow-[0_0_38px_rgba(248,113,113,0.75)] animate-pulse"
                      : isLightCard
                        ? "border-white/40"
                        : "border-white/15"
                  } ${isLightCard ? "bg-white/92 text-zinc-900" : "bg-[#12151E]/88 text-white"}`}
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
                </div>
              );
            })}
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

        {/* Left & Right Curved Icon Rails (always accessible — smoothly shrink to edge when corner windows are open!) */}
        <>
            {/* Left Curved Icon Rail (~20% closer to center for effortless low-travel hand pointing) */}
            <div
              className={`absolute top-1/2 z-10 flex -translate-y-1/2 flex-col gap-5 transition-all duration-300 ${
                zoomingTile
                  ? "left-[18%] opacity-20"
                  : hasDockedWindows
                    ? "left-3 scale-[0.72] opacity-65 hover:opacity-100"
                    : "left-[18%] opacity-100"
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
                      transform: `translateX(${offsetX}px) scale(${isFlash ? 1.22 : isTourFocus ? 1.18 : isHover ? 1.15 : 1})`,
                    }}
                    className="group relative flex items-center gap-3 transition-transform duration-200 focus:outline-none"
                  >
                    <div
                      style={{ background: tile.bg, color: tile.fg }}
                      className={`relative flex size-[62px] items-center justify-center rounded-[18px] shadow-[0_14px_34px_rgba(0,0,0,0.55)] ring-1 transition-all duration-200 ${
                        isFlash
                          ? "ring-2 ring-emerald-400 shadow-[0_0_28px_rgba(52,211,153,0.75)]"
                          : isTourFocus
                            ? "ring-2 ring-cyan-300 shadow-[0_0_32px_rgba(34,211,238,0.85)]"
                            : isDocked
                              ? "ring-2 ring-indigo-400"
                              : isHover
                                ? "ring-2 ring-white shadow-[0_0_26px_rgba(255,255,255,0.55)]"
                                : "ring-white/20"
                      }`}
                    >
                      <SpatialTileGlyph tile={tile} />
                      {tile.subActions?.length || tile.dynamicSubmenu ? (
                        <span className="absolute -bottom-1 -right-1 flex size-4 items-center justify-center rounded-full bg-black/80 text-[9px] font-bold text-white ring-1 ring-white/30">
                          +
                        </span>
                      ) : null}
                    </div>
                    <span
                      className={`rounded-lg bg-black/65 px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur-md transition-opacity duration-150 ${
                        isHover || isTourFocus ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                      }`}
                    >
                      {tile.label}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Right Curved Icon Rail */}
            <div
              className={`absolute top-1/2 z-10 flex -translate-y-1/2 flex-col items-end gap-5 transition-all duration-300 ${
                zoomingTile
                  ? "right-[18%] opacity-20"
                  : hasDockedWindows
                    ? "right-3 scale-[0.72] opacity-65 hover:opacity-100"
                    : "right-[18%] opacity-100"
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
                      transform: `translateX(${offsetX}px) scale(${isFlash ? 1.22 : isTourFocus ? 1.18 : isHover ? 1.15 : 1})`,
                    }}
                    className="group relative flex flex-row-reverse items-center gap-3 transition-transform duration-200 focus:outline-none"
                  >
                    <div
                      style={{ background: tile.bg, color: tile.fg }}
                      className={`relative flex size-[62px] items-center justify-center rounded-[18px] shadow-[0_14px_34px_rgba(0,0,0,0.55)] ring-1 transition-all duration-200 ${
                        isFlash
                          ? "ring-2 ring-emerald-400 shadow-[0_0_28px_rgba(52,211,153,0.75)]"
                          : isTourFocus
                            ? "ring-2 ring-cyan-300 shadow-[0_0_32px_rgba(34,211,238,0.85)]"
                            : isDocked
                              ? "ring-2 ring-indigo-400"
                              : isHover
                                ? "ring-2 ring-white shadow-[0_0_26px_rgba(255,255,255,0.55)]"
                                : "ring-white/20"
                      }`}
                    >
                      <SpatialTileGlyph tile={tile} />
                      {tile.subActions?.length || tile.dynamicSubmenu ? (
                        <span className="absolute -bottom-1 -left-1 flex size-4 items-center justify-center rounded-full bg-black/80 text-[9px] font-bold text-white ring-1 ring-white/30">
                          +
                        </span>
                      ) : null}
                    </div>
                    <span
                      className={`rounded-lg bg-black/65 px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur-md transition-opacity duration-150 ${
                        isHover || isTourFocus ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                      }`}
                    >
                      {tile.label}
                    </span>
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
              speaking={tourActive}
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

        {/* Bottom Center Animated Listening / Spatial Wave (exact visual motif from screenshot!) */}
        <div className="pointer-events-none absolute bottom-5 left-1/2 z-10 flex -translate-x-1/2 flex-col items-center gap-1.5">
          <span className="text-[10px] font-semibold tracking-[0.26em] text-white/80 uppercase">
            {paused ? "PAUSED" : cursor ? (pinching ? "PINCH CLICK" : "HAND TRACKING") : "LISTENING"}
          </span>
          <svg width="210" height="32" viewBox="0 0 210 32" className="opacity-85">
            <path
              d="M5 16 Q 45 4, 85 16 T 165 16 T 205 16"
              fill="none"
              stroke="rgba(165,180,252,0.85)"
              strokeWidth="1.4"
            />
            <path
              d="M5 16 Q 55 28, 105 16 T 205 16"
              fill="none"
              stroke="rgba(125,211,252,0.75)"
              strokeWidth="1.2"
            />
          </svg>
          <div className="flex items-center gap-1.5">
            <span className={`h-0.5 w-5 rounded-full ${!activeSubmenuTile ? "bg-white/80" : "bg-white/30"}`} />
            <span className={`h-0.5 w-5 rounded-full ${activeSubmenuTile ? "bg-white/80" : "bg-white/30"}`} />
            <span className={`h-0.5 w-5 rounded-full ${cursor ? "bg-emerald-400/90" : "bg-white/30"}`} />
          </div>
        </div>

        {/* Bottom-Right Floating Control Pill (exact pill layout from screenshot!) */}
        <div className="absolute bottom-4 right-4 z-20 flex items-center gap-1 rounded-full border border-white/15 bg-black/65 px-2.5 py-1.5 text-white shadow-xl backdrop-blur-xl">
          {tourActive ? (
            <>
              <button
                type="button"
                title="Move to next icon (or say 'pass')"
                onClick={() => void nextSpatialTourStep()}
                className="rounded-full bg-cyan-500/25 px-2.5 py-1 text-[12px] font-medium text-cyan-200 hover:bg-cyan-500/40"
              >
                Pass →
              </button>
              <button
                type="button"
                title="Stop voice briefing"
                onClick={() => stopSpatialVoiceTour(true)}
                className="rounded-full px-2 py-1 text-[11.5px] text-white/75 hover:bg-white/15"
              >
                Stop Tour
              </button>
            </>
          ) : (
            <button
              type="button"
              title="Guided Voice Briefing — moves icon-to-icon with sound (or say 'brief me')"
              onClick={() => void startSpatialVoiceTour(prefs)}
              className="rounded-full bg-indigo-500/30 px-2.5 py-1 text-[12px] font-medium text-indigo-100 hover:bg-indigo-500/45"
            >
              Brief Me
            </button>
          )}
          <button
            type="button"
            title="Toggle all 4 Corner Windows (Projects · Email · X/BTC · Spotify)"
            onClick={() => {
              if (hasDockedWindows) {
                setOpenCornerIds([]);
                openSpatialSubmenu(null);
              } else {
                setOpenCornerIds([...DEFAULT_DASHBOARD_IDS]);
              }
            }}
            className={`rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors ${
              hasDockedWindows ? "bg-white/25 text-white" : "text-white/80 hover:bg-white/15"
            }`}
          >
            {hasDockedWindows ? `Clear (${openCornerTiles.length})` : "4 Corners"}
          </button>
          <button
            type="button"
            title={paused ? "Resume camera & hand tracking" : "Pause camera & hand tracking"}
            onClick={() => setPaused((p) => !p)}
            className="flex size-8 items-center justify-center rounded-full hover:bg-white/15"
          >
            {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
          </button>
          <button
            type="button"
            title={showCameraPreview ? "Hide camera preview" : "Show small corner camera preview"}
            onClick={() => setShowCameraPreview((v) => !v)}
            className={`rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors ${
              showCameraPreview ? "bg-white/25 text-white" : "text-white/75 hover:bg-white/15"
            }`}
          >
            Cam
          </button>
          <button
            type="button"
            title={prefs.soundEnabled ? "Mute chime" : "Enable chime"}
            onClick={() => saveSpatialHudPrefs({ soundEnabled: !prefs.soundEnabled })}
            className="rounded-full px-2.5 py-1 text-[12px] font-medium text-white/85 hover:bg-white/15"
          >
            {prefs.soundEnabled ? "Sound" : "Muted"}
          </button>
          <button
            type="button"
            title="Customize Air-HUD apps & dwell speed"
            onClick={() => setCustomizeOpen((o) => !o)}
            className={`flex size-8 items-center justify-center rounded-full hover:bg-white/15 ${
              customizeOpen ? "bg-white/20" : ""
            }`}
          >
            <SlidersHorizontal className="size-4" />
          </button>
          <button
            type="button"
            title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
            onClick={() => setFullscreen((f) => !f)}
            className="flex size-8 items-center justify-center rounded-full hover:bg-white/15"
          >
            {fullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </button>
          <button
            type="button"
            title="Close Air-HUD (Esc)"
            onClick={closeSpatialHud}
            className="flex size-8 items-center justify-center rounded-full text-white/80 hover:bg-red-500/30 hover:text-white"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Inline Customize Drawer */}
        {customizeOpen ? (
          <div className="absolute bottom-16 right-4 z-30 w-[340px] max-h-[70%] overflow-y-auto rounded-2xl border border-white/15 bg-[#0D101B]/95 p-4 text-white shadow-2xl backdrop-blur-2xl">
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
