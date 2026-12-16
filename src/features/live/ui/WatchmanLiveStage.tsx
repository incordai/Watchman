// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  BellOff,
  Camera,
  Chatting,
  Check,
  CircleDot,
  Lock,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  RefreshCw,
  Share,
  Shield,
  Sparkles,
  Square,
  X,
} from "../../../shared/ui/icons";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import { PhonePermissionRows } from "../../../app/web/PhoneSetup";
import { isWebClient } from "../../../platform/web/mode";
import { readPermissions } from "../../../platform/web/phonePermissions";
import { appLog } from "../../../shared/appLog";
import {
  computeLiveGridLayout,
  findNearestSlotIndex,
  reorderLiveTiles,
  type LiveTileRect,
} from "../model/liveGridLayout";
import {
  captureNativeLiveScreenFrame,
  formatLiveScreenSourceLabel,
  listNativeLiveScreenSources,
  type LiveScreenSource,
} from "../model/liveScreenSources";
import { openPermissionSettings, requestPermission, type PermissionKind } from "../../permissions/model/permissions";
import {
  teamLiveShareUrl,
  umaLiveShareUrl,
  type WatchmanLiveMode,
} from "../model/liveLinks";
import type { UmaMeetingVoiceMode } from "../model/liveMeetingNotes";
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
import {
  createJellyDeform,
  drawDeformedMedia,
  impulseJellyDrag,
  isJellyActive,
  stepJellyDeform,
  traceDeformedRoundedRect,
  type JellyDeformState,
} from "../model/hangJellyPhysics";
import { stopSpeaking } from "../../voice/model/speech";
import { LiveMoqAudioEngine } from "../model/liveMoqAudio";
import {
  LiveMoqRoomClient,
  type LiveMoqConnectionState,
  type LiveMoqRemotePeer,
  type LiveRoomAudioMode,
  type LiveRoomPolicySnapshot,
} from "../model/liveMoqRoomClient";
import {
  enableUmaPublicMeeting,
  getLatestUmaStageBubble,
  getUmaMeetingVoiceMode,
  initUmaLiveMeetingSession,
  isUmaLiveMicOn,
  isUmaMeetingPublic,
  readUmaLiveMicLevel,
  recordUmaLiveStageChat,
  registerLiveDecodedAudioCapture,
  registerLiveVisionProvider,
  saveUmaMeetingNoteNow,
  setUmaMeetingVoiceMode,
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
  kind: "local" | "screen" | "uma" | "peer" | "remote";
  accent: string;
  remoteId?: string;
}

