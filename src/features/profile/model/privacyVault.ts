// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine } from "../../memory/model/memoryEngine";

export type VaultCategory =
  | "payment_card"
  | "payment_link"
  | "address"
  | "gov_id"
  | "business"
  | "contact"
  | "medical"
  | "preference"
  | "custom";

export interface VaultCategoryInfo {
  id: VaultCategory;
  label: string;
  placeholderLabel: string;
  placeholderValue: string;
  defaultApproval: boolean;
}

export const VAULT_CATEGORIES: readonly VaultCategoryInfo[] = [
  {
    id: "payment_card",
    label: "Payment Card",
    placeholderLabel: "Personal Visa",
    placeholderValue: "4111-2222-3333-4242 | 08/29 | 123",
    defaultApproval: true,
  },
  {
    id: "payment_link",
    label: "Payment Link / Wallet",
    placeholderLabel: "Stripe / PayPal / UPI",
    placeholderValue: "https://buy.stripe.com/...",
    defaultApproval: true,
  },
  {
    id: "address",
    label: "Address (Home / Shipping)",
    placeholderLabel: "Home Shipping Address",
    placeholderValue: "Street, City, Postal Code, Country",
    defaultApproval: true,
  },
  {
    id: "gov_id",
    label: "Passport / Gov ID / Tax ID",
    placeholderLabel: "Passport Number",
    placeholderValue: "Document number & expiry",
    defaultApproval: true,
  },
  {
    id: "business",
    label: "Business / Billing / Bank",
    placeholderLabel: "Company Tax ID / IBAN",
    placeholderValue: "Legal entity / EIN / IBAN",
    defaultApproval: true,
  },
  {
    id: "contact",
    label: "Family / Trusted Contact",
    placeholderLabel: "Emergency Contact",
    placeholderValue: "Name, phone or email",
    defaultApproval: true,
  },
  {
    id: "medical",
    label: "Medical / Insurance",
    placeholderLabel: "Health Insurance ID",
    placeholderValue: "Policy number or allergies",
    defaultApproval: true,
  },
  {
    id: "preference",
    label: "Booking Preference",
    placeholderLabel: "Flight Seat Preference",
    placeholderValue: "Window seat, vegetarian meal",
    defaultApproval: false,
  },
  {
    id: "custom",
    label: "Custom Protected Fact",
    placeholderLabel: "Client / Secret Name",
    placeholderValue: "Value to keep local-only",
    defaultApproval: true,
  },
];

export const PROTECTED_FIELD_CHOICES: readonly { id: string; label: string }[] = [
  { id: "name", label: "Name" },
  { id: "place", label: "City / Place" },
  { id: "country", label: "Country" },
  { id: "dob", label: "Date of Birth" },
  { id: "email", label: "Emails" },
  { id: "phone", label: "Phone Numbers" },
  { id: "contacts", label: "Contacts" },
  { id: "job", label: "Work / Job" },
];

export interface VaultCatalogItem {
  id: string;
  category: string;
  label: string;
  token: string;
  requires_owner_approval: boolean;
  masked_preview: string;
  meta?: Record<string, string>;
}

export interface PrivacyAiView {
  ok: boolean;
  protect_profile_from_cloud: boolean;
  protect_contacts_from_cloud: boolean;
  protected_fields: string[];
  local_profile_line: string;
  ai_sees_line: string;
  ai_system_block: string;
  active_tokens: string[];
  vault_catalog: VaultCatalogItem[];
}

export interface TokenizeResult {
  ok: boolean;
  text: string;
  token_count: number;
  tokens_used: string[];
}

export async function fetchPrivacyAiView(): Promise<PrivacyAiView | null> {
  try {
    const res = await fetchEngine(ENGINE_API.privacy.aiView);
    if (!res.ok) return null;
    return (await res.json()) as PrivacyAiView;
  } catch {
    return null;
  }
}

export async function updatePrivacyPolicy(patch: {
  protect_profile_from_cloud?: boolean;
  protect_contacts_from_cloud?: boolean;
  protected_fields?: string[];
}): Promise<boolean> {
  const res = await fetchEngine(ENGINE_API.privacy.settings, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  return res.ok;
}

export async function saveVaultItem(input: {
  id?: string;
  category: VaultCategory;
  label: string;
  token?: string;
  value: string;
  requires_owner_approval: boolean;
}): Promise<VaultCatalogItem[]> {
  const res = await fetchEngine(ENGINE_API.privacy.vault, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    vault_items?: VaultCatalogItem[];
  };
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `memory engine answered ${res.status}`);
  }
  return body.vault_items ?? [];
}

export async function removeVaultItem(id: string): Promise<VaultCatalogItem[]> {
  const res = await fetchEngine(ENGINE_API.privacy.vaultItem(id), {
    method: "DELETE",
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    vault_items?: VaultCatalogItem[];
  };
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `memory engine answered ${res.status}`);
  }
  return body.vault_items ?? [];
}

/** Tokenize outbound text locally before sending to a cloud LLM. Fails open to original text if engine is down. */
export async function tokenizeForCloud(text: string): Promise<TokenizeResult> {
  if (!text.trim()) return { ok: true, text, token_count: 0, tokens_used: [] };
  try {
    const res = await fetchEngine(ENGINE_API.privacy.tokenize, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) return { ok: false, text, token_count: 0, tokens_used: [] };
    return (await res.json()) as TokenizeResult;
  } catch {
    return { ok: false, text, token_count: 0, tokens_used: [] };
  }
}

/** Restore local `{{...}}` tokens back to real values strictly on-device. */
export async function detokenizeLocal(text: string): Promise<string> {
  if (!text.includes("{{")) return text;
  try {
    const res = await fetchEngine(ENGINE_API.privacy.detokenize, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) return text;
    const body = (await res.json()) as { text?: string };
    return typeof body.text === "string" ? body.text : text;
  } catch {
    return text;
  }
}
