// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ENGINE_API, ENGINE_ORIGIN } from "../../../config/engineApi";
import { Check, ChevronDown, Lock, Plus } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { FolderIconButton } from "../../../shared/ui/FolderIconButton";
import { SecretInput } from "../../../shared/ui/PrivateText";
import { loadRecents, type RecentProject } from "../../projects/model/recents";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { DANGER_BUTTON, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import type { ProjectSecret } from "../../agent-app/model/agentTools";
import {
  importProjectEnvFiles,
  projectProfile,
  projectSecrets,
  removeProjectSecret,
  scanProjectEnvFiles,
  secretDescription,
  setProjectSecret,
  type EnvScanResult,
  type ProjectProfile,
} from "../model/projectSecrets";
import { ProjectLinksSection, ProjectServerSection } from "./ProjectConnectionsPanel";
import { SettingsHeaderSlot } from "./settingsHeaderSlot";

type ProjectOption = { path: string; name: string };

function projectBaseName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
}

function normalizeProjectKey(folder: string): string {
  return folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function mergeProjectOptions(
  primary: readonly ProjectOption[],
  secondary: readonly ProjectOption[],
): ProjectOption[] {
  const seen = new Set<string>();
  const out: ProjectOption[] = [];
  for (const item of [...primary, ...secondary]) {
    const trimmed = item.path.trim();
    if (!trimmed) continue;
    const key = normalizeProjectKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: trimmed, name: item.name.trim() || projectBaseName(trimmed) });
  }
  return out;
}

/**
 * Compact project dropdown portaled into `SettingsHeaderBar` right beside `Settings / Secrets`
 * (matching the workspace dropdown in the Sessions/Chat top bar).
 */
