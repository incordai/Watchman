// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../config/engineApi";
import { engineJson } from "../../features/memory/model/memoryEngine";

/*
 * What the phone app asks this phone for, and the asking. A phone grants
 * notifications, the microphone and the camera only from a tap, so nothing
 * here runs on its own except renewing a push subscription it was already
 * allowed (`renewPush`). Shown by `app/web/PhoneSetup.tsx`; the push itself is
 * shown by `public/sw.js`.
 *
 * Notifications are the engine's own Web Push, as the old owner console had
 * them (Inmem `assets/owner/owner.html`): the engine's key from
 * GET /v1/owner/meta, `pushManager.subscribe` with it, and the subscription
 * recorded with POST /v1/owner/subscribe. On a phone both go to the computer
 * over the link (`platform/web/engine.ts`). The engine then pushes decision
 * cards and crew messages straight to the phone's push service, so a phone
 * with the app closed still buzzes.
 */

export type Permission = "granted" | "denied" | "default" | "unsupported" | "install-first";

export interface PhonePermissions {
  notifications: Permission;
  microphone: Permission;
  camera: Permission;
  audio: Permission;
}

const VOICE_AUDIO_UNLOCKED_KEY = "watchman.phonePermissions.audioUnlocked";

function audioPermission(): Permission {
  if (typeof window === "undefined") return "unsupported";
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return "unsupported";
  try {
    return sessionStorage.getItem(VOICE_AUDIO_UNLOCKED_KEY) === "1" ? "granted" : "default";
  } catch {
    return "default";
  }
}

/** Unlocks speaker audio playback for TTS and Live calls directly from a user tap (never opens another page). */
export async function unlockVoiceAudio(): Promise<Permission> {
  if (typeof window === "undefined") return "unsupported";
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return "unsupported";
  try {
    const ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => undefined);
    }
    const buf = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
    await ctx.close().catch(() => undefined);
    try {
      sessionStorage.setItem(VOICE_AUDIO_UNLOCKED_KEY, "1");
    } catch {
      // Ignore storage errors in restricted browsing modes.
    }
    return "granted";
  } catch {
    return "default";
  }
}

/** An iPhone or iPad: Web Push only reaches an app added to the Home Screen. */
function appleMobile(): boolean {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1);
}

function installed(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

export function notificationPermission(): Permission {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "unsupported";
  const pushable = "Notification" in window && "PushManager" in window && "serviceWorker" in navigator;
  if (!pushable) return appleMobile() && !installed() ? "install-first" : "unsupported";
  return (Notification.permission as Permission) ?? "default";
}

async function devicePermission(name: "microphone" | "camera"): Promise<Permission> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return "unsupported";
  try {
    if (!navigator.permissions?.query) return "default";
    const status = await navigator.permissions.query({ name: name as PermissionName });
    return status.state === "prompt" ? "default" : (status.state as Permission);
  } catch {
    // A browser that can't say (older Safari) is asked when the button is pressed.
    return "default";
  }
}

export async function readPermissions(): Promise<PhonePermissions> {
  const [microphone, camera] = await Promise.all([devicePermission("microphone"), devicePermission("camera")]);
  return { notifications: notificationPermission(), microphone, camera, audio: audioPermission() };
}

/** Asks for the microphone or camera (from a tap), and lets go of it at once. */
export async function askDevice(kind: "microphone" | "camera"): Promise<Permission> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return "unsupported";
  try {
    const stream = await navigator.mediaDevices.getUserMedia(
      kind === "microphone" ? { audio: true } : { video: { facingMode: "user" } },
    );
    stream.getTracks().forEach((track) => track.stop());
    return "granted";
  } catch (reason) {
    const name = (reason as { name?: string } | null)?.name;
    return name === "NotAllowedError" || name === "SecurityError" ? "denied" : "default";
  }
}

/** Requests both microphone and camera in one user-tap gesture inside the app (never opens an external browser). */
export async function askCameraAndMic(): Promise<{ microphone: Permission; camera: Permission }> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return { microphone: "unsupported", camera: "unsupported" };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: "user" } });
    stream.getTracks().forEach((track) => track.stop());
    return { microphone: "granted", camera: "granted" };
  } catch {
    const microphone = await askDevice("microphone");
    const camera = await askDevice("camera");
    return { microphone, camera };
  }
}

/** A URL-safe base64 key (as `vapid_public` is) as the bytes `pushManager.subscribe` wants. */
export function keyBytes(base64url: string): Uint8Array {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const left = new Uint8Array(a);
  return left.length === b.length && left.every((byte, i) => byte === b[i]);
}

/**
 * Subscribes this phone to the engine's pushes and records it there. A
 * subscription made with another key (another computer's engine, or the old
 * owner console's) is replaced: pushes signed with this engine's key would
 * never reach it.
 */
export async function subscribePush(): Promise<void> {
  const registration = await navigator.serviceWorker.ready;
  const meta = (await engineJson(ENGINE_API.owner.meta)) as { vapid_public?: unknown };
  const key = typeof meta.vapid_public === "string" ? meta.vapid_public : "";
  if (!key) throw new Error("Watchman on your computer has no notification key yet.");
  const wanted = keyBytes(key);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !sameKey(subscription.options.applicationServerKey, wanted)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
  await engineJson(ENGINE_API.owner.subscribe, { json: subscription.toJSON() });
}

/** Asks for notifications (from a tap) and, given them, subscribes. */
export async function enableNotifications(): Promise<Permission> {
  const asked = await Notification.requestPermission();
  if (asked !== "granted") return asked as Permission;
  await subscribePush();
  return "granted";
}

/**
 * Renews the subscription of a phone that already allowed notifications: a
 * push service drops subscriptions on its own (a reinstall, a cleared site),
 * and the permission outlives them. Called when the app starts; the requests
 * wait for the computer to connect (the bridge queues them, `bridge.ts`).
 */
export async function renewPush(): Promise<void> {
  if (notificationPermission() !== "granted") return;
  await subscribePush();
}
