// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Watchman Desktop ↔ `live.incord.ai` real-time MoQ room client (`moq-lite-07`).
 *
 * Connects Watchman Desktop's spatial Live Stage directly to the same MoQ relay
 * room that web guests join via `https://live.incord.ai/uma/<slug>` or `/team/<slug>`:
 *   - Publishes the Host's existing camera + mic tracks (`{hostId}/camera.hang`)
 *     and optional screen-share track (`{hostId}/screen.hang`) without reopening devices.
 *   - In Uma mode, publishes the Host's ONE real live Uma blob (`{umaId}/camera.hang`)
 *     so web guests see the Host's Uma instead of spawning a duplicate local Uma.
 *   - Discovers every remote guest via `origin.announced(...)`, decodes their live
 *     video frames + audio (`@moq/watch` `Player`), plays their audio, exposes their
 *     `AudioNode` for Uma Meeting Notes & recording, and bridges ephemeral live chat.
 */

import * as Clock from "@moq/clock";
import * as Moq from "@moq/net";
import * as Publish from "@moq/publish";
import { Chat, Metadata, Paths } from "@moq/room";
import { Effect, Signal } from "@moq/signals";
import * as Watch from "@moq/watch";
import { getWatchmanLiveOrigin, resolveMoqRoomName, type WatchmanLiveMode } from "./liveLinks";

let moqAssetsConfigured = false;
function ensureMoqHostedAssets(): void {
  if (moqAssetsConfigured || typeof document === "undefined") return;
  moqAssetsConfigured = true;
  try {
    Publish.assets("/moq-assets/");
    Watch.assets("/moq-assets/");
  } catch {
    // Non-fatal in unit test environments without document.baseURI.
  }
}

export type LiveMoqConnectionState = "connecting" | "connected" | "error" | "closed";

export type LiveRoomAudioMode = "open" | "mute_on_join" | "hard_mute";

export interface LiveSpeakRequest {
  identity: string;
  name: string;
  requestedAt: number;
}

export interface LiveRoomPolicySnapshot {
  passwordProtected: boolean;
  audioMode: LiveRoomAudioMode;
  canUnmute: boolean;
  speakRequested: boolean;
  hostPresent: boolean;
  updatedAt: number;
  speakRequests: LiveSpeakRequest[];
  allowedSpeakers: string[];
}

export interface LiveMoqJoinGrant {
  path: string;
  relay: string;
  token: string;
  lifetime?: number;
}

export interface LiveMoqRemotePeer {
  /** Unique MoQ broadcast path (e.g. `guest/<hash>/camera.hang`). */
  id: string;
  /** Participant identity prefix (e.g. `guest/<hash>`). */
  identity: string;
  /** Whether this tile is a remote camera or remote screen share. */
  kind: "camera" | "screen";
  /** Display name published via `hang/user.json` (falls back to `"Guest"`). */
  name: string;
  /** Accent color for tile border / ripple ring. */
  accent: string;
  /** Whether video is currently decoded. */
  hasVideo: boolean;
  /** Returns the live decoded offscreen `<canvas>` rendered by `@moq/watch` (if ready). */
  getVideoCanvas: () => HTMLCanvasElement | undefined;
  /** Returns live RMS audio level `0..1` for the tile's audio ripple ring. */
  getAudioLevel: () => number;
  /** Returns the decoded remote `AudioNode` for Meeting Notes / recording taps. */
  getAudioNode: () => AudioNode | undefined;
}

export interface LiveMoqRoomClientOptions {
  mode: WatchmanLiveMode;
  roomId: string;
  displayName: string;
  origin?: string;
  /** Publish the Host's live Uma blob as a separate MoQ participant (`Uma`). */
  publishUma?: boolean;
  onStateChange?: (state: LiveMoqConnectionState, error?: string) => void;
  onRemotePeersChange?: (peers: LiveMoqRemotePeer[]) => void;
  onRemoteChat?: (msg: { peerId: string; sender: string; text: string }) => void;
  onRemoteAudioNode?: (peerId: string, name: string, node: AudioNode | null) => void;
  onPolicyChange?: (policy: LiveRoomPolicySnapshot) => void;
}

