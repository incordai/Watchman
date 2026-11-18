// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  AutomationTemplateCategoryId,
  AutomationTemplateIcon,
} from "../../model/automationTemplates";

/** The Incord engine's own agents, offered beside the user's automations. */
export type BuiltinId = "proxy" | "auditor" | "jobs";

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
  category: Exclude<AutomationTemplateCategoryId, "popular">;
  icon: AutomationTemplateIcon;
}

export const BUILTIN_AUTOMATIONS: readonly BuiltinAutomation[] = [
  {
    id: "proxy",
    name: "Proxy",
    summary: "Decides for you in one project",
    description:
      "Your stand-in for one project: it reviews the decisions agents escalate there, answers the routine ones within your limits, and brings the rest to you.",
    category: "security",
    icon: "lock",
  },
  {
    id: "auditor",
    name: "Auditor",
    summary: "Reviews one project's changed code",
    description:
      "Checks recently changed files (a model reads them too when you switch that on), has a second model check each finding against the code, and hands the confirmed ones to the project's coding agent and Insi to fix.",
    category: "review",
    icon: "search",
  },
  {
    id: "jobs",
    name: "Background jobs",
    summary: "Titles your sessions with a model",
    description:
      "Between sessions, a model of your choice gives each session a title in place of its first words, so memory reads clearly.",
    category: "environment",
    icon: "gauge",
  },
];

export const builtinById = (id: BuiltinId) =>
  BUILTIN_AUTOMATIONS.find((b) => b.id === id) ?? BUILTIN_AUTOMATIONS[0];

export const builtinsForCategory = (category: AutomationTemplateCategoryId) =>
  category === "popular"
    ? []
    : BUILTIN_AUTOMATIONS.filter((b) => b.category === category);
