// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Settings › Agents › Identity (WAG)
 *
 * Open-standard Workload Authorization Grant (WAG) control plane, built free
 * directly into Watchman + Inmem:
 * - Ed25519 platform signing keys + public `/.well-known/jwks.json` & OIDC
 *   discovery for one-time IdP trust setup (Okta, Auth0, Entra, Keycloak, MCP)
 * - External Auth Server / IdP token-exchange registry (RFC 8693 / RFC 7523)
 * - Per-agent short-lived WAG issuance, live token exchange tester, instant
 *   revocation, and audit log — zero shared static API keys.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { OfflineBadge } from "../../../shared/ui/OfflineBadge";
import { isOfflineError, useReportInlineError } from "../../notifications/model/networkStatus";
import { Group, Row } from "./settingsControls";
import {
  decodeWagJwtPreview,
  deleteWagProvider,
  exchangeWagForToken,
  fetchWagAudit,
  fetchWagGrants,
  fetchWagStatus,
  issueWag,
  revokeWag,
  rotateWagKeys,
  upsertWagProvider,
  WAG_IDP_PRESETS,
  type IssuedWag,
  type WagAuditEntry,
  type WagExchangeResult,
  type WagGrantRecord,
  type WagProvider,
  type WagStatusSnapshot,
} from "../model/wagClient";

function formatRelativeTime(ms: number): string {
  const diffSec = Math.round((ms - Date.now()) / 1000);
  if (Math.abs(diffSec) < 60) {
    return diffSec >= 0 ? `in ${diffSec}s` : `${Math.abs(diffSec)}s ago`;
  }
  const diffMin = Math.round(diffSec / 60);
  if (Math.abs(diffMin) < 60) {
    return diffMin >= 0 ? `in ${diffMin}m` : `${Math.abs(diffMin)}m ago`;
  }
  const diffHr = Math.round(diffMin / 60);
  return diffHr >= 0 ? `in ${diffHr}h` : `${Math.abs(diffHr)}h ago`;
}

