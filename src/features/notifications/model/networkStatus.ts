// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import {
  clearError,
  OFFLINE_NOTICE_KEY,
  reasonText,
  reportError,
  reportOfflineError,
} from "./errorNotices";

/**
 * Shared offline / network-error detector & single-popup coordinator.
 *
 * Owner rule:
 *   - Errors NEVER fill up page UI with log lines — every error goes to the common
 *     notification stack (`ErrorToasts`).
 *   - When the internet is out, pages show ONLY a compact offline icon/badge ("No net")
 *     and Watchman shows ONE deduplicated "No internet connection" popup notification
 *     instead of flooding the UI with error text.
 */

const LOCAL_LOOPBACK_RE = /\b(?:127\.0\.0\.1|localhost|::1)\b/i;

const NETWORK_ERROR_RE =
  /error\s+sending\s+request\s+for\s+url|dns\s+error|failed\s+to\s+lookup\s+address|nodename\s+nor\s+servname|name\s+or\s+service\s+not\s+known|getaddrinfo|\benotfound\b|\beai_again\b|network\s+is\s+unreachable|no\s+route\s+to\s+host|\benetunreach\b|\behostunreach\b|err_internet_disconnected|err_name_not_resolved|err_network_changed|err_connection_timed_out|err_connection_reset|\beconnreset\b|\betimedout\b|socket\s+hang\s+up|failed\s+to\s+fetch|networkerror|network\s+error|no\s+internet|you(?:'re|\s+are)\s+offline|internet\s+connection\s+appears\s+to\s+be\s+offline|could\s+not\s+resolve\s+host|connection\s+timed\s+out|tls\s+handshake/i;

const TECHNICAL_LOG_LINE_RE =
  /https?:\/\/|error\s+sending\s+request|dns\s+error|caused\s+by:|stack\s+trace|\berrno\b|exit\s+code|\{"|\[object\s+/i;

let reportedOffline = false;
const listeners = new Set<() => void>();
let listenersInstalled = false;

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

export function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** True when `text` looks like an internet / DNS / transport outage (never local loopback). */
export function isNetworkErrorText(text: string | null | undefined): boolean {
  const clean = (text ?? "").trim();
  if (!clean) return false;
  if (LOCAL_LOOPBACK_RE.test(clean) && !/no\s+internet|err_internet_disconnected/i.test(clean)) {
    return false;
  }
  return NETWORK_ERROR_RE.test(clean);
}

/** True when `reason` is caused by missing internet or browser offline state. */
export function isOfflineError(reason: unknown): boolean {
  if (isBrowserOffline()) return true;
  if (reason == null) return false;
  const text = typeof reason === "string" ? reason : reasonText(reason);
  return isNetworkErrorText(text);
}

/** True when an error string is a long/raw technical log line that must never be printed inline in UI. */
export function isTechnicalLogLine(text: string | null | undefined): boolean {
  const clean = (text ?? "").trim();
  if (!clean) return false;
  return clean.length > 56 || clean.includes("\n") || TECHNICAL_LOG_LINE_RE.test(clean);
}

/** Reports ONE deduplicated "No internet connection" popup in the common notification stack. */
export function reportOfflineOnce(detail?: string): void {
  if (!reportedOffline) {
    reportedOffline = true;
    notifyListeners();
  }
  reportOfflineError(detail);
}

/** Clears the shared offline state & popup once internet connectivity returns. */
export function clearOfflineNotice(): void {
  const wasOffline = reportedOffline;
  reportedOffline = false;
  clearError(OFFLINE_NOTICE_KEY);
  if (wasOffline) notifyListeners();
}

export function isNetworkOfflineSnapshot(): boolean {
  return isBrowserOffline() || reportedOffline;
}

export function subscribeNetworkOffline(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Live React hook: true when the browser is offline or recent remote requests hit a network outage. */
export function useNetworkOffline(): boolean {
  return useSyncExternalStore(
    subscribeNetworkOffline,
    isNetworkOfflineSnapshot,
    () => false,
  );
}

/** Installs global browser `offline` / `online` listeners once (mounted by `ErrorToasts`). */
export function installNetworkStatusListeners(): () => void {
  if (typeof window === "undefined" || listenersInstalled) return () => {};
  listenersInstalled = true;
  const onOffline = () => reportOfflineOnce();
  const onOnline = () => clearOfflineNotice();
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);
  if (isBrowserOffline()) reportOfflineOnce();
  return () => {
    listenersInstalled = false;
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
  };
}

/**
 * Routes any page/component error to Watchman's common notification center instead of
 * rendering raw error text inside the UI:
 *   - Network / offline failures coalesce into ONE "No internet connection" popup.
 *   - Other failures go to `ErrorToasts` under `key` (technical details hidden behind "Show details").
 *   - Clears automatically when `error` becomes null/empty.
 */
export function useReportInlineError(
  key: string,
  title: string,
  error: string | null | undefined,
  plainSay?: string,
): void {
  useEffect(() => {
    const clean = error?.trim() ?? "";
    if (!clean) {
      clearError(key);
      return;
    }
    if (isOfflineError(clean)) {
      clearError(key);
      reportOfflineOnce(clean);
      return;
    }
    const say = plainSay ?? (isTechnicalLogLine(clean) ? undefined : clean);
    reportError(key, title, say ? { say, details: clean } : clean);
  }, [key, title, error, plainSay]);
}

/** For tests only: reset cached offline flag. */
export function resetNetworkStatusForTests(): void {
  reportedOffline = false;
  notifyListeners();
}
