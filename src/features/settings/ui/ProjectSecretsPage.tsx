// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { ENGINE_API, ENGINE_ORIGIN } from "../../../config/engineApi";
import { loadRecents, type RecentProject } from "../../projects/model/recents";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { DANGER_BUTTON, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import type { ProjectSecret } from "../../agent-app/model/agentTools";
import { projectSecrets, removeProjectSecret, secretDescription, setProjectSecret } from "../model/projectSecrets";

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
 * Settings › Secrets: project names sit in a horizontal top bar (no stacked boxes), and the selected project's
 * secrets open full-width below with clean Name and Value controls. Values are write-only in the OS credential
 * store (never shown back to agents or the UI). Rendered by `SettingsIntegrationSections.tsx`.
 */
export function ProjectSecretsPage({ recents }: { recents?: RecentProject[] } = {}) {
  const baseProjects = useMemo<ProjectOption[]>(() => {
    const source = recents && recents.length > 0 ? recents : loadRecents();
    return source.map((p) => ({ path: p.path, name: projectBaseName(p.path) }));
  }, [recents]);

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

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const tabId = useId();
  const activeProject =
    projects.find((p) => p.path === selectedPath) ?? projects[0] ?? null;

  if (!activeProject) {
    return (
      <p data-project-secrets-empty className="text-[13px] text-content/65">
        Open a project first. Its secrets will be listed here.
      </p>
    );
  }

  return (
    <div data-project-secrets-page className="flex w-full min-w-0 flex-col gap-5">
      <div
        role="tablist"
        aria-label="Project secrets"
        data-secrets-project-tabs
        className="flex flex-wrap items-center gap-1 border-b border-stroke"
      >
        {projects.map((project) => {
          const active = project.path === activeProject.path;
          return (
            <button
              key={project.path}
              type="button"
              role="tab"
              id={`${tabId}-${project.path}`}
              aria-selected={active}
              aria-controls={`${tabId}-panel`}
              data-secrets-project-tab={project.path}
              title={project.path}
              onClick={() => setSelectedPath(project.path)}
              className={`-mb-px border-b-2 px-3 py-2 text-[13px] transition-colors ${
                active
                  ? "border-accent font-medium text-content"
                  : "border-transparent text-content/55 hover:text-content"
              }`}
            >
              {project.name}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`${tabId}-panel`}
        aria-labelledby={`${tabId}-${activeProject.path}`}
        data-secrets-project-panel={activeProject.path}
        className="min-w-0 w-full"
      >
        <ProjectSecretsPanel key={activeProject.path} folder={activeProject.path} />
      </div>
    </div>
  );
}

const ERROR_KEY = "settings:project-secrets";

/** Full-page secrets editor for one project: Name + Value list and inline add/replace form. */
function ProjectSecretsPanel({ folder }: { folder: string }) {
  const [secrets, setSecrets] = useState<ProjectSecret[] | null>(null);
  const [replacing, setReplacing] = useState<{ name: string; value: string } | null>(null);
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
  }, [folder]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveNew = async () => {
    if (!newName.trim() || !newValue) return;
    setBusy(true);
    try {
      await setProjectSecret(folder, newName.trim(), newValue);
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
      await setProjectSecret(folder, replacing.name.trim(), replacing.value);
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

  const remove = async (name: string) => {
    try {
      await removeProjectSecret(folder, name);
      await load();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't remove the secret", {
        say: "The secret was not removed. Try again in a moment.",
        details: reasonText(reason),
      });
    }
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-mono text-[12px] text-content/55">{folder}</div>
          <p className="mt-1 text-[12.5px] text-content/60">
            Commands Watchman starts in this project receive each secret as an environment variable; agents never see values, and secrets persist across app updates.
          </p>
        </div>
        {secrets ? (
          <span className="shrink-0 text-[12px] tabular-nums text-content/50">
            {secrets.length} {secrets.length === 1 ? "secret" : "secrets"}
          </span>
        ) : null}
      </div>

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
          <input
            type="password"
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
      ) : secrets.length === 0 ? (
        <p data-secrets-none className="py-4 text-[13px] text-content/55">
          No secrets saved for this project yet. Add a name and value above.
        </p>
      ) : (
        <div className="min-w-0 divide-y divide-stroke">
          {secrets.map((secret) => {
            const isReplacing = replacing?.name === secret.name;
            return (
              <div
                key={secret.name}
                data-secret-row={secret.name}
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
                    <input
                      autoFocus
                      type="password"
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
                      className={`${INPUT} min-w-0 flex-1 sm:w-72`}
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
                    <span className="rounded-md bg-content/[0.04] px-2.5 py-1 font-mono text-[11.5px] text-content/45">
                      ••••••••
                    </span>
                    <button
                      type="button"
                      data-secret-replace-btn={secret.name}
                      className={SECONDARY_BUTTON}
                      onClick={() => setReplacing({ name: secret.name, value: "" })}
                    >
                      Replace
                    </button>
                    <button
                      type="button"
                      data-secret-remove-btn={secret.name}
                      className={DANGER_BUTTON}
                      onClick={() => void remove(secret.name)}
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
