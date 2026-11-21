// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * The Incord engine's own agents: the only things the Automations page lists (the user-made, prompt-based
 * automations were removed 2026-11-20).
 */
export type BuiltinId = "proxy" | "auditor" | "jobs";

/** The icon a built-in's card draws (`AutomationsView.tsx` BUILTIN_ICONS). */
export type BuiltinIcon = "search" | "lock" | "gauge";

/**
 * What the Automations view has open: the proxy or the auditor set up for one
 * project (null while a new one is being made), or background jobs — which the
 * engine runs install-wide, with no per-project setting to offer.
 */
export type BuiltinSelection =
  | { kind: "proxy"; project: string | null }
  | { kind: "auditor"; folder: string | null }
  | { kind: "jobs" };

export interface BuiltinAutomation {
  id: BuiltinId;
  name: string;
  /** One line for the list row. */
  summary: string;
  /** The picker card's description. */
  description: string;
  icon: BuiltinIcon;
}

export const BUILTIN_AUTOMATIONS: readonly BuiltinAutomation[] = [
  {
    id: "proxy",
    name: "Proxy",
    summary: "Decides for you in one project",
    description:
      "Your stand-in for one project: it reviews the decisions agents escalate there, answers the routine ones within your limits, and brings the rest to you.",
    icon: "lock",
  },
  {
    id: "auditor",
    name: "Auditor",
    summary: "Reviews one project's changed code",
    description:
      "Checks recently changed files (a model reads them too when you switch that on), has a second model check each finding against the code, and hands the confirmed ones to the project's coding agent and Insi to fix.",
    icon: "search",
  },
  {
    id: "jobs",
    name: "Background jobs",
    summary: "Titles your sessions with a model",
    description:
      "Between sessions, a model of your choice gives each session a title in place of its first words, so memory reads clearly.",
    icon: "gauge",
  },
];

export const builtinById = (id: BuiltinId) =>
  BUILTIN_AUTOMATIONS.find((b) => b.id === id) ?? BUILTIN_AUTOMATIONS[0];
