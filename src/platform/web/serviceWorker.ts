// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isWebClient } from "./mode";

/**
 * Registers `public/sw.js`, which lets a phone install the web client from
 * its home screen and says so plainly when the computer can't be reached.
 * Called once by `main.tsx`. Only in a browser on the bridge (never the
 * desktop window), and only where browsers allow service workers at all: a
 * secure page (https, or localhost on the computer itself).
 */
export function registerServiceWorker(): void {
  if (!isWebClient() || !window.isSecureContext || !("serviceWorker" in navigator)) {
    return;
  }
  // Under the page's own base (`/` unless the hosted phone app is built for a path).
  const base = import.meta.env.BASE_URL;
  navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch((reason: unknown) => {
    // The app works without it; only installing and the offline page don't.
    console.warn("[web] service worker not registered:", reason);
  });
}
