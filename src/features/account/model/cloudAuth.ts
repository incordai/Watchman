// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CLOUD_API, CLOUD_MEMORY_PLAN, CLOUD_WEB } from "../../../config/engineApi";
import { record } from "../../memory/model/memoryEngine";
import { saveEmbedApiConfig } from "./accountEngine";
import { memoryServer, onMemoryServerChange } from "./memoryServer";

/*
 * Signing in to the Incord cloud account, and the calls made as that account.
 * Ported from the Incord dashboard's `oauth.ts`: OAuth 2.1, a public client
 * with PKCE (S256), registered on the fly, and a loopback redirect caught by
 * the shell (`src-tauri/src/oauth_loopback.rs`) because the webview's own
 * origin is not a redirect the authorization server accepts.
 *
 * The session itself never enters this window: the shell keeps it in the OS
 * credential store, exchanges the sign-in code, renews it and makes every
 * signed-in call (`src-tauri/src/cloud_session.rs`), so a script running here
 * can neither read the token nor send it anywhere. The session is bound to
 * the gateway that issued it: pointing Watchman at another gateway (Settings ›
 * Account › Memory server, `memoryServer.ts`) reads as signed out rather than
 * presenting a token that gateway never issued.
 */

/** Where an older Watchman kept the session; moved to the shell once, then deleted. */
const LEGACY_SESSION_KEY = "watchman.cloud.session";

/** The shell says so whenever this machine signs in or out, in any window. */
const CHANGED_EVENT = "cloud-session-changed";

/** The redirect is waited on for at most this long; the shell gives up at the same bound. */
const SIGN_IN_TIMEOUT_MS = 300_000;

const SCOPE = "memory.read memory.write";

export class CloudError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = "CloudError";
  }
}

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/* ── The sign-in on this machine ─────────────────────────────────────────── */

const listeners = new Set<() => void>();
/** What the shell last said; false until it has answered. */
let signedIn = false;
let watching: Promise<void> | null = null;
/** Gateways for which the free Manthan embeddings key has already been synced this session. */
const provisionedGateways = new Set<string>();

function setSignedIn(next: boolean) {
  if (next === signedIn) return;
  signedIn = next;
  if (!next) provisionedGateways.clear();
  for (const listener of listeners) listener();
}

/** Asks the shell again whether this machine is signed in to the gateway Watchman points at. */
export async function refreshCloudSignedIn(): Promise<boolean> {
  const gateway = memoryServer().gateway;
  const status = record(await invoke("cloud_session_status", { base: gateway }));
  // An answer about a server no longer chosen says nothing about this one.
  if (memoryServer().gateway === gateway) setSignedIn(status.signedIn === true);
  return signedIn;
}

function ensureManthanEmbedKeyOnce(gateway: string) {
  if (provisionedGateways.has(gateway)) return;
  provisionedGateways.add(gateway);
  void provisionFreeManthanEmbedKey().catch(() => {
    provisionedGateways.delete(gateway);
  });
}

/**
 * Auto-provisions (idempotently) this account's free Manthan embeddings key on
 * the cloud gateway (`POST /v1/me/manthan-key`) and hands it to the local memory
 * engine so free remote backfill embeddings are ready without touching LLM credits.
 */
export async function provisionFreeManthanEmbedKey(): Promise<{
  endpoint: string;
  model: string;
  free: boolean;
} | null> {
  const gateway = memoryServer().gateway;
  const body = await cloudCall(CLOUD_API.me.manthanKey, { method: "POST" });
  const rawKey = str(body.raw_key);
  if (!rawKey) return null;
  const endpoint = str(body.endpoint) || `${gateway}/v1/embeddings`;
  const apiBase = endpoint.replace(/\/v1\/embeddings\/?$/, "");
  await saveEmbedApiConfig(apiBase, rawKey, "api");
  return {
    endpoint,
    model: str(body.model) || "incord-embed",
    free: body.free !== false,
  };
}

/**
 * Hands a session an older Watchman kept in this window's storage to the
 * shell, then deletes it here. If the shell cannot take it (no credential
 * store), the copy stays until it can.
 */
export async function moveLegacySession(store: Storage | null = localStorageOrNull()): Promise<void> {
  const raw = store?.getItem(LEGACY_SESSION_KEY);
  if (!raw) return;
  await invoke("cloud_session_import", { raw });
  store?.removeItem(LEGACY_SESSION_KEY);
}

