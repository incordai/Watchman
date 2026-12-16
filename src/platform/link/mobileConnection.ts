// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Shared reactive desktop-connection state & actions for the Mobile PWA
 * (`watchman.incord.ai` phone-link relay and LAN web client).
 *
 * Replaces the old raw-DOM top banners in `installLink.ts` and `web/install.ts`
 * so disconnection is shown via a centered popup (`MobileDisconnectPopup.tsx`)
 * with "Reconnect" and "Connect other device", and also exposed in
 * Settings › Phones & devices (`PhonesPage.tsx`).
 */

import { forgetDeviceToken, leaveSignInMessage } from "../web/deviceToken";
import { setDirectVoiceAuth } from "./directVoice";
import { indexedDbStorage } from "./linkStore";

export interface MobileConnectionState {
  /** True when the desktop link/socket is currently down or Watchman is closed. */
  disconnected: boolean;
  /** True while a manual or automatic reconnect attempt is in progress. */
  reconnecting: boolean;
  /** Human-readable explanation of why the desktop cannot be reached, or null. */
  reason: string | null;
  /** Name of the paired desktop computer when known. */
  desktopName: string | null;
  /** Engine id of the paired desktop when known. */
  engineId: string | null;
  /** Active transport: "link" (relay) | "lan" (local Wi-Fi) | null. */
  mode: "link" | "lan" | null;
}

export interface MobileConnectionHandlers {
  reconnect: () => void | Promise<void>;
  connectOther: () => void | Promise<void>;
}

const INITIAL_STATE: MobileConnectionState = {
  disconnected: false,
  reconnecting: false,
  reason: null,
  desktopName: null,
  engineId: null,
  mode: null,
};

let state: MobileConnectionState = { ...INITIAL_STATE };
let handlers: MobileConnectionHandlers | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function getMobileConnectionSnapshot(): MobileConnectionState {
  return state;
}

export function subscribeMobileConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function registerMobileConnectionHandlers(next: MobileConnectionHandlers | null): void {
  handlers = next;
}

export function setMobileConnection(patch: Partial<MobileConnectionState>): void {
  const next: MobileConnectionState = { ...state, ...patch };
  if (
    next.disconnected === state.disconnected &&
    next.reconnecting === state.reconnecting &&
    next.reason === state.reason &&
    next.desktopName === state.desktopName &&
    next.engineId === state.engineId &&
    next.mode === state.mode
  ) {
    return;
  }
  state = next;
  emit();
}

/** Attempt an immediate reconnect to the currently paired desktop. */
export function reconnectDesktop(): void {
  setMobileConnection({ reconnecting: true });
  if (handlers?.reconnect) {
    void Promise.resolve(handlers.reconnect()).catch(() => undefined);
    return;
  }
  if (typeof location !== "undefined") {
    location.reload();
  }
}

/** Forget the current desktop pairing/token and open the pairing screen to connect another device. */
export async function connectOtherDevice(): Promise<void> {
  setDirectVoiceAuth(null);
  if (handlers?.connectOther) {
    await Promise.resolve(handlers.connectOther()).catch(() => undefined);
    return;
  }
  forgetDeviceToken();
  if (typeof indexedDB !== "undefined") {
    await indexedDbStorage().clear().catch(() => undefined);
  }
  leaveSignInMessage("Scan a QR code or paste a link to connect with another computer.");
  if (typeof location !== "undefined") {
    location.reload();
  }
}

/** Reset module state for unit tests. */
export function resetMobileConnectionForTests(): void {
  state = { ...INITIAL_STATE };
  handlers = null;
  listeners.clear();
}
