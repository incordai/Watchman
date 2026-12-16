// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { Monitor, RefreshCw, X } from "../../shared/ui/icons";
import {
  connectOtherDevice,
  getMobileConnectionSnapshot,
  reconnectDesktop,
  subscribeMobileConnection,
} from "../../platform/link/mobileConnection";
import { isWebClient } from "../../platform/web/mode";

/**
 * Centered desktop-disconnect popup for the Mobile PWA & web client.
 *
 * Never covers the top of the app: when disconnected, opens centered in the
 * viewport with "Reconnect" and "Connect other device". If dismissed while
 * still disconnected, parks as a compact pill above the bottom footer.
 */
export function MobileDisconnectPopup() {
  const conn = useSyncExternalStore(
    subscribeMobileConnection,
    getMobileConnectionSnapshot,
    getMobileConnectionSnapshot,
  );
  const [dismissed, setDismissed] = useState(false);

  // Re-arm the popup whenever a healthy connection later drops again.
  useEffect(() => {
    if (!conn.disconnected) setDismissed(false);
  }, [conn.disconnected]);

  useEffect(() => {
    if (!conn.disconnected || dismissed) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDismissed(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [conn.disconnected, dismissed]);

  if (!isWebClient() || !conn.disconnected) return null;

  const title = conn.reconnecting ? "Reconnecting to desktop…" : "Desktop not connected";
  const subtitle =
    conn.reason ||
    (conn.desktopName
      ? `${conn.desktopName} is offline. Reconnect when it's back or connect with another device.`
      : "Your desktop isn't reachable right now. Reconnect or connect with another device.");

  // If dismissed while still offline, show a compact pill above the bottom footer (never on top).
  if (dismissed) {
    return (
      <div
        data-mobile-disconnect-footer-pill="true"
        className="pointer-events-none fixed inset-x-3 bottom-[calc(72px+env(safe-area-inset-bottom))] z-35 flex justify-center"
      >
        <button
          type="button"
          onClick={() => setDismissed(false)}
          className="pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border border-amber-400/35 bg-surface/95 px-3.5 py-2 text-[12px] font-medium text-content shadow-xl backdrop-blur-md transition hover:border-amber-400/60"
        >
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
          <span className="truncate">Desktop disconnected · Tap to reconnect</span>
        </button>
      </div>
    );
  }

  return (
    <div
      data-mobile-disconnect-popup="true"
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="w-full max-w-sm rounded-2xl border border-stroke/70 bg-surface p-5 text-content shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-amber-500/15 text-amber-400">
              <Monitor className="size-4" />
            </span>
            <h2 className="text-[15px] font-semibold text-content">{title}</h2>
          </div>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss disconnect dialog"
            className="grid size-7 shrink-0 place-items-center rounded-md text-content/55 transition hover:bg-content/10 hover:text-content"
          >
            <X className="size-4" />
          </button>
        </div>

        <p className="mt-3 text-[12.5px] leading-relaxed text-content/70">{subtitle}</p>

        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            data-mobile-connect-other="true"
            onClick={() => void connectOtherDevice()}
            className="inline-flex items-center justify-center rounded-xl border border-stroke bg-content/[0.04] px-3.5 py-2 text-[12.5px] font-medium text-content transition hover:bg-content/10"
          >
            Connect other device
          </button>
          <button
            type="button"
            data-mobile-reconnect="true"
            onClick={() => reconnectDesktop()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-[12.5px] font-semibold text-white transition hover:opacity-90"
          >
            <RefreshCw className={`size-3.5 ${conn.reconnecting ? "animate-spin" : ""}`} />
            <span>{conn.reconnecting ? "Reconnecting…" : "Reconnect"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
