// Imported first by the page. In the desktop window Tauri has already set up
// `window.__TAURI_INTERNALS__` and this does nothing. In a browser it puts the
// WebSocket bridge there instead (bridge.ts), so the same app runs unchanged.

import { createBridge, type SocketLike } from "./bridge";

const TOKEN_KEY = "watchman.web.deviceToken";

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

/** Asks for a device token, once, over the app. */
function askForToken(message?: string): Promise<string> {
  return new Promise((resolve) => {
    const overlay = element(
      "div",
      "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;" +
        "justify-content:center;background:rgba(10,10,12,.92);font:14px system-ui,sans-serif;color:#eee",
    );
    overlay.id = "watchman-connect";
    const form = element(
      "form",
      "display:flex;flex-direction:column;gap:10px;width:min(360px,90vw);padding:24px;" +
        "border-radius:12px;background:#1c1c20;border:1px solid #333",
    );
    form.append(
      element("strong", "font-size:16px", "Connect to Watchman"),
      element(
        "span",
        "color:#aaa;line-height:1.4",
        message ??
          "Enter a device token. The owner creates one with: watchman-cli call devices.add",
      ),
    );
    const input = element(
      "input",
      "padding:8px;border-radius:6px;border:1px solid #444;background:#111;color:#eee",
    );
    input.type = "password";
    input.autocomplete = "off";
    input.placeholder = "wmd_…";
    input.required = true;
    const button = element(
      "button",
      "padding:8px;border-radius:6px;border:0;background:#4f7cff;color:#fff;cursor:pointer",
      "Connect",
    );
    button.type = "submit";
    form.append(input, button);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const token = input.value.trim();
      if (!token) return;
      try {
        localStorage.setItem(TOKEN_KEY, token);
      } catch {
        // Not kept: asked again next visit.
      }
      overlay.remove();
      resolve(token);
    });
    overlay.append(form);
    document.body.append(overlay);
    input.focus();
  });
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
        "position:fixed;right:12px;bottom:12px;z-index:2147483646;max-width:340px;max-height:40vh;" +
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
    "position:fixed;left:0;right:0;top:0;z-index:2147483646;padding:8px 12px;text-align:center;" +
      "background:#5a1d1d;color:#fbe;font:13px system-ui,sans-serif",
    `Disconnected from Watchman (${reason}). Reload to reconnect.`,
  );
  document.body.append(banner);
}

if (!tauriGlobals.__TAURI_INTERNALS__) {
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
      // Start over with the form; the app's pending calls already failed.
      void askForToken("That token was refused. Enter another device token.").then(() =>
        location.reload(),
      );
    },
    onClosed: (reason) => {
      if (!refused) showDisconnected(reason);
    },
  });
  tauriGlobals.__TAURI_INTERNALS__ = bridge.internals;
  tauriGlobals.__TAURI_EVENT_PLUGIN_INTERNALS__ = bridge.eventInternals;
}

export {};
