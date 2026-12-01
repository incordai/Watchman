// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { SocialSite } from "./connectors";

export type { SocialSite };

/*
 * The log-in windows for social & web connectors (`src-tauri/src/social_login.rs`).
 * Each connection has its own isolated browser profile, named by `profile`;
 * the session lives on this machine (using Chrome/Brave/Edge/Chromium or
 * Watchman's built-in WebView) and its cookies are persisted in the OS
 * credential store like API keys so app updates never wipe them.
 */

export type LoginBrowserOption = {
  id: string;
  label: string;
  available: boolean;
  executable?: string | null;
};

export const LOGIN_BROWSER_STORAGE_KEY = "watchman.socialLoginBrowser.v1";

const FALLBACK_LOGIN_BROWSERS: readonly LoginBrowserOption[] = [
  { id: "builtin", label: "Watchman Built-in WebView", available: true },
];

/** A profile id the Rust side accepts: a-z, 0-9 and -, at most 64. */
export function socialProfileId(ownerId: string, site: SocialSite, nonce: string): string {
  const safe = (text: string) => text.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${safe(ownerId)}-${safe(site)}-${safe(nonce)}`.slice(0, 64).replace(/-+$/, "");
}

/** Lists login browsers available on this machine, falling back to Built-in WebView. */
export async function listLoginBrowsers(): Promise<LoginBrowserOption[]> {
  try {
    const browsers = await invoke<LoginBrowserOption[]>("social_login_browsers");
    if (Array.isArray(browsers) && browsers.length > 0) {
      return browsers;
    }
  } catch {
    // Older backend or non-Tauri test environment.
  }
  return FALLBACK_LOGIN_BROWSERS.map((opt) => ({ ...opt }));
}

export function preferredLoginBrowser(): string {
  try {
    const saved = globalThis.localStorage?.getItem(LOGIN_BROWSER_STORAGE_KEY)?.trim();
    if (saved) return saved;
  } catch {
    // Storage unavailable.
  }
  return "auto";
}

export function setPreferredLoginBrowser(id: string): void {
  try {
    const next = id.trim() || "auto";
    globalThis.localStorage?.setItem(LOGIN_BROWSER_STORAGE_KEY, next);
  } catch {
    // Storage unavailable.
  }
}

export const openSocialLogin = (site: SocialSite, profile: string, browser?: string) =>
  invoke<string | void>("social_login_open", browser ? { site, profile, browser } : { site, profile });

export const socialLoginSignedIn = (site: SocialSite, profile: string) =>
  invoke<boolean>("social_login_status", { site, profile });

export const closeSocialLogin = (site: SocialSite, profile: string) =>
  invoke<void>("social_login_close", { site, profile });

/** Removes the saved session, when its connection is removed. */
export const forgetSocialLogin = (site: SocialSite, profile: string) =>
  invoke<void>("social_login_forget", { site, profile });