export function WorkloadIdentitySettings() {
  const [status, setStatus] = useState<WagStatusSnapshot | null>(null);
  const [grants, setGrants] = useState<WagGrantRecord[]>([]);
  const [audit, setAudit] = useState<WagAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Add External Auth Server / IdP form state
  const [presetKind, setPresetKind] = useState<string>("okta");
  const [idpName, setIdpName] = useState("");
  const [idpIssuer, setIdpIssuer] = useState("");
  const [idpTokenEndpoint, setIdpTokenEndpoint] = useState("");
  const [idpAudience, setIdpAudience] = useState("");
  const [idpScopes, setIdpScopes] = useState("mcp.tools.read api.read");
  const [idpClientId, setIdpClientId] = useState("");
  const [idpGrantMode, setIdpGrantMode] = useState<"token_exchange" | "jwt_bearer">("token_exchange");

  // Issue & Live Exchange tester state
  const [testAgentId, setTestAgentId] = useState("worker-demo-1");
  const [testRole, setTestRole] = useState("builder");
  const [testScopes, setTestScopes] = useState("memory.read mcp.tools.read");
  const [testTtl, setTestTtl] = useState("300");
  const [testProviderId, setTestProviderId] = useState("");
  const [lastIssued, setLastIssued] = useState<IssuedWag | null>(null);
  const [lastExchanged, setLastExchanged] = useState<WagExchangeResult | null>(null);

  const selectedPreset = useMemo(
    () => WAG_IDP_PRESETS.find((p) => p.kind === presetKind) ?? WAG_IDP_PRESETS[0],
    [presetKind],
  );

  const refreshAll = useCallback(async () => {
    try {
      setError(null);
      const [st, gr, au] = await Promise.all([
        fetchWagStatus(),
        fetchWagGrants(true),
        fetchWagAudit(30),
      ]);
      setStatus(st);
      setGrants(gr);
      setAudit(au);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    const timer = window.setInterval(() => void refreshAll(), 15_000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`Copied ${label} to clipboard.`);
    } catch {
      setNotice(`Unable to copy ${label}.`);
    }
  };

  const onRotateKey = async () => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const next = await rotateWagKeys();
      setNotice(`Rotated Ed25519 signing key to ${next.kid}. Previous public key stays in JWKS for 24h grace.`);
      await refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onSaveProvider = async () => {
    if (!idpName.trim() || !idpTokenEndpoint.trim()) {
      setError("Name and Token Endpoint URL are required.");
      return;
    }
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const provider: WagProvider = {
        id: "",
        name: idpName.trim(),
        kind: presetKind,
        issuer: idpIssuer.trim() || idpTokenEndpoint.trim(),
        token_endpoint: idpTokenEndpoint.trim(),
        default_audience: idpAudience.trim() || selectedPreset.audiencePlaceholder,
        default_scopes: idpScopes.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
        grant_mode: idpGrantMode,
        client_id: idpClientId.trim() || null,
        enabled: true,
      };
      const saved = await upsertWagProvider(provider);
      setIdpName("");
      setIdpIssuer("");
      setIdpTokenEndpoint("");
      setIdpAudience("");
      setIdpClientId("");
      setNotice(`Connected external Auth Server '${saved.name}'.`);
      await refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onDeleteProvider = async (id: string, name: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await deleteWagProvider(id);
      setNotice(`Removed Auth Server '${name}'.`);
      await refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onMintAndExchange = async () => {
    setBusy(true);
    setNotice(null);
    setError(null);
    setLastExchanged(null);
    try {
      const targetProvider = status?.providers.find((p) => p.id === testProviderId);
      const issued = await issueWag({
        agent_id: testAgentId.trim() || "worker-demo-1",
        role: testRole.trim() || "builder",
        audience: targetProvider?.default_audience || undefined,
        scopes: testScopes.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
        ttl_secs: Math.max(30, Math.min(3600, Number(testTtl) || 300)),
        actor_sub: "urn:incord:owner:local",
      });
      setLastIssued(issued);
      const exchanged = await exchangeWagForToken({
        wag_token: issued.wag_token,
        provider_id: testProviderId || undefined,
        scope: testScopes.trim() || undefined,
      });
      setLastExchanged(exchanged);
      setNotice(
        `Minted signed WAG (${issued.jti}) and exchanged via ${exchanged.mode === "local" ? "Watchman Auth Server" : exchanged.provider_name ?? "external IdP"} for a short-lived scoped access token.`,
      );
      await refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onRevokeGrant = async (jti: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await revokeWag({ jti });
      setNotice(
        `Revoked WAG ${jti} (${res.revoked_access_tokens} active access token${res.revoked_access_tokens === 1 ? "" : "s"} invalidated).`,
      );
      await refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const decodedPreview = useMemo(
    () => (lastIssued ? decodeWagJwtPreview(lastIssued.wag_token) : null),
    [lastIssued],
  );

  const activeGrants = useMemo(
    () => grants.filter((g) => !g.revoked && g.exp_ms > Date.now()),
    [grants],
  );
  useReportInlineError("settings:wag", "Workload identity issue", error);

  return (
    <div className="flex min-w-0 flex-col gap-5 overflow-x-hidden">
      {error && isOfflineError(error) ? (
        <div>
          <OfflineBadge compact />
        </div>
      ) : null}
      {notice ? (
        <p className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2 text-[12px] text-emerald-300">
          {notice}
        </p>
      ) : null}

      <Group
        title="Workload Authorization Grant (WAG) — Open Standard (Free)"
        description="Every Watchman agent and Orchestrator worker gets its own short-lived Ed25519 cryptographic identity (WATCHMAN_WAG_TOKEN) instead of shared static API keys. Configure your IdP or MCP server once to trust Watchman's JWKS."
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <SecondaryButton onClick={() => void refreshAll()} disabled={busy}>
              Refresh
            </SecondaryButton>
            <SecondaryButton onClick={() => void onRotateKey()} disabled={busy || loading}>
              Rotate Ed25519 key
            </SecondaryButton>
          </div>
        }
      >
        <Row
          id="wag-issuer"
          label="Platform Issuer"
          description="Set up trust once: point Okta, Auth0, Entra ID, Keycloak, or your MCP server at this issuer URL."
        >
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
            <code
              title={status?.issuer ?? "http://127.0.0.1:9180"}
              className="min-w-0 max-w-full break-all rounded bg-content/5 px-2 py-1 text-[11.5px] text-content/85"
            >
              {status?.issuer ?? "http://127.0.0.1:9180"}
            </code>
            <SecondaryButton
              onClick={() => void copyText("Issuer URL", status?.issuer ?? "http://127.0.0.1:9180")}
            >
              Copy
            </SecondaryButton>
          </div>
        </Row>

        <Row
          id="wag-jwks"
          label="Public JWKS (Ed25519 / EdDSA)"
          description="RFC 7517 / RFC 8037 public key set published at /.well-known/jwks.json (and OIDC discovery at /.well-known/openid-configuration)."
        >
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
            <code
              title={status?.jwks_url ?? "http://127.0.0.1:9180/.well-known/jwks.json"}
              className="min-w-0 max-w-full break-all rounded bg-content/5 px-2 py-1 text-[11.5px] text-content/85"
            >
              {status?.jwks_url ?? "http://127.0.0.1:9180/.well-known/jwks.json"}
            </code>
            <SecondaryButton
              onClick={() =>
                void copyText("JWKS URL", status?.jwks_url ?? "http://127.0.0.1:9180/.well-known/jwks.json")
              }
            >
              Copy URL
            </SecondaryButton>
            {status?.jwks ? (
              <SecondaryButton
                onClick={() => void copyText("JWKS JSON", JSON.stringify(status.jwks, null, 2))}
              >
                Copy JWKS JSON
              </SecondaryButton>
            ) : null}
          </div>
        </Row>

        <Row
          id="wag-token-endpoint"
          label="Built-in Auth Server (RFC 8693 / RFC 7523)"
          description="Exchanges signed WAGs for short-lived scoped Bearer tokens accepted by Watchman MCP and APIs."
        >
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
            <code
              title={status?.token_endpoint ?? "http://127.0.0.1:9180/oauth/token"}
              className="min-w-0 max-w-full break-all rounded bg-content/5 px-2 py-1 text-[11.5px] text-content/85"
            >
              {status?.token_endpoint ?? "http://127.0.0.1:9180/oauth/token"}
            </code>
            <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300">
              kid: {status?.active_kid ?? "initializing"}
            </span>
          </div>
        </Row>
      </Group>

      <Group
        title="External Auth Servers & IdPs (Zero Static Keys)"
        description="Connect Okta, Auth0, Microsoft Entra ID, Keycloak, Cloudflare Access, or any remote MCP Auth Server so Watchman agents present a signed WAG and receive short-lived scoped access tokens."
      >
        <div className="flex min-w-0 flex-col gap-3 px-4 py-3">
          <div className="flex flex-wrap gap-1.5">
            {WAG_IDP_PRESETS.map((preset) => (
              <button
                key={preset.kind}
                type="button"
                onClick={() => {
                  setPresetKind(preset.kind);
                  setIdpGrantMode(preset.grantMode);
                  setIdpScopes(preset.defaultScopes.join(" "));
                }}
                className={`rounded-md border px-2.5 py-1 text-[11.5px] transition ${
                  presetKind === preset.kind
                    ? "border-content/30 bg-content/10 text-content"
                    : "border-content/10 text-content/60 hover:bg-content/5 hover:text-content"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <p className="text-[11.5px] text-content/55">{selectedPreset.description}</p>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="text"
              value={idpName}
              onChange={(e) => setIdpName(e.target.value)}
              placeholder={`Display name (e.g. Corp ${selectedPreset.label})`}
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none focus:border-content/25"
            />
            <input
              type="url"
              value={idpTokenEndpoint}
              onChange={(e) => setIdpTokenEndpoint(e.target.value)}
              placeholder={selectedPreset.tokenEndpointPlaceholder}
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none focus:border-content/25"
            />
            <input
              type="url"
              value={idpIssuer}
              onChange={(e) => setIdpIssuer(e.target.value)}
              placeholder={selectedPreset.issuerPlaceholder}
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none focus:border-content/25"
            />
            <input
              type="text"
              value={idpAudience}
              onChange={(e) => setIdpAudience(e.target.value)}
              placeholder={`Audience (${selectedPreset.audiencePlaceholder})`}
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none focus:border-content/25"
            />
            <input
              type="text"
              value={idpScopes}
              onChange={(e) => setIdpScopes(e.target.value)}
              placeholder="Default scopes (space separated)"
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none focus:border-content/25"
            />
            <select
              value={idpGrantMode}
              onChange={(e) => setIdpGrantMode(e.target.value as "token_exchange" | "jwt_bearer")}
              className="ui-control h-8 w-full min-w-0 rounded-md border border-content/10 px-2 text-[12px] text-content outline-none"
            >
              <option value="token_exchange">RFC 8693 token-exchange</option>
              <option value="jwt_bearer">RFC 7523 jwt-bearer</option>
            </select>
            <input
              type="text"
              value={idpClientId}
              onChange={(e) => setIdpClientId(e.target.value)}
              placeholder="Client ID (optional)"
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none focus:border-content/25"
            />
            <div className="flex items-center justify-end">
              <SecondaryButton onClick={() => void onSaveProvider()} disabled={busy}>
                Add IdP
              </SecondaryButton>
            </div>
          </div>

          {(status?.providers.length ?? 0) > 0 ? (
            <div className="mt-1 divide-y divide-content/10 rounded-lg border border-content/10">
              {status!.providers.map((p) => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-content">
                      <span className="truncate">{p.name}</span>
                      <span className="rounded bg-content/10 px-1.5 py-0.5 text-[10.5px] uppercase text-content/70">
                        {p.kind}
                      </span>
                      <span className="rounded bg-content/5 px-1.5 py-0.5 text-[10.5px] text-content/60">
                        {p.grant_mode}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-content/55">
                      {p.token_endpoint} · aud: {p.default_audience}
                    </div>
                  </div>
                  <SecondaryButton onClick={() => void onDeleteProvider(p.id, p.name)} disabled={busy}>
                    Remove
                  </SecondaryButton>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11.5px] text-content/45">
              No external IdP configured yet — Watchman&apos;s built-in OAuth 2.1 Auth Server handles local WAG exchanges out of the box.
            </p>
          )}
        </div>
      </Group>

      <Group
        title="Mint & Exchange Live WAG Tester"
        description="Test the full end-to-end Workload Authorization Grant flow: sign a short-lived Ed25519 WAG for an agent, inspect its claims, and exchange it for a scoped Bearer access token."
      >
        <div className="flex min-w-0 flex-col gap-3 px-4 py-3">
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <input
              type="text"
              value={testAgentId}
              onChange={(e) => setTestAgentId(e.target.value)}
              placeholder="Agent ID"
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none"
            />
            <input
              type="text"
              value={testRole}
              onChange={(e) => setTestRole(e.target.value)}
              placeholder="Role (builder, reviewer)"
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none"
            />
            <input
              type="text"
              value={testScopes}
              onChange={(e) => setTestScopes(e.target.value)}
              placeholder="Scopes"
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none"
            />
            <select
              value={testProviderId}
              onChange={(e) => setTestProviderId(e.target.value)}
              className="ui-control h-8 w-full min-w-0 rounded-md border border-content/10 px-2 text-[12px] text-content outline-none"
            >
              <option value="">Built-in Watchman Auth Server</option>
              {(status?.providers ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.kind})
                </option>
              ))}
            </select>
            <input
              type="number"
              min={30}
              max={3600}
              value={testTtl}
              onChange={(e) => setTestTtl(e.target.value)}
              placeholder="TTL (sec)"
              title="TTL in seconds (30-3600)"
              className="h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content outline-none"
            />
            <div className="flex items-center justify-end">
              <SecondaryButton onClick={() => void onMintAndExchange()} disabled={busy}>
                Mint &amp; Exchange
              </SecondaryButton>
            </div>
          </div>

          {decodedPreview && lastIssued ? (
            <div className="grid grid-cols-1 gap-2 rounded-lg border border-content/10 bg-content/[0.02] p-3 text-[11.5px] sm:grid-cols-2">
              <div>
                <div className="mb-1 font-medium text-content">1. Signed WAG Claims ({lastIssued.jti})</div>
                <pre className="max-h-44 overflow-auto rounded border border-content/10 bg-content/[0.03] p-2 text-[11px] text-content/80">
                  {JSON.stringify({ header: decodedPreview.header, claims: decodedPreview.payload }, null, 2)}
                </pre>
              </div>
              <div>
                <div className="mb-1 font-medium text-content">2. Exchanged Scoped Access Token</div>
                {lastExchanged ? (
                  <pre className="max-h-44 overflow-auto rounded border border-content/10 bg-content/[0.03] p-2 text-[11px] text-emerald-300/90">
                    {JSON.stringify(
                      {
                        mode: lastExchanged.mode,
                        token_type: lastExchanged.token_type,
                        issued_token_type: lastExchanged.issued_token_type,
                        scope: lastExchanged.scope,
                        expires_in: lastExchanged.expires_in,
                        subject: lastExchanged.subject,
                        access_token_preview: `${String(lastExchanged.access_token || "").slice(0, 14)}…(redacted)`,
                      },
                      null,
                      2,
                    )}
                  </pre>
                ) : (
                  <p className="text-content/50">Waiting for exchange result…</p>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </Group>

      <Group
        title={`Active Agent Grants (${activeGrants.length})`}
        description="Every live Orchestrator worker and agent receives a short-lived WAG automatically and revokes it upon exit. Click Revoke to immediately invalidate both the WAG and any exchanged tokens."
      >
        {activeGrants.length === 0 ? (
          <p className="px-4 py-3 text-[12px] text-content/50">
            No active WAG grants right now. Start an Orchestrator task or use the Mint &amp; Exchange tester above.
          </p>
        ) : (
          <div className="divide-y divide-content/10">
            {activeGrants.map((g) => (
              <div key={g.jti} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 font-medium text-content">
                    <span>{g.agent_id}</span>
                    <span className="rounded bg-content/10 px-1.5 py-0.5 text-[10.5px] text-content/75">
                      {g.role}
                    </span>
                    <span className="text-[11px] text-emerald-300">expires {formatRelativeTime(g.exp_ms)}</span>
                    <span className="text-[11px] text-content/50">exchanges: {g.exchange_count}</span>
                  </div>
                  <div className="truncate text-[11px] text-content/55">
                    sub: {g.sub} · scopes: {g.scopes.join(" ")} · aud: {g.audience}
                  </div>
                </div>
                <SecondaryButton onClick={() => void onRevokeGrant(g.jti)} disabled={busy}>
                  Revoke
                </SecondaryButton>
              </div>
            ))}
          </div>
        )}
      </Group>

      <Group
        title={`WAG Audit Log (${audit.length})`}
        description="Cryptographic trail of every WAG issuance, token exchange, key rotation, and revocation."
      >
        {audit.length === 0 ? (
          <p className="px-4 py-3 text-[12px] text-content/50">No WAG events recorded yet.</p>
        ) : (
          <div className="max-h-56 divide-y divide-content/5 overflow-auto">
            {audit.slice(0, 20).map((ev) => (
              <div key={ev.id} className="flex items-center justify-between gap-3 px-4 py-2 text-[11.5px]">
                <div className="min-w-0">
                  <span
                    className={`mr-2 inline-block rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                      ev.ok ? "bg-emerald-500/15 text-emerald-300" : "bg-red-500/15 text-red-300"
                    }`}
                  >
                    {ev.action}
                  </span>
                  <span className="text-content/85">{ev.detail}</span>
                  {ev.agent_id ? <span className="ml-2 text-content/50">({ev.agent_id})</span> : null}
                </div>
                <span className="shrink-0 text-[11px] text-content/45">{formatRelativeTime(ev.ts_ms)}</span>
              </div>
            ))}
          </div>
        )}
      </Group>
    </div>
  );
}
