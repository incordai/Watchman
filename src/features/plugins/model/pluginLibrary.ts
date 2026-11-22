// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { clearError, reportError } from "../../notifications/model/errorNotices";

/**
 * The plugin library (Settings › Plugins): Claude Code plugins from
 * Anthropic's official marketplace only. Watchman drives Claude Code's own
 * `claude plugin` CLI to list and change them (`src-tauri/src/claude_plugins.rs`);
 * shown by `ui/PluginLibrary.tsx`.
 */

/** One plugin of the official marketplace (`claude_plugins.rs` OfficialPlugin). */
export type OfficialPlugin = {
  name: string;
  description: string;
  version: string | null;
  installCount: number | null;
  author: string | null;
  category: string | null;
  homepage: string | null;
  /** Where a partner's plugin installs from; null when it is Anthropic's own repository's. */
  partnerRepo: string | null;
  installed: boolean;
  enabled: boolean;
};

export type PluginAction = "install" | "uninstall" | "enable" | "disable";

/** One installed plugin's result of the update check (`claude_plugins.rs` PluginUpdate). */
export type PluginUpdate = {
  name: string;
  outcome: "updated" | "upToDate" | "failed";
  oldVersion: string | null;
  newVersion: string | null;
  message: string;
};

export function listOfficialPlugins(): Promise<OfficialPlugin[]> {
  return invoke<OfficialPlugin[]>("claude_plugins_list");
}

export function runPluginAction(name: string, action: PluginAction): Promise<void> {
  return invoke<void>("claude_plugin_action", { name, action });
}

/**
 * Updates every installed official plugin that has a newer version; the rest
 * are left as they are. Claude Code has no check that changes nothing, so this
 * is the check. Every installed plugin is then checked for missing files and
 * reinstalled if broken; `readPluginHealth` has the outcome.
 */
export function updateInstalledPlugins(): Promise<PluginUpdate[]> {
  return invoke<PluginUpdate[]>("claude_plugins_update");
}

/** One install's integrity (`claude_plugins/integrity.rs` PluginHealth). */
export type PluginHealth = {
  /** `name@marketplace`. */
  id: string;
  scope: string;
  projectPath: string | null;
  status: "ok" | "repairing" | "repaired" | "repairFailed";
  /** What the check found missing or empty. */
  missing: string[];
  /** Why the repair failed. */
  reason: string | null;
};

/** What one run without the owner did (`claude_plugins.rs` AutoMaintenance). */
type AutoMaintenance = {
  updates: PluginUpdate[];
  updateError: string | null;
  health: PluginHealth[];
};

/** Sent by the backend at each step of a check or repair (`claude_plugins.rs` HEALTH_EVENT). */
const PLUGIN_HEALTH_EVENT = "claude-plugins-health";

/** What the last check found (empty before the first one this run). */
export function readPluginHealth(): Promise<PluginHealth[]> {
  return invoke<PluginHealth[]>("claude_plugins_health");
}

export function onPluginHealth(handler: (health: PluginHealth[]) => void): Promise<UnlistenFn> {
  return listen<PluginHealth[]>(PLUGIN_HEALTH_EVENT, (event) => handler(event.payload));
}

const SEVERITY: Record<PluginHealth["status"], number> = { ok: 0, repaired: 1, repairing: 2, repairFailed: 3 };

/**
 * The badge an official plugin's row shows instead of "Installed" when its
 * check found it broken (the worst of its installs, any scope), or null.
 */
export function healthBadge(health: readonly PluginHealth[], name: string): string | null {
  const worst = health
    .filter((entry) => entry.id === `${name}@claude-plugins-official`)
    .reduce<PluginHealth | null>(
      (top, entry) => (top && SEVERITY[top.status] >= SEVERITY[entry.status] ? top : entry),
      null,
    );
  switch (worst?.status) {
    case "repairing":
      return "Broken — repairing";
    case "repaired":
      return "Repaired";
    case "repairFailed":
      return `Broken — repair failed: ${failureText(worst)}`;
    default:
      return null;
  }
}

