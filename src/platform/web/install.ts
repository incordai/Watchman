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

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  style: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.setAttribute("style", style);
  if (text) node.textContent = text;
  return node;
}

function showDisconnected(reason: string) {
  const banner = element(
    "div",
    "position:fixed;left:0;right:0;top:0;z-index:2147483646;text-align:center;" +
      "padding:calc(8px + env(safe-area-inset-top)) 12px 8px;" +
      "background:#5a1d1d;color:#fbe;font:13px system-ui,sans-serif",
    `Disconnected from Watchman (${reason}). Reload to reconnect.`,
  );
  document.body.append(banner);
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
      if (!refused) showDisconnected(reason);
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
