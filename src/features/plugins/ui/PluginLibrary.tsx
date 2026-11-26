// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { InfoTooltip, Select } from "../../settings/ui/settingsControls";
import {
  filterPlugins,
  healthBadge,
  listOfficialPlugins,
  onPluginHealth,
  pluginCategories,
  readPluginHealth,
  reportPluginHealth,
  runPluginAction,
  updateInstalledPlugins,
  updateSummary,
  type OfficialPlugin,
  type PluginAction,
  type PluginHealth,
} from "../model/pluginLibrary";

/** `busy` while the update check runs; no plugin has this name (`valid_name`). */
const UPDATING = "*updates*";

/**
 * Settings › Plugins: Claude Code plugins from Anthropic's official
 * marketplace, to install, enable or disable and uninstall, plus one check
 * that updates the installed ones that are behind (`model/pluginLibrary.ts`,
 * which drives Claude Code's own CLI through `src-tauri/src/claude_plugins.rs`).
 * Partner plugins are marked with the repository they install from. They
 * change Claude sessions only. An installed plugin whose files the backend
 * found missing shows that, and its repair, in place of "Installed".
 */
export function PluginLibrary() {
  const [plugins, setPlugins] = useState<OfficialPlugin[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [updateReport, setUpdateReport] = useState<string[] | null>(null);
  const [health, setHealth] = useState<PluginHealth[]>([]);

  // The last check's findings, then each step of a check or repair as it runs.
  useEffect(() => {
    let live = true;
    void readPluginHealth()
      .then((found) => live && setHealth(found))
      .catch(() => undefined);
    const unlisten = onPluginHealth((found) => setHealth(found)).catch(() => undefined);
    return () => {
      live = false;
      void unlisten.then((stop) => stop?.());
    };
  }, []);

  const load = useCallback(async () => {
    try {
      setPlugins(await listOfficialPlugins());
      setLoadError(null);
    } catch (reason) {
      setLoadError(reasonText(reason));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (plugin: OfficialPlugin, action: PluginAction) => {
    setBusy(plugin.name);
    try {
      await runPluginAction(plugin.name, action);
      clearError(`plugins:${plugin.name}`);
      await load();
    } catch (reason) {
      reportError(`plugins:${plugin.name}`, `Couldn't ${action} ${plugin.name}`, {
        say: "That did not work, so the plugin was not changed. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(null);
    }
  };

  const checkForUpdates = async () => {
    setBusy(UPDATING);
    setUpdateReport(null);
    try {
      setUpdateReport(updateSummary(await updateInstalledPlugins()));
      clearError("plugins:updates");
      const found = await readPluginHealth();
      setHealth(found);
      reportPluginHealth(found);
      await load();
    } catch (reason) {
      reportError("plugins:updates", "Couldn't check the plugins for updates", {
        say: "The plugins were not checked for updates. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(null);
    }
  };

  const anyInstalled = plugins?.some((plugin) => plugin.installed) ?? false;
  const categories = useMemo(() => pluginCategories(plugins ?? []), [plugins]);
  const shown = useMemo(() => filterPlugins(plugins ?? [], query, category), [plugins, query, category]);

  return (
    <section aria-label="Claude Code plugins" className="flex flex-col gap-3 text-[12px]">
      <div className="flex items-center gap-1.5 text-[12px] text-content/50">
        <span>Claude Code marketplace</span>
        <InfoTooltip text="Plugins from Anthropic's official Claude Code marketplace. They add commands, skills and tools to Claude sessions; Watchman installs them through Claude Code itself. Partner plugins come from the partner's own repository, shown on each." />
      </div>
      <PluginToolbar
        query={query}
        onQuery={setQuery}
        category={category}
        onCategory={setCategory}
        categories={categories}
        checking={busy === UPDATING}
        canCheck={busy === null && anyInstalled}
        onCheck={() => void checkForUpdates()}
      />
      {updateReport ? (
        <div role="status" className="rounded-md border border-content/10 p-2 text-content/70">
          {updateReport.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      ) : null}
      {loadError ? (
        <div className="flex items-center gap-2 text-content/70">
          <span className="min-w-0 flex-1">Couldn't read the plugins: {loadError}</span>
          <button type="button" className="btn btn-sm" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : plugins === null ? (
        <p className="text-content/45">Loading…</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {shown.map((plugin) => (
            <PluginRow
              key={plugin.name}
              plugin={plugin}
              broken={plugin.installed ? healthBadge(health, plugin.name) : null}
              busy={busy}
              onAct={act}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Search, the category filter and the update check, above the list. */
function PluginToolbar({
  query,
  onQuery,
  category,
  onCategory,
  categories,
  checking,
  canCheck,
  onCheck,
}: {
  query: string;
  onQuery: (query: string) => void;
  category: string;
  onCategory: (category: string) => void;
  categories: readonly string[];
  /** The update check is running. */
  checking: boolean;
  /** Nothing else is running and something is installed to check. */
  canCheck: boolean;
  onCheck: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex h-7 min-w-0 flex-1 items-center rounded-md border border-content/10 px-2 focus-within:border-content/20">
        <input
          type="search"
          aria-label="Search plugins"
          placeholder="Search plugins"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
        />
      </label>
      {/* The app's own dropdown, never an OS-drawn select (the owner, 2026-11-03). */}
      <Select
        label="Category"
        value={category}
        onChange={onCategory}
        options={[{ value: "", label: "All categories" }, ...categories.map((name) => ({ value: name, label: name }))]}
      />
      <button type="button" className="btn btn-sm" disabled={!canCheck} onClick={onCheck}>
        {checking ? "Checking…" : "Check for updates"}
      </button>
    </div>
  );
}

/** One plugin in the library: name and badges, details, and its actions. */
function PluginRow({
  plugin,
  broken,
  busy,
  onAct,
}: {
  plugin: OfficialPlugin;
  /** What the integrity check says in place of "Installed" (`healthBadge`), or null. */
  broken: string | null;
  /** What is running now: a plugin's name, the update check, or nothing. */
  busy: string | null;
  onAct: (plugin: OfficialPlugin, action: PluginAction) => Promise<void>;
}) {
  return (
    <li className="flex items-start gap-3 rounded-md border border-content/10 p-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate font-medium text-content">{plugin.name}</span>
          {plugin.partnerRepo ? (
            <span
              className="rounded-full bg-content/10 px-1.5 text-[10px] text-content/60"
              title={`Installs from ${plugin.partnerRepo}`}
            >
              Partner
            </span>
          ) : null}
          {plugin.installed && broken ? (
            <span
              className={`min-w-0 break-words rounded-full px-1.5 text-[10px] ${
                broken === "Repaired" ? "bg-emerald-400/10 text-emerald-400" : "bg-red-400/10 text-red-300"
              }`}
            >
              {broken}
            </span>
          ) : plugin.installed ? (
            <span className="rounded-full bg-accent/10 px-1.5 text-[10px] text-accent">
              {plugin.enabled ? "Installed" : "Installed · off"}
            </span>
          ) : null}
        </div>
        <div className="text-content/60">{plugin.description}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-content/45">
          {plugin.author ? <span>{plugin.author}</span> : null}
          {plugin.category ? <span>{plugin.category}</span> : null}
          {plugin.installCount ? <span>{plugin.installCount.toLocaleString()} installs</span> : null}
          {plugin.homepage ? (
            <button
              type="button"
              className="underline hover:text-content"
              onClick={() => void openUrl(plugin.homepage!)}
            >
              Homepage
            </button>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1">
        {plugin.installed ? (
          <>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy !== null}
              onClick={() => void onAct(plugin, plugin.enabled ? "disable" : "enable")}
            >
              {plugin.enabled ? "Disable" : "Enable"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy !== null}
              onClick={() => void onAct(plugin, "uninstall")}
            >
              Uninstall
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy !== null}
            onClick={() => void onAct(plugin, "install")}
          >
            {busy === plugin.name ? "Installing…" : "Install"}
          </button>
        )}
      </div>
    </li>
  );
}