const failureText = (entry: PluginHealth) =>
  entry.reason ?? (entry.missing.length ? `missing ${entry.missing.join(", ")}` : "unknown reason");

const repairKey = (id: string) => `plugins:repair:${id}`;
/** The repair cards this window raised, so one for a plugin since mended or removed goes too. */
const raised = new Set<string>();

/**
 * A failed repair is an error card, one per plugin (any marketplace, so also
 * plugins the page does not list); a plugin that is whole again clears its card.
 */
export function reportPluginHealth(health: readonly PluginHealth[]): void {
  const failed = new Map<string, PluginHealth>();
  for (const entry of health) {
    if (entry.status === "repairFailed" && !failed.has(entry.id)) failed.set(entry.id, entry);
  }
  for (const id of raised) {
    if (!failed.has(id)) {
      clearError(repairKey(id));
      raised.delete(id);
    }
  }
  for (const [id, entry] of failed) {
    reportError(repairKey(id), `Couldn't repair the ${id} plugin`, {
      say: "This plugin is broken and could not be repaired automatically. Try again later, or reinstall it.",
      details: failureText(entry),
    });
    raised.add(id);
  }
}

/**
 * Asked on the app's background tick (`app/hooks/useBackgroundTick.ts`): the
 * backend updates, checks and repairs the plugins when a run is due (at launch,
 * then every six hours) and answers null at once otherwise. Failed updates stay
 * quiet, as the launch harness check does; a failed repair is a card.
 */
export async function maintainPluginsWhenDue(): Promise<void> {
  try {
    const run = await invoke<AutoMaintenance | null>("claude_plugins_auto_update");
    if (run) reportPluginHealth(run.health);
  } catch {
    // The next tick asks again.
  }
}

/** What the update check found, as sentences for the page. */
export function updateSummary(results: readonly PluginUpdate[]): string[] {
  const updated = results.filter((result) => result.outcome === "updated");
  const current = results.filter((result) => result.outcome === "upToDate").length;
  const failed = results.filter((result) => result.outcome === "failed");
  const lines = updated.map(
    (result) => `Updated ${result.name} (${result.oldVersion ?? "?"} → ${result.newVersion ?? "?"}).`,
  );
  if (current) {
    lines.push(
      updated.length || failed.length
        ? `${current} already at the latest version.`
        : current === 1
          ? "The installed plugin is at the latest version."
          : `All ${current} installed plugins are at the latest version.`,
    );
  }
  lines.push(...failed.map((result) => `Couldn't update ${result.name}: ${result.message}`));
  if (updated.length) lines.push("Start a new Claude session to use the updates.");
  if (!lines.length) lines.push("No official plugins are installed.");
  return lines;
}

/** The categories the plugins carry, sorted, for the filter. */
export function pluginCategories(plugins: readonly OfficialPlugin[]): string[] {
  return [...new Set(plugins.flatMap((plugin) => (plugin.category ? [plugin.category] : [])))].sort();
}

/**
 * The plugins `query` (name, description or author, any case) and `category`
 * (all when empty) keep: installed ones first, then the most installed.
 */
export function filterPlugins(
  plugins: readonly OfficialPlugin[],
  query: string,
  category: string,
): OfficialPlugin[] {
  const words = query.trim().toLowerCase();
  return plugins
    .filter((plugin) => !category || plugin.category === category)
    .filter(
      (plugin) =>
        !words ||
        [plugin.name, plugin.description, plugin.author ?? ""].some((text) => text.toLowerCase().includes(words)),
    )
    .sort(
      (a, b) =>
        Number(b.installed) - Number(a.installed) ||
        (b.installCount ?? 0) - (a.installCount ?? 0) ||
        a.name.localeCompare(b.name),
    );
}
