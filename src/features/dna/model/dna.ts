// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import type { ProfileState, UserProfile } from "../../profile/model/userProfile";
import { agentBase, type Agent } from "../../spaces/model/spaces";
import type { DnaIdentityEntry, DnaRelationship, DnaSnapshot } from "./dnaEngine";
import { formatRelationLabel, isAssignedRelation, relationCategory } from "./relationshipCatalog";

/*
 * SETTINGS › DNA (the owner, 2026-11-23, .incord/plans/dna-page.md, step 1): a User DNA (the owner's whole life, not only work:
 * the people around them, how they talk, food, travel, hobbies and gear, driving, places, plans, routines, work) and an Agent
 * DNA per agent (its playbook), each a fixed TEMPLATE of fields drawn as a double helix, one base pair per field. The templates
 * are `memory-engine.json` `watchman.dna`, so the engine reads the same lists. The page is READ-ONLY because no DNA store exists
 * yet (the engine's store and its routes are step 3 of the plan): it is filled only from what Watchman already keeps. The
 * owner's saved profile fills the User fields that name it, the chosen agent's base and instructions fill the Agent fields that
 * name them, and every other field is "not known yet": nothing is guessed.
 * Read by `ui/DnaPage.tsx` (the page) and `ui/helixView.ts` (the helix's shape).
 */

/**
 * One field of a template: `from` names what fills it today, absent where nothing does; `entry` names the parts of each record
 * of a field that holds a list (a person: name, relation, note).
 */
export type DnaField = { id: string; label: string; from?: DnaSource; entry?: string[] };

/** A group of fields (the User DNA's people, food and drink, travel, ...); a template written as plain `fields` is one group with no label. */
export type DnaGroup = { id: string; label: string; fields: DnaField[] };

/** What can fill a field today; any other `from` in the settings file fills nothing. */
export type DnaSource =
  | `profile.${"name" | "place" | "country" | "dob" | "job" | "interests"}`
  | "agent.base"
  | "agent.instructions";

const SOURCES: readonly DnaSource[] = [
  "profile.name",
  "profile.place",
  "profile.country",
  "profile.dob",
  "profile.job",
  "profile.interests",
  "agent.base",
  "agent.instructions",
];

const isSource = (value: unknown): value is DnaSource => SOURCES.includes(value as DnaSource);

const list = (raw: unknown, key: string): unknown[] =>
  raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>)[key]) ? ((raw as Record<string, unknown>)[key] as unknown[]) : [];

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** A group's fields, each with an id and a label, an id already `taken` in the template dropped. */
function parseFields(raw: unknown, taken: Set<string>): DnaField[] {
  const fields: DnaField[] = [];
  for (const row of list(raw, "fields")) {
    if (!row || typeof row !== "object") continue;
    const { id: rawId, label: rawLabel, from, entry } = row as Record<string, unknown>;
    const id = text(rawId);
    const label = text(rawLabel);
    if (!id || !label || taken.has(id)) continue;
    taken.add(id);
    const parts = Array.isArray(entry) ? entry.filter((part): part is string => typeof part === "string" && !!part.trim()) : [];
    fields.push({ id, label, ...(isSource(from) ? { from } : {}), ...(parts.length ? { entry: parts } : {}) });
  }
  return fields;
}

/**
 * A template as the settings file writes it: its `groups` in order, or one plain `fields` list as a single group with no label.
 * A malformed row or a field id used twice is left out rather than failing the page; an unknown `from` is kept as no source.
 */
export function parseDnaTemplate(raw: unknown): DnaGroup[] {
  const taken = new Set<string>();
  const rows = list(raw, "groups");
  if (!rows.length) {
    const fields = parseFields(raw, taken);
    return fields.length ? [{ id: "", label: "", fields }] : [];
  }
  const groups: DnaGroup[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const id = text((row as Record<string, unknown>).id);
    const label = text((row as Record<string, unknown>).label);
    if (!id || !label || groups.some((group) => group.id === id)) continue;
    const fields = parseFields(row, taken);
    if (fields.length) groups.push({ id, label, fields });
  }
  return groups;
}

export const USER_DNA_TEMPLATE: readonly DnaGroup[] = parseDnaTemplate(watchman.dna.user);
export const AGENT_DNA_TEMPLATE: readonly DnaGroup[] = parseDnaTemplate(watchman.dna.agent);

/**
 * THE PRO GATE, one switch (the owner, 2026-11-23: DNA is a Pro feature). It returns true because there is NO PLAN SOURCE to
 * read: neither `memory-engine.json`, the engine nor the Incord account carries a Pro plan, and which of them will is the
 * owner's open decision. TODO(dna-page plan, step 7 "The Pro gate"): read that plan source here once the owner names it.
 * False, the page shows only `DNA_PRO_MESSAGE`.
 */