function localStorageOrNull(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Starts following the sign-in, once: the old copy moved, then every change
 * the shell announces and every change of server.
 */
function follow(): Promise<void> {
  watching ??= (async () => {
    await moveLegacySession().catch(() => undefined);
    await listen(CHANGED_EVENT, () => {
      void refreshCloudSignedIn()
        .then((ok) => {
          if (ok) ensureManthanEmbedKeyOnce(memoryServer().gateway);
        })
        .catch(() => undefined);
    }).catch(() => undefined);
    onMemoryServerChange(() => {
      // Until the shell answers for the new server, nothing signed in is claimed.
      setSignedIn(false);
      void refreshCloudSignedIn()
        .then((ok) => {
          if (ok) ensureManthanEmbedKeyOnce(memoryServer().gateway);
        })
        .catch(() => undefined);
    });
    const ok = await refreshCloudSignedIn().catch(() => false);
    if (ok) ensureManthanEmbedKeyOnce(memoryServer().gateway);
  })();
  return watching;
}

/** Called whenever this machine signs in or out. Returns the unsubscribe. */
export function onCloudSessionChange(listener: () => void): () => void {
  listeners.add(listener);
  void follow();
  return () => listeners.delete(listener);
}

/** Whether this machine is signed in, as the shell last said. */
export const isCloudSignedIn = () => signedIn;

/** Forgets the sign-in on this machine. */
export async function signOutCloud(): Promise<void> {
  await invoke("cloud_sign_out");
  setSignedIn(false);
}

/* ── Talking to the gateway ──────────────────────────────────────────────── */

/** The gateway's own reason, from `{error}`, `{error: {message}}` or `{message}`. */
export function cloudErrorText(body: unknown, status: number): string {
  const b = record(body);
  const said = str(b.error_description) || str(b.error) || str(record(b.error).message) || str(b.message);
  return said || `Incord cloud answered ${status}`;
}

/** A shell command's refusal, which arrives as its message string. */
const shellReason = (reason: unknown) => (typeof reason === "string" ? reason : String(reason));

/**
 * A signed-in call to the gateway, made by the shell with the token this
 * window never sees. A refused sign-in ends the session.
 */
export async function cloudCall(
  path: string,
  init?: { method?: string; json?: unknown },
): Promise<Record<string, unknown>> {
  const { json, method } = init ?? {};
  const reply = record(
    await invoke("cloud_call", {
      base: memoryServer().gateway,
      path,
      method: method ?? null,
      body: json === undefined ? null : json,
    }),
  );
  const status = num(reply.status) ?? 0;
  if (reply.signedOut === true) {
    setSignedIn(false);
    throw new CloudError(
      reply.wasSignedIn === true
        ? "Your Incord sign-in has ended. Sign in again."
        : "Sign in to your Incord account first.",
      401,
    );
  }
  if (status < 200 || status >= 300) throw new CloudError(cloudErrorText(reply.body, status), status);
  return record(reply.body);
}

/* ── Signing in ──────────────────────────────────────────────────────────── */

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(40)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

/** Only an https address (or loopback, for a local gateway) is opened in the browser or called. */
export function isSafeEndpoint(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
  } catch {
    return false;
  }
}

export function authorizeUrl(
  endpoint: string,
  p: { clientId: string; redirectUri: string; challenge: string; state: string; resource: string },
): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
    state: p.state,
    scope: SCOPE,
    resource: p.resource,
  });
  return `${endpoint}${endpoint.includes("?") ? "&" : "?"}${query.toString()}`;
}

/** What the shell caught on the loopback port (`oauth_loopback.rs` `Callback`). */
interface LoopbackCallback {
  port: number;
  query: string | null;
  error: string | null;
}

/** The code from a redirect's query, or why it can't be used. */
export function readCallback(query: string, expectedState: string): { code: string } | { error: string } {
  const q = new URLSearchParams(query);
  const denied = q.get("error");
  if (denied) return { error: `The sign-in was not approved (${q.get("error_description") || denied}).` };
  const code = q.get("code");
  const state = q.get("state");
  if (!code || !state) return { error: "The sign-in came back without an authorization code." };
  if (state !== expectedState) return { error: "The sign-in did not match this attempt, so it was discarded." };
  return { code };
}

/**
 * Signs this machine in: opens the Incord consent page in the system browser
 * and waits for it to come back. Resolves once signed in; rejects with the
 * reason otherwise. `signal` cancels the wait.
 */
