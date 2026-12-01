// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { RefreshCw, Shield, Trash2 } from "../../../shared/ui/icons";
import {
  deleteDnaEntry,
  fetchDnaAudit,
  fetchDnaGrants,
  putDnaGrant,
  type DnaAccessGrant,
  type DnaApiError,
  type DnaAuditEntry,
} from "../model/dnaEngine";

const GRANTABLE_TABLES: { id: string; label: string }[] = [
  { id: "dna_identity", label: "Identity (all)" },
  { id: "dna_identity.communication", label: "Identity · Communication" },
  { id: "dna_platform_voice", label: "Platform Voice" },
  { id: "dna_relationships", label: "Relationships (full)" },
  { id: "dna_relationships.style_only", label: "Relationships · Style Only" },
  { id: "dna_interests_holdings", label: "Holdings & Watchlist" },
  { id: "dna_learning_map", label: "Learning Map" },
  { id: "dna_events_episodic", label: "Episodic Stream" },
];

const QUICK_GRANTEES = [
  "personal_assistant.reply_writer",
  "personal_assistant.teacher",
  "personal_assistant.watcher",
];

function formatAuditTime(ts: string): string {
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return ts;
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Privacy & Audit tab: manages `dna_access_grants` (Data Protection Protocol)
 * and renders the live `dna_audit_log` of every allowed or denied agent read.
 */
export function DnaPrivacyPanel() {
  const [grants, setGrants] = useState<DnaAccessGrant[]>([]);
  const [audit, setAudit] = useState<DnaAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<DnaApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [auditFilter, setAuditFilter] = useState<"all" | "allowed" | "denied">("all");

  // Grant editor state
  const [grantee, setGrantee] = useState("");
  const [allowedTables, setAllowedTables] = useState<string[]>([
    "dna_identity.communication",
    "dna_platform_voice",
  ]);
  const [deniedFieldsRaw, setDeniedFieldsRaw] = useState(
    "channels.phone, channels.email, quantity, avg_entry_usd",
  );
  const [maxRows, setMaxRows] = useState("8");
  const [requireApproval, setRequireApproval] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    const [grantsRes, auditRes] = await Promise.all([
      fetchDnaGrants(signal),
      fetchDnaAudit(50, signal),
    ]);
    if (signal?.aborted) return;
    setLoading(false);
    if (grantsRes.ok) {
      setGrants(grantsRes.data.grants);
    } else {
      setError(grantsRes.error);
    }
    if (auditRes.ok) {
      setAudit(auditRes.data.entries);
    } else if (grantsRes.ok) {
      setError(auditRes.error);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  function toggleTable(table: string) {
    setAllowedTables((prev) =>
      prev.includes(table) ? prev.filter((item) => item !== table) : [...prev, table],
    );
  }

  function loadGrantIntoForm(grant: DnaAccessGrant) {
    setGrantee(grant.grantee);
    setAllowedTables([...grant.allowed_tables]);
    setDeniedFieldsRaw(grant.denied_fields.join(", "));
    setMaxRows(String(grant.max_rows_per_query));
    setRequireApproval(grant.require_owner_approval_to_expand);
  }

  async function saveGrant(e: FormEvent) {
    e.preventDefault();
    const target = grantee.trim();
    if (!target) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    const denied_fields = deniedFieldsRaw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const parsedMax = Number.parseInt(maxRows, 10);
    const res = await putDnaGrant({
      grantee: target,
      allowed_tables: allowedTables,
      denied_fields,
      max_rows_per_query: Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 8,
      require_owner_approval_to_expand: requireApproval,
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(`Saved privacy grant for "${res.data.grant.grantee}".`);
    await load();
  }

  async function revokeGrant(target: string) {
    setError(null);
    setNotice(null);
    const res = await deleteDnaEntry("dna_access_grants", target);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(`Revoked DNA access for "${target}".`);
    await load();
  }

  const visibleAudit = audit.filter((entry) => {
    if (auditFilter === "allowed") return !entry.denied_reason;
    if (auditFilter === "denied") return Boolean(entry.denied_reason);
    return true;
  });

  return (
    <div data-dna-privacy-panel className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Shield aria-hidden className="size-4 text-accent" />
            <h2 className="text-[13.5px] font-semibold text-content">Data Protection Grants & Audit Log</h2>
          </div>
          <p className="mt-0.5 text-[12px] text-content/55">
            Agents cannot read any DNA table without an explicit grant below. Every allowed or denied query is recorded.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          data-dna-privacy-refresh
          className="inline-flex items-center gap-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content hover:bg-content/10 disabled:opacity-50"
        >
          <RefreshCw aria-hidden className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {notice ? (
        <div
          role="status"
          data-dna-privacy-notice
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-content"
        >
          {notice}
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          data-dna-privacy-error
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-content"
        >
          <div className="font-medium text-rose-400">{error.error}</div>
          {error.guide ? <div className="mt-0.5 text-content/75">{error.guide}</div> : null}
          {error.next_step ? <div className="mt-0.5 text-content/60">Next step: {error.next_step}</div> : null}
        </div>
      ) : null}

      {/* Grant editor */}
      <form
        onSubmit={saveGrant}
        data-dna-grant-form
        className="flex flex-col gap-3 rounded-xl border border-content/10 p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold text-content">Add or Update Agent Grant</h3>
          <div className="flex flex-wrap gap-1">
            {QUICK_GRANTEES.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setGrantee(preset)}
                className="rounded bg-content/5 px-2 py-0.5 text-[11px] text-content/65 hover:text-content"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 @min-[640px]/settings:grid-cols-[1fr_120px]">
          <label className="flex flex-col gap-1 text-[11.5px] text-content/60">
            Grantee (agent or specialist id)
            <input
              type="text"
              value={grantee}
              onChange={(e) => setGrantee(e.target.value)}
              placeholder="personal_assistant.reply_writer"
              data-dna-grant-grantee
              className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1.5 text-[12.5px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11.5px] text-content/60">
            Max rows / query
            <input
              type="number"
              min={1}
              max={100}
              value={maxRows}
              onChange={(e) => setMaxRows(e.target.value)}
              data-dna-grant-max-rows
              className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1.5 text-[12.5px] text-content focus:border-accent focus:outline-none"
            />
          </label>
        </div>

        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-[11.5px] text-content/60">Allowed DNA Tables & Scopes</legend>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {GRANTABLE_TABLES.map((t) => {
              const checked = allowedTables.includes(t.id);
              return (
                <label
                  key={t.id}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11.5px] transition-colors ${
                    checked
                      ? "border-accent bg-accent/15 text-content"
                      : "border-content/15 bg-content/5 text-content/65 hover:text-content"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleTable(t.id)}
                    data-dna-grant-table={t.id}
                    className="accent-[var(--color-accent)]"
                  />
                  <span>{t.label}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <label className="flex flex-col gap-1 text-[11.5px] text-content/60">
          Denied fields (comma-separated, always stripped before leaving Inmem)
          <input
            type="text"
            value={deniedFieldsRaw}
            onChange={(e) => setDeniedFieldsRaw(e.target.value)}
            data-dna-grant-denied
            className="rounded-md border border-content/15 bg-content/5 px-2.5 py-1.5 text-[12px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-[12px] text-content/75">
            <input
              type="checkbox"
              checked={requireApproval}
              onChange={(e) => setRequireApproval(e.target.checked)}
              className="accent-[var(--color-accent)]"
            />
            <span>Require owner approval to expand scope</span>
          </label>
          <button
            type="submit"
            disabled={saving || !grantee.trim()}
            data-dna-grant-submit
            className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-foreground disabled:opacity-45"
          >
            {saving ? "Saving…" : "Save Grant"}
          </button>
        </div>
      </form>

      {/* Active Grants list */}
      <section className="rounded-xl border border-content/10">
        <div className="flex items-center justify-between border-b border-stroke px-3.5 py-2">
          <h3 className="text-[12.5px] font-semibold text-content">Active Grants</h3>
          <span className="text-[11px] tabular-nums text-content/50">{grants.length} configured</span>
        </div>
        {grants.length === 0 ? (
          <p className="px-3.5 py-4 text-[12px] text-content/45">
            No grants configured yet. All agent reads are denied by default until granted.
          </p>
        ) : (
          <ul className="divide-y divide-stroke">
            {grants.map((grant) => (
              <li
                key={grant.grantee}
                data-dna-grant-row={grant.grantee}
                className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[12px] font-semibold text-content">{grant.grantee}</span>
                    <span className="rounded bg-content/5 px-1.5 py-0.5 text-[10.5px] text-content/55">
                      max {grant.max_rows_per_query} rows
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {grant.allowed_tables.map((tbl) => (
                      <span
                        key={tbl}
                        className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-500"
                      >
                        {tbl}
                      </span>
                    ))}
                  </div>
                  {grant.denied_fields.length ? (
                    <div className="mt-1 text-[11px] text-content/50">
                      Redacted: {grant.denied_fields.join(", ")}
                    </div>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => loadGrantIntoForm(grant)}
                    className="rounded border border-content/15 px-2 py-0.5 text-[11px] text-content/75 hover:border-accent hover:text-content"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void revokeGrant(grant.grantee)}
                    aria-label={`Revoke grant for ${grant.grantee}`}
                    className="rounded p-1 text-content/45 hover:bg-rose-500/10 hover:text-rose-400"
                  >
                    <Trash2 aria-hidden className="size-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Audit Log */}
      <section data-dna-audit-section className="rounded-xl border border-content/10">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke px-3.5 py-2">
          <h3 className="text-[12.5px] font-semibold text-content">DNA Access Audit Log</h3>
          <div className="flex items-center gap-1">
            {(["all", "allowed", "denied"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setAuditFilter(mode)}
                className={`rounded px-2 py-0.5 text-[11px] capitalize ${
                  auditFilter === mode
                    ? "bg-accent/15 font-medium text-content"
                    : "text-content/55 hover:text-content"
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>
        {visibleAudit.length === 0 ? (
          <p className="px-3.5 py-4 text-[12px] text-content/45">
            No audit events recorded yet. Every scoped DNA query by an agent appears here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[11.5px]">
              <thead className="border-b border-stroke text-content/50">
                <tr>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Time</th>
                  <th className="px-3 py-2 font-medium">Grantee</th>
                  <th className="px-3 py-2 font-medium">Tables</th>
                  <th className="px-3 py-2 font-medium">Query / Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stroke">
                {visibleAudit.map((entry) => {
                  const denied = Boolean(entry.denied_reason);
                  return (
                    <tr key={entry.id} data-dna-audit-row={entry.id}>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            denied
                              ? "bg-rose-500/15 text-rose-400"
                              : "bg-emerald-500/15 text-emerald-500"
                          }`}
                        >
                          {denied ? "Denied" : `Allowed (${entry.row_ids_returned.length})`}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-content/55">
                        {formatAuditTime(entry.ts)}
                      </td>
                      <td className="px-3 py-2 font-mono text-content">{entry.grantee}</td>
                      <td className="px-3 py-2 font-mono text-content/70">
                        {entry.tables_touched.join(", ") || "—"}
                      </td>
                      <td className="px-3 py-2 text-content/75">
                        <div>{entry.query || "—"}</div>
                        {entry.denied_reason ? (
                          <div className="mt-0.5 text-[11px] text-rose-400">{entry.denied_reason}</div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
