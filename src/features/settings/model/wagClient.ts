// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Open-standard Workload Authorization Grant (WAG) client for Watchman.
 *
 * Talks to the embedded local memory engine (`inmem`) to:
 * - read public Ed25519 JWKS (`/.well-known/jwks.json`) & OIDC discovery
 * - rotate signing keys with zero-downtime grace window
 * - mint short-lived, cryptographically signed per-agent WAGs (zero shared keys)
 * - verify WAGs, exchange them locally (`POST /oauth/token`) or against external
 *   IdPs (Okta, Auth0, Microsoft Entra ID, Keycloak, Cloudflare Access, custom MCP)
 * - revoke grants immediately on worker exit/cleanup or owner click
 */

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API, ENGINE_ORIGIN } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";

export interface PublicJwk {
  kty: string;
  crv: string;
  alg: string;
  use: string;
  kid: string;
  x: string;
}

export interface WagKeySummary {
  kid: string;
  active: boolean;
  created_ms: number;
  retired_ms: number | null;
  alg: string;
  crv: string;
}

export interface WagActor {
  sub: string;
  run_id?: string;
  task_id?: string;
}

export interface WagWorkload {
  agent_id: string;
  role: string;
  provider?: string;
  model?: string;
  project?: string;
  host_id?: string;
}

export interface WagClaims {
  iss: string;
  sub: string;
  aud: string;
  jti: string;
  iat: number;
  nbf: number;
  exp: number;
  scope: string;
  act?: WagActor;
  workload: WagWorkload;
}

export interface IssuedWag {
  wag_token: string;
  token_type: string;
  kid: string;
  jti: string;
  issuer: string;
  subject: string;
  audience: string;
  scopes: string[];
  expires_in: number;
  expires_at_ms: number;
  claims: WagClaims;
}

export interface WagGrantRecord {
  jti: string;
  kid: string;
  sub: string;
  agent_id: string;
  role: string;
  issuer: string;
  audience: string;
  scopes: string[];
  act?: WagActor | null;
  workload: WagWorkload;
  issued_ms: number;
  exp_ms: number;
  revoked: boolean;
  revoked_ms?: number | null;
  exchange_count: number;
  last_exchanged_ms?: number | null;
}

export interface WagProvider {
  id: string;
  name: string;
  kind: "okta" | "auth0" | "entra" | "keycloak" | "cloudflare" | "custom" | string;
  issuer: string;
  token_endpoint: string;
  jwks_uri?: string | null;
  default_audience: string;
  default_scopes: string[];
  grant_mode: "token_exchange" | "jwt_bearer" | string;
  client_id?: string | null;
  enabled: boolean;
  created_ms?: number;
}

export interface WagAuditEntry {
  id: string;
  ts_ms: number;
  action: string;
  agent_id?: string | null;
  jti?: string | null;
  audience?: string | null;
  scopes: string[];
  ok: boolean;
  detail: string;
}

export interface WagStatusSnapshot {
  ok: boolean;
  standard: string;
  issuer: string;
  jwks_url: string;
  openid_configuration_url: string;
  token_endpoint: string;
  active_kid: string | null;
  keys: WagKeySummary[];
  jwks: { keys: PublicJwk[] } | null;
  active_grant_count: number;
  provider_count: number;
  providers: WagProvider[];
}

export interface WagExchangeResult {
  ok: boolean;
  mode: "local" | "external";
  provider_id?: string;
  provider_name?: string;
  access_token: string;
  issued_token_type: string;
  token_type: string;
  expires_in: number;
  scope: string;
  subject: string;
  jti: string;
  audience?: string;
}

export interface WagIdpPreset {
  kind: WagProvider["kind"];
  label: string;
  description: string;
  issuerPlaceholder: string;
  tokenEndpointPlaceholder: string;
  audiencePlaceholder: string;
  grantMode: "token_exchange" | "jwt_bearer";
  defaultScopes: string[];
}