export function dnaUnlocked(): boolean {
  return true;
}

export const DNA_PRO_MESSAGE = "DNA is a Pro feature. Upgrade to Pro to see your DNA and your agents'.";

/** One field as the page shows it: its value, where that came from and when, or all null for a field not known yet. */
export type DnaEntry = {
  id: string;
  label: string;
  value: string | null;
  source: string | null;
  /** When the value was set, ms since the epoch; null when Watchman did not keep that date. */
  at: number | null;
  /** Whether the owner locked this entry against passive observer overwrites. */
  locked?: boolean;
  /** True when backed by a live `dna_identity` row in the engine's `dna.redb`. */
  fromEngine?: boolean;
  /** Template group id (`profile`, `people`, `travel`, ...) this entry belongs to. */
  groupId?: string;
  /** Stored `field_id` in `dna_identity` (e.g. `travel.travel_how` or `travel_how`) when fromEngine is true. */
  engineFieldId?: string;
  /** Extraction confidence (0..1) when reported by the DNA engine. */
  confidence?: number;
};

/** A group as the page shows it: its fields' entries in template order. */
export type DnaSection = { id: string; label: string; entries: DnaEntry[] };

const unknown = (field: DnaField, groupId?: string): DnaEntry => ({
  id: field.id,
  label: field.label,
  value: null,
  source: null,
  at: null,
  ...(groupId ? { groupId } : {}),
});

const fill = (template: readonly DnaGroup[], entry: (field: DnaField, group: DnaGroup) => DnaEntry): DnaSection[] =>
  template.map((group) => ({ id: group.id, label: group.label, entries: group.fields.map((field) => entry(field, group)) }));

const PROFILE_SOURCE = "Your profile (Settings › Profile)";

/** A profile field's text: interests as one list, anything blank as nothing. */
function profileValue(profile: UserProfile, key: keyof UserProfile): string | null {
  const value = profile[key];
  const joined = Array.isArray(value) ? value.map((item) => item.trim()).filter(Boolean).join(", ") : value.trim();
  return joined || null;
}

function parseIsoMs(raw: string | undefined | null): number | null {
  if (!raw || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function identitySourceLabel(entry: DnaIdentityEntry): string {
  const sources = Array.isArray(entry.sources) ? entry.sources : [];
  const latest = sources[sources.length - 1];
  const kind = latest?.kind?.trim().toLowerCase() ?? "";
  if (kind === "owner_edit" || kind === "owner") return "Edited by you";
  if (kind === "chat_turn") return "Observed from chat";
  if (kind === "observer") return "Observed by DNA";
  if (kind) return `DNA (${kind.replace(/_/g, " ")})`;
  if (entry.locked_by_owner) return "Edited by you";
  return "DNA store";
}

function identityTimestamp(entry: DnaIdentityEntry): number | null {
  const sources = Array.isArray(entry.sources) ? entry.sources : [];
  const latest = sources[sources.length - 1];
  return parseIsoMs(entry.updated_at) ?? parseIsoMs(latest?.at) ?? parseIsoMs(entry.created_at);
}

/**
 * Overlay live `dna_identity` rows from Inmem onto User DNA template sections.
 * Matches `field_id === field.id` or `field_id === "${group.id}.${field.id}"`,
 * preserving owner lock, confidence, and provenance timestamp so the 3D helix lights up live.
 */
export function mergeUserDnaWithSnapshot(
  sections: readonly DnaSection[],
  identityEntries: readonly DnaIdentityEntry[],
): DnaSection[] {
  if (!identityEntries.length) return sections.map((s) => ({ ...s, entries: [...s.entries] }));
  const byId = new Map<string, DnaIdentityEntry>();
  for (const row of identityEntries) {
    if (!row || row.superseded_by) continue;
    const fieldId = typeof row.field_id === "string" ? row.field_id.trim() : "";
    const val = typeof row.value === "string" ? row.value.trim() : "";
    if (!fieldId || !val) continue;
    const prev = byId.get(fieldId);
    if (!prev || (parseIsoMs(row.updated_at) ?? 0) >= (parseIsoMs(prev.updated_at) ?? 0)) {
      byId.set(fieldId, row);
    }
  }
  if (!byId.size) return sections.map((s) => ({ ...s, entries: [...s.entries] }));
  return sections.map((section) => ({
    ...section,
    entries: section.entries.map((entry) => {
      const matched = byId.get(`${section.id}.${entry.id}`) ?? byId.get(entry.id);
      if (!matched) return { ...entry, groupId: entry.groupId ?? section.id };
      return {
        ...entry,
        value: matched.value.trim(),
        source: identitySourceLabel(matched),
        at: identityTimestamp(matched),
        locked: Boolean(matched.locked_by_owner),
        fromEngine: true,
        groupId: section.id,
        engineFieldId: matched.field_id,
        ...(typeof matched.confidence === "number" ? { confidence: matched.confidence } : {}),
      };
    }),
  }));
}

/** Extract media sharing preference (`allow` | `ask` | `deny`) from a relationship's `tone_notes`. */
export function readMediaSharingPolicy(toneNotes: string | undefined | null): "allow" | "ask" | "deny" {
  const m = /\bmedia_sharing\s*:\s*(allow|ask|deny)\b/i.exec(toneNotes ?? "");
  return m ? (m[1]!.toLowerCase() as "allow" | "ask" | "deny") : "ask";
}

/** Update or append `media_sharing: <policy>` inside `tone_notes` without losing other notes. */
export function writeMediaSharingPolicy(
  toneNotes: string | undefined | null,
  policy: "allow" | "ask" | "deny",
): string {
  const parts = (toneNotes ?? "")
    .split("|")
    .map((p) => p.trim())
    .filter((p) => p && !/^media_sharing\s*:/i.test(p));
  parts.push(`media_sharing: ${policy}`);
  return parts.join(" | ");
}

/** Extract contact nicknames / 2nd names / AI aliases from a relationship's `tone_notes` (`aliases: Marjorie, Queen`). */
export function readRelationshipAliases(toneNotes: string | undefined | null): string[] {
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const part of (toneNotes ?? "").split("|")) {
    const m = /^\s*(?:aliases|alias|aka|nickname|nicknames)\s*:\s*(.+)$/i.exec(part);
    if (!m) continue;
    for (const raw of m[1]!.split(/[,;/]+/)) {
      const clean = raw.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        aliases.push(clean);
      }
    }
  }
  return aliases;
}

