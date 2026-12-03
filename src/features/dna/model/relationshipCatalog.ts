// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

export type RelationshipCategoryId = "family" | "friends" | "business" | "services" | "other";

export interface RelationshipOption {
  value: string;
  label: string;
  category: RelationshipCategoryId;
  defaultTier: "vip" | "close" | "normal";
}

export interface RelationshipGroup {
  id: RelationshipCategoryId;
  label: string;
  options: readonly RelationshipOption[];
}

export const RELATIONSHIP_GROUPS: readonly RelationshipGroup[] = [
  {
    id: "family",
    label: "Family",
    options: [
      { value: "wife", label: "Wife", category: "family", defaultTier: "vip" },
      { value: "husband", label: "Husband", category: "family", defaultTier: "vip" },
      { value: "spouse", label: "Spouse / Partner", category: "family", defaultTier: "vip" },
      { value: "daughter", label: "Daughter", category: "family", defaultTier: "vip" },
      { value: "son", label: "Son", category: "family", defaultTier: "vip" },
      { value: "mother", label: "Mother", category: "family", defaultTier: "vip" },
      { value: "father", label: "Father", category: "family", defaultTier: "vip" },
      { value: "sister", label: "Sister", category: "family", defaultTier: "close" },
      { value: "brother", label: "Brother", category: "family", defaultTier: "close" },
      { value: "aunt", label: "Aunt", category: "family", defaultTier: "close" },
      { value: "uncle", label: "Uncle", category: "family", defaultTier: "close" },
      { value: "cousin", label: "Cousin", category: "family", defaultTier: "close" },
      { value: "grandmother", label: "Grandmother", category: "family", defaultTier: "vip" },
      { value: "grandfather", label: "Grandfather", category: "family", defaultTier: "vip" },
      { value: "in_law", label: "In-Law", category: "family", defaultTier: "close" },
      { value: "family", label: "Other Family", category: "family", defaultTier: "close" },
    ],
  },
  {
    id: "friends",
    label: "Friends & Personal",
    options: [
      { value: "best_friend", label: "Best Friend", category: "friends", defaultTier: "vip" },
      { value: "close_friend", label: "Close Friend", category: "friends", defaultTier: "close" },
      { value: "friend", label: "Friend", category: "friends", defaultTier: "close" },
      { value: "neighbor", label: "Neighbor", category: "friends", defaultTier: "normal" },
      { value: "mentor", label: "Mentor", category: "friends", defaultTier: "close" },
      { value: "community", label: "Community / Club", category: "friends", defaultTier: "normal" },
    ],
  },
  {
    id: "business",
    label: "Business & Work",
    options: [
      { value: "business_partner", label: "Business Partner", category: "business", defaultTier: "vip" },
      { value: "co_founder", label: "Co-Founder", category: "business", defaultTier: "vip" },
      { value: "colleague", label: "Colleague", category: "business", defaultTier: "close" },
      { value: "employee", label: "Employee / Staff", category: "business", defaultTier: "close" },
      { value: "manager", label: "Manager / Boss", category: "business", defaultTier: "vip" },
      { value: "client", label: "Client", category: "business", defaultTier: "close" },
      { value: "investor", label: "Investor", category: "business", defaultTier: "vip" },
      { value: "vendor", label: "Vendor / Supplier", category: "business", defaultTier: "normal" },
      { value: "advisor", label: "Advisor / Lawyer / Accountant", category: "business", defaultTier: "close" },
    ],
  },
  {
    id: "services",
    label: "Home & Services",
    options: [
      { value: "house_cleaner", label: "House Cleaner", category: "services", defaultTier: "normal" },
      { value: "driver", label: "Driver", category: "services", defaultTier: "normal" },
      { value: "handyman", label: "Handyman / Technician", category: "services", defaultTier: "normal" },
      { value: "mechanic", label: "Mechanic", category: "services", defaultTier: "normal" },
      { value: "plumber_electrician", label: "Electrician / Plumber", category: "services", defaultTier: "normal" },
      { value: "doctor", label: "Doctor / Medical", category: "services", defaultTier: "close" },
      { value: "teacher", label: "Teacher / Tutor", category: "services", defaultTier: "normal" },
      { value: "delivery", label: "Delivery / Courier", category: "services", defaultTier: "normal" },
      { value: "bank_support", label: "Bank / Support", category: "services", defaultTier: "normal" },
      { value: "government", label: "Government / Official", category: "services", defaultTier: "normal" },
    ],
  },
  {
    id: "other",
    label: "Other",
    options: [
      { value: "acquaintance", label: "Acquaintance", category: "other", defaultTier: "normal" },
      { value: "contact", label: "Unassigned Contact", category: "other", defaultTier: "normal" },
    ],
  },
];

const OPTION_BY_VALUE = new Map<string, RelationshipOption>(
  RELATIONSHIP_GROUPS.flatMap((g) => g.options.map((opt) => [opt.value, opt] as const)),
);

export function normalizeRelationValue(raw: string | null | undefined): string {
  const cleaned = (raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!cleaned) return "contact";
  if (OPTION_BY_VALUE.has(cleaned)) return cleaned;
  // Common friendly aliases
  if (cleaned === "mom" || cleaned === "mummy" || cleaned === "mama") return "mother";
  if (cleaned === "dad" || cleaned === "papa") return "father";
  if (cleaned === "partner") return "business_partner";
  if (cleaned === "cleaner" || cleaned === "maid") return "house_cleaner";
  return cleaned;
}

export function isAssignedRelation(raw: string | null | undefined): boolean {
  const norm = normalizeRelationValue(raw);
  return norm !== "contact" && norm !== "other" && norm !== "unknown";
}

export function relationCategory(raw: string | null | undefined): RelationshipCategoryId {
  const norm = normalizeRelationValue(raw);
  return OPTION_BY_VALUE.get(norm)?.category ?? "other";
}

export function tierForRelation(raw: string | null | undefined): "vip" | "close" | "normal" {
  const norm = normalizeRelationValue(raw);
  return OPTION_BY_VALUE.get(norm)?.defaultTier ?? "normal";
}

export function formatRelationLabel(raw: string | null | undefined): string {
  const norm = normalizeRelationValue(raw);
  const found = OPTION_BY_VALUE.get(norm);
  if (found) return found.label;
  return norm
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