export const WAG_IDP_PRESETS: readonly WagIdpPreset[] = [
  {
    kind: "okta",
    label: "Okta",
    description: "Okta Workforce / Custom Authorization Server (RFC 8693 token exchange)",
    issuerPlaceholder: "https://your-org.okta.com/oauth2/default",
    tokenEndpointPlaceholder: "https://your-org.okta.com/oauth2/default/v1/token",
    audiencePlaceholder: "api://default",
    grantMode: "token_exchange",
    defaultScopes: ["mcp.tools.read", "api.read"],
  },
  {
    kind: "auth0",
    label: "Auth0",
    description: "Auth0 Custom Token Exchange / Agent Auth (JWT bearer or RFC 8693)",
    issuerPlaceholder: "https://your-tenant.us.auth0.com/",
    tokenEndpointPlaceholder: "https://your-tenant.us.auth0.com/oauth/token",
    audiencePlaceholder: "https://api.your-company.com/",
    grantMode: "token_exchange",
    defaultScopes: ["read:mcp", "read:tools"],
  },
  {
    kind: "entra",
    label: "Microsoft Entra ID",
    description: "Entra Federated Identity Credentials (trusts Watchman JWKS once)",
    issuerPlaceholder: "https://login.microsoftonline.com/<tenant-id>/v2.0",
    tokenEndpointPlaceholder: "https://login.microsoftonline.com/<tenant-id>/oauth2/v2.0/token",
    audiencePlaceholder: "api://AzureADTokenExchange",
    grantMode: "jwt_bearer",
    defaultScopes: ["https://graph.microsoft.com/.default"],
  },
  {
    kind: "keycloak",
    label: "Keycloak",
    description: "Self-hosted open-source IdP with standard RFC 8693 Token Exchange",
    issuerPlaceholder: "https://auth.company.com/realms/agents",
    tokenEndpointPlaceholder: "https://auth.company.com/realms/agents/protocol/openid-connect/token",
    audiencePlaceholder: "mcp-gateway",
    grantMode: "token_exchange",
    defaultScopes: ["mcp.tools.read"],
  },
  {
    kind: "cloudflare",
    label: "Cloudflare Access / MCP",
    description: "Remote MCP server or Workers gateway verifying Watchman Ed25519 JWKS",
    issuerPlaceholder: "https://your-team.cloudflareaccess.com",
    tokenEndpointPlaceholder: "https://mcp.your-domain.com/oauth/token",
    audiencePlaceholder: "https://mcp.your-domain.com",
    grantMode: "token_exchange",
    defaultScopes: ["mcp.tools.read", "mcp.tools.write"],
  },
  {
    kind: "custom",
    label: "Custom Auth Server / MCP",
    description: "Any OAuth 2.1 / RFC 8693 / RFC 7523 server that trusts Watchman's JWKS",
    issuerPlaceholder: "https://auth.example.com",
    tokenEndpointPlaceholder: "https://auth.example.com/oauth/token",
    audiencePlaceholder: "https://api.example.com",
    grantMode: "token_exchange",
    defaultScopes: ["memory.read", "mcp.tools.read"],
  },
];

/** Default least-privilege scopes per Watchman agent role. */
export function defaultScopesForRole(role: string): string[] {
  const r = role.trim().toLowerCase();
  if (r.includes("lead") || r.includes("orchestrator")) {
    return ["memory.read", "memory.write", "mcp.tools.read", "orchestrator.lead"];
  }
  if (r.includes("research")) {
    return ["memory.read", "research.read", "mcp.tools.read"];
  }
  if (r.includes("review") || r.includes("audit") || r.includes("read")) {
    return ["memory.read", "mcp.tools.read"];
  }
  return ["memory.read", "memory.write", "mcp.tools.read", "orchestrator.worker"];
}

/** Decode a WAG JWT's header + payload for safe UI inspection (no signature check). */
export function decodeWagJwtPreview(token: string): {
  header: Record<string, unknown>;
  payload: WagClaims;
} | null {
  const parts = token.trim().split(".");
  if (parts.length !== 3) return null;
  try {
    const decodePart = (segment: string) => {
      const padded = segment.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (segment.length % 4)) % 4);
      const bin = atob(padded);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(bytes));
    };
    return {
      header: decodePart(parts[0]) as Record<string, unknown>,
      payload: decodePart(parts[1]) as WagClaims,
    };
  } catch {
    return null;
  }
}

async function wagJson<T>(path: string, init?: RequestInit): Promise<T> {
  return (await engineJson(path, init)) as T;
}

export async function fetchWagStatus(): Promise<WagStatusSnapshot> {
  return wagJson<WagStatusSnapshot>(ENGINE_API.wag.status);
}

export async function fetchWagGrants(includeExpired = false): Promise<WagGrantRecord[]> {
  const qs = includeExpired ? "?include_expired=1&limit=100" : "?limit=100";
  const res = await wagJson<{ ok: boolean; grants: WagGrantRecord[] }>(`${ENGINE_API.wag.grants}${qs}`);
  return res.grants ?? [];
}