export async function signInCloud(signal?: AbortSignal): Promise<void> {
  // The server is read once: a sign-in finishes against the server it began with.
  const server = memoryServer();
  const base = server.gateway;
  // The shell fetches it: the window's content policy reaches only the built-in gateway.
  let meta: Record<string, unknown>;
  try {
    meta = record(await invoke("cloud_oauth_metadata", { base, path: CLOUD_API.oauth.metadata }));
  } catch (reason) {
    throw new CloudError(`${base} did not answer with its sign-in details (${shellReason(reason)}).`);
  }
  const authorizeEndpoint = str(meta.authorization_endpoint);
  if (!authorizeEndpoint) throw new CloudError(`${base} did not answer with its sign-in details.`);
  if (!isSafeEndpoint(authorizeEndpoint)) throw new CloudError("The sign-in page address is not https, so it was not opened.");

  // Bound and listened to BEFORE the browser opens: its port is part of the
  // redirect registered below, and a fast redirect must not arrive unheard.
  // A server without a website leaves the browser on the shell's own page.
  const port = await invoke<number>("cloud_oauth_listen", {
    returnTo: server.web ? `${server.web}${CLOUD_WEB.dashboard}` : null,
  });
  const redirectUri = `http://localhost:${port}/`;
  // Settles once: the redirect the shell caught, or why the wait ended without one.
  let settle: (outcome: LoopbackCallback | { gaveUp: string }) => void = () => {};
  const arrived = new Promise<LoopbackCallback | { gaveUp: string }>((resolve) => {
    settle = resolve;
  });
  const stop = await listen<LoopbackCallback>("cloud-oauth-callback", (event) => {
    if (event.payload.port === port) settle(event.payload);
  });
  const timer = setTimeout(() => settle({ gaveUp: "The sign-in timed out. Try again." }), SIGN_IN_TIMEOUT_MS);
  const cancel = () => settle({ gaveUp: "Sign-in cancelled." });
  signal?.addEventListener("abort", cancel);
  // A closed browser tab tells nothing to anyone. What can be seen is the user
  // coming back to Watchman: once the browser has taken focus and Watchman has
  // it again, a redirect that has not arrived within the grace is not coming.
  const stopWatchingReturn = await watchForReturn(() =>
    settle({ gaveUp: ABANDONED }),
  );

  try {
    const registration = str(meta.registration_endpoint) || `${base}${CLOUD_API.oauth.register}`;
    if (!isSafeEndpoint(registration)) throw new CloudError("The sign-in registration address is not https.");
    let reg: Record<string, unknown>;
    try {
      reg = record(await invoke("cloud_oauth_register", { endpoint: registration, redirectUri }));
    } catch (reason) {
      throw new CloudError(`Watchman could not register to sign in: ${shellReason(reason)}`);
    }
    const clientId = str(record(reg.body).client_id);
    if (!clientId) {
      throw new CloudError(`Watchman could not register to sign in: ${cloudErrorText(reg.body, num(reg.status) ?? 0)}`);
    }

    const { verifier, challenge } = await pkce();
    const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
    await openUrl(
      authorizeUrl(authorizeEndpoint, {
        clientId,
        redirectUri,
        challenge,
        state,
        resource: str(meta.resource) || `${base}${CLOUD_API.oauth.resource}`,
      }),
    );

    const outcome = await arrived;
    if ("gaveUp" in outcome) {
      // Close the port, so a consent approved later in a stale tab reaches nothing.
      await invoke("cloud_oauth_cancel", { port }).catch(() => undefined);
      throw new CloudError(outcome.gaveUp);
    }
    if (!outcome.query) throw new CloudError(outcome.error || "The sign-in did not come back.");
    const read = readCallback(outcome.query, state);
    if ("error" in read) throw new CloudError(read.error);

    // The shell exchanges the code and keeps the session; the tokens never come back here.
    try {
      await invoke("cloud_sign_in_finish", {
        base,
        code: read.code,
        redirectUri,
        clientId,
        codeVerifier: verifier,
      });
    } catch (reason) {
      throw new CloudError(shellReason(reason));
    }
    setSignedIn(true);
    ensureManthanEmbedKeyOnce(base);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    stopWatchingReturn();
    stop();
  }
}

export const ABANDONED =
  "The sign-in wasn't finished: the browser page was closed, or you came back before approving. Press Sign in to try again.";

