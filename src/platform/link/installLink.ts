// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { LINK_RELAY_ORIGIN } from "../../config/engineApi";
import { createBridge } from "../web/bridge";
import { leaveSignInMessage, takeSignInMessage } from "../web/deviceToken";
import { holdSignIn, reportUnsupported, requestSignIn } from "../web/mode";
import { deviceName, pairedPhone } from "./linkBoot";
import { setDirectVoiceAuth } from "./directVoice";
import { LinkLiveness, NOT_ANSWERING, type Liveness } from "./linkLiveness";
import { LinkSocket } from "./linkSocket";
import { LinkStatusWatch, publishLinkStatus } from "./linkStatus";
import { indexedDbStorage, memoryStorage, type LinkStorage } from "./linkStore";
import { pairPhone, phoneSocketUrl, type PairedPhone } from "./pairing";
import { RelayClient, type LinkState, type SocketLike } from "./relayClient";

/*
 * The hosted phone app (`vite build --mode phone-link`, served from the
 * website, not from the computer): the same app as the LAN web client, with
 * the bridge carried over the relay instead of the computer's own WebSocket.
 * Called by `web/install.ts` in that build only; the LAN build's path is
 * `web/install.ts` itself. Sibling transports: `web/bridge.ts` (LAN socket),
 * Tauri's own IPC (the desktop window).
 */

/** Where the pairing is kept: IndexedDB, or memory where the browser blocks it. */
function storage(): LinkStorage {
  return typeof indexedDB === "undefined" ? memoryStorage() : indexedDbStorage();
}

/** A strip at the top saying why the computer can't be reached, and gone when it can. */
function statusStrip() {
  const strip = document.createElement("div");
  strip.setAttribute(
    "style",
    "position:fixed;left:0;right:0;top:0;z-index:2147483646;text-align:center;display:none;" +
      "padding:calc(6px + env(safe-area-inset-top)) 12px 6px;background:#3a2f12;color:#fde7b0;font:13px system-ui,sans-serif",
  );
  const show = (text: string | null) => {
    if (!strip.isConnected) document.body.append(strip);
    strip.textContent = text ?? "";
    strip.style.display = text ? "block" : "none";
  };
  return show;
}

function describe(state: LinkState, engine: string, liveness: Liveness): string | null {
  switch (state.kind) {
    case "connecting":
      return "Connecting to your computer…";
    case "offline":
      return `Reconnecting… (${state.reason})`;
    case "signed-out":
      return state.reason;
    case "ready": {
      const mine = state.engines.find((e) => e.id === engine);
      if (mine && !mine.online) return `${mine.name} is offline. Watchman reconnects when it's back.`;
      // The relay still counts it as connected; asking it says otherwise sooner (`linkLiveness.ts`).
      if (liveness === "unreachable") return NOT_ANSWERING;
      if (liveness === "watchman-closed") return "Watchman isn't running on your computer. Open it there and this reconnects.";
      return null;
    }
  }
}

/** Puts the bridge in place over the relay; the app waits until this phone is paired. */
export function installLink(globals: { __TAURI_INTERNALS__?: unknown; __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown }) {
  const kept = storage();
  let relay: RelayClient | null = null;
  const show = statusStrip();

  const start = (phone: PairedPhone) => {
    setDirectVoiceAuth({ account: phone.account, deviceToken: phone.deviceToken });
    const client = new RelayClient({
      url: phoneSocketUrl(LINK_RELAY_ORIGIN, phone.account),
      deviceToken: phone.deviceToken,
      // The browser's WebSocket, typed as the client needs it (as `web/install.ts` does).
      connect: (url) => new WebSocket(url) as unknown as SocketLike,
    });
    let status: LinkStatusWatch | null = null;
    const liveness = new LinkLiveness({
      relay: client,
      onChange: (live) => {
        show(describe(client.current, phone.engine, live));
        status?.livenessChanged();
      },
    });
    // What the loading screen says until the app is up (`linkStatus.ts`, read by `main.tsx`).
    status = new LinkStatusWatch({ relay: client, engine: phone.engine, liveness: () => liveness.current });
    publishLinkStatus(status);
    liveness.start();
    // Back on screen: ask at once, instead of on the next tick (a phone pauses the page while hidden).
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void liveness.check();
    });
    client.onChannel((channel) => {
      // A fresh session: find out straight away whether the computer is behind it.
      if (channel) void liveness.check();
    });
    client.onState((state) => {
      show(describe(state, phone.engine, liveness.current));
      if (state.kind === "signed-out") {
        setDirectVoiceAuth(null);
        liveness.stop();
        status?.stop();
        // Pair again from the start: this pairing is no use any more.
        void kept.clear().finally(() => {
          leaveSignInMessage(state.reason);
          location.reload();
        });
      }
    });
    void client.open(phone.engine, phone.link).catch(() => undefined);
    relay = client;
    return client;
  };

  const ready = pairedPhone({
    hash: location.hash,
    clearFragment: () => history.replaceState(null, "", `${location.pathname}${location.search}`),
    storage: kept,
    pair: (link) => pairPhone(link, { relayOrigin: LINK_RELAY_ORIGIN, deviceName: deviceName(navigator.userAgent), fetch: window.fetch.bind(window) }),
    askForLink: (message) => requestSignIn(message ?? takeSignInMessage(), "link"),
  }).then(start);
  holdSignIn(ready);

  const bridge = createBridge({
    connect: () => {
      if (!relay) throw new Error("The phone link started before this phone was paired.");
      return new LinkSocket(relay);
    },
    // The relay knows this phone by its device token; the bridge's own token
    // field is not sent over the link (`linkSocket.ts`).
    token: ready.then(() => "link"),
    onUnsupported: reportUnsupported,
    onClosed: (reason) => show(reason),
  });
  globals.__TAURI_INTERNALS__ = bridge.internals;
  globals.__TAURI_EVENT_PLUGIN_INTERNALS__ = bridge.eventInternals;
  return bridge;
}
