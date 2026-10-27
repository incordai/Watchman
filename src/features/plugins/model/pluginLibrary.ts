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

export type PluginAction = "install" | "uninstall" | "enable" | "disable" | "update";

export function listOfficialPlugins(): Promise<OfficialPlugin[]> {
  return invoke<OfficialPlugin[]>("claude_plugins_list");
}

export function runPluginAction(name: string, action: PluginAction): Promise<void> {
  return invoke<void>("claude_plugin_action", { name, action });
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