interface TilePhysics {
  id: string;
  label: string;
  kind: LiveParticipantTile["kind"];
  accent: string;
  remoteId?: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  scale: number;
  volume: number;
  deform: JellyDeformState;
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
  const [cameraFacing, setCameraFacing] = useState<"user" | "environment">("user");
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>("");
  const [cameraPickerOpen, setCameraPickerOpen] = useState(false);
  const [mobilePermPromptOpen, setMobilePermPromptOpen] = useState(false);
  const canShareScreen =
    !isWebClient() ||
    (typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function");
  const [screenOn, setScreenOn] = useState(false);
  const [desktopScreenOn, setDesktopScreenOn] = useState(false);
  const [desktopSources, setDesktopSources] = useState<LiveScreenSource[]>([]);
  const [desktopSourceId, setDesktopSourceId] = useState<string>("");
  const [screenPickerOpen, setScreenPickerOpen] = useState(false);
  const [screenPickerLoading, setScreenPickerLoading] = useState(false);
  const [screenPickerTab, setScreenPickerTab] = useState<"window" | "display">("window");
  const [expanded, setExpanded] = useState(false);
  const [fitAll, setFitAll] = useState(false);
  const [isMobileStage, setIsMobileStage] = useState(
    () => isPhoneMode() || (typeof window !== "undefined" && window.innerWidth < 640),
  );
  const fitAllRef = useRef(false);
  const isMobileStageRef = useRef(isMobileStage);
  const scrollYRef = useRef(0);
  const maxScrollYRef = useRef(0);
  const gridSlotsRef = useRef<LiveTileRect[]>([]);
  const touchGestureRef = useRef<{
    kind: "pending" | "scroll" | "reorder";
    startX: number;
    startY: number;
    lastY: number;
    startScrollY: number;
    tileId: string | null;
    ox: number;
    oy: number;
    holdTimer: number | null;
  } | null>(null);

  useEffect(() => {
    fitAllRef.current = fitAll;
    if (fitAll) scrollYRef.current = 0;
  }, [fitAll]);

  useEffect(() => {
    const syncMobile = () => {
      const next = isPhoneMode() || window.innerWidth < 640;
      isMobileStageRef.current = next;
      setIsMobileStage(next);
    };
    syncMobile();
    window.addEventListener("resize", syncMobile);
    return () => window.removeEventListener("resize", syncMobile);
  }, []);
  const [copiedLink, setCopiedLink] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [blockedPermission, setBlockedPermission] = useState<PermissionKind | null>(null);

  const [recState, setRecState] = useState<RecorderState>("idle");
  const [recElapsedMs, setRecElapsedMs] = useState(0);
  const [decodeStatus, setDecodeStatus] = useState<string | null>(null);
  const [liveChatDraft, setLiveChatDraft] = useState("");
  const [localLiveBubble, setLocalLiveBubble] = useState<{ id: string; text: string } | null>(null);
  const [umaVisibleBubble, setUmaVisibleBubble] = useState<{ id: string; text: string } | null>(null);
  const localBubbleTimerRef = useRef<number | null>(null);
  const umaBubbleTimerRef = useRef<number | null>(null);

  const umaMeetingMode: UmaMeetingVoiceMode = mode === "uma" ? getUmaMeetingVoiceMode() : "talk";
  const umaPublicMeeting = mode === "uma" ? isUmaMeetingPublic() : false;
  const latestUmaBubble = mode === "uma" ? getLatestUmaStageBubble() : null;

  // Auto-fade Uma's floating live-stage bubble cleanly after 8.5s (hang.live style).
  useEffect(() => {
    if (!latestUmaBubble) return;
    setUmaVisibleBubble({ id: latestUmaBubble.id, text: latestUmaBubble.text });
    if (umaBubbleTimerRef.current !== null) window.clearTimeout(umaBubbleTimerRef.current);
    umaBubbleTimerRef.current = window.setTimeout(() => {
      setUmaVisibleBubble(null);
      umaBubbleTimerRef.current = null;
    }, 8500);
    return () => {
      if (umaBubbleTimerRef.current !== null) window.clearTimeout(umaBubbleTimerRef.current);
    };
  }, [latestUmaBubble?.id]);

  useEffect(() => {
    return () => {
      if (localBubbleTimerRef.current !== null) window.clearTimeout(localBubbleTimerRef.current);
      if (umaBubbleTimerRef.current !== null) window.clearTimeout(umaBubbleTimerRef.current);
      if (remoteBubbleTimerRef.current !== null) window.clearTimeout(remoteBubbleTimerRef.current);
    };
  }, []);

  const submitLiveStageChat = (e: React.FormEvent) => {
    e.preventDefault();
    const msg = liveChatDraft.trim();
    if (!msg) return;
    setLiveChatDraft("");
    moqRoomRef.current?.sendChat(msg);
    const entry = recordUmaLiveStageChat(localLabel, msg, "local");
    if (entry) {
      setLocalLiveBubble({ id: entry.id, text: entry.text });
      if (localBubbleTimerRef.current !== null) window.clearTimeout(localBubbleTimerRef.current);
      localBubbleTimerRef.current = window.setTimeout(() => {
        setLocalLiveBubble(null);
        localBubbleTimerRef.current = null;
      }, 9000);
    }
  };

  const [moqState, setMoqState] = useState<LiveMoqConnectionState>("connecting");
  const [remotePeers, setRemotePeers] = useState<LiveMoqRemotePeer[]>([]);
  const [roomPolicy, setRoomPolicy] = useState<LiveRoomPolicySnapshot>({
    passwordProtected: false,
    audioMode: "open",
    canUnmute: true,
    speakRequested: false,
    hostPresent: true,
    updatedAt: 0,
    speakRequests: [],
    allowedSpeakers: [],
  });
  const [securityPanelOpen, setSecurityPanelOpen] = useState(false);
  const [roomPasswordDraft, setRoomPasswordDraft] = useState("");
  const [securitySaving, setSecuritySaving] = useState(false);
  const [remoteLiveBubble, setRemoteLiveBubble] = useState<{ id: string; sender: string; text: string } | null>(null);
  const remoteBubbleTimerRef = useRef<number | null>(null);
  const moqRoomRef = useRef<LiveMoqRoomClient | null>(null);
  const remotePeersMapRef = useRef<Map<string, LiveMoqRemotePeer>>(new Map());
  const umaBroadcastCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const desktopPublishCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const desktopPublishTrackRef = useRef<MediaStreamTrack | null>(null);

  const micStreamRef = useRef<MediaStream | null>(null);
  const recMicStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const desktopImageRef = useRef<HTMLImageElement | null>(null);
  const latestDesktopFrameRef = useRef<{ data: string; mimeType: "image/jpeg" | "image/png" } | null>(null);
  const desktopSourceIdRef = useRef(desktopSourceId);
  const desktopSourcesRef = useRef(desktopSources);
  const desktopScreenOnRef = useRef(desktopScreenOn);
  const camOnRef = useRef(camOn);
  const screenOnRef = useRef(screenOn);
  desktopSourceIdRef.current = desktopSourceId;
  desktopSourcesRef.current = desktopSources;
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

  const shareUrl = mode === "team" ? teamLiveShareUrl(roomId) : umaLiveShareUrl(roomId);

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
          deform: createJellyDeform(),
        },
      );
    }

    const selectedSrc = desktopSources.find((s) => s.id === desktopSourceId);
    const screenTileLabel = selectedSrc
      ? formatLiveScreenSourceLabel(selectedSrc)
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
              deform: createJellyDeform(),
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
        deform: createJellyDeform(),
      },
    );

    // Real connected MoQ remote guests (from live.incord.ai web, phone, or other Watchman Desktop peers).
    remotePeers.forEach((peer, idx) => {
      const key = `remote:${peer.id}`;
      const existingTile = existing.get(key);
      const isScreen = peer.kind === "screen";
      const rw = isScreen ? Math.max(210, Math.min(280, Math.round(stageW * 0.36))) : 212;
      const rh = Math.round(rw * (isScreen ? 0.62 : 0.75));
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      next.push(
        existingTile
          ? { ...existingTile, label: peer.name, accent: peer.accent, remoteId: peer.id }
          : {
              id: key,
              label: peer.name,
              kind: "remote",
              accent: peer.accent,
              remoteId: peer.id,
              x: Math.max(20, Math.min(stageW - rw - 20, Math.round(stageW * 0.48 - rw * 0.5 + col * (rw + 18)))),
              y: Math.max(44, Math.min(stageH - rh - 64, 48 + row * (rh + 18))),
              vx: 0,
              vy: 0,
              w: rw,
              h: rh,
              scale: 1,
              volume: 0,
              deform: createJellyDeform(),
            },
      );
    });

    if (mode === "team" && remotePeers.length === 0) {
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
            deform: createJellyDeform(),
          },
        );
      });
    }

    tilesRef.current = next;
  }, [mode, localLabel, screenOn, desktopScreenOn, desktopSourceId, desktopSources, teammates, remotePeers]);

  // Live Desktop Open Window / Screen preview poller via Watchman's own native capture backend
  // (zero incu spawn, zero duplicate macOS Dock icon, captures occluded windows directly by CGWindowID).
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
        if (listTicks % 6 === 0) {
          const sources = await listNativeLiveScreenSources(false);
          if (alive && sources.length > 0) {
            setDesktopSources((prev) =>
              sources.map((nextItem) => {
                const old = prev.find((p) => p.id === nextItem.id);
                return old?.thumbnailDataUrl && !nextItem.thumbnailDataUrl
                  ? { ...nextItem, thumbnailDataUrl: old.thumbnailDataUrl }
                  : nextItem;
              }),
            );
          }
        }
        listTicks += 1;
        const shot = await captureNativeLiveScreenFrame(desktopSourceIdRef.current || "display:1", 1280);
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
  }, [desktopScreenOn, desktopSourceId]);

  const refreshCameraDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setCameraDevices(devices.filter((d) => d.kind === "videoinput"));
    } catch {
      // Ignore device enumeration errors before camera permission is granted.
    }
  }, []);

  // Auto-turn on Camera ("me") by default when entering Uma Live so Uma sees the user immediately!
  // On mobile/web (`isWebClient()`), check permissions first and show the in-app Allow checklist
  // instead of silently failing or navigating away from the app.
  const autoCamStartedRef = useRef(false);
  useEffect(() => {
    if (mode !== "uma" || autoCamStartedRef.current) return;
    autoCamStartedRef.current = true;
    if (!navigator.mediaDevices?.getUserMedia) return;
    let cancelled = false;
    void (async () => {
      try {
        if (isWebClient()) {
          const perms = await readPermissions();
          if (cancelled) return;
          if (perms.camera !== "granted") {
            setMobilePermPromptOpen(true);
            return;
          }
        }
        const videoConstraints = isMobileStageRef.current
          ? { width: { ideal: 720 }, height: { ideal: 1280 }, facingMode: "user" }
          : { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: "user" };
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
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
        const activeId = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
        if (activeId) setSelectedCameraId(activeId);
        void refreshCameraDevices();
        appLog("live.camera", `auto_started w=${video.videoWidth} h=${video.videoHeight} ready=${video.readyState}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        appLog("live.camera", `auto_start_failed error=${msg}`);
        if (!cancelled) {
          if (isWebClient()) {
            setMobilePermPromptOpen(true);
          } else if (/not\s*allowed|denied|permission/i.test(msg)) {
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
  }, [mode, refreshCameraDevices]);

  // Register real-time Live Vision frame provider for Uma (zero recording required!).
  // PRIORITY ORDER:
  // 1. Live Camera ("me") FIRST — main priority in Uma Live (appearance, outfit, expression, what user is showing/doing).
  // 2. Live Shared Screen / Open Desktop Window(s) — BOTH camera + screen sent together when screen share is active!
  useEffect(() => {
    if (mode !== "uma") return;
    registerLiveVisionProvider(async () => {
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

      // 3. Live Desktop Open Window / Full Screen — ONLY when the user explicitly turned Screen Share ON!
      if (!isWebClient() && desktopScreenOnRef.current) {
        const targetId = desktopSourceIdRef.current || "display:1";
        const fresh = await captureNativeLiveScreenFrame(targetId, 1280).catch(() => null);
        const frame = fresh
          ? { data: fresh.data, mimeType: fresh.mimeType }
          : latestDesktopFrameRef.current;
        const matched = desktopSourcesRef.current.find((s) => s.id === targetId);
        activeWindowLabel = matched ? formatLiveScreenSourceLabel(matched) : "Entire Screen";
        if (frame) {
          frames.push({
            name: "live-open-window.jpg",
            mimeType: frame.mimeType,
            data: frame.data,
            label: `Live screen/window: ${activeWindowLabel}`,
          });
        }
      }

      const openWindowsSummary =
        desktopScreenOnRef.current && desktopSourcesRef.current.length
          ? desktopSourcesRef.current
              .filter((s) => s.kind === "window")
              .slice(0, 8)
              .map((s) => formatLiveScreenSourceLabel(s))
              .join(" · ") || undefined
          : undefined;

      return { frames, activeWindowLabel, openWindowsSummary };
    });
    return () => registerLiveVisionProvider(null);
  }, [mode]);

  // Uma Live: own the single hang.live / MoQ audio decoder pipeline FIRST, initialize the
  // structured Meeting Notes session, register the decoded PCM tap, and start hands-free voice.
  useEffect(() => {
    if (mode !== "uma") return;
    initUmaLiveMeetingSession({
      roomId,
      title: title && !/·\s*Live$/i.test(title) ? title : "Live Meeting",
      shareUrl: umaLiveShareUrl(roomId),
      hostLabel: localLabel,
    });
    const engine = new LiveMoqAudioEngine();
    liveAudioRef.current = engine;
    registerLiveDecodedAudioCapture(engine.openDecodedCapture);
    startUmaLiveVoice();
    return () => {
      void saveUmaMeetingNoteNow({ ingestMemory: true }).catch(() => undefined);
      registerLiveDecodedAudioCapture(null);
      engine.close();
      if (liveAudioRef.current === engine) liveAudioRef.current = null;
    };
  }, [mode, roomId, title, localLabel]);

  // Keep Live MoQ audio mute synchronized with Uma Live's mic toggle.
  useEffect(() => {
    if (mode !== "uma") return;
    liveAudioRef.current?.setMuted(!effectiveMicOn);
    moqRoomRef.current?.setMicMuted(!effectiveMicOn);
  }, [mode, effectiveMicOn]);

  // Connect Watchman Desktop Live Stage directly to live.incord.ai MoQ room so Host and
  // web/desktop/phone guests see & hear each other in real time (with ONE Host-owned Uma).
  useEffect(() => {
    let umaStream: MediaStream | null = null;
    const client = new LiveMoqRoomClient({
      mode,
      roomId,
      displayName: localLabel,
      publishUma: mode === "uma",
      onStateChange: (state, err) => {
        setMoqState(state);
        if (state === "connected") {
          appLog("live.moq", `connected room=${client.roomName}`);
        } else if (state === "error" && err) {
          appLog("live.moq", `error room=${client.roomName} err=${err}`);
        }
      },
      onRemotePeersChange: (peers) => {
        remotePeersMapRef.current = new Map(peers.map((p) => [p.id, p]));
        setRemotePeers(peers);
      },
      onRemoteChat: ({ peerId, sender, text }) => {
        const entry = recordUmaLiveStageChat(sender, text, "peer");
        setRemoteLiveBubble({ id: entry?.id ?? `${peerId}-${Date.now()}`, sender, text });
        if (remoteBubbleTimerRef.current !== null) window.clearTimeout(remoteBubbleTimerRef.current);
        remoteBubbleTimerRef.current = window.setTimeout(() => {
          setRemoteLiveBubble(null);
          remoteBubbleTimerRef.current = null;
        }, 9000);
      },
      onRemoteAudioNode: (peerId, name, node) => {
        if (node) {
          liveAudioRef.current?.attachRemoteMoqAudioNode(peerId, node);
          recorderRef.current?.addAudioNode(`remote:${peerId}`, name, node);
        } else {
          liveAudioRef.current?.detachRemoteMoqAudioNode(peerId);
          recorderRef.current?.removeAudioSource(`remote:${peerId}`);
        }
      },
      onPolicyChange: (policy) => {
        setRoomPolicy(policy);
      },
    });
    moqRoomRef.current = client;
    client.start();

    // In Uma mode, stream the Host's ONE real reactive Uma blob canvas to web guests.
    if (mode === "uma" && typeof document !== "undefined") {
      try {
        const umaCanvas = document.createElement("canvas");
        umaCanvas.width = 240;
        umaCanvas.height = 240;
        const uctx = umaCanvas.getContext("2d");
        if (uctx) {
          uctx.fillStyle = "#08090c";
          uctx.fillRect(0, 0, 240, 240);
          drawUmaBlobTile({
            ctx: uctx,
            x: 12,
            y: 12,
            width: 216,
            height: 216,
            timeSec: 0,
            audioLevel: 0.14,
            state: umaStateRef.current,
          });
        }
        umaBroadcastCanvasRef.current = umaCanvas;
        if (typeof umaCanvas.captureStream === "function") {
          umaStream = umaCanvas.captureStream(12);
          const umaTrack = umaStream.getVideoTracks()[0] ?? null;
          client.setUmaVideoTrack(umaTrack);
        }
      } catch {
        umaBroadcastCanvasRef.current = null;
      }
    }

    return () => {
      umaStream?.getTracks().forEach((t) => t.stop());
      umaBroadcastCanvasRef.current = null;
      if (desktopPublishTrackRef.current) {
        desktopPublishTrackRef.current.stop();
        desktopPublishTrackRef.current = null;
      }
      desktopPublishCanvasRef.current = null;
      remotePeersMapRef.current.clear();
      setRemotePeers([]);
      client.close();
      if (moqRoomRef.current === client) moqRoomRef.current = null;
    };
  }, [mode, roomId]);

  // Keep Host display name, camera, mic, and screen tracks synchronized with the live MoQ room.
  useEffect(() => {
    const client = moqRoomRef.current;
    if (!client) return;
    client.setDisplayName(localLabel);
    client.setCameraTrack(camOn ? (camStreamRef.current?.getVideoTracks()[0] ?? null) : null);

    const syncMic = () => {
      const micTrack = (liveAudioRef.current?.mediaStream ?? micStreamRef.current)?.getAudioTracks()[0] ?? null;
      client.setMicTrack(micTrack, !effectiveMicOn);
    };
    syncMic();
    // Uma Live's LiveMoqAudioEngine starts async — re-check briefly so the mic track attaches as soon as ready.
    const micPoll = window.setInterval(() => {
      const micTrack = (liveAudioRef.current?.mediaStream ?? micStreamRef.current)?.getAudioTracks()[0] ?? null;
      if (micTrack && micTrack.readyState === "live") {
        client.setMicTrack(micTrack, !effectiveMicOn);
      }
    }, 800);
    const micPollStop = window.setTimeout(() => window.clearInterval(micPoll), 30_000);

    if (screenOn && screenStreamRef.current) {
      if (desktopPublishTrackRef.current) {
        desktopPublishTrackRef.current.stop();
        desktopPublishTrackRef.current = null;
      }
      desktopPublishCanvasRef.current = null;
      client.setScreenTrack(screenStreamRef.current.getVideoTracks()[0] ?? null);
    } else if (desktopScreenOn && typeof document !== "undefined") {
      let canvas = desktopPublishCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.width = 960;
        canvas.height = 540;
        desktopPublishCanvasRef.current = canvas;
      }
      if (!desktopPublishTrackRef.current && typeof canvas.captureStream === "function") {
        const track = canvas.captureStream(10).getVideoTracks()[0] ?? null;
        desktopPublishTrackRef.current = track;
      }
      client.setScreenTrack(desktopPublishTrackRef.current);
    } else {
      client.setScreenTrack(null);
      if (desktopPublishTrackRef.current) {
        desktopPublishTrackRef.current.stop();
        desktopPublishTrackRef.current = null;
      }
      desktopPublishCanvasRef.current = null;
    }

    return () => {
      window.clearInterval(micPoll);
      window.clearTimeout(micPollStop);
    };
  }, [camOn, effectiveMicOn, screenOn, desktopScreenOn, localLabel, mode, moqState]);

  // Mirror Uma's live reply bubbles onto Uma's MoQ chat track so web guests see them too.
  useEffect(() => {
    if (mode !== "uma" || !umaVisibleBubble?.text) return;
    moqRoomRef.current?.sendUmaChat(umaVisibleBubble.text);
  }, [mode, umaVisibleBubble?.id]);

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
    let lastUmaPaint = 0;
    let lastDesktopPaint = 0;

    const frame = (now: number) => {
      const timeSec = (now - started) / 1000;
      const w = container.clientWidth || 720;
      const h = container.clientHeight || 360;

      // Paint Host's offscreen Uma broadcast canvas (~12fps) so web guests see Host's ONE real Uma.
      const umaCanvas = umaBroadcastCanvasRef.current;
      if (umaCanvas && now - lastUmaPaint >= 80) {
        lastUmaPaint = now;
        const uctx = umaCanvas.getContext("2d");
        if (uctx) {
          uctx.fillStyle = "#08090c";
          uctx.fillRect(0, 0, umaCanvas.width, umaCanvas.height);
          drawUmaBlobTile({
            ctx: uctx,
            x: 12,
            y: 12,
            width: umaCanvas.width - 24,
            height: umaCanvas.height - 24,
            timeSec,
            audioLevel:
              umaStateRef.current === "speaking"
                ? Math.max(0.35, umaLevelRef.current)
                : umaStateRef.current === "listening"
                  ? 0.24
                  : 0.12,
            state: umaStateRef.current,
          });
        }
      }

      // Paint Host's native macOS window capture onto offscreen MoQ screen canvas (~10fps).
      const dCanvas = desktopPublishCanvasRef.current;
      const dImg = desktopImageRef.current;
      if (dCanvas && dImg && dImg.complete && dImg.naturalWidth > 0 && now - lastDesktopPaint >= 100) {
        lastDesktopPaint = now;
        const dctx = dCanvas.getContext("2d");
        if (dctx) {
          dctx.fillStyle = "#040406";
          dctx.fillRect(0, 0, dCanvas.width, dCanvas.height);
          const scale = Math.min(dCanvas.width / dImg.naturalWidth, dCanvas.height / dImg.naturalHeight);
          const dw = dImg.naturalWidth * scale;
          const dh = dImg.naturalHeight * scale;
          dctx.drawImage(dImg, (dCanvas.width - dw) * 0.5, (dCanvas.height - dh) * 0.5, dw, dh);
        }
      }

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

      // Always organize participants in non-overlapping empty grid slots on BOTH desktop and mobile:
      // scroll mode flows additional participants downward cleanly; Fit-All shrinks every tile onto one screen.
      const layout = computeLiveGridLayout({
        count: tilesRef.current.length,
        stageWidth: w,
        stageHeight: h,
        mobile: isMobileStageRef.current,
        fitAll: fitAllRef.current,
        scrollY: scrollYRef.current,
      });
      gridSlotsRef.current = layout.slots;
      maxScrollYRef.current = layout.maxScrollY;
      scrollYRef.current = layout.clampedScrollY;
      for (let i = 0; i < tilesRef.current.length; i++) {
        const tile = tilesRef.current[i];
        const slot = layout.slots[i];
        if (!slot) continue;
        const isDragging = dragRef.current?.id === tile.id;
        if (!isDragging) {
          const dx = slot.x - tile.x;
          const dy = slot.y - tile.y;
          const dw = slot.w - tile.w;
          const dh = slot.h - tile.h;
          tile.x = Math.abs(dx) < 0.75 ? slot.x : tile.x + dx * 0.28;
          tile.y = Math.abs(dy) < 0.75 ? slot.y : tile.y + dy * 0.28;
          tile.w = Math.abs(dw) < 0.75 ? slot.w : tile.w + dw * 0.28;
          tile.h = Math.abs(dh) < 0.75 ? slot.h : tile.h + dh * 0.28;
          tile.scale = 1;
          tile.vx = 0;
          tile.vy = 0;
        }
      }

      // Draw non-dragged tiles first and any actively dragged tile on top so reorder feels crisp.
      const drawOrder = dragRef.current
        ? [
            ...tilesRef.current.filter((t) => t.id !== dragRef.current?.id),
            ...tilesRef.current.filter((t) => t.id === dragRef.current?.id),
          ]
        : tilesRef.current;

      for (const tile of drawOrder) {
        const isDragging = dragRef.current?.id === tile.id;
        // hang.live jelly physics step: underdamped spring wobble on drag + radial zoom bulge.
        stepJellyDeform(tile.deform, isDragging);
        tile.vx *= 0.84;
        tile.vy *= 0.84;

        if (tile.kind === "local") {
          tile.volume = tile.volume * 0.72 + localMicLevel * 0.28;
        } else if (tile.kind === "remote" && tile.remoteId) {
          const remoteLevel = remotePeersMapRef.current.get(tile.remoteId)?.getAudioLevel() ?? 0;
          tile.volume = tile.volume * 0.72 + remoteLevel * 0.28;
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
        const jelly = isJellyActive(tile.deform);

        ctx.save();
        ctx.translate(tile.x, tile.y);

        if (tile.kind === "uma") {
          // Apply subtle jelly stretch/skew to Uma's floating transparent glass blob when dragged.
          if (jelly) {
            const sx = Math.max(-0.22, Math.min(0.22, tile.deform.pullX / Math.max(1, tw) * 0.65));
            const sy = Math.max(-0.22, Math.min(0.22, tile.deform.pullY / Math.max(1, th) * 0.65));
            ctx.translate(tw * 0.5, th * 0.5);
            ctx.transform(1 + Math.abs(sx) * 0.25, sy, sx, 1 + Math.abs(sy) * 0.25, 0, 0);
            ctx.translate(-tw * 0.5, -th * 0.5);
          }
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

        // 1. Audio-reactive ripple ring (hang.live audio.frag aesthetic — bends with jelly!).
        if (tile.volume > 0.03) {
          if (jelly) {
            const expand = 4 + Math.min(1, tile.volume) * 10 + Math.sin(timeSec * 5.5) * tile.volume * 2.5;
            ctx.save();
            ctx.strokeStyle = tile.accent;
            ctx.globalAlpha = 0.28 + Math.min(1, tile.volume) * 0.58;
            ctx.lineWidth = 2.5 + tile.volume * 2.5;
            traceDeformedRoundedRect(ctx, tw, th, radius, expand, tile.deform);
            ctx.stroke();
            ctx.restore();
          } else {
            drawAudioRippleRing(ctx, 0, 0, tw, th, radius, tile.volume, tile.accent, timeSec);
          }
        }

        // 2. Solid dark outer border (hang.live border.frag aesthetic — bends smoothly with jelly!).
        ctx.fillStyle = "#040406";
        if (jelly) {
          traceDeformedRoundedRect(ctx, tw, th, radius, 4, tile.deform);
        } else {
          drawRoundedPath(ctx, -3, -3, tw + 6, th + 6, radius + 2);
        }
        ctx.fill();

        // 3. Rounded tile content clip (curved jelly silhouette while wobbling!).
        ctx.save();
        if (jelly) {
          traceDeformedRoundedRect(ctx, tw, th, radius, 0, tile.deform);
        } else {
          drawRoundedPath(ctx, 0, 0, tw, th, radius);
        }
        ctx.clip();

        if (
          tile.kind === "local" &&
          camOnRef.current &&
          camVideoRef.current &&
          camVideoRef.current.srcObject &&
          camVideoRef.current.readyState >= 2 &&
          camVideoRef.current.videoWidth > 0
        ) {
          if (jelly) {
            drawDeformedMedia(
              ctx,
              camVideoRef.current,
              camVideoRef.current.videoWidth,
              camVideoRef.current.videoHeight,
              tw,
              th,
              tile.deform,
              true,
            );
          } else {
            const vw = camVideoRef.current.videoWidth;
            const vh = camVideoRef.current.videoHeight;
            const coverScale = Math.max(tw / vw, th / vh);
            const sw = tw / coverScale;
            const sh = th / coverScale;
            const sx = (vw - sw) * 0.5;
            const sy = (vh - sh) * 0.5;
            ctx.save();
            if (cameraFacing === "user") {
              ctx.translate(tw, 0);
              ctx.scale(-1, 1);
            }
            ctx.drawImage(camVideoRef.current, sx, sy, sw, sh, 0, 0, tw, th);
            ctx.restore();
          }
        } else if (
          tile.kind === "screen" &&
          screenOnRef.current &&
          screenVideoRef.current &&
          screenVideoRef.current.srcObject &&
          screenVideoRef.current.readyState >= 2 &&
          screenVideoRef.current.videoWidth > 0
        ) {
          if (jelly) {
            drawDeformedMedia(
              ctx,
              screenVideoRef.current,
              screenVideoRef.current.videoWidth,
              screenVideoRef.current.videoHeight,
              tw,
              th,
              tile.deform,
              false,
            );
          } else {
            ctx.drawImage(screenVideoRef.current, 0, 0, tw, th);
          }
        } else if (tile.kind === "screen" && desktopImageRef.current && desktopImageRef.current.complete && desktopImageRef.current.naturalWidth > 0) {
          if (jelly) {
            drawDeformedMedia(
              ctx,
              desktopImageRef.current,
              desktopImageRef.current.naturalWidth,
              desktopImageRef.current.naturalHeight,
              tw,
              th,
              tile.deform,
              false,
            );
          } else {
            ctx.drawImage(desktopImageRef.current, 0, 0, tw, th);
          }
        } else if (tile.kind === "remote" && tile.remoteId) {
          const remotePeer = remotePeersMapRef.current.get(tile.remoteId);
          const remoteCanvas = remotePeer?.getVideoCanvas();
          if (remoteCanvas) {
            if (jelly) {
              drawDeformedMedia(
                ctx,
                remoteCanvas,
                remoteCanvas.width,
                remoteCanvas.height,
                tw,
                th,
                tile.deform,
                false,
              );
            } else {
              const fw = remoteCanvas.width;
              const fh = remoteCanvas.height;
              const coverScale = Math.max(tw / fw, th / fh);
              const sw = tw / coverScale;
              const sh = th / coverScale;
              const sx = (fw - sw) * 0.5;
              const sy = (fh - sh) * 0.5;
              ctx.drawImage(remoteCanvas, sx, sy, sw, sh, 0, 0, tw, th);
            }
          } else {
            drawAvatarTile(ctx, 0, 0, tw, th, tile.label, tile.accent, "Connected · live");
          }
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
        if (tile.kind === "screen" || tile.kind === "remote" || (tile.kind === "local" && camOnRef.current)) {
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

      if (!fitAllRef.current && maxScrollYRef.current > 0) {
        const trackTop = 44;
        const trackBot = h - 56;
        const trackH = Math.max(40, trackBot - trackTop);
        const totalH = h + maxScrollYRef.current;
        const thumbH = Math.max(24, (h / totalH) * trackH);
        const ratio = scrollYRef.current / Math.max(1, maxScrollYRef.current);
        const thumbY = trackTop + ratio * (trackH - thumbH);
        const barX = isMobileStageRef.current ? w - 50 : w - 8;
        ctx.save();
        ctx.fillStyle = "rgba(255,255,255,0.28)";
        drawRoundedPath(ctx, barX, thumbY, 3, thumbH, 2);
        ctx.fill();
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
      if (isTauri()) {
        void invoke("live_vision_cleanup", { paths: null }).catch(() => undefined);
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
      moqRoomRef.current?.setMicTrack(stream.getAudioTracks()[0] ?? null, false);
      setMicOn(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Microphone permission denied";
      if (isWebClient()) {
        setMobilePermPromptOpen(true);
      } else if (/not\s*allowed|denied|permission/i.test(msg)) {
        void requestPermission("microphone").catch(() => undefined);
        setBlockedPermission("microphone");
        setMediaError("Microphone not allowed — grant access in Settings, then retry.");
      } else {
        setMediaError(msg);
      }
    }
  };

  const startCameraWithOptions = async (opts: { facing?: "user" | "environment"; deviceId?: string }) => {
    const facing = opts.facing ?? cameraFacing;
    const baseDims = isMobileStageRef.current
      ? { width: { ideal: 720 }, height: { ideal: 1280 } }
      : { width: { ideal: 960 }, height: { ideal: 720 } };
    const videoConstraints: MediaTrackConstraints = opts.deviceId
      ? { ...baseDims, deviceId: { exact: opts.deviceId } }
      : { ...baseDims, facingMode: facing };
    const stream = await navigator.mediaDevices.getUserMedia({
      video: videoConstraints,
    });
    const video = camVideoRef.current ?? document.createElement("video");
    camVideoRef.current = video;
    await attachStreamToVideoElement(video, stream);
    camStreamRef.current?.getTracks().forEach((t) => t.stop());
    camStreamRef.current = stream;
    setCamOn(true);
    setCameraFacing(facing);
    const activeId = stream.getVideoTracks()[0]?.getSettings?.().deviceId ?? opts.deviceId ?? "";
    setSelectedCameraId(activeId);
    setMobilePermPromptOpen(false);
    void refreshCameraDevices();
    appLog("live.camera", `manual_started facing=${facing} w=${video.videoWidth} h=${video.videoHeight} ready=${video.readyState}`);
  };

  const toggleCamera = async () => {
    setMediaError(null);
    setBlockedPermission(null);
    if (camOn) {
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
      if (camVideoRef.current) camVideoRef.current.srcObject = null;
      setCamOn(false);
      setCameraPickerOpen(false);
      return;
    }
    try {
      await startCameraWithOptions({ facing: cameraFacing, deviceId: selectedCameraId || undefined });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Camera permission denied";
      appLog("live.camera", `manual_failed error=${msg}`);
      if (isWebClient()) {
        setMobilePermPromptOpen(true);
      } else if (/not\s*allowed|denied|permission/i.test(msg)) {
        void requestPermission("camera").catch(() => undefined);
        setBlockedPermission("camera");
        setMediaError("Camera not allowed — grant access in Privacy › Camera, then retry.");
      } else {
        setMediaError(msg);
      }
    }
  };

  const flipMobileCamera = async () => {
    setMediaError(null);
    const nextFacing = cameraFacing === "user" ? "environment" : "user";
    try {
      await startCameraWithOptions({ facing: nextFacing });
      setCameraPickerOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not switch camera";
      if (isWebClient()) {
        setMobilePermPromptOpen(true);
      } else {
        setMediaError(msg);
      }
    }
  };

  const selectCameraDevice = async (deviceId: string) => {
    setMediaError(null);
    try {
      const match = cameraDevices.find((d) => d.deviceId === deviceId);
      const inferredFacing = /back|rear|environment/i.test(match?.label ?? "") ? "environment" : "user";
      await startCameraWithOptions({ deviceId, facing: inferredFacing });
      setCameraPickerOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not open selected camera";
      setMediaError(msg);
    }
  };

  const openDesktopScreenPicker = useCallback(async () => {
    setScreenPickerOpen(true);
    setScreenPickerLoading(true);
    try {
      const sources = await listNativeLiveScreenSources(true);
      setDesktopSources(sources);
      const hasWindows = sources.some((s) => s.kind === "window");
      setScreenPickerTab(hasWindows ? "window" : "display");
      appLog(
        "live.screen",
        `picker_loaded displays=${sources.filter((s) => s.kind === "display").length} windows=${sources.filter((s) => s.kind === "window").length}`,
      );
    } catch {
      setDesktopSources([]);
      setScreenPickerTab("display");
    } finally {
      setScreenPickerLoading(false);
    }
  }, []);

  const selectDesktopScreenTarget = useCallback((sourceId: string) => {
    setDesktopSourceId(sourceId || "display:1");
    setDesktopScreenOn(true);
    setScreenPickerOpen(false);
  }, []);

  const toggleScreen = async () => {
    setMediaError(null);
    // Stop active screen share first (either native getDisplayMedia or desktop picker capture).
    if (screenOn) {
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
      recorderRef.current?.removeAudioSource("screen-audio");
      setScreenOn(false);
      return;
    }
    if (desktopScreenOn) {
      setDesktopScreenOn(false);
      setDesktopSourceId("");
      setScreenPickerOpen(false);
      return;
    }

    // Match hang.live: use native browser/OS getDisplayMedia screen & window picker wherever available
    // (Web, Mobile, Windows WebView2). On macOS WKWebView where getDisplayMedia is unavailable, open
    // our native-style Screen & Window Selection Picker modal so the user always chooses before sharing.
    const isMacDesktop =
      !isWebClient() &&
      typeof navigator !== "undefined" &&
      /mac/i.test(navigator.platform || navigator.userAgent || "");
    const hasNativeDisplayPicker =
      !isMacDesktop &&
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getDisplayMedia === "function";

    if (hasNativeDisplayPicker) {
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
        return;
      } catch (err) {
        const name = err instanceof DOMException ? err.name : "";
        // User explicitly cancelled the OS picker -> stay off cleanly.
        if (name === "AbortError" || name === "NotAllowedError") return;
        // Fall through to the desktop window picker modal if getDisplayMedia isn't supported here.
        if (isWebClient()) {
          setMediaError(err instanceof Error ? err.message : "Screen share cancelled");
          return;
        }
      }
    }

    await openDesktopScreenPicker();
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
      if (mode === "uma") {
        enableUmaPublicMeeting(shareUrl);
        setDecodeStatus("Public meeting link copied — Uma listens & saves Notes (On Demand)");
        window.setTimeout(() => setDecodeStatus(null), 4500);
      }
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setMediaError("Could not copy meeting link to clipboard");
    }
  };

  const handleSetAudioMode = async (nextMode: LiveRoomAudioMode) => {
    setSecuritySaving(true);
    try {
      const updated = await moqRoomRef.current?.updateRoomSecurity({ audioMode: nextMode });
      if (updated) {
        setDecodeStatus(
          nextMode === "hard_mute"
            ? "Hard Mute active — only you can unmute guests"
            : nextMode === "mute_on_join"
              ? "Mute on Join active — guests join muted and can unmute"
              : "Guest mics set to Open",
        );
        window.setTimeout(() => setDecodeStatus(null), 3500);
      } else {
        setDecodeStatus("Could not update guest mic mode — check Live relay connection");
        window.setTimeout(() => setDecodeStatus(null), 4000);
      }
    } catch (err) {
      setDecodeStatus(err instanceof Error ? err.message : "Failed to update guest mic mode");
      window.setTimeout(() => setDecodeStatus(null), 4000);
    } finally {
      setSecuritySaving(false);
    }
  };

  const handleSetRoomPassword = async (clear = false) => {
    const pwd = roomPasswordDraft.trim();
    if (!clear && !pwd) return;
    setSecuritySaving(true);
    try {
      const updated = await moqRoomRef.current?.updateRoomSecurity(
        clear ? { clearPassword: true } : { password: pwd },
      );
      if (updated) {
        setRoomPasswordDraft("");
        setDecodeStatus(
          updated.passwordProtected
            ? "Room is now Private — guests need your password to join"
            : "Room is now Public — anyone with the link can join",
        );
        window.setTimeout(() => setDecodeStatus(null), 3500);
      } else {
        setDecodeStatus("Could not save room password — check Live relay connection");
        window.setTimeout(() => setDecodeStatus(null), 4000);
      }
    } catch (err) {
      setDecodeStatus(err instanceof Error ? err.message : "Failed to save room password");
      window.setTimeout(() => setDecodeStatus(null), 4000);
    } finally {
      setSecuritySaving(false);
    }
  };

  const handleSpeakDecision = async (params: {
    identity?: string;
    allow?: boolean;
    dismiss?: boolean;
    muteAll?: boolean;
  }) => {
    await moqRoomRef.current?.sendSpeakDecision(params).catch(() => undefined);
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

  const clearTouchHold = () => {
    const g = touchGestureRef.current;
    if (g?.holdTimer != null) {
      window.clearTimeout(g.holdTimer);
      g.holdTimer = null;
    }
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const tile = hitTile(x, y);
    if (tile && tile.kind === "uma" && umaStateRef.current === "speaking") {
      stopSpeaking();
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const canScroll = !fitAllRef.current && maxScrollYRef.current > 0;
    if (!tile) {
      if (canScroll) {
        touchGestureRef.current = {
          kind: "scroll",
          startX: x,
          startY: y,
          lastY: y,
          startScrollY: scrollYRef.current,
          tileId: null,
          ox: 0,
          oy: 0,
          holdTimer: null,
        };
      }
      return;
    }
    // On scrollable touch screens: quick vertical swipe scrolls; hold (180ms) drags to reorder/replace window.
    // On desktop mouse (or non-scrollable Fit-All): dragging a tile immediately reorders/replaces slots without overlap.
    if (canScroll && e.pointerType === "touch") {
      const holdTimer = window.setTimeout(() => {
        const cur = touchGestureRef.current;
        if (!cur || cur.kind !== "pending" || !cur.tileId) return;
        cur.kind = "reorder";
        cur.holdTimer = null;
        dragRef.current = { id: cur.tileId, ox: cur.ox, oy: cur.oy, lastX: cur.startX, lastY: cur.startY };
      }, 180);
      touchGestureRef.current = {
        kind: "pending",
        startX: x,
        startY: y,
        lastY: y,
        startScrollY: scrollYRef.current,
        tileId: tile.id,
        ox: x - tile.x,
        oy: y - tile.y,
        holdTimer,
      };
    } else {
      touchGestureRef.current = {
        kind: "reorder",
        startX: x,
        startY: y,
        lastY: y,
        startScrollY: scrollYRef.current,
        tileId: tile.id,
        ox: x - tile.x,
        oy: y - tile.y,
        holdTimer: null,
      };
      dragRef.current = { id: tile.id, ox: x - tile.x, oy: y - tile.y, lastX: x, lastY: y };
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const gesture = touchGestureRef.current;
    if (gesture) {
      if (gesture.kind === "pending") {
        const dist = Math.hypot(x - gesture.startX, y - gesture.startY);
        if (dist > 8) {
          clearTouchHold();
          gesture.kind = "scroll";
        } else {
          return;
        }
      }
      if (gesture.kind === "scroll") {
        const deltaY = gesture.startY - y;
        scrollYRef.current = Math.max(0, Math.min(maxScrollYRef.current, gesture.startScrollY + deltaY));
        gesture.lastY = y;
        return;
      }
    }

    const drag = dragRef.current;
    if (!drag) return;
    const tile = tilesRef.current.find((t) => t.id === drag.id);
    if (!tile) return;
    const dx = x - drag.lastX;
    const dy = y - drag.lastY;
    tile.vx = dx;
    tile.vy = dy;
    tile.x = x - drag.ox;
    tile.y = y - drag.oy;
    const tw = Math.max(1, tile.w * tile.scale);
    const th = Math.max(1, tile.h * tile.scale);
    impulseJellyDrag(tile.deform, dx, dy, drag.ox / tw, drag.oy / th);
    drag.lastX = x;
    drag.lastY = y;

    // Dragging over another slot reorders/replaces tiles smoothly without overlap on both desktop and mobile.
    if (gridSlotsRef.current.length === tilesRef.current.length) {
      const fromIdx = tilesRef.current.findIndex((t) => t.id === tile.id);
      const targetIdx = findNearestSlotIndex(gridSlotsRef.current, tile.x + tw * 0.5, tile.y + th * 0.5);
      if (fromIdx >= 0 && targetIdx >= 0 && targetIdx !== fromIdx) {
        tilesRef.current = reorderLiveTiles(tilesRef.current, fromIdx, targetIdx);
      }
    }
  };

  const onPointerUp = () => {
    clearTouchHold();
    touchGestureRef.current = null;
    dragRef.current = null;
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!fitAllRef.current && maxScrollYRef.current > 0) {
      e.preventDefault();
      scrollYRef.current = Math.max(0, Math.min(maxScrollYRef.current, scrollYRef.current + e.deltaY));
    }
  };

  const isRecording = recState === "recording" || recState === "paused";

  const handleCloseStage = async () => {
    if (mode === "uma") {
      await saveUmaMeetingNoteNow({ ingestMemory: true }).catch(() => undefined);
    }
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
      className={`pointer-events-auto relative w-full max-h-full overflow-hidden rounded-xl border border-white/10 bg-[#060608] text-white select-none ${
        expanded ? "h-full" : isMobileStage ? "h-[68vh] min-h-[420px]" : "h-[270px] sm:h-[360px]"
      }`}
    >
      {/* Top-left: single clean live status dot only (all details in hover tooltip) */}
      <div
        className="pointer-events-auto absolute top-3 left-3 z-20 flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-black/65 backdrop-blur-md"
        title={
          moqState === "connected"
            ? `${title || (mode === "team" ? "Team Live" : "Uma Live")} · Connected${remotePeers.length > 0 ? ` (${remotePeers.length + 1} in room)` : ""}`
            : moqState === "error"
              ? "Reconnecting to live room…"
              : "Connecting to live room…"
        }
      >
        <span
          className={`h-2.5 w-2.5 rounded-full ${
            moqState === "connected"
              ? "bg-emerald-400"
              : moqState === "error"
                ? "bg-amber-400"
                : "animate-pulse bg-sky-400"
          }`}
        />
      </div>

      {/* Top-right: close icon only */}
      <div className="pointer-events-auto absolute top-3 right-3 z-20 flex items-center">
        <button
          type="button"
          onClick={() => void handleCloseStage()}
          aria-label="Close live video"
          title="Close live"
          className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-black/65 text-white/75 backdrop-blur-md transition hover:bg-red-500/25 hover:text-red-300"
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

      {/* Screen & Window Selection Picker Modal (matches hang.live / Chrome getDisplayMedia visual thumbnail picker) */}
      {screenPickerOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Choose a screen or window to share"
          className="pointer-events-auto absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-3 backdrop-blur-md"
          onClick={() => setScreenPickerOpen(false)}
        >
          <div
            className="flex max-h-full w-full max-w-[540px] flex-col overflow-hidden rounded-xl border border-white/15 bg-[#0e1014]/95 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-white">
                <Monitor className="h-4 w-4 text-sky-400" />
                <span>Choose what to share</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void openDesktopScreenPicker()}
                  className="rounded-md border border-white/10 px-2 py-0.5 text-[11px] text-white/70 transition hover:bg-white/10 hover:text-white"
                >
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={() => setScreenPickerOpen(false)}
                  aria-label="Cancel screen share"
                  className="rounded-md p-1 text-white/60 transition hover:bg-white/10 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Chrome / hang.live-style Window vs Entire Screen tabs */}
            <div className="flex items-center gap-1 border-b border-white/10 px-3.5 pt-2">
              {(["window", "display"] as const).map((tab) => {
                const count =
                  tab === "window"
                    ? desktopSources.filter((s) => s.kind === "window").length
                    : Math.max(1, desktopSources.filter((s) => s.kind === "display").length);
                const active = screenPickerTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setScreenPickerTab(tab)}
                    className={`border-b-2 px-3 py-1.5 text-[11.5px] font-medium transition ${
                      active
                        ? "border-sky-400 text-white"
                        : "border-transparent text-white/55 hover:text-white/85"
                    }`}
                  >
                    {tab === "window" ? `Window (${count})` : `Entire Screen (${count})`}
                  </button>
                );
              })}
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {screenPickerLoading ? (
                <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-6 text-center text-[11.5px] text-white/55">
                  Scanning open windows and screens…
                </div>
              ) : screenPickerTab === "window" ? (
                (() => {
                  const windows = desktopSources.filter((s) => s.kind === "window");
                  if (windows.length === 0) {
                    return (
                      <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-5 text-center text-[11.5px] text-white/60">
                        <div>No other open app windows detected on your desktop.</div>
                        <button
                          type="button"
                          onClick={() => setScreenPickerTab("display")}
                          className="mt-2 rounded-md border border-sky-400/35 bg-sky-500/15 px-3 py-1 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/25"
                        >
                          Switch to Entire Screen
                        </button>
                      </div>
                    );
                  }
                  return (
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      {windows.map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => selectDesktopScreenTarget(w.id)}
                          className="group flex flex-col overflow-hidden rounded-lg border border-white/10 bg-white/[0.04] text-left transition hover:border-sky-400/60 hover:bg-white/[0.09]"
                        >
                          <div className="relative aspect-[16/10] w-full overflow-hidden bg-black/70">
                            {w.thumbnailDataUrl ? (
                              <img
                                src={w.thumbnailDataUrl}
                                alt={formatLiveScreenSourceLabel(w)}
                                className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-white/30">
                                <Monitor className="h-6 w-6" />
                              </div>
                            )}
                          </div>
                          <div className="px-2 py-1.5">
                            <div className="truncate text-[11.5px] font-medium text-white">{w.app || "Window"}</div>
                            <div className="truncate text-[10px] text-white/55">{w.title || w.id}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  );
                })()
              ) : (
                (() => {
                  const displays = desktopSources.filter((s) => s.kind === "display");
                  const list: LiveScreenSource[] =
                    displays.length > 0
                      ? displays
                      : [
                          {
                            id: "display:1",
                            kind: "display",
                            app: "Entire Screen",
                            title: "Share your full display",
                            width: 0,
                            height: 0,
                            onScreen: true,
                          },
                        ];
                  return (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {list.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => selectDesktopScreenTarget(d.id)}
                          className="group flex flex-col overflow-hidden rounded-lg border border-sky-400/25 bg-sky-500/[0.08] text-left transition hover:border-sky-400/65 hover:bg-sky-500/[0.16]"
                        >
                          <div className="relative aspect-[16/10] w-full overflow-hidden bg-black/70">
                            {d.thumbnailDataUrl ? (
                              <img
                                src={d.thumbnailDataUrl}
                                alt={d.app}
                                className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-sky-300/60">
                                <Monitor className="h-7 w-7" />
                              </div>
                            )}
                          </div>
                          <div className="px-2.5 py-1.5">
                            <div className="truncate text-[12px] font-medium text-white">{d.app}</div>
                            <div className="truncate text-[10.5px] text-white/55">{d.title}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  );
                })()
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Ephemeral hang.live-style floating chat bubbles (stay ONLY inside Live, readable by Uma) */}
      {(localLiveBubble || liveChatDraft.trim() || umaVisibleBubble || remoteLiveBubble) ? (
        <div
          data-live-ephemeral-bubbles="true"
          className="pointer-events-none absolute inset-x-4 bottom-14 z-20 flex items-end justify-between gap-3"
        >
          <div className="flex max-w-[46%] flex-col items-start gap-1.5">
            {remoteLiveBubble ? (
              <div
                key={remoteLiveBubble.id}
                className="rounded-lg border border-sky-300/25 bg-black/65 px-3 py-1.5 text-[12px] text-white/95 shadow-lg backdrop-blur-md transition-all duration-200"
              >
                <span className="mr-1.5 text-[10.5px] font-semibold text-sky-300">{remoteLiveBubble.sender}</span>
                <span>{remoteLiveBubble.text}</span>
              </div>
            ) : null}
            {umaVisibleBubble ? (
              <div
                key={umaVisibleBubble.id}
                className="rounded-lg border border-orange-300/25 bg-black/65 px-3 py-1.5 text-[12px] text-white/95 shadow-lg backdrop-blur-md transition-all duration-200"
              >
                <span className="mr-1.5 text-[10.5px] font-semibold text-orange-300">Uma</span>
                <span>{umaVisibleBubble.text}</span>
              </div>
            ) : null}
          </div>
          <div className="flex max-w-[46%] justify-end">
            {liveChatDraft.trim() ? (
              <div className="rounded-lg border border-white/15 bg-black/55 px-3 py-1.5 text-[12px] text-white/80 shadow-lg backdrop-blur-md">
                <span className="mr-1.5 text-[10.5px] font-semibold text-emerald-300">{localLabel}</span>
                <span>{liveChatDraft}</span>
                <span className="ml-1 inline-block animate-pulse text-white/50">•••</span>
              </div>
            ) : localLiveBubble ? (
              <div
                key={localLiveBubble.id}
                className="rounded-lg border border-emerald-400/25 bg-black/65 px-3 py-1.5 text-[12px] text-white/95 shadow-lg backdrop-blur-md transition-all duration-200"
              >
                <span className="mr-1.5 text-[10.5px] font-semibold text-emerald-300">{localLabel}</span>
                <span>{localLiveBubble.text}</span>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Floating status / permission banner cleanly above bottom bar (desktop only; mobile uses symbol badge + in-app sheet) */}
      {(decodeStatus || (mediaError && !isMobileStage)) ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-14 z-20 flex justify-center px-4">
          <div
            className={`pointer-events-auto flex max-w-[60%] items-center gap-2 rounded-lg border px-2.5 py-1 text-[11px] backdrop-blur-md ${
              mediaError
                ? "border-red-500/30 bg-red-950/80 text-red-200"
                : "border-orange-400/30 bg-black/80 text-orange-200"
            }`}
          >
            <span className="truncate">{mediaError || decodeStatus}</span>
            {mediaError && blockedPermission && !isWebClient() ? (
              <button
                type="button"
                onClick={() => void openPermissionSettings(blockedPermission).catch(() => undefined)}
                className="shrink-0 rounded border border-red-300/35 bg-red-500/20 px-1.5 py-0.5 text-[10.5px] font-medium text-red-100 hover:bg-red-500/35"
              >
                Open Settings
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* In-app Mobile Permissions Allow List (never opens an external browser or leaves Watchman) */}
      {mobilePermPromptOpen && isWebClient() ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Allow Live permissions"
          data-live-mobile-permissions="true"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute inset-0 z-40 flex items-center justify-center bg-black/75 p-3 backdrop-blur-md"
        >
          <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#0e1015]/95 p-4 text-white shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-white">Allow Live permissions</h3>
                <p className="mt-0.5 text-[11.5px] text-white/60">
                  Allow camera, microphone, and voice audio directly inside Watchman.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMobilePermPromptOpen(false)}
                aria-label="Close permissions dialog"
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-white/60 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-2 max-h-[55vh] overflow-y-auto">
              <PhonePermissionRows
                compact
                onChange={(next) => {
                  if (next?.camera === "granted" && !camOn) {
                    void startCameraWithOptions({ facing: cameraFacing }).catch(() => undefined);
                  }
                }}
              />
            </div>
            <button
              type="button"
              onClick={() => setMobilePermPromptOpen(false)}
              className="mt-3 w-full rounded-xl border border-white/15 py-2 text-[12px] text-white/80 hover:bg-white/10"
            >
              Continue to Live
            </button>
          </div>
        </div>
      ) : null}

      {/* Mobile Camera Picker Popup (Front / Back / External cameras) */}
      {cameraPickerOpen ? (
        <div
          role="dialog"
          aria-label="Choose camera"
          data-live-camera-popup="true"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute right-12 top-1/2 z-40 w-[230px] max-w-[calc(100%-4rem)] -translate-y-1/2 rounded-xl border border-white/15 bg-[#0e1015]/95 p-2.5 text-white shadow-2xl backdrop-blur-xl"
        >
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-[11.5px] font-semibold text-white/90">Camera options</span>
            <button
              type="button"
              onClick={() => setCameraPickerOpen(false)}
              aria-label="Close camera options"
              className="rounded p-0.5 text-white/55 hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => void flipMobileCamera()}
              className="flex items-center gap-2 rounded-lg bg-white/[0.06] px-2.5 py-2 text-left text-[12px] text-white hover:bg-white/15"
            >
              <RefreshCw className="h-3.5 w-3.5 shrink-0 text-sky-300" />
              <span>{cameraFacing === "user" ? "Switch to Rear Camera" : "Switch to Front Camera"}</span>
            </button>
            {cameraDevices.map((dev, index) => {
              const active = dev.deviceId === selectedCameraId;
              return (
                <button
                  key={dev.deviceId || index}
                  type="button"
                  onClick={() => void selectCameraDevice(dev.deviceId)}
                  className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition ${
                    active ? "bg-emerald-500/20 text-emerald-200" : "text-white/80 hover:bg-white/10"
                  }`}
                >
                  <span className="truncate">{dev.label || `Camera ${index + 1}`}</span>
                  {active ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Floating controls:
          - Mobile: ALL buttons in a single vertical right-side rail; ONLY chat input at the bottom.
          - Desktop: single-row icon-only footer with center chat input + Fit-All toggle. */}
      {(() => {
        const mediaControls = (
          <>
            <button
              type="button"
              onClick={() => void toggleMic()}
              aria-label={effectiveMicOn ? "Mute microphone" : "Enable microphone"}
              title={effectiveMicOn ? "Mute microphone" : "Enable microphone"}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                effectiveMicOn ? "bg-emerald-500/20 text-emerald-300" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              {effectiveMicOn ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => void toggleCamera()}
              aria-label={camOn ? "Turn off camera" : "Turn on camera"}
              title={camOn ? "Turn off camera" : "Turn on camera"}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                camOn ? "bg-emerald-500/20 text-emerald-300" : "text-white/75 hover:bg-white/10 hover:text-white"
              }`}
            >
              <Camera className="h-3.5 w-3.5" />
            </button>
            {isWebClient() && camOn ? (
              <button
                type="button"
                onClick={() => {
                  void refreshCameraDevices();
                  setCameraPickerOpen((v) => !v);
                }}
                aria-label="Camera options"
                title="Choose or switch camera"
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                  cameraPickerOpen
                    ? "bg-sky-500/25 text-sky-200"
                    : "text-white/75 hover:bg-white/10 hover:text-white"
                }`}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            ) : null}
            {canShareScreen ? (
              <button
                type="button"
                onClick={() => void toggleScreen()}
                aria-label={screenOn || desktopScreenOn ? "Stop sharing screen" : "Share screen or window"}
                title={screenOn || desktopScreenOn ? "Stop sharing screen" : "Share screen or window"}
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                  screenOn || desktopScreenOn ? "bg-sky-500/20 text-sky-300" : "text-white/75 hover:bg-white/10 hover:text-white"
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </>
        );

        const roomControls = (
          <>
            {mode === "uma" ? (
              <button
                type="button"
                onClick={() => {
                  const next =
                    umaMeetingMode === "talk"
                      ? "on_demand"
                      : umaMeetingMode === "on_demand"
                        ? "silent"
                        : "talk";
                  setUmaMeetingVoiceMode(next);
                  if (next === "silent") stopSpeaking();
                }}
                aria-label={`Uma voice mode: ${umaMeetingMode}`}
                title={
                  umaMeetingMode === "silent"
                    ? "Uma: Silent (Notes & STT only) — click to switch to Talk"
                    : umaMeetingMode === "on_demand"
                      ? "Uma: On Demand (replies when asked) — click to switch to Silent"
                      : "Uma: Talk (live 1:1 conversation) — click to switch to On Demand"
                }
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                  umaMeetingMode === "silent"
                    ? "bg-amber-500/25 text-amber-200"
                    : umaMeetingMode === "on_demand"
                      ? "bg-sky-500/25 text-sky-200"
                      : "bg-emerald-500/25 text-emerald-200"
                }`}
              >
                {umaMeetingMode === "silent" ? (
                  <BellOff className="h-3.5 w-3.5" />
                ) : umaMeetingMode === "on_demand" ? (
                  <Sparkles className="h-3.5 w-3.5" />
                ) : (
                  <Chatting className="h-3.5 w-3.5" />
                )}
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => void toggleRecording()}
              aria-label={isRecording ? "Stop meeting recording" : "Record meeting"}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                isRecording
                  ? "bg-red-500/25 text-red-300"
                  : "text-white/80 hover:bg-white/10 hover:text-white"
              }`}
              title={
                isRecording
                  ? `Recording ${formatRecordingDuration(recElapsedMs)} — click to stop & save`
                  : "Record meeting into Watchman Live folder"
              }
            >
              {isRecording ? (
                <Square className="h-3.5 w-3.5 fill-current text-red-400" />
              ) : (
                <CircleDot className="h-3.5 w-3.5 text-red-400" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setSecurityPanelOpen((v) => !v)}
              aria-label="Room security and guest audio moderation"
              className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                roomPolicy.passwordProtected || roomPolicy.audioMode !== "open" || securityPanelOpen
                  ? "bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                  : "text-white/80 hover:bg-white/10 hover:text-white"
              }`}
              title={`Security: ${roomPolicy.passwordProtected ? "Password Protected" : "Public"} · ${
                roomPolicy.audioMode === "hard_mute"
                  ? "Hard Mute"
                  : roomPolicy.audioMode === "mute_on_join"
                    ? "Mute on Join"
                    : "Open Mics"
              }`}
            >
              {roomPolicy.passwordProtected ? <Lock className="h-3.5 w-3.5" /> : <Shield className="h-3.5 w-3.5" />}
              {roomPolicy.speakRequests.length > 0 ? (
                <span className="absolute -top-1 -right-1 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded bg-amber-400 px-0.5 text-[9px] font-bold text-black">
                  {roomPolicy.speakRequests.length}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => void copyShareLink()}
              aria-label="Copy live share link"
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                copiedLink || umaPublicMeeting
                  ? "bg-sky-500/20 text-sky-200 hover:bg-sky-500/30"
                  : "text-white/80 hover:bg-white/10 hover:text-white"
              }`}
              title={copiedLink ? "Link copied!" : `Copy share link: ${shareUrl}`}
            >
              {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Share className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              data-live-fit-toggle="true"
              aria-pressed={fitAll}
              onClick={() => setFitAll((v) => !v)}
              aria-label={fitAll ? "Switch to scroll layout" : "Fit all users on screen"}
              title={
                fitAll
                  ? "Fit all on screen (ON) — tap to switch to scroll view"
                  : "Fit all users on one screen (no scroll)"
              }
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
                fitAll
                  ? "bg-sky-500/25 text-sky-200 hover:bg-sky-500/35"
                  : "text-white/80 hover:bg-white/10 hover:text-white"
              }`}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-3.5 w-3.5"
                aria-hidden="true"
              >
                <rect x="2" y="2" width="5" height="5" rx="1" />
                <rect x="9" y="2" width="5" height="5" rx="1" />
                <rect x="2" y="9" width="5" height="5" rx="1" />
                <rect x="9" y="9" width="5" height="5" rx="1" />
              </svg>
            </button>

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? "Collapse live stage" : "Expand live stage"}
              title={expanded ? "Collapse live window" : "Expand live window"}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/80 transition hover:bg-white/10 hover:text-white"
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          </>
        );

        if (isMobileStage) {
          return (
            <>
              {/* Mobile right-side FIXED vertical icon rail (no visible scrollbars) */}
              <div
                data-live-mobile-right-rail="true"
                className="pointer-events-auto absolute right-2 top-1/2 z-20 flex -translate-y-1/2 flex-col items-center gap-1 overflow-visible rounded-xl border border-white/10 bg-black/75 p-1 backdrop-blur-md [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {mediaControls}
                <div className="my-0.5 h-px w-4 bg-white/15" />
                {roomControls}
              </div>

              {/* Mobile bottom: ONLY chat input */}
              <div
                data-live-mobile-bottom-chat="true"
                className="pointer-events-none absolute inset-x-3 bottom-2.5 z-20 flex justify-center"
              >
                <form
                  onSubmit={submitLiveStageChat}
                  className="pointer-events-auto flex w-full max-w-[300px] items-center"
                >
                  <input
                    type="text"
                    autoComplete="off"
                    value={liveChatDraft}
                    onChange={(e) => setLiveChatDraft(e.target.value)}
                    placeholder="chat"
                    aria-label="Live room chat"
                    title="Send message in Live room"
                    className="h-9 w-full rounded-xl border border-white/15 bg-black/65 px-3 text-center text-[12.5px] text-white placeholder:text-center placeholder:text-white/45 backdrop-blur-md outline-none transition focus:border-white/35 focus:bg-black/80"
                  />
                </form>
              </div>
            </>
          );
        }

        return (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-nowrap items-center justify-between gap-2 px-3 py-2.5">
            <div className="pointer-events-auto flex shrink-0 flex-nowrap items-center gap-1 rounded-lg border border-white/10 bg-black/70 p-1 backdrop-blur-md">
              {mediaControls}
            </div>
            <form
              onSubmit={submitLiveStageChat}
              className="pointer-events-auto flex min-w-[64px] max-w-[220px] flex-1 items-center"
            >
              <input
                type="text"
                autoComplete="off"
                value={liveChatDraft}
                onChange={(e) => setLiveChatDraft(e.target.value)}
                placeholder="chat"
                aria-label="Live room chat"
                title="Send message in Live room"
                className="h-9 w-full rounded-lg border border-white/10 bg-black/55 px-2.5 text-center text-[12px] text-white placeholder:text-center placeholder:text-white/40 backdrop-blur-md outline-none transition focus:border-white/30 focus:bg-black/75"
              />
            </form>
            <div className="pointer-events-auto flex shrink-0 flex-nowrap items-center gap-1 rounded-lg border border-white/10 bg-black/70 p-1 backdrop-blur-md">
              {roomControls}
            </div>
          </div>
        );
      })()}

      {/* Host/Admin Security & Guest Audio Moderation Popover (works in BOTH Uma Live & Team Live) */}
      {securityPanelOpen ? (
        <div
          role="dialog"
          aria-label="Room Security & Moderation"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className={`pointer-events-auto absolute bottom-16 z-40 w-[320px] max-w-[calc(100%-3.5rem)] rounded-xl border border-white/15 bg-[#0e1015]/95 p-3.5 text-white shadow-2xl backdrop-blur-xl ${
            isMobileStage ? "right-12" : "right-3"
          }`}
        >
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-white">
              {roomPolicy.passwordProtected ? (
                <Lock className="h-3.5 w-3.5 text-amber-300" />
              ) : (
                <Shield className="h-3.5 w-3.5 text-sky-300" />
              )}
              <span>Room Security &amp; Audio</span>
            </div>
            <button
              type="button"
              onClick={() => setSecurityPanelOpen(false)}
              className="rounded p-0.5 text-white/55 hover:bg-white/10 hover:text-white"
              aria-label="Close security panel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 1. Public vs Private Password-Protected Share Link */}
          <div className="mb-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-white/70">
              <span>Share Link Access</span>
              <span className={roomPolicy.passwordProtected ? "font-medium text-amber-300" : "text-emerald-300"}>
                {roomPolicy.passwordProtected ? "Private · Password" : "Public Link"}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="password"
                value={roomPasswordDraft}
                onChange={(e) => setRoomPasswordDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSetRoomPassword(false);
                }}
                placeholder={roomPolicy.passwordProtected ? "New password…" : "Set room password…"}
                aria-label="Room password"
                className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/50 px-2.5 py-1.5 text-[11.5px] text-white placeholder:text-white/35 outline-none focus:border-amber-400/60"
              />
              <button
                type="button"
                disabled={securitySaving || !roomPasswordDraft.trim()}
                onClick={() => void handleSetRoomPassword(false)}
                className="shrink-0 rounded-lg bg-amber-500/25 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/35 disabled:opacity-40"
              >
                Lock
              </button>
              {roomPolicy.passwordProtected ? (
                <button
                  type="button"
                  disabled={securitySaving}
                  onClick={() => void handleSetRoomPassword(true)}
                  className="shrink-0 rounded-lg border border-white/15 px-2 py-1.5 text-[11px] text-white/75 transition hover:bg-white/10 hover:text-white"
                >
                  Public
                </button>
              ) : null}
            </div>
          </div>

          {/* 2. Guest Mic Moderation Mode (Open / Mute on Join / Hard Mute) */}
          <div className="mb-3 space-y-1.5">
            <div className="text-[11px] text-white/70">Guest Microphone Mode</div>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/10 bg-white/[0.04] p-0.5">
              {(
                [
                  { id: "open" as const, label: "Open" },
                  { id: "mute_on_join" as const, label: "Mute on Join" },
                  { id: "hard_mute" as const, label: "Hard Mute" },
                ] as const
              ).map((opt) => {
                const active = roomPolicy.audioMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={securitySaving}
                    onClick={() => void handleSetAudioMode(opt.id)}
                    className={`rounded-md px-1.5 py-1 text-[10.5px] font-medium transition ${
                      active
                        ? opt.id === "hard_mute"
                          ? "bg-rose-500/30 text-rose-200"
                          : opt.id === "mute_on_join"
                            ? "bg-amber-500/25 text-amber-200"
                            : "bg-emerald-500/25 text-emerald-200"
                        : "text-white/60 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <div className="text-[10.5px] text-white/45">
              {roomPolicy.audioMode === "hard_mute"
                ? "Guests join locked muted. Only you can approve speak requests."
                : roomPolicy.audioMode === "mute_on_join"
                  ? "Guests join muted and can unmute themselves to talk."
                  : "Guests can unmute freely after joining."}
            </div>
          </div>

          {/* 3. Live Speak Requests & Approved Speakers Queue */}
          {(roomPolicy.speakRequests.length > 0 || roomPolicy.allowedSpeakers.length > 0) ? (
            <div className="space-y-2 border-t border-white/10 pt-2.5">
              {roomPolicy.speakRequests.length > 0 ? (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-amber-300">
                    Speak Requests ({roomPolicy.speakRequests.length})
                  </div>
                  {roomPolicy.speakRequests.map((req) => (
                    <div
                      key={req.identity}
                      className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.05] px-2 py-1.5 text-[11px]"
                    >
                      <span className="truncate text-white/90">{req.name}</span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleSpeakDecision({ identity: req.identity, allow: true })}
                          className="rounded bg-emerald-500/25 px-2 py-0.5 text-[10.5px] font-medium text-emerald-200 hover:bg-emerald-500/35"
                        >
                          Unmute
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSpeakDecision({ identity: req.identity, dismiss: true })}
                          className="rounded bg-white/10 px-1.5 py-0.5 text-[10.5px] text-white/65 hover:bg-white/20"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {roomPolicy.allowedSpeakers.length > 0 ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-white/70">
                    <span>Approved Speakers ({roomPolicy.allowedSpeakers.length})</span>
                    <button
                      type="button"
                      onClick={() => void handleSpeakDecision({ muteAll: true })}
                      className="text-[10.5px] font-medium text-rose-300 hover:underline"
                    >
                      Mute All
                    </button>
                  </div>
                  {roomPolicy.allowedSpeakers.map((id) => {
                    const matched = remotePeers.find((p) => p.identity === id);
                    return (
                      <div
                        key={id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-2 py-1 text-[11px]"
                      >
                        <span className="truncate text-white/85">{matched?.name || id.slice(0, 18)}</span>
                        <button
                          type="button"
                          onClick={() => void handleSpeakDecision({ identity: id, allow: false })}
                          className="rounded bg-rose-500/20 px-2 py-0.5 text-[10.5px] font-medium text-rose-200 hover:bg-rose-500/35"
                        >
                          Mute
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