const PEER_ACCENTS = ["#60a5fa", "#c084fc", "#f59e0b", "#f472b6", "#2dd4bf", "#fb7185"];

function generateGuestSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Requests a signed MoQ relay join grant from `${origin}/api/room/${roomName}/join`. */
export async function requestMoqRoomGrant(
  origin: string,
  roomName: string,
  secret: string,
  signal?: AbortSignal,
  hostToken?: string,
): Promise<LiveMoqJoinGrant> {
  const url = `${origin.replace(/\/+$/, "")}/api/room/${encodeURIComponent(roomName)}/join`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret, ...(hostToken ? { hostToken } : {}) }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Live room join failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as Partial<LiveMoqJoinGrant>;
  if (!data.relay || !data.token || !data.path) {
    throw new Error("Live room join returned an incomplete relay grant");
  }
  return {
    relay: data.relay,
    token: data.token,
    path: data.path,
    lifetime: typeof data.lifetime === "number" ? data.lifetime : undefined,
  };
}

interface RemotePeerEntry {
  peer: LiveMoqRemotePeer;
  player: Watch.Player;
  metadata: Metadata.Consumed;
  effect: Effect;
  analyser: AnalyserNode | null;
  analyserBuf: Uint8Array<ArrayBuffer> | null;
  lastAudioNode: AudioNode | null;
}

export class LiveMoqRoomClient {
  readonly roomName: string;
  readonly origin: string;

  private readonly hostSecret = generateGuestSecret();
  private readonly umaSecret = generateGuestSecret();
  private readonly hostToken = generateGuestSecret();
  private readonly abort = new AbortController();
  private readonly effects = new Effect();
  private policyPollTimer: number | null = null;
  private currentPolicy: LiveRoomPolicySnapshot = {
    passwordProtected: false,
    audioMode: "open",
    canUnmute: true,
    speakRequested: false,
    hostPresent: true,
    updatedAt: Date.now(),
    speakRequests: [],
    allowedSpeakers: [],
  };

  private readonly hostTokens = new Signal<readonly string[]>([]);
  private readonly hostIdentity = new Signal<Moq.Path.Valid>(Moq.Path.from("pending"));
  private readonly hostJoined = new Signal(false);
  private readonly hostConn: Moq.Connection;

  private readonly cameraTrack = new Signal<Publish.Video.Source | undefined>(undefined);
  private readonly micTrack = new Signal<Publish.Audio.Source | undefined>(undefined);
  private readonly micEnabled = new Signal(false);
  private readonly micMuted = new Signal(false);
  private readonly screenTrack = new Signal<Publish.Video.Source | undefined>(undefined);
  private readonly screenPublished = new Signal(false);

  private readonly userFields: Metadata.UserFields;
  private readonly previewSignal = new Signal<Metadata.Preview>({});
  private hostChatProducer: Chat.Producer | null = null;

  // Optional Host-owned Uma publisher (Uma mode only — prevents duplicate Uma on guest browsers).
  private readonly umaTokens = new Signal<readonly string[]>([]);
  private readonly umaIdentity = new Signal<Moq.Path.Valid>(Moq.Path.from("pending"));
  private readonly umaJoined = new Signal(false);
  private readonly umaVideoTrack = new Signal<Publish.Video.Source | undefined>(undefined);
  private umaConn: Moq.Connection | null = null;
  private umaChatProducer: Chat.Producer | null = null;

  private readonly localIdentities = new Set<string>();
  private readonly remotes = new Map<string, RemotePeerEntry>();
  private renewTimers: number[] = [];
  private closed = false;
  private colorCursor = 0;

  constructor(private readonly options: LiveMoqRoomClientOptions) {
    ensureMoqHostedAssets();
    this.origin = (options.origin || getWatchmanLiveOrigin()).replace(/\/+$/, "");
    this.roomName = resolveMoqRoomName(options.mode, options.roomId);

    this.hostConn = new Moq.Connection({ enabled: true, tokens: this.hostTokens });
    this.userFields = Metadata.userFields({ name: options.displayName || "Host", color: "#34d399" });

    this.setupHostPublisher();
    if (options.publishUma) {
      this.setupUmaPublisher();
    }
    this.setupRemoteDiscovery();
    this.setupConnectionStateObserver();
  }