export async function fetchWagAudit(limit = 50): Promise<WagAuditEntry[]> {
  const res = await wagJson<{ ok: boolean; entries: WagAuditEntry[] }>(`${ENGINE_API.wag.audit}?limit=${limit}`);
  return res.entries ?? [];
}

export async function rotateWagKeys(): Promise<WagKeySummary> {
  const res = await wagJson<{ ok: boolean; key: WagKeySummary }>(ENGINE_API.wag.rotateKeys, {
    method: "POST",
    body: JSON.stringify({}),
  });
  return res.key;
}

export async function issueWag(req: {
  agent_id: string;
  role?: string;
  audience?: string;
  scopes?: string[];
  ttl_secs?: number;
  actor_sub?: string;
  run_id?: string;
  task_id?: string;
  provider?: string;
  model?: string;
  project?: string;
  host_id?: string;
}): Promise<IssuedWag> {
  const res = await wagJson<{ ok: boolean; grant: IssuedWag }>(ENGINE_API.wag.issue, {
    method: "POST",
    body: JSON.stringify(req),
  });
  return res.grant;
}

export async function revokeWag(req: { jti?: string; agent_id?: string }): Promise<{
  revoked_jtis: string[];
  revoked_access_tokens: number;
}> {
  return wagJson<{ ok: boolean; revoked_jtis: string[]; revoked_access_tokens: number }>(
    ENGINE_API.wag.revoke,
    {
      method: "POST",
      body: JSON.stringify(req),
    },
  );
}

export async function upsertWagProvider(provider: WagProvider): Promise<WagProvider> {
  const res = await wagJson<{ ok: boolean; provider: WagProvider }>(ENGINE_API.wag.providers, {
    method: "POST",
    body: JSON.stringify(provider),
  });
  return res.provider;
}

export async function deleteWagProvider(id: string): Promise<boolean> {
  const res = await wagJson<{ ok: boolean; removed: boolean }>(ENGINE_API.wag.provider(id), {
    method: "DELETE",
  });
  return Boolean(res.removed);
}

export async function exchangeWagForToken(req: {
  wag_token?: string;
  agent_id?: string;
  role?: string;
  provider_id?: string;
  audience?: string;
  resource?: string;
  scope?: string;
  ttl_secs?: number;
}): Promise<WagExchangeResult> {
  return wagJson<WagExchangeResult>(ENGINE_API.wag.exchange, {
    method: "POST",
    body: JSON.stringify(req),
  });
}

/**
 * Automatically mint a unique, short-lived Ed25519 WAG for a specific worker /
 * subagent session and bind it to Tauri's child process env (`WATCHMAN_WAG_*`).
 * Fails open so offline/non-desktop test runs never break worker spawning.
 */
export async function mintAndBindWorkerWag(params: {
  sessionId: string;
  taskId: string;
  runId: string;
  leadId: string;
  role?: string;
  provider?: string;
  model?: string;
  project?: string;
  hostId?: string;
}): Promise<IssuedWag | null> {
  try {
    const role = params.role || "worker";
    const issued = await issueWag({
      agent_id: params.sessionId,
      role,
      scopes: defaultScopesForRole(role),
      ttl_secs: 900,
      actor_sub: `urn:incord:lead:${params.leadId}`,
      run_id: params.runId,
      task_id: params.taskId,
      provider: params.provider,
      model: params.model,
      project: params.project,
      host_id: params.hostId,
    });
    const base = issued.issuer || ENGINE_ORIGIN;
    await invoke("control_wag_set", {
      sessionId: params.sessionId,
      token: issued.wag_token,
      issuer: base,
      jwksUrl: `${base}${ENGINE_API.wag.jwks}`,
      tokenEndpoint: `${base}${ENGINE_API.wag.oauthToken}`,
    }).catch(() => undefined);
    return issued;
  } catch {
    return null;
  }
}

/**
 * Revoke a worker session's WAG grant(s) and clear its child env immediately
 * when the worker stops or is cleaned up.
 */
export async function revokeWorkerWag(sessionId: string): Promise<void> {
  if (!sessionId.trim()) return;
  await invoke("control_wag_clear", { sessionId }).catch(() => undefined);
  await revokeWag({ agent_id: sessionId }).catch(() => undefined);
}
