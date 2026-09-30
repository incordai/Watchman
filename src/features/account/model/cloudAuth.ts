import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CLOUD_API, CLOUD_ORIGIN, CLOUD_WEB_ORIGIN } from "../../../config/engineApi";
import { record } from "../../memory/model/memoryEngine";

/*
 * Signing in to the Incord cloud account, and the calls made as that account.
 * Ported from the Incord dashboard's `oauth.ts`: OAuth 2.1, a public client
 * with PKCE (S256), registered on the fly, and a loopback redirect caught by
 * the shell (`src-tauri/src/oauth_loopback.rs`) because the webview's own
 * origin is not a redirect the authorization server accepts.
 *
 * The session is kept on this machine and bound to the gateway that issued
 * it: pointing Watchman at another gateway reads as signed out rather than
 * presenting a token that gateway never issued.
 */

const SESSION_KEY = "watchman.cloud.session";

/** The redirect is waited on for at most this long; the shell gives up at the same bound. */
const SIGN_IN_TIMEOUT_MS = 300_000;

/** Renew slightly early, so a request never leaves with a token that expires in flight. */
const RENEW_SKEW_MS = 60_000;

const SCOPE = "memory.read memory.write";

export interface CloudSession {
  access_token: string;
  refresh_token?: string;
  /** Kept: a refresh needs it, and without it a sign-in lasts only as long as its first token. */
  client_id: string;
  /** The gateway that issued it. */
  base: string;
  /** When the access token expires, in ms. */
  exp: number;
}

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

/* ── The stored session ──────────────────────────────────────────────────── */

const listeners = new Set<() => void>();

/** Called whenever this machine signs in or out. Returns the unsubscribe. */
export function onCloudSessionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The stored session, if it was issued by the gateway Watchman now points at. */
export function cloudSession(): CloudSession | null {
  try {
    const s = record(JSON.parse(storage()?.getItem(SESSION_KEY) ?? "null"));
    if (!str(s.access_token) || !str(s.client_id) || s.base !== CLOUD_ORIGIN) return null;
    return {
      access_token: str(s.access_token),
      refresh_token: str(s.refresh_token) || undefined,
      client_id: str(s.client_id),
      base: CLOUD_ORIGIN,
      exp: num(s.exp) ?? 0,
    };
  } catch {
    return null;
  }
}

function saveSession(session: CloudSession | null) {
  const store = storage();
  if (session) store?.setItem(SESSION_KEY, JSON.stringify(session));
  else store?.removeItem(SESSION_KEY);
  for (const listener of listeners) listener();
}

/** Forgets the sign-in on this machine. */
export const signOutCloud = () => saveSession(null);

/** A token response as a session, or null when it carries no access token. */
export function sessionFromToken(
  body: unknown,
  clientId: string,
  now: number,
  previousRefresh?: string,
): CloudSession | null {
  const b = record(body);
  const access = str(b.access_token);
  if (!access) return null;
  return {
    access_token: access,
    // The server rotates the refresh token on use: keep the new one, or the
    // next renewal presents one already spent.
    refresh_token: str(b.refresh_token) || previousRefresh,
    client_id: clientId,
    base: CLOUD_ORIGIN,
    exp: now + (num(b.expires_in) ?? 3600) * 1000,
  };
}

/* ── Talking to the gateway ──────────────────────────────────────────────── */

