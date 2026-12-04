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
  /** Local-only map returned by loopback Inmem so Watchman can detokenize streaming chunks synchronously. */
  token_map?: Record<string, string>;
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
    const body = (await res.json()) as Partial<TokenizeResult> | null;
    if (!body || typeof body.text !== "string") {
      return { ok: false, text, token_count: 0, tokens_used: [] };
    }
    return {
      ok: body.ok !== false,
      text: body.text,
      token_count: typeof body.token_count === "number" ? body.token_count : 0,
      tokens_used: Array.isArray(body.tokens_used) ? body.tokens_used : [],
      ...(body.token_map ? { token_map: body.token_map } : {}),
    };
  } catch {
    return { ok: false, text, token_count: 0, tokens_used: [] };
  }
}

/** Build a local-only synchronous token→value map from the owner's profile + any per-turn engine token_map. */
export function buildProfileTokenMap(
  profile?: { name?: string; place?: string; country?: string; dob?: string; job?: string },
  extra?: Readonly<Record<string, string>>,
): Record<string, string> {
  const map: Record<string, string> = {};
  const put = (token: string, val?: string) => {
    const clean = val?.trim();
    if (clean && clean.length >= 2) map[token] = clean;
  };
  if (profile) {
    put("{{OWNER_NAME}}", profile.name);
    const first = profile.name?.trim().split(/\s+/)[0];
    if (first && first.length >= 2) put("{{OWNER_FIRST_NAME}}", first);
    if (profile.place?.trim() && profile.country?.trim()) {
      put("{{OWNER_LOCATION}}", `${profile.place.trim()}, ${profile.country.trim()}`);
    } else if (profile.place?.trim()) {
      put("{{OWNER_LOCATION}}", profile.place);
    }
    put("{{OWNER_CITY}}", profile.place);
    put("{{OWNER_COUNTRY}}", profile.country);
    put("{{OWNER_DOB}}", profile.dob);
    put("{{OWNER_JOB}}", profile.job);
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (k.startsWith("{{") && k.endsWith("}}") && typeof v === "string" && v.trim()) {
        map[k] = v.trim();
      }
    }
  }
  return map;
}

/**
 * Synchronously detokenize streaming text on-device before rendering to Chat UI or feeding TTS.
 * While `flush` is false, holds back an incomplete trailing `{{...` tag so raw tags never flash or speak.
 */
export function detokenizeStreamingText(
  raw: string,
  tokenMap: Readonly<Record<string, string>>,
  flush = false,
): string {
  if (!raw.includes("{{")) return raw;
  let text = raw;
  if (!flush) {
    const open = text.lastIndexOf("{{");
    if (open >= 0 && text.indexOf("}}", open + 2) === -1) {
      text = text.slice(0, open);
    }
  }
  if (!text.includes("{{")) return text;
  const lookup = new Map<string, string>();
  for (const [token, value] of Object.entries(tokenMap)) {
    lookup.set(token.toUpperCase(), value);
  }
  return text.replace(/\{\{[A-Za-z0-9_-]{1,48}\}\}/g, (match) => lookup.get(match.toUpperCase()) ?? match);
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
