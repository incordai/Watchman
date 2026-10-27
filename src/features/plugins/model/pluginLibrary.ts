import { invoke } from "@tauri-apps/api/core";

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
 * is the check.
 */
export function updateInstalledPlugins(): Promise<PluginUpdate[]> {
  return invoke<PluginUpdate[]>("claude_plugins_update");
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
