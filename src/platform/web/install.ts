// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Imported first by the page. In the desktop window Tauri has already set up
// `window.__TAURI_INTERNALS__` and this does nothing. In a browser it puts the
// WebSocket bridge there instead (bridge.ts), so the same app runs unchanged.

import { createBridge, type SocketLike } from "./bridge";
import {
  forgetDeviceToken,
  keepDeviceToken,
  leaveSignInMessage,
  storedDeviceToken,
  takeSignInMessage,
} from "./deviceToken";
import { engineEventSource, engineFetch } from "./engine";
import { markWebClient, PHONE_LINK_BUILD, reportUnsupported, requestSignIn } from "./mode";
import { installLink } from "../link/installLink";
import { registerMobileConnectionHandlers, setMobileConnection } from "../link/mobileConnection";

/** Where `@tauri-apps/api` looks for the IPC. */
const tauriGlobals = window as unknown as {
  __TAURI_INTERNALS__?: unknown;
  __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown;
};

/**
 * A device token from the app's sign-in page (`WebSignIn`), which main.tsx
 * shows while this is pending.
 */
function askForToken(): Promise<string> {
  return requestSignIn(takeSignInMessage()).then((token) => {
    keepDeviceToken(token);
    return token;
  });
}

/**
 * The page served by the computer on the local network, over its WebSocket.
 * The phone-link build (`vite build --mode phone-link`, hosted on the website)
 * uses `platform/link/installLink.ts` instead.
 */
function installLan() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const known = storedDeviceToken();
  let refused = false;
  setMobileConnection({
    mode: "lan",
    desktopName: location.host,
    disconnected: false,
    reconnecting: false,
    reason: null,
  });
  registerMobileConnectionHandlers({
    reconnect: () => location.reload(),
    connectOther: () => {
      forgetDeviceToken();
      leaveSignInMessage("Enter a device token to connect with another computer.");
      location.reload();
    },
  });
  const bridge = createBridge({
    connect: () => new WebSocket(`${scheme}://${location.host}/`) as unknown as SocketLike,
    token: known ?? askForToken(),
    // Listed by `app/web/WebUnsupportedNotice.tsx` once the app is up.
    onUnsupported: reportUnsupported,
    onUnauthorized: () => {
      if (refused) return;
      refused = true;
      forgetDeviceToken();
      // Start over from the sign-in page; the app's pending calls already failed.
      leaveSignInMessage("That token was refused. Enter another device token.");
      location.reload();
    },
    onClosed: (reason) => {
      if (!refused) {
        setMobileConnection({
          mode: "lan",
          desktopName: location.host,
          disconnected: true,
          reconnecting: false,
          reason: `Disconnected from Watchman (${reason}). Reconnect or connect with another device.`,
        });
      }
    },
  });
  tauriGlobals.__TAURI_INTERNALS__ = bridge.internals;
  tauriGlobals.__TAURI_EVENT_PLUGIN_INTERNALS__ = bridge.eventInternals;
  return bridge;
}

if (!tauriGlobals.__TAURI_INTERNALS__) {
  markWebClient();
  // No window material here: the page paints the desktop's glass as one
  // colour instead (`index.css` html.is-web-client, --glass-composite).
  document.documentElement.classList.add("is-web-client");
  const bridge = PHONE_LINK_BUILD ? installLink(tauriGlobals) : installLan();
  // The memory engine is the desktop's, not this tab's (`engine.ts`).
  window.fetch = engineFetch(bridge.call, window.fetch.bind(window));
  window.EventSource = engineEventSource(
    {
      invoke: bridge.internals.invoke,
      transformCallback: (callback) => bridge.internals.transformCallback(callback),
      unregisterListener: bridge.eventInternals.unregisterListener,
    },
    window.EventSource,
  );
}

export {};
