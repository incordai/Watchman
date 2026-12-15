// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Camera,
  Check,
  CircleDot,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  Share,
  Square,
  X,
} from "../../../shared/ui/icons";
import { isWebClient } from "../../../platform/web/mode";
import { appLog } from "../../../shared/appLog";
import {
  callIncuTool,
  captureLiveDesktopFrame,
  listLiveDesktopWindows,
  type LiveDesktopWindow,
} from "../../chat/model/incuClient";
import { openPermissionSettings, requestPermission, type PermissionKind } from "../../permissions/model/permissions";
import {
  teamLiveShareUrl,
  type WatchmanLiveMode,
} from "../model/liveLinks";
import {
  appendWatchmanLiveDiskChunk,
  downloadRecording,
  formatRecordingDuration,
  MeetingRecorder,
  shortRecordingPath,
  startWatchmanLiveDiskFile,
  type RecorderState,
} from "../model/meetingRecorder";
import { drawUmaBlobTile, type UmaLiveState } from "../model/umaBlobRenderer";
import { stopSpeaking } from "../../voice/model/speech";
import { LiveMoqAudioEngine } from "../model/liveMoqAudio";
import {
  isUmaLiveMicOn,
  readUmaLiveMicLevel,
  registerLiveDecodedAudioCapture,
  registerLiveVisionProvider,
  startUmaLiveVoice,
  subscribeUmaLiveVoiceState,
  toggleUmaLiveMic,
  umaLiveVoiceStateVersion,
  type LiveVisionFrame,
} from "../model/umaLiveVoiceBridge";
import { decodeAndIngestMeetingForUma, type DecodedMeetingReport } from "../model/umaMeetingDecoder";

export interface LiveParticipantTile {
  id: string;
  label: string;
  kind: "local" | "screen" | "uma" | "peer";
  accent: string;
}

interface TilePhysics {
  id: string;
  label: string;
  kind: LiveParticipantTile["kind"];
  accent: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  scale: number;
  volume: number;
}

export interface WatchmanLiveStageProps {
  mode: WatchmanLiveMode;
  /** Team ID (for `mode="team"`) or chat/session ID (for `mode="uma"`). */
  roomId: string;
  /** Display title for the team or Uma session. */
  title?: string;
  /** Local participant display name (for speaker attribution in Uma decode). */
  localLabel?: string;
  /** Team members shown as spatial presence tiles in Team mode. */
  teammates?: Array<{ id: string; label: string }>;
  /** Live Uma voice/thinking state driving Uma's blob tile (`mode="uma"`). */
  umaState?: UmaLiveState;
  /** Optional external audio level (`0..1`) for Uma's speaking ripple. */
  umaAudioLevel?: number;
  /** Called once a recorded meeting is decoded & saved into Uma memory. */
  onMeetingDecoded?: (report: DecodedMeetingReport) => void;
  /** Called when the user closes the live view. */
  onClose: () => void;
}

const DEFAULT_TILE_W = 264;
const UMA_TILE_SIZE = 216;
const DESKTOP_CAPTURE_POLL_MS = 1200;

async function attachStreamToVideoElement(video: HTMLVideoElement, stream: MediaStream): Promise<void> {
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  if (video.readyState < 1 || video.videoWidth === 0) {
    await new Promise<void>((resolve) => {
      const done = () => {
        video.removeEventListener("loadedmetadata", done);
        video.removeEventListener("canplay", done);
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, 1500);
      video.addEventListener("loadedmetadata", done, { once: true });
      video.addEventListener("canplay", done, { once: true });
    });
  }
  await video.play().catch(() => undefined);
}

function snapshotVideoElementJpeg(video: HTMLVideoElement | null, maxEdge: number): string | null {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
  const w = Math.max(1, Math.round(video.videoWidth * scale));
  const h = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : null;
}

function formatDesktopWindowLabel(w: LiveDesktopWindow): string {
  const title = w.title.trim();
  const app = w.app.trim();
  if (app && title && title.toLowerCase() !== app.toLowerCase()) {
    const short = title.length > 34 ? `${title.slice(0, 34)}…` : title;
    return `${app} — ${short}`;
  }
  return app || title || `Window ${w.id}`;
}