  /** Connects to the MoQ room (and optional Host Uma stream) and begins token renewal. */
  start(): void {
    if (this.closed) return;
    this.options.onStateChange?.("connecting");
    void this.registerInitialPolicy().finally(() => {
      if (this.closed) return;
      void this.connectSession("host");
      if (this.options.publishUma) {
        void this.connectSession("uma");
      }
      this.startPolicyPolling();
    });
  }

  /** Host/Admin updates room password (public vs private) and guest audio moderation mode. */
  async updateRoomSecurity(params: {
    password?: string | null;
    clearPassword?: boolean;
    audioMode?: LiveRoomAudioMode;
  }): Promise<LiveRoomPolicySnapshot | null> {
    if (this.closed) return null;
    const url = `${this.origin}/api/room/${encodeURIComponent(this.roomName)}/policy`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hostToken: this.hostToken, ...params }),
      signal: this.abort.signal,
    });
    if (!res.ok) return null;
    const snap = this.normalizePolicy((await res.json()) as Partial<LiveRoomPolicySnapshot>);
    this.emitPolicy(snap);
    return snap;
  }

  /** Host/Admin approves or revokes a guest's speaking permission (or mutes all guests). */
  async sendSpeakDecision(params: {
    identity?: string;
    allow?: boolean;
    dismiss?: boolean;
    muteAll?: boolean;
  }): Promise<LiveRoomPolicySnapshot | null> {
    if (this.closed) return null;
    const url = `${this.origin}/api/room/${encodeURIComponent(this.roomName)}/speak-decision`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hostToken: this.hostToken, ...params }),
      signal: this.abort.signal,
    });
    if (!res.ok) return null;
    const snap = this.normalizePolicy((await res.json()) as Partial<LiveRoomPolicySnapshot>);
    this.emitPolicy(snap);
    return snap;
  }

  getPolicy(): LiveRoomPolicySnapshot {
    return this.currentPolicy;
  }

  /** Updates the Host's published camera track (reuses existing stream; never stops it). */
  setCameraTrack(track: MediaStreamTrack | null): void {
    if (this.closed) return;
    const live = track && track.readyState === "live" && track.kind === "video" ? (track as Publish.Video.StreamTrack) : undefined;
    this.cameraTrack.set(live);
    this.syncPreview();
  }

  /** Updates the Host's published microphone track (reuses existing stream; never stops it). */
  setMicTrack(track: MediaStreamTrack | null, muted = false): void {
    if (this.closed) return;
    const live =
      track && track.readyState === "live" && track.kind === "audio"
        ? ({ track: track as Publish.Audio.StreamTrack, kind: "voice" } as Publish.Audio.SourceConfig)
        : undefined;
    this.micTrack.set(live);
    this.micEnabled.set(Boolean(live));
    this.micMuted.set(muted);
    this.syncPreview();
  }

  /** Updates microphone mute state without tearing down the audio track. */
  setMicMuted(muted: boolean): void {
    if (this.closed) return;
    this.micMuted.set(muted);
    this.syncPreview();
  }

  /** Updates the Host's published screen-share video track (`{hostId}/screen.hang`). */
  setScreenTrack(track: MediaStreamTrack | null): void {
    if (this.closed) return;
    const live = track && track.readyState === "live" && track.kind === "video" ? (track as Publish.Video.StreamTrack) : undefined;
    this.screenTrack.set(live);
    this.screenPublished.set(Boolean(live) && this.hostJoined.peek());
    this.syncPreview();
  }

  /** Updates the Host's live Uma canvas video track (`{umaId}/camera.hang`). */
  setUmaVideoTrack(track: MediaStreamTrack | null): void {
    if (this.closed || !this.options.publishUma) return;
    const live = track && track.readyState === "live" && track.kind === "video" ? (track as Publish.Video.StreamTrack) : undefined;
    this.umaVideoTrack.set(live);
  }

  /** Updates the Host's published display name. */
  setDisplayName(name: string): void {
    if (this.closed) return;
    this.userFields.name.set(name.trim() || "Host");
    this.syncPreview();
  }

  /** Broadcasts an ephemeral live chat message from the Host to all connected guests. */
  sendChat(text: string): void {
    const clean = text.trim();
    if (!clean || this.closed) return;
    try {
      this.hostChatProducer?.send(clean);
    } catch {
      // Ignore transient disconnected state.
    }
  }

  /** Broadcasts an ephemeral live chat bubble from the Host's Uma to all connected guests. */
  sendUmaChat(text: string): void {
    const clean = text.trim();
    if (!clean || this.closed) return;
    try {
      this.umaChatProducer?.send(clean);
    } catch {
      // Ignore transient disconnected state.
    }
  }

  /** Current snapshot of connected remote guests. */
  getRemotePeers(): LiveMoqRemotePeer[] {
    return Array.from(this.remotes.values()).map((r) => r.peer);
  }

  /** Cleanly disconnects from the MoQ room and releases all remote decoders & publishers. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    if (this.policyPollTimer !== null) {
      window.clearInterval(this.policyPollTimer);
      this.policyPollTimer = null;
    }
    for (const timer of this.renewTimers) window.clearTimeout(timer);
    this.renewTimers = [];

    for (const [id, entry] of this.remotes) {
      if (entry.lastAudioNode) {
        this.options.onRemoteAudioNode?.(id, entry.peer.name, null);
      }
      entry.effect.close();
      entry.metadata.close();
      entry.player.close();
    }
    this.remotes.clear();

    this.hostChatProducer = null;
    this.umaChatProducer = null;
    this.effects.close();
    this.hostConn.close();
    this.umaConn?.close();
    this.umaConn = null;
    this.options.onStateChange?.("closed");
  }

  private syncPreview(): void {
    this.previewSignal.set({
      video: Boolean(this.cameraTrack.peek()),
      audio: Boolean(this.micTrack.peek()) && !this.micMuted.peek(),
      screen: Boolean(this.screenTrack.peek()),
      name: this.userFields.name.peek(),
    });
  }

  private normalizePolicy(raw: Partial<LiveRoomPolicySnapshot>): LiveRoomPolicySnapshot {
    return {
      passwordProtected: Boolean(raw.passwordProtected),
      audioMode:
        raw.audioMode === "mute_on_join" || raw.audioMode === "hard_mute" ? raw.audioMode : "open",
      canUnmute: raw.canUnmute !== false,
      speakRequested: Boolean(raw.speakRequested),
      hostPresent: raw.hostPresent !== false,
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
      speakRequests: Array.isArray(raw.speakRequests) ? raw.speakRequests : [],
      allowedSpeakers: Array.isArray(raw.allowedSpeakers) ? raw.allowedSpeakers : [],
    };
  }

  private emitPolicy(snap: LiveRoomPolicySnapshot): void {
    this.currentPolicy = snap;
    if (!this.closed) this.options.onPolicyChange?.(snap);
  }

  private async registerInitialPolicy(): Promise<void> {
    try {
      await this.updateRoomSecurity({ audioMode: this.currentPolicy.audioMode });
    } catch {
      // Non-fatal: join still works even if initial policy register fails transiently.
    }
  }

  private startPolicyPolling(): void {
    if (this.closed || typeof window === "undefined") return;
    if (this.policyPollTimer !== null) window.clearInterval(this.policyPollTimer);
    this.policyPollTimer = window.setInterval(() => {
      if (this.closed) return;
      const url = `${this.origin}/api/room/${encodeURIComponent(this.roomName)}/policy`;
      void fetch(url, {
        headers: { "X-Host-Token": this.hostToken },
        signal: this.abort.signal,
      })
        .then(async (res) => {
          if (!res.ok) return;
          const snap = this.normalizePolicy((await res.json()) as Partial<LiveRoomPolicySnapshot>);
          this.emitPolicy(snap);
        })
        .catch(() => undefined);
    }, 2500);
  }

  private async connectSession(role: "host" | "uma"): Promise<void> {
    if (this.closed) return;
    const secret = role === "host" ? this.hostSecret : this.umaSecret;
    try {
      const grant = await requestMoqRoomGrant(this.origin, this.roomName, secret, this.abort.signal, this.hostToken);
      if (this.closed) return;
      const identity = Moq.Path.from(grant.path);
      this.localIdentities.add(identity);

      if (role === "host") {
        this.hostIdentity.set(identity);
        this.hostTokens.set([grant.token]);
        this.hostConn.url.set(new URL(grant.relay));
        this.hostJoined.set(true);
        if (this.screenTrack.peek()) this.screenPublished.set(true);
      } else if (this.umaConn) {
        this.umaIdentity.set(identity);
        this.umaTokens.set([grant.token]);
        this.umaConn.url.set(new URL(grant.relay));
        this.umaJoined.set(true);
      }

      if (grant.lifetime && grant.lifetime > 60) {
        const renewMs = Math.max(30_000, Math.round(grant.lifetime * 0.85 * 1000));
        const timer = window.setTimeout(() => {
          void this.connectSession(role);
        }, renewMs);
        this.renewTimers.push(timer);
      }
    } catch (err) {
      if (this.closed || this.abort.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (role === "host") {
        this.options.onStateChange?.("error", msg);
      }
      // Retry gently after 6 seconds on transient network errors.
      const timer = window.setTimeout(() => {
        void this.connectSession(role);
      }, 6000);
      this.renewTimers.push(timer);
    }
  }

  private setupConnectionStateObserver(): void {
    this.effects.run((effect) => {
      const status = effect.get(this.hostConn.status);
      const err = effect.get(this.hostConn.error);
      if (this.closed) return;
      if (status === "connected") {
        this.options.onStateChange?.("connected");
      } else if (err) {
        this.options.onStateChange?.("error", err.message || "MoQ connection error");
      } else if (status === "connecting") {
        this.options.onStateChange?.("connecting");
      }
    });
  }

  private setupHostPublisher(): void {
    const camName = new Signal<Moq.Path.Valid>(
      Paths.broadcastPath(this.hostIdentity.peek(), Paths.KIND.camera),
    );
    this.effects.run((effect) => {
      camName.set(Paths.broadcastPath(effect.get(this.hostIdentity), Paths.KIND.camera));
    });
    const cameraBroadcast = new Publish.Broadcast({
      origin: this.hostConn.origin,
      enabled: this.hostJoined,
      announce: this.hostJoined,
      name: camName,
      flip: true,
    });
    this.effects.cleanup(() => cameraBroadcast.close());

    const camCapture = new Publish.Video.Capture({ source: this.cameraTrack });
    this.effects.cleanup(() => camCapture.close());

    const camEncoder = new Publish.Video.Encoder("video/hd", {
      broadcast: cameraBroadcast,
      capture: camCapture,
      enabled: this.hostJoined,
      bandwidth: this.hostConn.allocator,
      config: { maxPixels: 1280 * 720, frameRate: 24 },
    });
    this.effects.cleanup(() => camEncoder.close());

    const micCapture = new Publish.Audio.Capture({
      source: this.micTrack,
      enabled: this.micEnabled,
    });
    this.effects.cleanup(() => micCapture.close());

    const micEncoder = new Publish.Audio.Encoder("audio", {
      broadcast: cameraBroadcast,
      capture: micCapture,
      enabled: this.hostJoined,
      muted: this.micMuted,
      bandwidth: this.hostConn.allocator,
    });
    this.effects.cleanup(() => micEncoder.close());

    const servedMeta = Metadata.serve(cameraBroadcast, {
      user: this.userFields,
      preview: this.previewSignal,
    });
    this.effects.cleanup(() => servedMeta.close());

    // Advertise & serve @moq/room chat track so live.incord.ai shows Host's live bubbles.
    cameraBroadcast.catalog.mutate((catalog) => {
      const ext = catalog as Metadata.ExtendedCatalog & { hang?: Record<string, unknown> };
      ext.hang ??= {};
      ext.hang.messages = { track: Chat.TRACK };
    });
    this.effects.run((effect) => {
      const net = effect.get(cameraBroadcast.out.active);
      if (!net) {
        this.hostChatProducer = null;
        return;
      }
      const producer = Chat.Producer.create(net);
      this.hostChatProducer = producer;
      effect.cleanup(() => {
        if (this.hostChatProducer === producer) this.hostChatProducer = null;
        producer.close();
      });
    });

    // Optional screen-share broadcast (`{hostId}/screen.hang`).
    const screenName = new Signal<Moq.Path.Valid>(
      Paths.broadcastPath(this.hostIdentity.peek(), Paths.KIND.screen),
    );
    this.effects.run((effect) => {
      screenName.set(Paths.broadcastPath(effect.get(this.hostIdentity), Paths.KIND.screen));
    });
    const screenBroadcast = new Publish.Broadcast({
      origin: this.hostConn.origin,
      enabled: this.screenPublished,
      announce: this.screenPublished,
      name: screenName,
      flip: false,
    });
    this.effects.cleanup(() => screenBroadcast.close());

    const screenCapture = new Publish.Video.Capture({ source: this.screenTrack });
    this.effects.cleanup(() => screenCapture.close());

    const screenEncoder = new Publish.Video.Encoder("video/hd", {
      broadcast: screenBroadcast,
      capture: screenCapture,
      enabled: this.screenPublished,
      bandwidth: this.hostConn.allocator,
      config: { maxPixels: 1280 * 720, frameRate: 15 },
    });
    this.effects.cleanup(() => screenEncoder.close());

    const screenUser = Metadata.userFields({
      name: `${this.options.displayName || "Host"}'s Screen`,
      color: "#38bdf8",
    });
    const screenPreview = new Signal<Metadata.Preview>({});
    this.effects.run((effect) => {
      screenPreview.set({
        video: Boolean(effect.get(this.screenTrack)),
        screen: Boolean(effect.get(this.screenTrack)),
        name: effect.get(screenUser.name),
      });
    });
    const screenMeta = Metadata.serve(screenBroadcast, {
      user: screenUser,
      preview: screenPreview,
    });
    this.effects.cleanup(() => screenMeta.close());
  }

  private setupUmaPublisher(): void {
    const conn = new Moq.Connection({ enabled: true, tokens: this.umaTokens });
    this.umaConn = conn;

    const umaName = new Signal<Moq.Path.Valid>(
      Paths.broadcastPath(this.umaIdentity.peek(), Paths.KIND.camera),
    );
    this.effects.run((effect) => {
      umaName.set(Paths.broadcastPath(effect.get(this.umaIdentity), Paths.KIND.camera));
    });
    const umaBroadcast = new Publish.Broadcast({
      origin: conn.origin,
      enabled: this.umaJoined,
      announce: this.umaJoined,
      name: umaName,
      flip: false,
    });
    this.effects.cleanup(() => umaBroadcast.close());

    const umaCapture = new Publish.Video.Capture({ source: this.umaVideoTrack });
    this.effects.cleanup(() => umaCapture.close());

    const umaEncoder = new Publish.Video.Encoder("video/hd", {
      broadcast: umaBroadcast,
      capture: umaCapture,
      enabled: this.umaJoined,
      bandwidth: conn.allocator,
      config: { maxPixels: 320 * 320, frameRate: 12 },
    });
    this.effects.cleanup(() => umaEncoder.close());

    const umaUser = Metadata.userFields({ name: "Uma", color: "#e0734a" });
    const umaPreview = new Signal<Metadata.Preview>({ video: true, audio: false, name: "Uma" });
    const umaMeta = Metadata.serve(umaBroadcast, { user: umaUser, preview: umaPreview });
    this.effects.cleanup(() => umaMeta.close());

    umaBroadcast.catalog.mutate((catalog) => {
      const ext = catalog as Metadata.ExtendedCatalog & { hang?: Record<string, unknown> };
      ext.hang ??= {};
      ext.hang.messages = { track: Chat.TRACK };
    });
    this.effects.run((effect) => {
      const net = effect.get(umaBroadcast.out.active);
      if (!net) {
        this.umaChatProducer = null;
        return;
      }
      const producer = Chat.Producer.create(net);
      this.umaChatProducer = producer;
      effect.cleanup(() => {
        if (this.umaChatProducer === producer) this.umaChatProducer = null;
        producer.close();
      });
    });
  }

  private setupRemoteDiscovery(): void {
    this.effects.run((effect) => {
      if (!effect.get(this.hostJoined)) return;
      const origin = effect.get(this.hostConn.origin);
      if (!origin) return;
      const myHostId = effect.get(this.hostIdentity);
      const myUmaId = effect.get(this.umaIdentity);

      const announced = origin.announced(Moq.Path.empty());
      effect.cleanup(() => announced.close());

      effect.spawn(async () => {
        for (;;) {
          const update = await effect.race([announced.next()]);
          if (!update) break;

          const path = update.prefix;
          const parsed = Paths.parse(path);
          if (!parsed) continue;
          if (
            parsed.identity === myHostId ||
            parsed.identity === myUmaId ||
            this.localIdentities.has(parsed.identity)
          ) {
            continue;
          }

          if (update.kind === "present") {
            if (this.remotes.has(path)) continue;
            this.addRemoteBroadcast(path, parsed.identity, parsed.kind);
          } else {
            this.removeRemoteBroadcast(path);
          }
        }
      });
    });
  }

  private addRemoteBroadcast(path: Moq.Path.Valid, identity: Moq.Path.Valid, kind: Paths.Kind): void {
    const videoCanvas = typeof document !== "undefined" ? document.createElement("canvas") : undefined;
    // Over WebSocket fallback (iOS Safari / proxied links), TCP burst delivery causes tight live
    // buffers to drop/snap frames continuously; a 120ms playout delay absorbs burst jitter smoothly.
    const delay = new Signal<Watch.Delay>(
      this.hostConn.transport.peek() === "webtransport" ? "auto" : Clock.Duration.millis(120),
    );
    // Pin bitrate + pixel tier so WebSocket bandwidth probe jitter never flip-flops HD <-> SD
    // (which causes 16px aspect crop shifts and 100ms backward frame jumps on mobile guests),
    // and force Canvas2D on the detached offscreen canvas to avoid WebGPU swapchain flicker/crashes.
    const videoTarget: Watch.Video.Target =
      kind === "screen"
        ? { pixels: 1280 * 720, bitrate: 4_000_000 }
        : { pixels: 640 * 360, bitrate: 2_500_000 };
    const player = new Watch.Player({
      origin: this.hostConn.origin,
      name: path,
      enabled: true,
      follow: false,
      delay,
      video: { canvas: videoCanvas, visible: "always", backend: "2d", target: videoTarget },
      audio: { muted: false, volume: 1 },
      viewer: { viewers: this.hostConn.viewers },
    });
    const metadata = Metadata.consume(player.broadcast);
    const peerEffect = new Effect();
    peerEffect.run((eff) => {
      delay.set(eff.get(this.hostConn.transport) === "webtransport" ? "auto" : Clock.Duration.millis(120));
    });

    const defaultAccent = PEER_ACCENTS[this.colorCursor++ % PEER_ACCENTS.length];
    const fallbackName = kind === "screen" ? "Shared screen" : "Guest";

    const entry: RemotePeerEntry = {
      player,
      metadata,
      effect: peerEffect,
      analyser: null,
      analyserBuf: null,
      lastAudioNode: null,
      peer: {
        id: path,
        identity,
        kind,
        name: fallbackName,
        accent: defaultAccent,
        hasVideo: false,
        getVideoCanvas: () => {
          if (!videoCanvas || !player.video.out.display.peek()) return undefined;
          if (videoCanvas.width <= 0 || videoCanvas.height <= 0) return undefined;
          return videoCanvas;
        },
        getAudioLevel: () => {
          if (!entry.analyser || !entry.analyserBuf) return 0;
          entry.analyser.getByteTimeDomainData(entry.analyserBuf);
          let sum = 0;
          for (let i = 0; i < entry.analyserBuf.length; i++) {
            const d = (entry.analyserBuf[i] - 128) / 128;
            sum += d * d;
          }
          return Math.min(1, Math.sqrt(sum / entry.analyserBuf.length) * 4.5);
        },
        getAudioNode: () => player.audio.out.root.peek(),
      },
    };

    // Reactively update display name, accent color, and video presence.
    peerEffect.run((eff) => {
      const nextName = eff.get(metadata.user.name)?.trim() || eff.get(metadata.preview)?.name?.trim() || fallbackName;
      const nextColor = eff.get(metadata.user.color)?.trim() || defaultAccent;
      const hasVideo = Boolean(eff.get(player.video.out.display));
      if (entry.peer.name !== nextName || entry.peer.accent !== nextColor || entry.peer.hasVideo !== hasVideo) {
        entry.peer.name = nextName;
        entry.peer.accent = nextColor;
        entry.peer.hasVideo = hasVideo;
        this.emitRemotePeers();
      }
    });

    // Attach analyser + external audio tap (Uma STT / MeetingRecorder) when remote audio root comes online.
    peerEffect.run((eff) => {
      const root = eff.get(player.audio.out.root);
      if (entry.lastAudioNode && entry.lastAudioNode !== root) {
        this.options.onRemoteAudioNode?.(path, entry.peer.name, null);
        entry.analyser = null;
        entry.analyserBuf = null;
      }
      entry.lastAudioNode = root ?? null;
      if (root) {
        try {
          if (root.context.state === "suspended" && "resume" in root.context) {
            void (root.context as AudioContext).resume().catch(() => undefined);
          }
          const analyser = root.context.createAnalyser();
          analyser.fftSize = 256;
          root.connect(analyser);
          entry.analyser = analyser;
          entry.analyserBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        } catch {
          entry.analyser = null;
          entry.analyserBuf = null;
        }
        this.options.onRemoteAudioNode?.(path, entry.peer.name, root);
      }
    });

    // Surface audio decode errors cleanly for diagnostics instead of failing silently.
    peerEffect.run((eff) => {
      const audioErr = eff.get(player.audio.out.error);
      if (audioErr) {
        console.warn(`[watchman-live] remote audio decode error (${path}):`, audioErr);
      }
    });

    // Subscribe to remote guest's ephemeral live chat messages (`chat` track).
    peerEffect.run((eff) => {
      const active = eff.get(player.broadcast.out.active);
      const catalog = eff.get(player.broadcast.out.catalog) as
        | (Metadata.ExtendedCatalog & { hang?: { messages?: { track?: string } } })
        | undefined;
      const trackName = catalog?.hang?.messages?.track;
      if (!active || !trackName) return;

      const consumer = new Chat.Consumer(active.track(trackName).subscribe());
      eff.cleanup(() => consumer.close());
      eff.spawn(async () => {
        try {
          for (;;) {
            const event = await eff.race([consumer.next()]);
            if (!event) break;
            if ("push" in event.value && typeof event.value.push.value === "string") {
              const text = event.value.push.value.trim();
              if (text) {
                this.options.onRemoteChat?.({
                  peerId: path,
                  sender: entry.peer.name,
                  text,
                });
              }
            }
          }
        } catch {
          // Ignore closed/dropped remote chat stream.
        }
      });
    });

    this.remotes.set(path, entry);
    this.emitRemotePeers();
  }

  private removeRemoteBroadcast(path: string): void {
    const entry = this.remotes.get(path);
    if (!entry) return;
    this.remotes.delete(path);
    if (entry.lastAudioNode) {
      this.options.onRemoteAudioNode?.(path, entry.peer.name, null);
    }
    entry.effect.close();
    entry.metadata.close();
    entry.player.close();
    this.emitRemotePeers();
  }

  private emitRemotePeers(): void {
    if (this.closed) return;
    this.options.onRemotePeersChange?.(this.getRemotePeers());
  }
}