/** How long after coming back to Watchman a redirect still counts as on its way. */
export const RETURN_GRACE_MS = 3_000;

/**
 * Calls `onReturn` when the user comes back to Watchman from the browser and
 * no sign-in follows within `RETURN_GRACE_MS`. Coming back counts only after
 * Watchman lost focus first, so the browser opening in the background (focus
 * never left) is not mistaken for a return. Returns the unsubscribe.
 */
export async function watchForReturn(onReturn: () => void): Promise<() => void> {
  let left = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  const stop = await getCurrentWindow().onFocusChanged(({ payload: focused }) => {
    clearTimeout(grace);
    if (!focused) {
      left = true;
      return;
    }
    if (left) grace = setTimeout(onReturn, RETURN_GRACE_MS);
  });
  return () => {
    clearTimeout(grace);
    stop();
  };
}

/* ── The account ─────────────────────────────────────────────────────────── */

export interface CloudOverview {
  email: string;
  tier: string;
  subscriptions: { service: string; tier: string; status: string }[];
}

export function parseOverview(body: unknown): CloudOverview {
  const b = record(body);
  const user = record(b.user);
  return {
    email: str(user.email),
    tier: str(user.tier),
    subscriptions: (Array.isArray(b.subscriptions) ? b.subscriptions : [])
      .map((raw) => {
        const s = record(raw);
        return { service: str(s.service), tier: str(s.tier), status: str(s.status) };
      })
      .filter((s) => s.service),
  };
}

export const fetchCloudOverview = async () => parseOverview(await cloudCall(CLOUD_API.me.overview));

/**
 * Whether the account has the plan cloud memory needs, by the gateway's own
 * test: the memory service, active, with a tier (`subscribe.rs` ensure_current).
 */
export const hasMemoryPlan = (overview: CloudOverview) =>
  overview.subscriptions.some(
    (s) => s.service === CLOUD_MEMORY_PLAN.service && s.status === CLOUD_MEMORY_PLAN.activeStatus && s.tier !== "",
  );

/* ── API keys ────────────────────────────────────────────────────────────── */

/** What a key can be made for (`server/src/auth/service.rs` `Service::parse`): Manthan only. */
export const KEY_SERVICES = [
  { value: "llm", label: "Manthan" },
] as const;

export type KeyService = (typeof KEY_SERVICES)[number]["value"];

/** The gateway's own limit on a key's name. */
export const MAX_KEY_NAME = 80;

export interface CloudKey {
  id: string;
  name: string;
  /** Seconds. */
  createdAt: number | null;
  lastUsedAt: number | null;
  active: boolean;
}

export interface CloudKeyList {
  keys: CloudKey[];
  activeCount: number;
  /** Null when the gateway does not say. */
  max: number | null;
}

export function parseKeys(body: unknown): CloudKeyList {
  const b = record(body);
  const keys = (Array.isArray(b.data) ? b.data : [])
    .map((raw) => {
      const k = record(raw);
      return {
        id: str(k.id),
        name: str(k.name),
        createdAt: num(k.created_at),
        lastUsedAt: num(k.last_used_at),
        active: k.is_active !== false,
      };
    })
    .filter((k) => k.id);
  return {
    keys,
    activeCount: num(b.key_count_active) ?? keys.filter((k) => k.active).length,
    max: num(b.key_count_max),
  };
}

export const fetchCloudKeys = async () => parseKeys(await cloudCall(CLOUD_API.keys.list));

/** The account already has as many active keys as its plan allows; the gateway refuses another. */
export const keyLimitReached = (list: CloudKeyList | null) =>
  list?.max != null && list.activeCount >= list.max;

/** A key name the gateway will take, or why not. */
export function keyNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Give the key a name.";
  if (trimmed.length > MAX_KEY_NAME) return `A key name is at most ${MAX_KEY_NAME} characters.`;
  return null;
}

/** Creates a key. The secret comes back only here, once. */
export async function createCloudKey(name: string, service: string = "llm"): Promise<{ id: string; name: string; secret: string }> {
  const body = await cloudCall(CLOUD_API.keys.create, { json: { name: name.trim(), service } });
  const secret = str(body.raw_key);
  if (!secret) throw new CloudError("The key was made, but its secret was not returned.");
  return { id: str(body.id), name: str(body.name) || name.trim(), secret };
}

export const revokeCloudKey = (id: string) => cloudCall(CLOUD_API.keys.revoke(id), { method: "DELETE" });