/** Update or remove `aliases: ...` inside `tone_notes` without losing `media_sharing:` or other notes. */
export function writeRelationshipAliases(
  toneNotes: string | undefined | null,
  aliasesInput: readonly string[] | string,
): string {
  const parts = (toneNotes ?? "")
    .split("|")
    .map((p) => p.trim())
    .filter((p) => p && !/^(?:aliases|alias|aka|nickname|nicknames)\s*:/i.test(p));
  const rawList = typeof aliasesInput === "string" ? aliasesInput.split(/[,;/]+/) : aliasesInput;
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of rawList) {
    const item = raw.trim();
    if (!item) continue;
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      cleaned.push(item);
    }
  }
  if (cleaned.length > 0) {
    parts.unshift(`aliases: ${cleaned.join(", ")}`);
  }
  return parts.join(" | ");
}

/** Strip structured `media_sharing:` and `aliases:` tags from `tone_notes` to get plain human notes. */
export function stripStructuredRelationshipNotes(toneNotes: string | undefined | null): string {
  return (toneNotes ?? "")
    .split("|")
    .map((p) => p.trim())
    .filter((p) => p && !/^(?:media_sharing|aliases|alias|aka|nickname|nicknames)\s*:/i.test(p))
    .join(" · ");
}

function formatRelationshipEntry(rel: DnaRelationship): string {
  const role = formatRelationLabel(rel.relation);
  const aliases = readRelationshipAliases(rel.tone_notes);
  const aliasTag = aliases.length ? `aka ${aliases.join(", ")} · ` : "";
  const channels = Object.keys(rel.channels ?? {})
    .map((c) => c.trim())
    .filter(Boolean);
  const chanTag = channels.length ? ` · ${channels.join("/")}` : "";
  const media = readMediaSharingPolicy(rel.tone_notes);
  const mediaTag = media === "allow" ? " · media OK" : media === "deny" ? " · no media" : "";
  return `${rel.display_name} (${aliasTag}${role}${chanTag}${mediaTag})`;
}

function latestIsoMs(isos: readonly (string | null | undefined)[]): number | null {
  let max: number | null = null;
  for (const iso of isos) {
    const ms = parseIsoMs(iso);
    if (ms !== null && (max === null || ms > max)) max = ms;
  }
  return max;
}

/**
 * Derive live User DNA fields from interconnected structured tables (`dna_relationships`,
 * `dna_platform_voice`, `dna_interests_holdings`, `dna_learning_map`) so tagging contacts
 * in Email/WhatsApp/Profile/Chat or tracking interests immediately lights up the 30-field
 * helix and completion counter instead of staying stuck at 6/30.
 */
