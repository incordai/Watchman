// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The web client's device token, kept in this browser only. Written by the
// sign-in (`install.ts` once `WebSignIn` provides it), forgotten on refusal
// (`install.ts`) and on sign-out (the phone app's More tab).

const TOKEN_KEY = "watchman.web.deviceToken";
/** Why the sign-in page is shown again after a reload; read once. */
const SIGN_IN_MESSAGE_KEY = "watchman.web.signInMessage";

export function storedDeviceToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function keepDeviceToken(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Not kept: asked again next visit.
  }
}

export function forgetDeviceToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage blocked: there was nothing kept to forget.
  }
}

/** The note left for the sign-in page by the page before a reload. */
export function takeSignInMessage(): string | undefined {
  try {
    const message = sessionStorage.getItem(SIGN_IN_MESSAGE_KEY);
    sessionStorage.removeItem(SIGN_IN_MESSAGE_KEY);
    return message ?? undefined;
  } catch {
    return undefined;
  }
}

export function leaveSignInMessage(message: string) {
  try {
    sessionStorage.setItem(SIGN_IN_MESSAGE_KEY, message);
  } catch {
    // The sign-in page then shows without saying why.
  }
}