function ProjectSecretsDropdown({
  projects,
  activeProject,
  onSelect,
}: {
  projects: readonly ProjectOption[];
  activeProject: ProjectOption;
  onSelect: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);

  return (
    <>
      <span aria-hidden className="shrink-0 text-content/25">
        /
      </span>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Project: ${activeProject.name}`}
        data-secrets-project-picker
        data-tauri-drag-region="false"
        onClick={() => setOpen((current) => !current)}
        className="flex h-7 max-w-52 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium text-content/85 hover:bg-content/5 hover:text-content"
      >
        <span className="min-w-0 truncate">{activeProject.name}</span>
        <ChevronDown className="size-3.5 shrink-0 text-content/50" />
      </button>
      {open ? (
        <Popover
          anchor={anchor}
          side="bottom"
          align="start"
          gap={4}
          width={280}
          role="menu"
          aria-label="Projects"
          onDismiss={() => setOpen(false)}
          className="p-1"
        >
          {projects.map((project) => {
            const active = project.path === activeProject.path;
            return (
              <div
                key={project.path}
                className="flex w-full min-w-0 items-center gap-1 rounded-lg px-1 py-0.5 hover:bg-content/5"
              >
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  data-secrets-project-option={project.path}
                  onClick={() => {
                    onSelect(project.path);
                    setOpen(false);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left"
                >
                  <span className="grid size-4 shrink-0 place-items-center text-accent">
                    {active ? <Check className="size-3.5" /> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-content/90">
                    {project.name}
                  </span>
                </button>
                <FolderIconButton
                  path={project.path}
                  label={`Open ${project.name} folder`}
                />
              </div>
            );
          })}
        </Popover>
      ) : null}
    </>
  );
}

/**
 * Settings › Secrets: the project picker lives as a dropdown in `SettingsHeaderBar` right beside the page title
 * (no stacked boxes and no tabs in the page), and the selected project's secrets open full-width below with clean
 * Name and Value controls. Values are write-only in the OS credential store (never shown back to agents or the UI).
 * Rendered by `SettingsIntegrationSections.tsx`.
 */
export function ProjectSecretsPage({
  cwd,
  recents,
}: {
  cwd?: string;
  recents?: RecentProject[];
} = {}) {
  const headerSlot = useContext(SettingsHeaderSlot);
  const baseProjects = useMemo<ProjectOption[]>(() => {
    const source = recents && recents.length > 0 ? recents : loadRecents();
    const list = source.map((p) => ({ path: p.path, name: projectBaseName(p.path) }));
    const activeCwd = cwd?.trim();
    if (activeCwd) {
      const key = normalizeProjectKey(activeCwd);
      if (!list.some((p) => normalizeProjectKey(p.path) === key)) {
        return [{ path: activeCwd, name: projectBaseName(activeCwd) }, ...list];
      }
    }
    return list;
  }, [cwd, recents]);

  const [engineProjects, setEngineProjects] = useState<ProjectOption[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${ENGINE_ORIGIN}${ENGINE_API.registry.projects}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: unknown) => {
        if (controller.signal.aborted || !body || typeof body !== "object") return;
        const rows = (body as { projects?: unknown }).projects;
        if (!Array.isArray(rows)) return;
        const found: ProjectOption[] = [];
        for (const row of rows) {
          if (!row || typeof row !== "object") continue;
          const rec = row as Record<string, unknown>;
          const root = typeof rec.root === "string"
            ? rec.root
            : typeof rec.path === "string"
              ? rec.path
              : "";
          if (!root.trim()) continue;
          const label = typeof rec.name === "string" && rec.name.trim()
            ? rec.name.trim()
            : projectBaseName(root);
          found.push({ path: root.trim(), name: label });
        }
        setEngineProjects(found);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const projects = useMemo(
    () => mergeProjectOptions(baseProjects, engineProjects),
    [baseProjects, engineProjects],
  );

  const [selectedPath, setSelectedPath] = useState<string | null>(() => cwd?.trim() || null);
  useEffect(() => {
    const next = cwd?.trim();
    if (next) setSelectedPath(next);
  }, [cwd]);

  const activeProject = useMemo(() => {
    if (selectedPath) {
      const key = normalizeProjectKey(selectedPath);
      const matched = projects.find((p) => normalizeProjectKey(p.path) === key);
      if (matched) return matched;
    }
    if (cwd?.trim()) {
      const key = normalizeProjectKey(cwd.trim());
      const matched = projects.find((p) => normalizeProjectKey(p.path) === key);
      if (matched) return matched;
    }
    return projects[0] ?? null;
  }, [cwd, projects, selectedPath]);

  if (!activeProject) {
    return (
      <div data-project-secrets-page className="flex w-full min-w-0 flex-col gap-5">
        <p data-project-secrets-empty className="text-[13px] text-content/65">
          Open a project first. Its secrets will be listed here.
        </p>
      </div>
    );
  }

  const dropdown = (
    <ProjectSecretsDropdown
      projects={projects}
      activeProject={activeProject}
      onSelect={setSelectedPath}
    />
  );

  return (
    <div data-project-secrets-page className="flex w-full min-w-0 flex-col gap-5">
      {headerSlot ? createPortal(dropdown, headerSlot) : (
        <div data-secrets-fallback-picker className="flex items-center gap-1.5">
          {dropdown}
        </div>
      )}

      <div data-secrets-project-panel={activeProject.path} className="min-w-0 w-full">
        <ProjectSecretsPanel key={activeProject.path} folder={activeProject.path} />
      </div>
    </div>
  );
}

const ERROR_KEY = "settings:project-secrets";

const ENV_ORDER = ["default", "development", "staging", "production"] as const;

function normalizeSecretEnv(env?: string | null): string {
  const s = (env ?? "").trim().toLowerCase();
  if (!s || s === "default" || s === "base" || s === "shared") return "default";
  if (s === "dev" || s === "development" || s === "local") return "development";
  if (s === "stage" || s === "staging") return "staging";
  if (s === "prod" || s === "production") return "production";
  return s;
}

function envLabel(env: string): string {
  switch (env) {
    case "default":
      return "Default";
    case "development":
      return "Development";
    case "staging":
      return "Staging";
    case "production":
      return "Production";
    default:
      return env.charAt(0).toUpperCase() + env.slice(1);
  }
}

/** Full-page secrets editor for one project: environment pills, Name + Value list, and inline add/replace form. */
function ProjectSecretsPanel({ folder }: { folder: string }) {
  const [secrets, setSecrets] = useState<ProjectSecret[] | null>(null);
  const [profile, setProfile] = useState<ProjectProfile | null>(null);
  const [envScan, setEnvScan] = useState<EnvScanResult | null>(null);
  const [envNotice, setEnvNotice] = useState<string | null>(null);
  const [envBusy, setEnvBusy] = useState(false);
  const [activeEnv, setActiveEnv] = useState<string>("default");
  const [addedEnvs, setAddedEnvs] = useState<string[]>([]);
  const [addEnvOpen, setAddEnvOpen] = useState(false);
  const addEnvAnchor = useRef<HTMLButtonElement>(null);
  const [replacing, setReplacing] = useState<{ name: string; env: string; value: string } | null>(null);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSecrets(await projectSecrets(folder));
      clearError(ERROR_KEY);
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't read the project's secrets", {
        say: "The project's secrets could not be read. Try again in a moment.",
        details: reasonText(reason),
      });
    }
    try {
      const scan = await scanProjectEnvFiles(folder);
      if (scan && Array.isArray(scan.files)) setEnvScan(scan);
    } catch {
      setEnvScan(null);
    }
    try {
      const prof = await projectProfile(folder);
      if (prof && typeof prof === "object") setProfile(prof);
    } catch {
      setProfile(null);
    }
  }, [folder]);

  useEffect(() => {
    setEnvNotice(null);
    setActiveEnv("default");
    setAddedEnvs([]);
    setReplacing(null);
    void load();
  }, [load]);

  const runEnvImport = async (opts: { stripFiles: boolean; includeProduction: boolean }) => {
    setEnvBusy(true);
    setEnvNotice(null);
    try {
      const res = await importProjectEnvFiles(folder, opts);
      const parts: string[] = [];
      if (res.imported.length > 0) {
        parts.push(`Imported ${res.imported.length} secret${res.imported.length === 1 ? "" : "s"} (${res.imported.join(", ")})`);
      }
      if (res.already_in_vault.length > 0) {
        parts.push(`${res.already_in_vault.length} already in Vault`);
      }
      if (res.stripped_files.length > 0) {
        parts.push(`cleaned plaintext lines from ${res.stripped_files.join(", ")}`);
      }
      setEnvNotice(parts.length > 0 ? `${parts.join(" · ")}.` : "No new env secrets to import.");
      await load();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't import .env secrets", {
        say: "The .env files could not be imported into the Vault.",
        details: reasonText(reason),
      });
    } finally {
      setEnvBusy(false);
    }
  };

  const saveNew = async () => {
    if (!newName.trim() || !newValue) return;
    setBusy(true);
    try {
      if (activeEnv === "default") {
        await setProjectSecret(folder, newName.trim(), newValue);
      } else {
        await setProjectSecret(folder, newName.trim(), newValue, activeEnv);
      }
      setNewName("");
      setNewValue("");
      await load();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't save the secret", {
        say: "The secret was not saved. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const saveReplace = async () => {
    if (!replacing?.name.trim() || !replacing.value) return;
    setBusy(true);
    try {
      if (replacing.env === "default") {
        await setProjectSecret(folder, replacing.name.trim(), replacing.value);
      } else {
        await setProjectSecret(folder, replacing.name.trim(), replacing.value, replacing.env);
      }
      setReplacing(null);
      await load();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't save the secret", {
        say: "The secret was not saved. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (name: string, env: string) => {
    try {
      if (env === "default") {
        await removeProjectSecret(folder, name);
      } else {
        await removeProjectSecret(folder, name, env);
      }
      await load();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't remove the secret", {
        say: "The secret was not removed. Try again in a moment.",
        details: reasonText(reason),
      });
    }
  };

  const availableEnvs = useMemo(() => {
    const present = new Set<string>(["default", ...addedEnvs]);
    for (const s of secrets ?? []) {
      present.add(normalizeSecretEnv(s.env));
    }
    for (const f of envScan?.files ?? []) {
      present.add(normalizeSecretEnv(f.env));
    }
    for (const srv of profile?.servers ?? []) {
      present.add(normalizeSecretEnv(srv.env));
    }
    const ordered: string[] = ENV_ORDER.filter((e) => present.has(e));
    for (const extra of [...present].sort()) {
      if (!ordered.includes(extra)) ordered.push(extra);
    }
    return ordered;
  }, [addedEnvs, envScan, profile, secrets]);

  const activeServer = useMemo(
    () => (profile?.servers ?? []).find((s) => normalizeSecretEnv(s.env) === activeEnv) ?? null,
    [activeEnv, profile],
  );

  const addableEnvs = useMemo(
    () => ENV_ORDER.filter((e) => !availableEnvs.includes(e)),
    [availableEnvs],
  );

  const visibleSecrets = useMemo(
    () => (secrets ?? []).filter((s) => normalizeSecretEnv(s.env) === activeEnv),
    [activeEnv, secrets],
  );

  const countByEnv = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of secrets ?? []) {
      const env = normalizeSecretEnv(s.env);
      counts.set(env, (counts.get(env) ?? 0) + 1);
    }
    return counts;
  }, [secrets]);

  const missingCount = useMemo(
    () => (secrets ?? []).filter((s) => s.has_value === false).length,
    [secrets],
  );
  const detectedEnvFiles = useMemo(() => envScan?.files ?? [], [envScan]);

  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[12.5px] font-medium text-content/85">
              {projectBaseName(folder)}
            </span>
            <FolderIconButton path={folder} label="Open project folder" />
          </div>
          <p className="mt-1 text-[12.5px] text-content/60">
            Watchman dev terminals receive Default + Development secrets automatically; Production stays isolated and redacted, agents never see values, and secrets persist across app updates.
          </p>
        </div>
        {secrets ? (
          <span className="shrink-0 text-[12px] tabular-nums text-content/50">
            {secrets.length} {secrets.length === 1 ? "secret" : "secrets"}
            {missingCount > 0 ? (
              <span data-secrets-missing-count className="ml-1.5 font-medium text-amber-400">
                · {missingCount} missing
              </span>
            ) : null}
          </span>
        ) : null}
      </div>

      <div
        data-secrets-env-pills
        className="flex flex-wrap items-center gap-1.5"
        aria-label="Secret environments"
      >
        {availableEnvs.map((env) => {
          const selected = env === activeEnv;
          const isProd = env === "production";
          const count = countByEnv.get(env) ?? 0;
          return (
            <button
              key={env}
              type="button"
              data-secrets-env-pill={env}
              aria-pressed={selected}
              onClick={() => {
                setActiveEnv(env);
                setReplacing(null);
              }}
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors ${
                selected
                  ? isProd
                    ? "bg-amber-500/15 text-amber-400"
                    : "bg-content/10 text-content"
                  : "text-content/60 hover:bg-content/5 hover:text-content"
              }`}
            >
              {isProd ? <Lock className="size-3 shrink-0" /> : null}
              <span>{envLabel(env)}</span>
              {count > 0 ? (
                <span className="text-[11px] tabular-nums opacity-65">{count}</span>
              ) : null}
            </button>
          );
        })}

        {addableEnvs.length > 0 ? (
          <>
            <button
              ref={addEnvAnchor}
              type="button"
              data-secrets-add-env-btn
              aria-haspopup="menu"
              aria-expanded={addEnvOpen}
              onClick={() => setAddEnvOpen((v) => !v)}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[12px] text-content/55 hover:bg-content/5 hover:text-content"
            >
              <Plus className="size-3 shrink-0" />
              <span>Env</span>
            </button>
            {addEnvOpen ? (
              <Popover
                anchor={addEnvAnchor}
                side="bottom"
                align="start"
                gap={4}
                width={170}
                role="menu"
                aria-label="Add environment"
                onDismiss={() => setAddEnvOpen(false)}
                className="p-1"
              >
                {addableEnvs.map((env) => (
                  <button
                    key={env}
                    type="button"
                    role="menuitem"
                    data-secrets-add-env-option={env}
                    onClick={() => {
                      setAddedEnvs((prev) => (prev.includes(env) ? prev : [...prev, env]));
                      setActiveEnv(env);
                      setAddEnvOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-content/85 hover:bg-content/5"
                  >
                    {env === "production" ? <Lock className="size-3 text-amber-400" /> : null}
                    <span>{envLabel(env)}</span>
                  </button>
                ))}
              </Popover>
            ) : null}
          </>
        ) : null}
      </div>

      {activeEnv === "production" ? (
        <p data-secrets-prod-note className="text-[12px] text-amber-400/90">
          Production secrets are encrypted in your Vault and redacted across all agents, and are never injected into local dev terminals automatically.
        </p>
      ) : null}

      <ProjectServerSection
        folder={folder}
        activeEnv={activeEnv}
        server={activeServer}
        onSaved={load}
      />

      <ProjectLinksSection folder={folder} profile={profile} onSaved={load} />

      {detectedEnvFiles.length > 0 || envNotice ? (
        <div
          data-secrets-env-banner
          className="flex flex-col gap-2 rounded-xl border border-stroke bg-content/[0.025] px-3.5 py-3 text-[12px]"
        >
          {detectedEnvFiles.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 text-content/75">
                Detected env files:{" "}
                <span className="font-mono text-content">
                  {detectedEnvFiles
                    .map((f) => `${f.file} → ${envLabel(normalizeSecretEnv(f.env))} (${f.keys.length})`)
                    .join(", ")}
                </span>
                . Each file syncs into its own environment scope without exposing values.
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-secrets-env-sync-btn
                  className={SECONDARY_BUTTON}
                  disabled={envBusy}
                  onClick={() => void runEnvImport({ stripFiles: false, includeProduction: true })}
                >
                  {envBusy ? "Syncing…" : "Sync from .env"}
                </button>
                <button
                  type="button"
                  data-secrets-env-clean-btn
                  className={SECONDARY_BUTTON}
                  disabled={envBusy}
                  onClick={() => void runEnvImport({ stripFiles: true, includeProduction: true })}
                >
                  Sync &amp; clean .env files
                </button>
              </div>
            </div>
          ) : null}
          {envNotice ? (
            <div data-secrets-env-notice className="text-[11.5px] text-content/70">
              {envNotice}
            </div>
          ) : null}
        </div>
      ) : null}

      <form
        data-secrets-add-form
        className="grid w-full min-w-0 grid-cols-1 gap-2.5 border-y border-stroke py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          void saveNew();
        }}
      >
        <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
          <span>Secret name</span>
          <input
            spellCheck={false}
            aria-label="Secret name"
            data-secrets-name-input
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder="API_KEY"
            className={`${INPUT} w-full font-mono`}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
          <span>Secret value</span>
          <SecretInput
            revealLabel="secret value"
            autoComplete="off"
            spellCheck={false}
            aria-label="Secret value"
            data-secrets-value-input
            value={newValue}
            onChange={(event) => setNewValue(event.target.value)}
            placeholder="Paste the secret value (at least 6 characters)"
            className={`${INPUT} w-full`}
          />
        </label>
        <button
          type="submit"
          data-secrets-add-submit
          className={`${PRIMARY_BUTTON} h-[34px] shrink-0 px-4`}
          disabled={busy || !newName.trim() || !newValue}
        >
          {busy ? "Saving…" : "Save secret"}
        </button>
      </form>

      {secrets === null ? (
        <p className="py-4 text-[13px] text-content/55">Reading secrets…</p>
      ) : visibleSecrets.length === 0 ? (
        <p data-secrets-none className="py-4 text-[13px] text-content/55">
          No secrets saved in {envLabel(activeEnv)} yet. Add a name and value above.
        </p>
      ) : (
        <div className="min-w-0 divide-y divide-stroke">
          {visibleSecrets.map((secret) => {
            const secretEnv = normalizeSecretEnv(secret.env);
            const isReplacing = replacing?.name === secret.name && replacing?.env === secretEnv;
            return (
              <div
                key={`${secretEnv}:${secret.name}`}
                data-secret-row={secret.name}
                data-secret-env={secretEnv}
                className="flex flex-col gap-2.5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[13px] font-medium text-content">{secret.name}</div>
                  <div className="mt-0.5 text-[12px] text-content/55">{secretDescription(secret)}</div>
                </div>

                {isReplacing ? (
                  <form
                    className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void saveReplace();
                    }}
                  >
                    <SecretInput
                      revealLabel="secret value"
                      autoFocus
                      autoComplete="off"
                      spellCheck={false}
                      aria-label={`${secret.name} value`}
                      data-secret-replace-input
                      value={replacing.value}
                      onChange={(event) => setReplacing({ ...replacing, value: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setReplacing(null);
                      }}
                      placeholder="Paste new value"
                      wrapperClassName="min-w-0 flex-1 sm:w-72"
                      className={`${INPUT} w-full`}
                    />
                    <button
                      type="submit"
                      data-secret-replace-save
                      className={PRIMARY_BUTTON}
                      disabled={busy || !replacing.value}
                    >
                      {busy ? "Saving…" : "Save"}
                    </button>
                    <button type="button" className={SECONDARY_BUTTON} onClick={() => setReplacing(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <div className="flex shrink-0 items-center gap-2">
                    {secret.has_value === false ? (
                      <span
                        data-secret-missing={secret.name}
                        className="rounded-md bg-amber-500/15 px-2.5 py-1 text-[11.5px] font-medium text-amber-400"
                      >
                        Missing
                      </span>
                    ) : (
                      <span className="rounded-md bg-content/[0.04] px-2.5 py-1 font-mono text-[11.5px] text-content/45">
                        ••••••••
                      </span>
                    )}
                    <button
                      type="button"
                      data-secret-replace-btn={secret.name}
                      className={secret.has_value === false ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                      onClick={() => setReplacing({ name: secret.name, env: secretEnv, value: "" })}
                    >
                      {secret.has_value === false ? "Set value" : "Replace"}
                    </button>
                    <button
                      type="button"
                      data-secret-remove-btn={secret.name}
                      className={DANGER_BUTTON}
                      onClick={() => void remove(secret.name, secretEnv)}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