export function deriveStructuredUserDnaFields(snapshot: DnaSnapshot): Map<string, { value: string; source: string; at: number | null }> {
  const derived = new Map<string, { value: string; source: string; at: number | null }>();

  const rels = Array.isArray(snapshot.dna_relationships) ? snapshot.dna_relationships : [];
  const family = rels.filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "family");
  if (family.length) {
    derived.set("people.family", {
      value: family.map(formatRelationshipEntry).join(", "),
      source: "Connected relationships (Email / WhatsApp / Chat)",
      at: latestIsoMs(family.map((r) => r.updated_at)),
    });
  }
  const friends = rels.filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "friends");
  if (friends.length) {
    derived.set("people.friends", {
      value: friends.map(formatRelationshipEntry).join(", "),
      source: "Connected relationships (Email / WhatsApp / Chat)",
      at: latestIsoMs(friends.map((r) => r.updated_at)),
    });
  }
  const business = rels.filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "business");
  if (business.length) {
    derived.set("work.work_style", {
      value: `Collaborates with ${business.map(formatRelationshipEntry).join(", ")}`,
      source: "Connected work relationships",
      at: latestIsoMs(business.map((r) => r.updated_at)),
    });
  }

  const voices = Array.isArray(snapshot.dna_platform_voice) ? snapshot.dna_platform_voice : [];
  if (voices.length) {
    const platforms = [...new Set(voices.map((v) => v.platform).filter(Boolean))];
    const langs = [...new Set(voices.flatMap((v) => v.languages ?? []).filter(Boolean))];
    const avgDirect = voices.reduce((s, v) => s + (Number(v.directness) || 0), 0) / voices.length;
    const avgFormal = voices.reduce((s, v) => s + (Number(v.formality) || 0), 0) / voices.length;
    const styleBits = [
      avgDirect >= 0.6 ? "direct" : "conversational",
      avgFormal >= 0.6 ? "formal" : "casual",
      langs.length ? `languages: ${langs.join(", ")}` : "",
      platforms.length ? `across ${platforms.join(", ")}` : "",
    ].filter(Boolean);
    derived.set("communication.talk_style", {
      value: styleBits.join(" · "),
      source: "Observed platform voice",
      at: latestIsoMs(voices.map((v) => v.updated_at)),
    });
  }

  const interests = Array.isArray(snapshot.dna_interests_holdings) ? snapshot.dna_interests_holdings : [];
  if (interests.length) {
    const names = interests
      .map((item) => (item.symbol ? `${item.name} (${item.symbol})` : item.name))
      .filter((s) => s.trim().length > 0);
    if (names.length) {
      derived.set("hobbies.hobbies", {
        value: names.join(", "),
        source: "Tracked interests & watchlist",
        at: latestIsoMs(interests.map((i) => i.updated_at)),
      });
    }
  }

  const learning = Array.isArray(snapshot.dna_learning_map) ? snapshot.dna_learning_map : [];
  if (learning.length) {
    const skills = learning.map((t) => (t.level ? `${t.domain} (${t.level})` : t.domain)).filter(Boolean);
    if (skills.length) {
      derived.set("work.skills", {
        value: skills.join(", "),
        source: "Learning map",
        at: latestIsoMs(learning.map((t) => t.updated_at)),
      });
    }
  }

  return derived;
}

function isDnaSnapshot(value: readonly DnaIdentityEntry[] | DnaSnapshot | undefined): value is DnaSnapshot {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && "dna_identity" in value);
}

/**
 * The User DNA: each field the profile names, filled from the saved profile, overlaid with
 * live `dna_identity` entries AND (when a full `DnaSnapshot` is provided) interconnected
 * structured tables (`dna_relationships`, `dna_platform_voice`, `dna_interests_holdings`,
 * `dna_learning_map`).
 */
