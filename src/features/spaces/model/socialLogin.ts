// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { SocialSite } from "./connectors";

export type { SocialSite };

/*
 * The log-in windows for X and LinkedIn (`src-tauri/src/social_login.rs`).
 * Each connection has its own browser profile, named by `profile`; the session
 * lives there on this machine and is never read out — only whether it is
 * signed in.
 */

/** A profile id the Rust side accepts: a-z, 0-9 and -, at most 64. */
export function socialProfileId(ownerId: string, site: SocialSite, nonce: string): string {
  const safe = (text: string) => text.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${safe(ownerId)}-${safe(site)}-${safe(nonce)}`.slice(0, 64).replace(/-+$/, "");
}

export const openSocialLogin = (site: SocialSite, profile: string) =>
  invoke<void>("social_login_open", { site, profile });

export const socialLoginSignedIn = (site: SocialSite, profile: string) =>
  invoke<boolean>("social_login_status", { site, profile });

export const closeSocialLogin = (site: SocialSite, profile: string) =>
  invoke<void>("social_login_close", { site, profile });

/** Removes the saved session, when its connection is removed. */
export const forgetSocialLogin = (site: SocialSite, profile: string) =>
  invoke<void>("social_login_forget", { site, profile });
