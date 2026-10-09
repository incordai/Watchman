// Imported first by the page. In the desktop window Tauri has already set up
// `window.__TAURI_INTERNALS__` and this does nothing. In a browser it puts the
// WebSocket bridge there instead (bridge.ts), so the same app runs unchanged.

import { createBridge, type SocketLike } from "./bridge";
import { markWebClient, requestSignIn } from "./mode";

const TOKEN_KEY = "watchman.web.deviceToken";
/** Why the sign-in page is shown again after a reload; read once. */
const SIGN_IN_MESSAGE_KEY = "watchman.web.signInMessage";

/** Where `@tauri-apps/api` looks for the IPC. */
const tauriGlobals = window as unknown as {
  __TAURI_INTERNALS__?: unknown;
  __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown;
};

function storedToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function forgetToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage blocked: there was nothing kept to forget.
  }
}

function keepToken(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Not kept: asked again next visit.
  }
}

/** The note left for the sign-in page by the page before a reload. */
function takeSignInMessage(): string | undefined {
  try {
    const message = sessionStorage.getItem(SIGN_IN_MESSAGE_KEY);
    sessionStorage.removeItem(SIGN_IN_MESSAGE_KEY);
    return message ?? undefined;
  } catch {
    return undefined;
  }
}

function leaveSignInMessage(message: string) {
  try {
    sessionStorage.setItem(SIGN_IN_MESSAGE_KEY, message);
  } catch {
    // The sign-in page then shows without saying why.
  }
}

/**
 * A device token from the app's sign-in page (`WebSignIn`), which main.tsx
 * shows while this is pending.
 */
function askForToken(): Promise<string> {
  return requestSignIn(takeSignInMessage()).then((token) => {
    keepToken(token);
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

/** The card listing what this page tried that the web client can't do yet. */
function unsupportedCard() {
  const seen = new Set<string>();
  let card: HTMLDivElement | null = null;
  let list: HTMLDivElement | null = null;
  return (command: string) => {
    if (seen.has(command)) return;
    seen.add(command);
    if (!card || !list) {
      card = element(
        "div",
        // Clear of a phone's home bar and footer menu, and never wider than its screen.
        "position:fixed;right:12px;bottom:calc(76px + env(safe-area-inset-bottom));" +
          "z-index:2147483646;max-width:min(340px,calc(100vw - 24px));max-height:40vh;" +
          "overflow:auto;padding:12px 14px;border-radius:10px;background:#2a1f12;border:1px solid #7a5a20;" +
          "color:#f3e2c0;font:12px system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.4)",
      );
      card.id = "watchman-web-unsupported";
      const close = element(
        "button",
        "float:right;border:0;background:none;color:inherit;cursor:pointer;font-size:14px",
        "×",
      );
      close.addEventListener("click", () => card?.remove());
      list = element("div", "margin-top:6px;font-family:ui-monospace,monospace;line-height:1.5");
      card.append(
        close,
        element("strong", "", "Not in the web client yet"),
        element(
          "div",
          "color:#cdb68a;margin-top:2px",
          "These need the desktop app; nothing was done for them.",
        ),
        list,
      );
      document.body.append(card);
    }
    list.append(element("div", "", command));
  };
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

if (!tauriGlobals.__TAURI_INTERNALS__) {
  markWebClient();
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const known = storedToken();
  let refused = false;
  const bridge = createBridge({
    connect: () => new WebSocket(`${scheme}://${location.host}/`) as unknown as SocketLike,
    token: known ?? askForToken(),
    onUnsupported: unsupportedCard(),
    onUnauthorized: () => {
      if (refused) return;
      refused = true;
      forgetToken();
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
}

export {};
