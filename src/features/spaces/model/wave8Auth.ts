// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { cloudCall, isSafeEndpoint } from "../../account/model/cloudAuth";
import { inagentHttp } from "../../chat/model/inagentClient";

/*
 * Wave 8 universal connectors (works identically on Windows, macOS, Linux & Cloud):
 *
 * 1. Google (Gmail + Calendar) & GitHub OAuth 2.0 + PKCE brokered by Incord Cloud:
 *    - Binds Watchman's RFC 8252 loopback server (`oauth_loopback.rs`) at
 *      `http://127.0.0.1:<port>/callback`.
 *    - Calls `GET /api/oauth/{provider}/start?return_to=http://127.0.0.1:<port>/callback&format=json`
 *      using Incord's registered Google/GitHub OAuth apps (no user-supplied client secrets).
 *    - After consent redirects back to the local `/callback`, fetches a short-lived access token
 *      from `GET /api/oauth/{provider}/access-token` and pushes it into local `inagent` memory
 *      (`POST /v1/personal/oauth/token`) for Gmail API / IMAP XOAUTH2 / Google Calendar / GitHub.
 *
 * 2. Native pure-Rust WhatsApp Multi-Device (`oxidezap/whatsapp-rust` inside `inagent`):
 *    - Live QR code scanning OR 8-character phone pairing code, persistent SQLite session,
 *      Signal Protocol E2E encryption, zero Chromium popups.
 */

export type CloudOAuthProvider = "gmail" | "calendar" | "github";

export interface OAuthProviderStatus {
  connected: boolean;
  account_label?: string | null;
  expires_at?: number | null;
  scope?: string | null;
}

export interface NativeWhatsAppStatus {
  backend: string;
  running: boolean;
  connected: boolean;
  paired: boolean;
  db_exists: boolean;
  jid?: string | null;
  qr_code?: string | null;
  qr_expires_at?: number | null;
  pairing_code?: string | null;
  pairing_code_expires_at?: number | null;
  last_error?: string | null;
  recent_messages_count: number;
  contacts_count: number;
}

interface LoopbackCallback {
  port: number;
  query: string | null;
  error: string | null;
}

const OAUTH_TIMEOUT_MS = 300_000;

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function asNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Parse the `?oauth=success|error&provider=...&reason=...` query from Incord Cloud's redirect. */
export function parseOAuthLoopbackQuery(
  query: string,
  expectedProvider: CloudOAuthProvider,
): { ok: true } | { ok: false; error: string } {
  const params = new URLSearchParams(query);
  const outcome = params.get("oauth");
  const provider = params.get("provider");
  if (outcome === "error") {
    return { ok: false, error: params.get("reason") || `OAuth failed for ${expectedProvider}.` };
  }
  if (outcome !== "success") {
    return { ok: false, error: `Unexpected OAuth callback for ${expectedProvider}.` };
  }
  if (provider && provider !== expectedProvider) {
    return { ok: false, error: `Callback provider mismatch (${provider} != ${expectedProvider}).` };
  }
  return { ok: true };
}

/**
 * Fetch the short-lived brokered access token from Incord Cloud and hand it directly
 * into local `inagent` memory (`POST /v1/personal/oauth/token`).
 */
export async function syncCloudOAuthTokenToInagent(
  provider: CloudOAuthProvider,
): Promise<{ connected: boolean; accountLabel: string | null }> {
  const res = await cloudCall(`/api/oauth/${encodeURIComponent(provider)}/access-token`);
  if (res.connected !== true) {
    return { connected: false, accountLabel: null };
  }
  const accessToken = asString(res.access_token).trim();
  if (!accessToken) {
    return { connected: false, accountLabel: null };
  }
  const accountLabel = asString(res.account_label).trim() || null;
  const expiresAt = asNumber(res.expires_at) ?? 0;
  const scope = asString(res.scope).trim();

  const push = await inagentHttp("POST", "/v1/personal/oauth/token", {
    provider,
    access_token: accessToken,
    expires_at: expiresAt,
    account_label: accountLabel ?? "",
    scope,
  });
  if (!push.ok) {
    throw new Error(push.error || "Could not pass OAuth token to local Inagent.");
  }
  return { connected: true, accountLabel };
}

/**
 * Run the full Google / GitHub OAuth 2.0 + PKCE handshake via Incord Cloud and
 * catch the callback on Watchman's RFC 8252 Rust loopback `/callback` server.
 */