export function userDna(
  state: ProfileState,
  template: readonly DnaGroup[] = USER_DNA_TEMPLATE,
  identityOrSnapshot?: readonly DnaIdentityEntry[] | DnaSnapshot,
): DnaSection[] {
  const base = fill(template, (field, group) => {
    if (state.status !== "saved" || !field.from?.startsWith("profile.")) return unknown(field, group.id);
    const value = profileValue(state.profile, field.from.slice("profile.".length) as keyof UserProfile);
    return value === null
      ? unknown(field, group.id)
      : { id: field.id, label: field.label, value, source: PROFILE_SOURCE, at: state.savedAt ?? null, groupId: group.id };
  });
  const snapshot = isDnaSnapshot(identityOrSnapshot) ? identityOrSnapshot : null;
  const identityEntries = snapshot ? snapshot.dna_identity : Array.isArray(identityOrSnapshot) ? identityOrSnapshot : undefined;
  const withIdentity = identityEntries?.length ? mergeUserDnaWithSnapshot(base, identityEntries) : base;
  if (!snapshot) {
    return withIdentity;
  }
  const derived = deriveStructuredUserDnaFields(snapshot);
  if (!derived.size) return withIdentity;
  return withIdentity.map((section) => ({
    ...section,
    entries: section.entries.map((entry) => {
      if (entry.locked) return entry;
      const key = `${section.id}.${entry.id}`;
      const match = derived.get(key);
      if (!match) return entry;
      // Always prefer live interconnected relationships for people.family / people.friends
      // unless the owner explicitly locked a manual override; for other fields, fill when blank.
      const isPeopleField = key === "people.family" || key === "people.friends";
      if (!isPeopleField && entry.value !== null) return entry;
      return {
        ...entry,
        value: match.value,
        source: match.source,
        at: match.at,
        fromEngine: true,
        groupId: section.id,
        engineFieldId: key,
      };
    }),
  }));
}

/** An Agent DNA: its base and its own instructions where the template names them; every other entry not known yet. */
export function agentDna(agent: Agent, template: readonly DnaGroup[] = AGENT_DNA_TEMPLATE): DnaSection[] {
  return fill(template, (field) => {
    if (field.from === "agent.base") {
      const base = agentBase(agent.base);
      return base ? { id: field.id, label: field.label, value: base.label, source: "The base this agent is built on", at: agent.baseAt ?? null } : unknown(field);
    }
    if (field.from === "agent.instructions") {
      const instructions = agent.instructions.trim();
      return instructions
        ? { id: field.id, label: field.label, value: instructions, source: "The agent's own instructions", at: agent.instructionsAt ?? null }
        : unknown(field);
    }
    return unknown(field);
  });
}

/** Every entry of a DNA, in the order the helix draws its base pairs. */
export const dnaEntries = (sections: readonly DnaSection[]): DnaEntry[] => sections.flatMap((section) => section.entries);

/** How many of the entries are filled. */
export const knownCount = (entries: readonly DnaEntry[]) => entries.filter((entry) => entry.value !== null).length;

/** A date as the owner's own locale writes it, for "where it came from and when". */
export function dnaDate(at: number, locale?: string): string {
  return new Date(at).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
}

/* ── The helix's shape (drawn by ui/helixView.ts) ─────────────────────────── */

/**
 * The double helix: its strands' radius, the most height between two base pairs, the twist that height turns, one turn's time,
 * and the tallest the helix grows. Past that height the pairs sit closer and twist less each, so a long template (the User DNA's
 * thirty fields) keeps the same shape, only denser, and stays readable beside the list.
 */
export const HELIX = { radius: 0.55, rise: 0.34, twist: Math.PI / 5, turnSeconds: 24, height: 4.4 } as const;

/** Where the helix rests when it does not move (reduced motion): turned so the base pairs read side on. */
export const HELIX_STILL_ANGLE = Math.PI / 7;

/** The height from one base pair to the next for `count` pairs, and the twist between them. */
export function helixStep(count: number): { rise: number; twist: number } {
  const rise = Math.min(HELIX.rise, HELIX.height / Math.max(1, count - 1));
  return { rise, twist: (HELIX.twist * rise) / HELIX.rise };
}

/** Each base pair's height (the first at the top) and its angle round the axis. */
export function helixPairs(count: number): { y: number; angle: number }[] {
  const { rise, twist } = helixStep(count);
  const top = ((count - 1) * rise) / 2;
  return Array.from({ length: count }, (_, index) => ({ y: top - index * rise, angle: index * twist }));
}

/** The box the helix fills, for the camera to frame (with half a step of room at each end for the strands' caps). */
export function helixBounds(count: number) {
  const { rise } = helixStep(count);
  const half = (Math.max(1, count - 1) * rise) / 2 + rise / 2;
  const r = HELIX.radius + 0.1;
  return { min: { x: -r, y: -half, z: -r }, max: { x: r, y: half, z: r } };
}

/** The helix's turn after `seconds`: one slow turn every `HELIX.turnSeconds`, or always the same angle when it is still. */
export function helixTurn(seconds: number, still: boolean): number {
  return still ? HELIX_STILL_ANGLE : HELIX_STILL_ANGLE + (seconds / HELIX.turnSeconds) * Math.PI * 2;
}