/** The gateway's own reason, from `{error}`, `{error: {message}}` or `{message}`. */
export function cloudErrorText(body: unknown, status: number): string {
  const b = record(body);
  const said = str(b.error_description) || str(b.error) || str(record(b.error).message) || str(b.message);
  return said || `Incord cloud answered ${status}`;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

async function tokenRequest(form: Record<string, string>): Promise<{ ok: boolean; status: number; body: unknown }> {
  const response = await fetch(`${CLOUD_ORIGIN}${CLOUD_API.oauth.token}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  return { ok: response.ok, status: response.status, body: await readJson(response) };
}

/** One renewal at a time: the refresh token rotates on use, so a second concurrent one would be refused. */
let renewing: Promise<CloudSession | null> | null = null;

async function renew(session: CloudSession): Promise<CloudSession | null> {
  let answer: Awaited<ReturnType<typeof tokenRequest>>;
  try {
    answer = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: session.refresh_token!,
      client_id: session.client_id,
    });
  } catch {
    // Offline is not signed out: keep the session for when the network returns.
    return null;
  }
  const next = answer.ok ? sessionFromToken(answer.body, session.client_id, Date.now(), session.refresh_token) : null;
  saveSession(next);
  return next;
}

/** A usable access token, renewed first if it has aged out; null when signed out. */
export async function validAccessToken(): Promise<string | null> {
  const session = cloudSession();
  if (!session) return null;
  if (Date.now() < session.exp - RENEW_SKEW_MS) return session.access_token;
  if (!session.refresh_token) {
    // Nothing to renew with: a token the server refuses is worse than none.
    saveSession(null);
    return null;
  }
  renewing ??= renew(session).finally(() => {
    renewing = null;
  });
  return (await renewing)?.access_token ?? null;
}

/** A signed-in call to the gateway. A refused sign-in ends the session here. */
export async function cloudCall(
  path: string,
  init?: { method?: string; json?: unknown },
): Promise<Record<string, unknown>> {
  const token = await validAccessToken();
  if (!token) throw new CloudError("Sign in to your Incord account first.", 401);
  const { json, method } = init ?? {};
  const response = await fetch(`${CLOUD_ORIGIN}${path}`, {
    method: method ?? (json === undefined ? "GET" : "POST"),
    headers: {
      authorization: `Bearer ${token}`,
      ...(json === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  });
  const body = await readJson(response);
  if (response.status === 401) {
    saveSession(null);
    throw new CloudError("Your Incord sign-in has ended. Sign in again.", 401);
  }
  if (!response.ok) throw new CloudError(cloudErrorText(body, response.status), response.status);
  return record(body);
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
  const meta = record(
    await fetch(`${CLOUD_ORIGIN}${CLOUD_API.oauth.metadata}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  );
  const authorizeEndpoint = str(meta.authorization_endpoint);
  if (!authorizeEndpoint) throw new CloudError(`${CLOUD_ORIGIN} did not answer with its sign-in details.`);
  if (!isSafeEndpoint(authorizeEndpoint)) throw new CloudError("The sign-in page address is not https, so it was not opened.");

  // Bound and listened to BEFORE the browser opens: its port is part of the
  // redirect registered below, and a fast redirect must not arrive unheard.
  const port = await invoke<number>("cloud_oauth_listen", { returnTo: `${CLOUD_WEB_ORIGIN}/dashboard/` });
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
    const registration = str(meta.registration_endpoint) || `${CLOUD_ORIGIN}${CLOUD_API.oauth.register}`;
    if (!isSafeEndpoint(registration)) throw new CloudError("The sign-in registration address is not https.");
    const reg = await fetch(registration, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirectUri], client_name: "Watchman" }),
    });
    const regBody = await readJson(reg);
    const clientId = str(record(regBody).client_id);
    if (!clientId) throw new CloudError(`Watchman could not register to sign in: ${cloudErrorText(regBody, reg.status)}`);

    const { verifier, challenge } = await pkce();
    const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
    await openUrl(
      authorizeUrl(authorizeEndpoint, {
        clientId,
        redirectUri,
        challenge,
        state,
        resource: str(meta.resource) || `${CLOUD_ORIGIN}${CLOUD_API.oauth.resource}`,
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

    const answer = await tokenRequest({
      grant_type: "authorization_code",
      code: read.code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    });
    const session = answer.ok ? sessionFromToken(answer.body, clientId, Date.now()) : null;
    if (!session) throw new CloudError(`The sign-in was refused: ${cloudErrorText(answer.body, answer.status)}`);
    saveSession(session);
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

/* ── API keys ────────────────────────────────────────────────────────────── */

/** What a key can be made for (`server/src/auth/service.rs` `Service::parse`). */
export const KEY_SERVICES = [
  { value: "memory", label: "Memory" },
  { value: "llm", label: "LLM" },
  { value: "agents", label: "Agents" },
  { value: "brain", label: "Brain" },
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

/** A key name the gateway will take, or why not. */
export function keyNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Give the key a name.";
  if (trimmed.length > MAX_KEY_NAME) return `A key name is at most ${MAX_KEY_NAME} characters.`;
  return null;
}

/** Creates a key. The secret comes back only here, once. */
export async function createCloudKey(name: string, service: KeyService): Promise<{ id: string; name: string; secret: string }> {
  const body = await cloudCall(CLOUD_API.keys.create, { json: { name: name.trim(), service } });
  const secret = str(body.raw_key);
  if (!secret) throw new CloudError("The key was made, but its secret was not returned.");
  return { id: str(body.id), name: str(body.name) || name.trim(), secret };
}

export const revokeCloudKey = (id: string) => cloudCall(CLOUD_API.keys.revoke(id), { method: "DELETE" });
