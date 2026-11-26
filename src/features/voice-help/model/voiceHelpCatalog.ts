// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import sharedJson from "../content/_shared.json";
import composerJson from "../content/composer.json";
import pagesJson from "../content/pages.json";
import settingsAppJson from "../content/settings-app.json";
import settingsAgentsJson from "../content/settings-agents.json";
import settingsWorkspaceJson from "../content/settings-workspace.json";
import {
  kindOf,
  normalizePageId,
  type VoiceHelpEntry,
  type VoiceHelpPage,
  type VoiceHelpSharedLines,
} from "./voiceHelp";

export const VOICE_HELP_SHARED: VoiceHelpSharedLines = sharedJson;

export const VOICE_HELP_PAGES: readonly VoiceHelpPage[] = [
  composerJson as VoiceHelpPage,
  ...(pagesJson as VoiceHelpPage[]),
  ...(settingsAppJson as VoiceHelpPage[]),
  ...(settingsAgentsJson as VoiceHelpPage[]),
  ...(settingsWorkspaceJson as VoiceHelpPage[]),
];

const PAGES_BY_PATH = new Map<string, VoiceHelpPage>(
  VOICE_HELP_PAGES.map((page) => [normalizePageId(page.path), page]),
);

export const VOICE_HELP_ENTRIES: readonly VoiceHelpEntry[] = VOICE_HELP_PAGES.flatMap((page) => {
  const path = normalizePageId(page.path);
  return page.topics.map((topic) => ({
    ...topic,
    path,
    kind: kindOf(topic),
  }));
});

const ENTRIES_BY_ID = new Map<string, VoiceHelpEntry>(
  VOICE_HELP_ENTRIES.map((entry) => [entry.id, entry]),
);

export function getVoiceHelpPage(pageId: string): VoiceHelpPage | null {
  return PAGES_BY_PATH.get(normalizePageId(pageId)) ?? null;
}

export function getVoiceHelpEntry(id: string): VoiceHelpEntry | null {
  return ENTRIES_BY_ID.get(id) ?? null;
}

export function getVoiceHelpPageEntries(pageId: string): VoiceHelpEntry[] {
  const key = normalizePageId(pageId);
  return VOICE_HELP_ENTRIES.filter((entry) => entry.path === key);
}

/** Extracts the `SettingsSectionId` from a settings page key like `"settings/agents"`. */
export function settingsSectionFromPageId(pageId: string): string | null {
  const normalized = normalizePageId(pageId);
  return normalized.startsWith("settings/") ? normalized.slice("settings/".length) : null;
}
