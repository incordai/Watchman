// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { Eye, Lock, Plus, Shield, Trash2 } from "../../../shared/ui/icons";
import { PrivateText, SecretInput } from "../../../shared/ui/PrivateText";
import {
  fetchPrivacyAiView,
  PROTECTED_FIELD_CHOICES,
  removeVaultItem,
  saveVaultItem,
  tokenizeForCloud,
  updatePrivacyPolicy,
  VAULT_CATEGORIES,
  type PrivacyAiView,
  type VaultCategory,
} from "../model/privacyVault";

/**
 * Settings › Profile › Privacy & Personal Vault:
 * 1. Live "What AI Actually Sees" comparison (Real Local Data vs Tokenized Cloud Payload)
 * 2. Field-level cloud privacy toggles
 * 3. Encrypted local Personal Vault for Payment Cards, Payment Links, Addresses, Gov IDs, Business, Contacts
 *    — payments & IDs always require an Owner Approval Card before local resolution.
 */
export function PrivacyVaultPanel({ onChanged }: { onChanged?: () => void }) {
  const [view, setView] = useState<PrivacyAiView | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live "Test what AI sees" box
  const [sampleInput, setSampleInput] = useState("");
  const [sampleMasked, setSampleMasked] = useState<string | null>(null);
  const [sampleTokens, setSampleTokens] = useState<string[]>([]);

  // New vault item form
  const [category, setCategory] = useState<VaultCategory>("payment_card");
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");
  const [value, setValue] = useState("");
  const [requireApproval, setRequireApproval] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    const data = await fetchPrivacyAiView();
    setView(data);
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const activeCategory = VAULT_CATEGORIES.find((c) => c.id === category) ?? VAULT_CATEGORIES[0]!;

  const toggleMaster = async () => {
    if (!view) return;
    setSaving(true);
    setError(null);
    const next = !view.protect_profile_from_cloud;
    const ok = await updatePrivacyPolicy({ protect_profile_from_cloud: next });
    setSaving(false);
    if (!ok) {
      setError("Could not update privacy protection setting.");
      return;
    }
    await reload();
    onChanged?.();
  };

  const toggleContacts = async () => {
    if (!view) return;
    setSaving(true);
    setError(null);
    const ok = await updatePrivacyPolicy({ protect_contacts_from_cloud: !view.protect_contacts_from_cloud });
    setSaving(false);
    if (!ok) {
      setError("Could not update contact privacy setting.");
      return;
    }
    await reload();
    onChanged?.();
  };

  const toggleField = async (fieldId: string) => {
    if (!view) return;
    setSaving(true);
    setError(null);
    const has = view.protected_fields.some((f) => f.toLowerCase() === fieldId.toLowerCase());
    const nextFields = has
      ? view.protected_fields.filter((f) => f.toLowerCase() !== fieldId.toLowerCase())
      : [...view.protected_fields, fieldId];
    const ok = await updatePrivacyPolicy({ protected_fields: nextFields });
    setSaving(false);
    if (!ok) {
      setError("Could not update protected fields.");
      return;
    }
    await reload();
    onChanged?.();
  };

  const onTestSample = async () => {
    if (!sampleInput.trim()) return;
    const res = await tokenizeForCloud(sampleInput);
    setSampleMasked(res.text);
    setSampleTokens(res.tokens_used ?? []);
  };

  const onAddItem = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!label.trim() || !value.trim()) {
      setError("Please provide both a label and a value.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await saveVaultItem({
        category,
        label: label.trim(),
        token: token.trim() || undefined,
        value: value.trim(),
        requires_owner_approval: requireApproval,
      });
      setLabel("");
      setToken("");
      setValue("");
      await reload();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const onDeleteItem = async (id: string) => {
    setSaving(true);
    setError(null);
    try {
      await removeVaultItem(id);
      await reload();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !view) {
    return null;
  }

  if (!view) {
    return (
      <section className="mt-6">
        <div className="flex items-center gap-1.5 pb-2">
          <Shield className="size-3.5 text-content/60" />
          <h2 className="text-[13px] font-semibold text-content">Privacy Shield &amp; Personal Vault</h2>
        </div>
        <div className="rounded-md border border-content/10 bg-content/3 p-4 text-[12px] text-content/55">
          Update the local memory engine to manage your local-only Privacy Shield and Personal Vault.
        </div>
      </section>
    );
  }

  return (
    <section className="mt-6 space-y-4" data-privacy-vault-panel>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Shield className="size-3.5 text-emerald-400" />
          <h2 className="text-[13px] font-semibold text-content">Privacy Shield &amp; What AI Actually Sees</h2>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={saving}
            onClick={() => void toggleContacts()}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition active:scale-[0.97] ${
              view.protect_contacts_from_cloud
                ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-300"
                : "border-content/15 bg-content/5 text-content/60"
            }`}
          >
            {view.protect_contacts_from_cloud ? "Contacts: Protected" : "Contacts: Off"}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void toggleMaster()}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition active:scale-[0.97] ${
              view.protect_profile_from_cloud
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-content/15 bg-content/5 text-content/60"
            }`}
          >
            <Lock className="size-3" />
            {view.protect_profile_from_cloud ? "Cloud Privacy: ON" : "Cloud Privacy: OFF"}
          </button>
        </div>
      </div>

      {/* Live side-by-side comparison: Your Device vs What Cloud AI Sees */}
      <div className="grid gap-3 rounded-md border border-stroke bg-content/[0.025] p-4 md:grid-cols-2">
        <div className="rounded-sm border border-stroke bg-background-base/40 p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-content/60">
            <span>Stored Locally on Your Device</span>
            <span className="rounded-sm bg-content/10 px-1.5 py-0.5 text-[10px]">Private</span>
          </div>
          <p className="font-mono text-[11.5px] leading-relaxed text-content/85 break-words">
            {view.local_profile_line ? (
              <PrivateText value={view.local_profile_line} label="local profile" showEye />
            ) : (
              "No profile saved yet."
            )}
          </p>
        </div>

        <div className="rounded-sm border border-emerald-500/25 bg-emerald-500/5 p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-emerald-300">
            <span className="inline-flex items-center gap-1">
              <Eye className="size-3" />
              Exact Text Sent to Cloud AI
            </span>
            <span className="rounded-sm bg-emerald-500/15 px-1.5 py-0.5 text-[10px] tabular-nums">
              {view.active_tokens.length} token{view.active_tokens.length === 1 ? "" : "s"} shielded
            </span>
          </div>
          <p className="font-mono text-[11.5px] leading-relaxed text-emerald-200/90 break-words" data-ai-sees-line>
            {view.ai_system_block || view.ai_sees_line ? (
              <PrivateText
                value={view.ai_system_block || view.ai_sees_line}
                label="AI cloud payload"
                showEye
              />
            ) : (
              "Nothing sent yet."
            )}
          </p>
        </div>

        {/* Protected field chips */}
        <div className="md:col-span-2">
          <div className="mb-1.5 text-[11px] text-content/55">
            Protected fields (replaced with local <code className="text-content/80">{"{{TOKEN}}"}</code> before any cloud call):
          </div>
          <div className="flex flex-wrap gap-1.5">
            {PROTECTED_FIELD_CHOICES.map((f) => {
              const active = view.protected_fields.some((x) => x.toLowerCase() === f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  disabled={saving || !view.protect_profile_from_cloud}
                  onClick={() => void toggleField(f.id)}
                  className={`rounded-sm border px-2 py-0.5 text-[11px] transition active:scale-[0.97] ${
                    active && view.protect_profile_from_cloud
                      ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                      : "border-content/15 bg-content/5 text-content/55"
                  }`}
                >
                  {active ? "✓ " : ""}
                  {f.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Live test box */}
        <div className="md:col-span-2 border-t border-stroke pt-3">
          <div className="mb-1.5 text-[11px] text-content/60">
            Verify live: type any message containing your name, city, card, or link to see what the cloud AI receives
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={sampleInput}
              onChange={(e) => setSampleInput(e.target.value)}
              placeholder="e.g. Book a hotel for me in my city using my saved card"
              className="flex-1 rounded-sm border border-content/15 bg-background-base/50 px-2.5 py-1.5 text-[12px] text-content outline-none focus:border-emerald-500/50"
            />
            <button
              type="button"
              onClick={() => void onTestSample()}
              className="btn btn-xs active:scale-[0.97]"
            >
              Preview AI View
            </button>
          </div>
          {sampleMasked !== null ? (
            <div className="mt-2 rounded-sm border border-emerald-500/20 bg-emerald-500/5 p-2.5 text-[11.5px]">
              <div className="font-mono text-emerald-200">{sampleMasked}</div>
              <div className="mt-1 text-[10.5px] text-content/55">
                {sampleTokens.length
                  ? `Masked locally: ${sampleTokens.join(", ")}`
                  : "No protected tokens matched in that sample."}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Personal Vault: Payment Cards, Payment Links, Addresses, Gov IDs, Business, Family Contacts */}
      <div className="rounded-md border border-stroke bg-content/[0.025] p-4">
        <div className="mb-2 flex items-center justify-between">
          <div>
            <h3 className="text-[12.5px] font-semibold text-content">
              Personal Vault (Payments, Addresses, IDs &amp; Links)
            </h3>
            <p className="mt-0.5 text-[11.5px] text-content/55">
              Stored locally only. Cloud AI sees only safe labels &amp; tokens via{" "}
              <code className="text-content/75">GET /v1/memory/privacy/profile</code>. Payment cards, payment links,
              and government IDs always raise an <strong>Owner Approval Card</strong> before unlocking locally.
            </p>
          </div>
        </div>

        {view.vault_catalog.length > 0 ? (
          <ul className="mb-4 divide-y divide-stroke rounded-sm border border-stroke bg-background-base/30">
            {view.vault_catalog.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-content">
                      <PrivateText value={item.label} label="vault label" showEye />
                    </span>
                    <span className="font-mono text-[10.5px] text-content/65">
                      {item.token}
                    </span>
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-content/45">
                      {item.category.replace("_", " ")}
                    </span>
                    {item.requires_owner_approval ? (
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-amber-400">
                        <Lock className="size-2.5" />
                        Owner approval
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-content/50">
                    AI sees:{" "}
                    <PrivateText
                      value={`${item.label} (${item.masked_preview})`}
                      label="vault preview"
                      showEye
                    />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void onDeleteItem(item.id)}
                  aria-label={`Remove ${item.label}`}
                  className="rounded-sm p-1 text-content/45 hover:bg-content/10 hover:text-red-400"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mb-3 text-[11.5px] text-content/50">
            No vault items saved yet. Add a payment card, payment link, shipping address, passport/ID, or business tax ID below.
          </p>
        )}

        <form onSubmit={(e) => void onAddItem(e)} className="grid gap-2.5 border-t border-stroke pt-3 sm:grid-cols-2">
          <label className="block text-[11px] text-content/60">
            Category
            <select
              value={category}
              onChange={(e) => {
                const next = e.target.value as VaultCategory;
                setCategory(next);
                const info = VAULT_CATEGORIES.find((c) => c.id === next);
                if (info) setRequireApproval(info.defaultApproval);
              }}
              className="mt-1 w-full rounded-sm border border-content/15 bg-background-base/60 px-2.5 py-1.5 text-[12px] text-content outline-none"
            >
              {VAULT_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-[11px] text-content/60">
            Safe Label (visible to AI)
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={activeCategory.placeholderLabel}
              className="mt-1 w-full rounded-sm border border-content/15 bg-background-base/60 px-2.5 py-1.5 text-[12px] text-content outline-none"
            />
          </label>

          <label className="block text-[11px] text-content/60">
            Secret Value (stays local only)
            <SecretInput
              revealLabel="secret"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={activeCategory.placeholderValue}
              wrapperClassName="mt-1"
              className="w-full rounded-sm border border-content/15 bg-background-base/60 px-2.5 py-1.5 text-[12px] text-content outline-none"
            />
          </label>

          <label className="block text-[11px] text-content/60">
            Token Key (optional, auto-generated)
            <input
              type="text"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="e.g. CARD_VISA_1 or PAY_LINK_1"
              className="mt-1 w-full rounded-sm border border-content/15 bg-background-base/60 px-2.5 py-1.5 font-mono text-[12px] text-content outline-none"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
            <label className="inline-flex items-center gap-2 text-[11.5px] text-content/75">
              <input
                type="checkbox"
                checked={requireApproval}
                onChange={(e) => setRequireApproval(e.target.checked)}
              />
              Require Owner Approval Card before local unlock/autofill
            </label>
            <button type="submit" disabled={saving} className="btn btn-primary btn-xs inline-flex items-center gap-1 active:scale-[0.97]">
              <Plus className="size-3.5" />
              Add to Local Vault
            </button>
          </div>
        </form>

        {error ? <p className="mt-2 text-[11.5px] text-red-400">{error}</p> : null}
      </div>
    </section>
  );
}
