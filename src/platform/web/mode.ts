// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Whether this page is the web client (the app in a browser, talking to
// Watchman over the WebSocket bridge) rather than the desktop window, and the
// sign-in it may be waiting on. `install.ts` sets this up before anything else
// runs; the rest of the app only reads it.

type SignIn = {
  /**
   * What the page asks for: a device token from the computer on this network
   * (`app/web/WebSignIn.tsx`), or a pairing link for the phone link
   * (`app/web/LinkSignIn.tsx`, the hosted build, `platform/link`).
   */
  kind: "token" | "link";
  /** Why it is asked again, when a token was refused. */
  message?: string;
  provide: (value: string) => void;
};

/**
 * The hosted phone app, reaching its computer over the phone link
 * (`vite build --mode phone-link`; `platform/link/installLink.ts`), rather than
 * a page the computer serves on the local network.
 */
export const PHONE_LINK_BUILD = import.meta.env.MODE === "phone-link";

let webClient = false;
let pendingSignIn: SignIn | null = null;
let signedIn: Promise<void> = Promise.resolve();
const signInListeners = new Set<(signIn: SignIn) => void>();

/** Called once by `install.ts` when it puts the bridge in place. */
export function markWebClient() {
  webClient = true;
}

/** True in a browser on the bridge; false in the desktop window. */
export function isWebClient(): boolean {
  return webClient;
}

/**
 * A device token the page still needs before the bridge can connect. The
 * promise resolves with the token the sign-in page hands to `provide`.
 */
export function requestSignIn(message?: string, kind: SignIn["kind"] = "token"): Promise<string> {
  let request: SignIn | null = null;
  const value = new Promise<string>((resolve) => {
    request = {
      kind,
      message,
      provide: (given) => {
        pendingSignIn = null;
        resolve(given);
      },
    };
  });
  pendingSignIn = request;
  signedIn = value.then(() => undefined);
  for (const listener of signInListeners) listener(request!);
  return value;
}

/**
 * Holds the app until `until` settles, for a sign-in that is only known to be
 * needed later: the phone-link build reads its pairing from IndexedDB first
 * (`install.ts`), and asks with `requestSignIn` only when there is none.
 */
export function holdSignIn(until: Promise<unknown>) {
  signedIn = until.then(
    () => undefined,
    () => undefined,
  );
}

/** Calls `listener` on each later sign-in request (`main.tsx` shows its page). */
export function onSignInRequest(listener: (signIn: SignIn) => void): () => void {
  signInListeners.add(listener);
  return () => {
    signInListeners.delete(listener);
  };
}

/**
 * Settles once the page has a token to connect with: at once when it already
 * had one, else when the sign-in page provides it. The app renders after
 * this (`main.tsx` `bootDesktop`), so it never replaces the sign-in page early.
 */
export function whenSignedIn(): Promise<void> {
  return signedIn;
}

/** The sign-in waiting for a token, if any. */
export function signInRequest(): SignIn | null {
  return pendingSignIn;
}

// Commands the page called that the web client can't carry (`install.ts`
// reports them from the bridge), in the order first seen. Shown by
// `app/web/WebUnsupportedNotice.tsx`.
let unsupported: readonly string[] = [];
const unsupportedListeners = new Set<() => void>();

export function reportUnsupported(command: string) {
  if (unsupported.includes(command)) return;
  unsupported = [...unsupported, command];
  for (const listener of unsupportedListeners) listener();
}

export function unsupportedCommands(): readonly string[] {
  return unsupported;
}

export function subscribeUnsupported(listener: () => void) {
  unsupportedListeners.add(listener);
  return () => {
    unsupportedListeners.delete(listener);
  };
}

/** Tests only: back to the desktop window's state. */
export function resetWebMode() {
  webClient = false;
  pendingSignIn = null;
  signedIn = Promise.resolve();
  signInListeners.clear();
  unsupported = [];
}