export async function connectCloudOAuthProvider(
  provider: CloudOAuthProvider,
  signal?: AbortSignal,
): Promise<{ accountLabel: string | null }> {
  const port = await invoke<number>("cloud_oauth_listen", { returnTo: null });
  const callbackUrl = `http://127.0.0.1:${port}/callback`;

  let settle: (outcome: LoopbackCallback | { gaveUp: string }) => void = () => {};
  const arrived = new Promise<LoopbackCallback | { gaveUp: string }>((resolve) => {
    settle = resolve;
  });

  const stopListen = await listen<LoopbackCallback>("cloud-oauth-callback", (event) => {
    if (event.payload.port === port) settle(event.payload);
  });
  const timer = setTimeout(() => settle({ gaveUp: "OAuth sign-in timed out. Try again." }), OAUTH_TIMEOUT_MS);
  const onAbort = () => settle({ gaveUp: "OAuth sign-in cancelled." });
  signal?.addEventListener("abort", onAbort);

  try {
    const startPath = `/api/oauth/${encodeURIComponent(provider)}/start?format=json&return_to=${encodeURIComponent(callbackUrl)}`;
    const start = await cloudCall(startPath);
    const authorizeUrl = asString(start.authorize_url);
    if (!authorizeUrl || !isSafeEndpoint(authorizeUrl)) {
      throw new Error(`Incord Cloud did not return a valid authorize URL for ${provider}.`);
    }
    await openUrl(authorizeUrl);

    const outcome = await arrived;
    if ("gaveUp" in outcome) {
      await invoke("cloud_oauth_cancel", { port }).catch(() => undefined);
      throw new Error(outcome.gaveUp);
    }
    if (!outcome.query) {
      throw new Error(outcome.error || "OAuth callback returned no query string.");
    }
    const parsed = parseOAuthLoopbackQuery(outcome.query, provider);
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }

    const synced = await syncCloudOAuthTokenToInagent(provider);
    if (!synced.connected) {
      throw new Error(`Connected ${provider}, but no access token was available yet.`);
    }
    return { accountLabel: synced.accountLabel };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    stopListen();
  }
}

export async function disconnectCloudOAuthProvider(provider: CloudOAuthProvider): Promise<void> {
  await cloudCall(`/api/oauth/${encodeURIComponent(provider)}/disconnect`, { method: "DELETE" }).catch(() => undefined);
  await inagentHttp("DELETE", `/v1/personal/oauth/token/${encodeURIComponent(provider)}`).catch(() => undefined);
}

export async function fetchOAuthStatuses(): Promise<Record<CloudOAuthProvider, OAuthProviderStatus>> {
  const empty: Record<CloudOAuthProvider, OAuthProviderStatus> = {
    gmail: { connected: false },
    calendar: { connected: false },
    github: { connected: false },
  };
  const res = await inagentHttp("GET", "/v1/personal/oauth/status");
  if (!res.ok) return empty;
  const providers = asRecord(asRecord(res.data).providers);
  for (const key of ["gmail", "calendar", "github"] as const) {
    const row = asRecord(providers[key]);
    empty[key] = {
      connected: row.connected === true,
      account_label: asString(row.account_label) || null,
      expires_at: asNumber(row.expires_at),
      scope: asString(row.scope) || null,
    };
  }
  return empty;
}

/** Sync any already-connected Cloud OAuth tokens down into local `inagent` silently. */
export async function syncAllCloudOAuthTokensToInagent(): Promise<Record<CloudOAuthProvider, OAuthProviderStatus>> {
  for (const provider of ["gmail", "calendar", "github"] as const) {
    await syncCloudOAuthTokenToInagent(provider).catch(() => undefined);
  }
  return fetchOAuthStatuses();
}

// ─── Native whatsapp-rust (inagent /v1/personal/whatsapp/*) ──────────────────

function parseWhatsAppStatus(raw: unknown): NativeWhatsAppStatus | null {
  const w = asRecord(asRecord(raw).whatsapp);
  if (Object.keys(w).length === 0) return null;
  return {
    backend: asString(w.backend) || "whatsapp-rust",
    running: w.running === true,
    connected: w.connected === true,
    paired: w.paired === true,
    db_exists: w.db_exists === true,
    jid: asString(w.jid) || null,
    qr_code: asString(w.qr_code) || null,
    qr_expires_at: asNumber(w.qr_expires_at),
    pairing_code: asString(w.pairing_code) || null,
    pairing_code_expires_at: asNumber(w.pairing_code_expires_at),
    last_error: asString(w.last_error) || null,
    recent_messages_count: asNumber(w.recent_messages_count) ?? 0,
    contacts_count: asNumber(w.contacts_count) ?? 0,
  };
}

export async function fetchNativeWhatsAppStatus(): Promise<NativeWhatsAppStatus | null> {
  const res = await inagentHttp("GET", "/v1/personal/whatsapp/status");
  if (!res.ok) return null;
  return parseWhatsAppStatus(res.data);
}

export async function connectNativeWhatsApp(): Promise<NativeWhatsAppStatus> {
  const res = await inagentHttp("POST", "/v1/personal/whatsapp/connect");
  if (!res.ok) throw new Error(res.error || "Could not start native WhatsApp client.");
  const st = parseWhatsAppStatus(res.data);
  if (!st) throw new Error("Unexpected response from Inagent WhatsApp connect.");
  return st;
}

export async function requestWhatsAppPairCode(phoneNumber: string): Promise<{ code: string; status: NativeWhatsAppStatus | null }> {
  const res = await inagentHttp("POST", "/v1/personal/whatsapp/pair-code", { phone_number: phoneNumber });
  if (!res.ok) throw new Error(res.error || "Could not request WhatsApp pairing code.");
  const data = asRecord(res.data);
  return {
    code: asString(data.code),
    status: parseWhatsAppStatus(res.data),
  };
}

export async function disconnectNativeWhatsApp(unlink: boolean): Promise<NativeWhatsAppStatus | null> {
  const res = await inagentHttp("POST", "/v1/personal/whatsapp/disconnect", { unlink });
  if (!res.ok) throw new Error(res.error || "Could not disconnect WhatsApp.");
  return parseWhatsAppStatus(res.data);
}
