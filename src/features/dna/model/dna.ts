// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import type { ProfileState, UserProfile } from "../../profile/model/userProfile";
import { agentBase, type Agent } from "../../spaces/model/spaces";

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
};

/** A group as the page shows it: its fields' entries in template order. */
export type DnaSection = { id: string; label: string; entries: DnaEntry[] };

const unknown = (field: DnaField): DnaEntry => ({ id: field.id, label: field.label, value: null, source: null, at: null });

const fill = (template: readonly DnaGroup[], entry: (field: DnaField) => DnaEntry): DnaSection[] =>
  template.map((group) => ({ id: group.id, label: group.label, entries: group.fields.map(entry) }));

const PROFILE_SOURCE = "Your profile (Settings › Profile)";

/** A profile field's text: interests as one list, anything blank as nothing. */
function profileValue(profile: UserProfile, key: keyof UserProfile): string | null {
  const value = profile[key];
  const joined = Array.isArray(value) ? value.map((item) => item.trim()).filter(Boolean).join(", ") : value.trim();
  return joined || null;
}

/** The User DNA: each field the profile names, filled from the saved profile; every other field not known yet. */
export function userDna(state: ProfileState, template: readonly DnaGroup[] = USER_DNA_TEMPLATE): DnaSection[] {
  return fill(template, (field) => {
    if (state.status !== "saved" || !field.from?.startsWith("profile.")) return unknown(field);
    const value = profileValue(state.profile, field.from.slice("profile.".length) as keyof UserProfile);
    return value === null ? unknown(field) : { id: field.id, label: field.label, value, source: PROFILE_SOURCE, at: state.savedAt ?? null };
  });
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