function drawHangBackground(ctx: CanvasRenderingContext2D, width: number, height: number, timeSec: number): void {
  ctx.fillStyle = "#060608";
  ctx.fillRect(0, 0, width, height);

  // Subtle wobbling diagonal rainbow lines matching moq-dev/hang.live's background.frag.
  ctx.save();
  ctx.translate(width * 0.5, height * 0.5);
  ctx.rotate(-0.32);
  const span = Math.hypot(width, height) * 0.72;
  const spacing = 28;
  const lineCount = Math.ceil((span * 2) / spacing);
  ctx.lineWidth = 2.5;

  for (let i = -Math.floor(lineCount / 2); i <= Math.floor(lineCount / 2); i++) {
    const baseY = i * spacing;
    const hue = ((i * 25 + timeSec * 8) % 360 + 360) % 360;
    ctx.strokeStyle = `hsla(${hue.toFixed(0)}, 75%, 52%, 0.14)`;
    ctx.beginPath();
    for (let x = -span; x <= span; x += 64) {
      const wobble = Math.sin(x * 0.008 + timeSec * 0.65 + i * 0.9) * 4.5;
      if (x === -span) ctx.moveTo(x, baseY + wobble);
      else ctx.lineTo(x, baseY + wobble);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawRoundedPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, rad);
}

function drawAudioRippleRing(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  volume: number,
  accent: string,
  timeSec: number,
): void {
  const expand = 4 + Math.min(1, volume) * 10 + Math.sin(timeSec * 5.5) * volume * 2.5;
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.28 + Math.min(1, volume) * 0.58;
  ctx.lineWidth = 2.5 + volume * 2.5;
  drawRoundedPath(ctx, x - expand, y - expand, w + expand * 2, h + expand * 2, radius + expand * 0.65);
  ctx.stroke();
  ctx.restore();
}

function drawAvatarTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  accent: string,
  subtitle?: string,
): void {
  const bg = ctx.createLinearGradient(x, y, x, y + h);
  bg.addColorStop(0, "#15161b");
  bg.addColorStop(1, "#0b0c10");
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);

  const cx = x + w * 0.5;
  const cy = y + h * 0.44;
  const r = Math.min(w, h) * 0.21;

  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.18;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 1.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  const initials = (label.trim().slice(0, 2) || "U").toUpperCase();
  ctx.fillStyle = "#090a0d";
  ctx.font = `700 ${Math.max(14, Math.round(r * 0.85))}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(initials, cx, cy + 1);

  ctx.fillStyle = "rgba(255,255,255,0.84)";
  ctx.font = "600 12px system-ui, -apple-system, sans-serif";
  ctx.textBaseline = "bottom";
  ctx.fillText(label, cx, y + h - (subtitle ? 24 : 12));

  if (subtitle) {
    ctx.fillStyle = "rgba(255,255,255,0.45)";
    ctx.font = "500 10.5px system-ui, -apple-system, sans-serif";
    ctx.fillText(subtitle, cx, y + h - 10);
  }
}

/**
 * Spatial live video & voice stage modeled on `moq-dev/hang.live`.
 *
 * Used identically inside Team Chat (`mode="team"`, room = `teamId` share link)
 * and Uma Chat (`mode="uma"`, Uma tile = animated reactive icon/blob + user
 * movable camera/screen tiles), with built-in Meeting Recorder and Uma audio
 * decoder into local `inmem` memory.
 */
export function WatchmanLiveStage({
  mode,
  roomId,
  title,
  localLabel = "You",
  teammates = [],
  umaState = "idle",
  umaAudioLevel = 0.18,
  onMeetingDecoded,
  onClose,
}: WatchmanLiveStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [micOn, setMicOn] = useState(false);
  useSyncExternalStore(subscribeUmaLiveVoiceState, umaLiveVoiceStateVersion, umaLiveVoiceStateVersion);
  const usesSharedUmaVoice = mode === "uma";
  const effectiveMicOn = usesSharedUmaVoice ? isUmaLiveMicOn() : micOn;
  const effectiveUmaState: UmaLiveState =
    umaState === "speaking" || umaState === "thinking"
      ? umaState
      : effectiveMicOn
        ? "listening"
        : umaState;
  const [camOn, setCamOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [desktopScreenOn, setDesktopScreenOn] = useState(false);
  const [desktopWindows, setDesktopWindows] = useState<LiveDesktopWindow[]>([]);
  const [desktopWindowId, setDesktopWindowId] = useState<string>("");
  const [expanded, setExpanded] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [blockedPermission, setBlockedPermission] = useState<PermissionKind | null>(null);

  const [recState, setRecState] = useState<RecorderState>("idle");
  const [recElapsedMs, setRecElapsedMs] = useState(0);
  const [decodeStatus, setDecodeStatus] = useState<string | null>(null);

  const micStreamRef = useRef<MediaStream | null>(null);
  const recMicStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const desktopImageRef = useRef<HTMLImageElement | null>(null);
  const latestDesktopFrameRef = useRef<{ data: string; mimeType: "image/jpeg" | "image/png" } | null>(null);
  const desktopWindowIdRef = useRef(desktopWindowId);
  const desktopWindowsRef = useRef(desktopWindows);
  const desktopScreenOnRef = useRef(desktopScreenOn);
  const camOnRef = useRef(camOn);
  const screenOnRef = useRef(screenOn);
  desktopWindowIdRef.current = desktopWindowId;
  desktopWindowsRef.current = desktopWindows;
  desktopScreenOnRef.current = desktopScreenOn;
  camOnRef.current = camOn;
  screenOnRef.current = screenOn;
  const micAnalyserRef = useRef<{ ctx: AudioContext; analyser: AnalyserNode; buf: Uint8Array } | null>(null);
  const liveAudioRef = useRef<LiveMoqAudioEngine | null>(null);
  const recorderRef = useRef<MeetingRecorder | null>(null);
  const diskRecordingPathRef = useRef<string | null>(null);
  const diskWriteQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const tilesRef = useRef<TilePhysics[]>([]);
  const dragRef = useRef<{ id: string; ox: number; oy: number; lastX: number; lastY: number } | null>(null);
  const umaStateRef = useRef(effectiveUmaState);
  const umaLevelRef = useRef(umaAudioLevel);
  umaStateRef.current = effectiveUmaState;
  umaLevelRef.current = umaAudioLevel;

  const shareUrl = mode === "team" ? teamLiveShareUrl(roomId) : "";

  // Synchronize tile list whenever mode, screen share, or teammates change.
  useEffect(() => {
    const existing = new Map(tilesRef.current.map((t) => [t.id, t]));
    const next: TilePhysics[] = [];
    const stageW = containerRef.current?.clientWidth || 720;
    const stageH = containerRef.current?.clientHeight || 380;

    const showingScreen = screenOn || desktopScreenOn;
    if (mode === "uma") {
      next.push(
        existing.get("uma") ?? {
          id: "uma",
          label: "Uma",
          kind: "uma",
          accent: "#e0734a",
          x: showingScreen ? 18 : Math.max(24, Math.round(stageW * 0.28 - UMA_TILE_SIZE * 0.5)),
          y: Math.max(44, stageH * 0.5 - UMA_TILE_SIZE * 0.5),
          vx: 0,
          vy: 0,
          w: UMA_TILE_SIZE,
          h: UMA_TILE_SIZE,
          scale: 1,
          volume: 0.16,
        },
      );
    }

    const selectedWin = desktopWindows.find((w) => w.id === desktopWindowId);
    const screenTileLabel = selectedWin
      ? formatDesktopWindowLabel(selectedWin)
      : desktopScreenOn
        ? "Live Screen"
        : "Shared screen";

    // Draw Screen BEFORE Camera so the user's Live Camera ("You") is NEVER covered or hidden by the screen tile!
    if (showingScreen) {
      const prev = existing.get("screen");
      const screenW = Math.max(180, Math.min(264, Math.round(stageW * 0.34)));
      const screenH = Math.round(screenW * 0.62);
      const centerX = mode === "uma"
        ? Math.max(UMA_TILE_SIZE + 16, Math.round((stageW - screenW) * 0.46))
        : Math.max(24, Math.round(stageW * 0.5 - screenW * 0.5));
      next.push(
        prev
          ? { ...prev, label: screenTileLabel }
          : {
              id: "screen",
              label: screenTileLabel,
              kind: "screen",
              accent: "#38bdf8",
              x: centerX,
              y: Math.max(46, Math.round(stageH * 0.5 - screenH * 0.5)),
              vx: 0,
              vy: 0,
              w: screenW,
              h: screenH,
              scale: 1,
              volume: 0,
            },
      );
    }

    // Live Camera ("You") is ALWAYS drawn LAST (on top) on the right side with zero overlap!
    const camW = Math.max(204, Math.min(DEFAULT_TILE_W, Math.round(stageW * (showingScreen ? 0.33 : 0.38))));
    const camH = Math.round(camW * 0.75);
    const camX =
      mode === "uma"
        ? showingScreen
          ? stageW - camW - 18
          : Math.round(stageW * 0.68 - camW * 0.5)
        : Math.round(stageW * 0.35 - camW * 0.5);
    next.push(
      existing.get("local") ?? {
        id: "local",
        label: localLabel,
        kind: "local",
        accent: "#34d399",
        x: Math.max(24, camX),
        y: Math.max(46, Math.round(stageH * 0.5 - camH * 0.5)),
        vx: 0,
        vy: 0,
        w: camW,
        h: camH,
        scale: 1,
        volume: 0,
      },
    );

    if (mode === "team") {
      const peerAccents = ["#60a5fa", "#c084fc", "#f59e0b", "#f472b6"];
      teammates.slice(0, 6).forEach((member, idx) => {
        const key = `peer:${member.id}`;
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        next.push(
          existing.get(key) ?? {
            id: key,
            label: member.label,
            kind: "peer",
            accent: peerAccents[idx % peerAccents.length],
            x: Math.max(24, stageW * 0.58 + col * 140 - 110),
            y: Math.max(24, stageH * 0.32 + row * 170),
            vx: 0,
            vy: 0,
            w: 204,
            h: 158,
            scale: 1,
            volume: 0,
          },
        );
      });
    }

    tilesRef.current = next;
  }, [mode, localLabel, screenOn, desktopScreenOn, desktopWindowId, desktopWindows, teammates]);

  // Live Desktop Open Window / Screen preview poller via `incu` (works inside macOS WKWebView & Windows).
  useEffect(() => {
    if (!desktopScreenOn || isWebClient()) {
      desktopImageRef.current = null;
      latestDesktopFrameRef.current = null;
      return;
    }
    let alive = true;
    let inFlight = false;
    let listTicks = 0;

    const tick = async () => {
      if (!alive || inFlight) return;
      inFlight = true;
      try {
        if (listTicks % 4 === 0) {
          const wins = await listLiveDesktopWindows();
          if (alive && wins.length > 0) {
            const visible = wins.filter((w) => !/^watchman$/i.test(w.app.trim()));
            const list = visible.length > 0 ? visible : wins;
            setDesktopWindows(list);
          }
        }
        listTicks += 1;
        const shot = await captureLiveDesktopFrame(desktopWindowIdRef.current || undefined, 1280);
        if (!alive || !shot) return;
        latestDesktopFrameRef.current = { data: shot.data, mimeType: shot.mimeType };
        const img = new Image();
        img.onload = () => {
          if (alive) desktopImageRef.current = img;
        };
        img.src = `data:${shot.mimeType};base64,${shot.data}`;
      } catch {
        // Keep last good frame if a single capture tick fails.
      } finally {
        inFlight = false;
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), DESKTOP_CAPTURE_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [desktopScreenOn, desktopWindowId]);

  // Auto-turn on Camera ("me") by default when entering Uma Live so Uma sees the user immediately!
  // Uses the DOM-mounted `<video ref={camVideoRef}>` element so macOS WKWebView always decodes live frames.
  const autoCamStartedRef = useRef(false);
  useEffect(() => {
    if (mode !== "uma" || autoCamStartedRef.current) return;
    autoCamStartedRef.current = true;
    if (!navigator.mediaDevices?.getUserMedia) return;
    let cancelled = false;
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: "user" },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = camVideoRef.current ?? document.createElement("video");
        camVideoRef.current = video;
        await attachStreamToVideoElement(video, stream);
        if (cancelled) {
          video.srcObject = null;
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        camStreamRef.current = stream;
        setCamOn(true);
        appLog("live.camera", `auto_started w=${video.videoWidth} h=${video.videoHeight} ready=${video.readyState}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        appLog("live.camera", `auto_start_failed error=${msg}`);
        if (!cancelled) {
          if (!isWebClient() && /not\s*allowed|denied|permission/i.test(msg)) {
            void requestPermission("camera").catch(() => undefined);
            setBlockedPermission("camera");
            setMediaError("Camera not allowed — grant access in Privacy › Camera, then tap Camera.");
          } else {
            setMediaError(`Camera unavailable: ${msg}`);
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode]);

  // Register real-time Live Vision frame provider for Uma (zero recording required!).
  // PRIORITY ORDER:
  // 1. Live Camera ("me") FIRST — main priority in Uma Live (appearance, outfit, expression, what user is showing/doing).
  // 2. Live Shared Screen / Open Desktop Window(s) — BOTH camera + screen sent together when screen share is active!
  useEffect(() => {
    if (mode !== "uma") return;
    registerLiveVisionProvider(async (opts) => {
      const frames: LiveVisionFrame[] = [];
      let activeWindowLabel: string | undefined;

      // 1. PRIMARY PRIORITY: Live Camera ("me") whenever webcam is active
      if (camOnRef.current && camVideoRef.current) {
        const camB64 = snapshotVideoElementJpeg(camVideoRef.current, 1024);
        if (camB64) {
          frames.push({
            name: "live-camera-me.jpg",
            mimeType: "image/jpeg",
            data: camB64,
            label: "PRIMARY LIVE CAMERA (user live on camera: look at how they look, what they are wearing, what they are doing or showing)",
          });
        }
      }

      // 2. Live Shared Screen (browser getDisplayMedia) — included alongside Camera!
      if (screenOnRef.current && screenVideoRef.current) {
        const b64 = snapshotVideoElementJpeg(screenVideoRef.current, 1280);
        if (b64) {
          frames.push({
            name: "live-shared-screen.jpg",
            mimeType: "image/jpeg",
            data: b64,
            label: "Live shared screen",
          });
          activeWindowLabel = "Shared screen";
        }
      }

      // 3. Live Desktop Open Window / Full Screen via `incu` — included alongside Camera when screen is on!
      if (!isWebClient() && (desktopScreenOnRef.current || !screenOnRef.current)) {
        const targetId = desktopWindowIdRef.current || undefined;
        const fresh = await captureLiveDesktopFrame(targetId, 1280).catch(() => null);
        const frame = fresh
          ? { data: fresh.data, mimeType: fresh.mimeType }
          : latestDesktopFrameRef.current;
        const matched = desktopWindowsRef.current.find((w) => w.id === targetId);
        activeWindowLabel = matched ? formatDesktopWindowLabel(matched) : "All open windows (Full Screen)";
        if (frame) {
          frames.push({
            name: "live-open-window.jpg",
            mimeType: frame.mimeType,
            data: frame.data,
            label: `Live screen/window: ${activeWindowLabel}`,
          });
        }
      }

      const openWindowsSummary = desktopWindowsRef.current.length
        ? desktopWindowsRef.current
            .slice(0, 8)
            .map((w) => formatDesktopWindowLabel(w))
            .join(" · ")
        : undefined;

      // For non-vision / local models, also read accessibility UI tree text from the open window
      let windowTextContext: string | undefined;
      if (opts?.includeWindowText && !isWebClient()) {
        const targetId = desktopWindowIdRef.current || desktopWindowsRef.current[0]?.id;
        if (targetId) {
          const tree = await callIncuTool("ui_tree", { window: targetId }).catch(() => null);
          if (tree?.ok && tree.text.trim()) {
            windowTextContext = tree.text.trim().slice(0, 2400);
          }
        }
      }

      return { frames, activeWindowLabel, openWindowsSummary, windowTextContext };
    });
    return () => registerLiveVisionProvider(null);
  }, [mode]);

  // Uma Live: own the single hang.live / MoQ audio decoder pipeline FIRST, register
  // its decoded PCM tap with umaLiveVoiceBridge, and THEN start hands-free Uma voice
  // so Dictation receives decoded MoQ audio instead of opening a separate raw STT mic.
  useEffect(() => {
    if (mode !== "uma") return;
    const engine = new LiveMoqAudioEngine();
    liveAudioRef.current = engine;
    registerLiveDecodedAudioCapture(engine.openDecodedCapture);
    startUmaLiveVoice();
    return () => {
      registerLiveDecodedAudioCapture(null);
      engine.close();
      if (liveAudioRef.current === engine) liveAudioRef.current = null;
    };
  }, [mode]);

  // Keep Live MoQ audio mute synchronized with Uma Live's mic toggle.
  useEffect(() => {
    if (mode !== "uma") return;
    liveAudioRef.current?.setMuted(!effectiveMicOn);
  }, [mode, effectiveMicOn]);

  // Spatial canvas animation loop (60fps jelly physics + audio ripples + Uma blob).
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(320, container.clientWidth);
      const h = Math.max(220, container.clientHeight);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(container);

    let raf = 0;
    const started = performance.now();

    const frame = (now: number) => {
      const timeSec = (now - started) / 1000;
      const w = container.clientWidth || 720;
      const h = container.clientHeight || 360;

      // Read live local mic level from Live's MoQ/hang.live audio decoder bus (or Team mic analyser).
      let localMicLevel = mode === "uma" ? Math.max(readUmaLiveMicLevel(), liveAudioRef.current?.readLevel() ?? 0) : 0;
      const micA = micAnalyserRef.current;
      if (micA) {
        micA.analyser.getByteTimeDomainData(micA.buf);
        let sum = 0;
        for (let i = 0; i < micA.buf.length; i++) {
          const d = (micA.buf[i] - 128) / 128;
          sum += d * d;
        }
        localMicLevel = Math.max(localMicLevel, Math.min(1, Math.sqrt(sum / micA.buf.length) * 4.5));
      }

      drawHangBackground(ctx, w, h, timeSec);

      for (const tile of tilesRef.current) {
        // Spring velocity damping for smooth jelly wobble on drag release.
        tile.vx *= 0.84;
        tile.vy *= 0.84;
        if (!dragRef.current || dragRef.current.id !== tile.id) {
          tile.x = Math.max(12, Math.min(w - tile.w * tile.scale - 12, tile.x + tile.vx * 0.25));
          tile.y = Math.max(12, Math.min(h - tile.h * tile.scale - 58, tile.y + tile.vy * 0.25));
        }

        if (tile.kind === "local") {
          tile.volume = tile.volume * 0.72 + localMicLevel * 0.28;
        } else if (tile.kind === "uma") {
          const target =
            umaStateRef.current === "speaking"
              ? Math.max(0.35, umaLevelRef.current)
              : umaStateRef.current === "listening"
                ? Math.max(0.22, localMicLevel * 0.8)
                : umaStateRef.current === "thinking"
                  ? 0.28
                  : 0.08;
          tile.volume = tile.volume * 0.8 + target * 0.2;
        } else {
          tile.volume *= 0.9;
        }

        const tw = tile.w * tile.scale;
        const th = tile.h * tile.scale;
        const radius = 18;
        const skewX = Math.max(-0.08, Math.min(0.08, tile.vx * 0.0028));
        const skewY = Math.max(-0.08, Math.min(0.08, tile.vy * 0.0028));

        ctx.save();
        ctx.translate(tile.x + tw * 0.5, tile.y + th * 0.5);
        ctx.transform(1, skewY, skewX, 1, 0, 0);
        ctx.translate(-tw * 0.5, -th * 0.5);

        if (tile.kind === "uma") {
          // Transparent liquid-glass Uma blob floats directly on the stage (no solid black box behind it).
          drawUmaBlobTile({
            ctx,
            x: 0,
            y: 0,
            width: tw,
            height: th,
            timeSec,
            audioLevel: tile.volume,
            state: umaStateRef.current,
          });
          ctx.restore();
          continue;
        }

        // 1. Audio-reactive ripple ring (hang.live audio.frag aesthetic).
        if (tile.volume > 0.03) {
          drawAudioRippleRing(ctx, 0, 0, tw, th, radius, tile.volume, tile.accent, timeSec);
        }

        // 2. Solid dark outer border (hang.live border.frag aesthetic).
        ctx.fillStyle = "#040406";
        drawRoundedPath(ctx, -3, -3, tw + 6, th + 6, radius + 2);
        ctx.fill();

        // 3. Rounded tile content clip.
        ctx.save();
        drawRoundedPath(ctx, 0, 0, tw, th, radius);
        ctx.clip();

        if (
          tile.kind === "local" &&
          camOnRef.current &&
          camVideoRef.current &&
          camVideoRef.current.srcObject &&
          camVideoRef.current.readyState >= 2 &&
          camVideoRef.current.videoWidth > 0
        ) {
          ctx.save();
          ctx.translate(tw, 0);
          ctx.scale(-1, 1);
          ctx.drawImage(camVideoRef.current, 0, 0, tw, th);
          ctx.restore();
        } else if (
          tile.kind === "screen" &&
          screenOnRef.current &&
          screenVideoRef.current &&
          screenVideoRef.current.srcObject &&
          screenVideoRef.current.readyState >= 2 &&
          screenVideoRef.current.videoWidth > 0
        ) {
          ctx.drawImage(screenVideoRef.current, 0, 0, tw, th);
        } else if (tile.kind === "screen" && desktopImageRef.current && desktopImageRef.current.complete && desktopImageRef.current.naturalWidth > 0) {
          ctx.drawImage(desktopImageRef.current, 0, 0, tw, th);
        } else {
          drawAvatarTile(
            ctx,
            0,
            0,
            tw,
            th,
            tile.label,
            tile.accent,
            tile.kind === "peer" ? "Team room · share link to join live" : undefined,
          );
        }

        // Bottom-left crisp name badge for video tiles.
        if (tile.kind === "screen" || (tile.kind === "local" && camOnRef.current)) {
          ctx.fillStyle = "rgba(0, 0, 0, 0.58)";
          ctx.beginPath();
          ctx.roundRect(10, th - 30, Math.min(tw - 20, tile.label.length * 7.5 + 18), 22, 6);
          ctx.fill();
          ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
          ctx.font = "600 11.5px system-ui, -apple-system, sans-serif";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(tile.label, 18, th - 19);
        }

        ctx.restore();
        ctx.restore();
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, []);

  // Zoom-style safety: auto-flush & save any active recording on window close / page unload!
  useEffect(() => {
    const flushActiveRecording = () => {
      const rec = recorderRef.current;
      if (rec && (rec.state === "recording" || rec.state === "paused")) {
        void rec.stop().catch(() => undefined);
      }
    };
    window.addEventListener("beforeunload", flushActiveRecording);
    window.addEventListener("pagehide", flushActiveRecording);
    return () => {
      window.removeEventListener("beforeunload", flushActiveRecording);
      window.removeEventListener("pagehide", flushActiveRecording);
    };
  }, []);

  // Teardown all streams, analyser, and recorder on unmount (flushing any active recording to Watchman Live folder).
  useEffect(() => {
    return () => {
      const rec = recorderRef.current;
      if (rec && (rec.state === "recording" || rec.state === "paused")) {
        void rec.stop().finally(() => rec.close());
      } else {
        rec?.close();
      }
      recorderRef.current = null;
      for (const ref of [micStreamRef, recMicStreamRef, camStreamRef, screenStreamRef]) {
        ref.current?.getTracks().forEach((t) => t.stop());
        ref.current = null;
      }
      if (micAnalyserRef.current) {
        void micAnalyserRef.current.ctx.close().catch(() => undefined);
        micAnalyserRef.current = null;
      }
    };
  }, []);

  const ensureRecorder = useCallback((): MeetingRecorder | null => {
    if (recorderRef.current) return recorderRef.current;
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rec = new MeetingRecorder({
      canvas,
      roomId,
      mode,
      onStateChange: (state, elapsed) => {
        setRecState(state);
        setRecElapsedMs(elapsed);
      },
      onChunk: (chunk) => {
        diskWriteQueueRef.current = diskWriteQueueRef.current.then(async () => {
          const path = diskRecordingPathRef.current;
          if (!path) return;
          await appendWatchmanLiveDiskChunk(path, chunk).catch(() => undefined);
        });
      },
    });
    if (liveAudioRef.current?.mixNode) {
      rec.addAudioNode("live-moq-bus", localLabel, liveAudioRef.current.mixNode);
    } else if (micStreamRef.current) {
      rec.addAudioStream("local-mic", localLabel, micStreamRef.current);
    }
    if (screenStreamRef.current) rec.addAudioStream("screen-audio", "Screen audio", screenStreamRef.current);
    recorderRef.current = rec;
    return rec;
  }, [roomId, mode, localLabel]);

  const toggleMic = async () => {
    setMediaError(null);
    setBlockedPermission(null);
    if (usesSharedUmaVoice) {
      toggleUmaLiveMic();
      return;
    }
    if (micOn) {
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
      recorderRef.current?.removeAudioSource("local-mic");
      if (micAnalyserRef.current) {
        void micAnalyserRef.current.ctx.close().catch(() => undefined);
        micAnalyserRef.current = null;
      }
      setMicOn(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micStreamRef.current = stream;
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      micAnalyserRef.current = { ctx, analyser, buf: new Uint8Array(analyser.frequencyBinCount) };
      recorderRef.current?.addAudioStream("local-mic", localLabel, stream);
      setMicOn(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Microphone permission denied";
      if (!isWebClient() && /not\s*allowed|denied|permission/i.test(msg)) {
        void requestPermission("microphone").catch(() => undefined);
        setBlockedPermission("microphone");
        setMediaError("Microphone not allowed — grant access in Settings, then retry.");
      } else {
        setMediaError(msg);
      }
    }
  };

  const toggleCamera = async () => {
    setMediaError(null);
    setBlockedPermission(null);
    if (camOn) {
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
      if (camVideoRef.current) camVideoRef.current.srcObject = null;
      setCamOn(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: "user" },
      });
      const video = camVideoRef.current ?? document.createElement("video");
      camVideoRef.current = video;
      await attachStreamToVideoElement(video, stream);
      camStreamRef.current = stream;
      setCamOn(true);
      appLog("live.camera", `manual_started w=${video.videoWidth} h=${video.videoHeight} ready=${video.readyState}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Camera permission denied";
      appLog("live.camera", `manual_failed error=${msg}`);
      if (!isWebClient() && /not\s*allowed|denied|permission/i.test(msg)) {
        void requestPermission("camera").catch(() => undefined);
        setBlockedPermission("camera");
        setMediaError("Camera not allowed — grant access in Privacy › Camera, then retry.");
      } else {
        setMediaError(msg);
      }
    }
  };

  const toggleScreen = async () => {
    setMediaError(null);
    if (!isWebClient()) {
      setDesktopScreenOn((v) => !v);
      return;
    }
    if (screenOn) {
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
      recorderRef.current?.removeAudioSource("screen-audio");
      setScreenOn(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const video = screenVideoRef.current ?? document.createElement("video");
      screenVideoRef.current = video;
      await attachStreamToVideoElement(video, stream);
      stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        screenStreamRef.current = null;
        if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
        setScreenOn(false);
      });
      screenStreamRef.current = stream;
      recorderRef.current?.addAudioStream("screen-audio", "Screen audio", stream);
      setScreenOn(true);
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : "Screen share cancelled");
    }
  };

  const toggleRecording = async () => {
    setMediaError(null);
    const rec = ensureRecorder();
    if (!rec) return;

    if (recState === "idle") {
      try {
        setDecodeStatus(null);
        // Zoom-style full meeting recording: tap Live's existing MoQ audio bus (no duplicate mic open).
        if (liveAudioRef.current?.mixNode) {
          rec.addAudioNode("live-moq-bus", localLabel, liveAudioRef.current.mixNode);
        } else if (!micStreamRef.current && !recMicStreamRef.current && navigator.mediaDevices?.getUserMedia) {
          const recAudio = await navigator.mediaDevices
            .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
            .catch(() => null);
          if (recAudio) {
            recMicStreamRef.current = recAudio;
            rec.addAudioStream("rec-mic", localLabel, recAudio);
          }
        }
        diskRecordingPathRef.current = null;
        diskWriteQueueRef.current = Promise.resolve();
        rec.start();
        // Open native file in ~/Movies/Watchman Live (macOS) or Videos\Watchman Live (Windows) and stream chunks live!
        const filename = rec.currentFilename;
        if (filename) {
          diskWriteQueueRef.current = startWatchmanLiveDiskFile(filename)
            .then((savedPath) => {
              diskRecordingPathRef.current = savedPath;
            })
            .catch(() => undefined);
        }
      } catch (err) {
        setMediaError(err instanceof Error ? err.message : "Could not start recording");
      }
      return;
    }

    if (recState === "recording" || recState === "paused") {
      const result = await rec.stop();
      await diskWriteQueueRef.current.catch(() => undefined);
      const savedPath = diskRecordingPathRef.current;
      diskRecordingPathRef.current = null;
      if (recMicStreamRef.current) {
        rec.removeAudioSource("rec-mic");
        recMicStreamRef.current.getTracks().forEach((t) => t.stop());
        recMicStreamRef.current = null;
      }
      if (!result) return;
      if (savedPath) {
        setDecodeStatus(`Saved to ${shortRecordingPath(savedPath)}`);
      } else {
        downloadRecording(result);
        setDecodeStatus(`Saved ${result.filename}`);
      }
      void decodeAndIngestMeetingForUma({
        blob: result.blob,
        roomId: result.roomId,
        mode: result.mode,
        recordedAt: result.startedAt,
        durationMs: result.durationMs,
        speakers: result.speakers.length ? result.speakers : [localLabel, ...(mode === "uma" ? ["Uma"] : [])],
      })
        .then((report) => onMeetingDecoded?.(report))
        .catch(() => undefined);
      window.setTimeout(() => setDecodeStatus(null), 5500);
    }
  };

  const copyShareLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setMediaError("Could not copy team link to clipboard");
    }
  };

  // Drag & scroll-zoom handlers matching hang.live's spatial tile interaction.
  const hitTile = (x: number, y: number): TilePhysics | undefined => {
    const tiles = tilesRef.current;
    for (let i = tiles.length - 1; i >= 0; i--) {
      const t = tiles[i];
      const tw = t.w * t.scale;
      const th = t.h * t.scale;
      if (x >= t.x && x <= t.x + tw && y >= t.y && y <= t.y + th) return t;
    }
    return undefined;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const tile = hitTile(x, y);
    if (!tile) return;
    if (tile.kind === "uma" && umaStateRef.current === "speaking") {
      stopSpeaking();
    }
    // Bring dragged tile to top z-order.
    tilesRef.current = [...tilesRef.current.filter((t) => t.id !== tile.id), tile];
    dragRef.current = { id: tile.id, ox: x - tile.x, oy: y - tile.y, lastX: x, lastY: y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const tile = tilesRef.current.find((t) => t.id === drag.id);
    if (!tile) return;
    tile.vx = x - drag.lastX;
    tile.vy = y - drag.lastY;
    tile.x = x - drag.ox;
    tile.y = y - drag.oy;
    drag.lastX = x;
    drag.lastY = y;
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const tile = hitTile(x, y);
    if (!tile) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.07 : 0.93;
    tile.scale = Math.max(0.6, Math.min(2.1, tile.scale * factor));
  };

  const isRecording = recState === "recording" || recState === "paused";

  const handleCloseStage = async () => {
    const rec = recorderRef.current;
    if (rec && (rec.state === "recording" || rec.state === "paused")) {
      await rec.stop().catch(() => null);
      await diskWriteQueueRef.current.catch(() => undefined);
      diskRecordingPathRef.current = null;
    }
    onClose();
  };

  return (
    <div
      ref={containerRef}
      data-watchman-live-stage={mode}
      className={`relative w-full overflow-hidden rounded-xl border border-white/10 bg-[#060608] text-white select-none ${
        expanded ? "h-[72vh]" : "h-[270px] sm:h-[360px]"
      }`}
    >
      {/* Top-left subtle room identity badge + Live Open Window selector */}
      <div className="pointer-events-auto absolute top-3 left-3 z-20 flex max-w-[75%] flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-black/65 px-2.5 py-1.5 text-[11.5px] backdrop-blur-md">
        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
        <span className="font-medium text-white/90">
          {title || (mode === "team" ? `Team · ${roomId}` : "Uma Live")}
        </span>
        {mode === "uma" && (desktopScreenOn || screenOn || camOn) ? (
          <span
            data-live-vision-badge="true"
            className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
          >
            AI Vision On
          </span>
        ) : null}
        {desktopScreenOn && !isWebClient() ? (
          <select
            aria-label="Choose open window for Live view"
            value={desktopWindowId}
            onChange={(e) => setDesktopWindowId(e.target.value)}
            className="max-w-[180px] truncate rounded border border-white/15 bg-black/80 px-1.5 py-0.5 text-[10.5px] text-white/85 outline-none hover:border-white/30"
          >
            <option value="">All Windows (Full Screen)</option>
            {desktopWindows.map((w) => (
              <option key={w.id} value={w.id}>
                {formatDesktopWindowLabel(w)}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      {/* Top-right expand & close */}
      <div className="pointer-events-auto absolute top-3 right-3 z-20 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-label={expanded ? "Restore live stage size" : "Expand live stage"}
          className="rounded-lg border border-white/10 bg-black/65 p-1.5 text-white/75 backdrop-blur-md hover:bg-white/10 hover:text-white"
        >
          {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => void handleCloseStage()}
          aria-label="Close live video"
          className="rounded-lg border border-white/10 bg-black/65 p-1.5 text-white/75 backdrop-blur-md hover:bg-red-500/25 hover:text-red-300"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* DOM-mounted hidden media sinks so macOS WKWebView/Safari always decodes live camera & screen frames */}
      <video
        ref={camVideoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        className="pointer-events-none fixed right-0 bottom-0 h-[2px] w-[2px] opacity-[0.01]"
      />
      <video
        ref={screenVideoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        className="pointer-events-none fixed right-0 bottom-0 h-[2px] w-[2px] opacity-[0.01]"
      />

      {/* Spatial Canvas */}
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        className="block h-full w-full cursor-grab active:cursor-grabbing touch-none"
      />

      {/* Floating hang.live-style bottom controls bar */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex items-center justify-between gap-2 px-3 py-2.5">
          {/* Left: Mic, Camera, Screen */}
          <div className="pointer-events-auto flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/70 p-1 backdrop-blur-md">
            <button
              type="button"
              onClick={() => void toggleMic()}
              aria-label={effectiveMicOn ? "Mute microphone" : "Enable microphone"}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11.5px] font-medium transition sm:px-2.5 ${
                effectiveMicOn ? "bg-emerald-500/20 text-emerald-300" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              {effectiveMicOn ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">Mic</span>
            </button>
            <button
              type="button"
              onClick={() => void toggleCamera()}
              aria-label={camOn ? "Turn off camera" : "Turn on camera"}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11.5px] font-medium transition sm:px-2.5 ${
                camOn ? "bg-emerald-500/20 text-emerald-300" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              <Camera className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Camera</span>
            </button>
            <button
              type="button"
              onClick={() => void toggleScreen()}
              aria-label={screenOn || desktopScreenOn ? "Stop sharing screen" : "Share open window or screen"}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11.5px] font-medium transition sm:px-2.5 ${
                screenOn || desktopScreenOn ? "bg-sky-500/20 text-sky-300" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Screen</span>
            </button>
          </div>

          {/* Center: Decode / Media status */}
          {(decodeStatus || mediaError) ? (
            <div
              className={`pointer-events-auto flex max-w-[46%] items-center gap-2 rounded-lg border px-2.5 py-1 text-[11px] backdrop-blur-md ${
                mediaError
                  ? "border-red-500/30 bg-red-950/75 text-red-200"
                  : "border-orange-400/30 bg-black/75 text-orange-200"
              }`}
            >
              <span className="truncate">{mediaError || decodeStatus}</span>
              {mediaError && blockedPermission ? (
                <button
                  type="button"
                  onClick={() => void openPermissionSettings(blockedPermission).catch(() => undefined)}
                  className="shrink-0 rounded border border-red-300/35 bg-red-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-red-100 hover:bg-red-500/35"
                >
                  Open Settings
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Right: Record + Decode for Uma & Team Share Link */}
          <div className="pointer-events-auto flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/70 p-1 backdrop-blur-md">
            <button
              type="button"
              onClick={() => void toggleRecording()}
              aria-label={isRecording ? "Stop meeting recording" : "Record full meeting"}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                isRecording
                  ? "bg-red-500/25 text-red-300"
                  : "text-white/80 hover:bg-white/10 hover:text-white"
              }`}
              title={isRecording ? "Stop and save recording into Watchman Live folder" : "Record full meeting into Watchman Live folder (Movies / Videos)"}
            >
              {isRecording ? (
                <Square className="h-3.5 w-3.5 fill-current text-red-400" />
              ) : (
                <CircleDot className="h-3.5 w-3.5 text-red-400" />
              )}
              <span>{isRecording ? `REC ${formatRecordingDuration(recElapsedMs)}` : "Record"}</span>
            </button>

            {mode === "team" ? (
              <button
                type="button"
                onClick={() => void copyShareLink()}
                aria-label="Copy team live share link"
                className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11.5px] font-medium text-white/80 transition hover:bg-white/10 hover:text-white"
                title={`Copy join link: ${shareUrl}`}
              >
                {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Share className="h-3.5 w-3.5" />}
                <span>{copiedLink ? "Copied" : "Team Link"}</span>
              </button>
            ) : null}
          </div>
        </div>
    </div>
  );
}
