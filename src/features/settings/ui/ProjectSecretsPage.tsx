// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ENGINE_API, ENGINE_ORIGIN } from "../../../config/engineApi";
import { Check, ChevronDown } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { loadRecents, type RecentProject } from "../../projects/model/recents";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { DANGER_BUTTON, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import type { ProjectSecret } from "../../agent-app/model/agentTools";
import { projectSecrets, removeProjectSecret, secretDescription, setProjectSecret } from "../model/projectSecrets";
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
              <button
                key={project.path}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                data-secrets-project-option={project.path}
                onClick={() => {
                  onSelect(project.path);
                  setOpen(false);
                }}
                className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-content/5"
              >
                <span className="grid size-4 shrink-0 place-items-center text-accent">
                  {active ? <Check className="size-3.5" /> : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-medium text-content/90">
                    {project.name}
                  </span>
                  <span className="block truncate font-mono text-[10.5px] text-content/45">
                    {project.path}
                  </span>
                </span>
              </button>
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
export function ProjectSecretsPage({ recents }: { recents?: RecentProject[] } = {}) {
  const headerSlot = useContext(SettingsHeaderSlot);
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
  const activeProject =
    projects.find((p) => p.path === selectedPath) ?? projects[0] ?? null;

  if (!activeProject) {
    return (
      <div data-project-secrets-page className="flex w-full min-w-0 flex-col gap-5">
        <PersonalPrivacyVaultCard />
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

      <PersonalPrivacyVaultCard />

      <div data-secrets-project-panel={activeProject.path} className="min-w-0 w-full">
        <ProjectSecretsPanel key={activeProject.path} folder={activeProject.path} />
      </div>
    </div>
  );
}

type PrivacyVaultState = {
  protect_profile_from_cloud: boolean;
  protect_contacts_from_cloud: boolean;
  active_tokens: string[];
};

/**
 * Local-Only Privacy Protection toggle (engine `/v1/memory/privacy/settings`):
 * keeps sensitive profile & contact values strictly on-device and sends opaque
 * tokens (`{{OWNER_NAME}}`, `{{OWNER_LOCATION}}`, `{{OWNER_DOB}}`) to cloud AI.
 */
function PersonalPrivacyVaultCard() {
  const [state, setState] = useState<PrivacyVaultState>({
    protect_profile_from_cloud: true,
    protect_contacts_from_cloud: true,
    active_tokens: [],
  });
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${ENGINE_ORIGIN}${ENGINE_API.privacy.settings}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: unknown) => {
        if (controller.signal.aborted || !body || typeof body !== "object") return;
        const rec = body as Record<string, unknown>;
        setState({
          protect_profile_from_cloud: rec.protect_profile_from_cloud !== false,
          protect_contacts_from_cloud: rec.protect_contacts_from_cloud !== false,
          active_tokens: Array.isArray(rec.active_tokens)
            ? rec.active_tokens.filter((t): t is string => typeof t === "string")
            : [],
        });
        setLoaded(true);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const updateToggle = async (
    patch: Partial<Pick<PrivacyVaultState, "protect_profile_from_cloud" | "protect_contacts_from_cloud">>,
  ) => {
    const next = { ...state, ...patch };
    setState(next);
    setSaving(true);
    try {
      const res = await fetch(`${ENGINE_ORIGIN}${ENGINE_API.privacy.settings}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const body = (await res.json()) as Record<string, unknown>;
        setState({
          protect_profile_from_cloud: body.protect_profile_from_cloud !== false,
          protect_contacts_from_cloud: body.protect_contacts_from_cloud !== false,
          active_tokens: Array.isArray(body.active_tokens)
            ? body.active_tokens.filter((t): t is string => typeof t === "string")
            : next.active_tokens,
        });
      }
    } catch {
      // Fail soft when engine is offline.
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-privacy-vault-card
      className="flex w-full min-w-0 flex-col gap-3 rounded-xl border border-stroke bg-content/[0.025] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-content">
            Personal Info Privacy Vault
          </div>
          <p className="mt-0.5 text-[12px] text-content/60">
            Sensitive profile and contact fields stay local on this machine — cloud AI only sees opaque tokens like{" "}
            <span className="font-mono text-content/80">{"{{OWNER_NAME}}"}</span>, restored strictly on-device.
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-content/[0.06] px-2.5 py-0.5 text-[11px] font-medium text-content/70">
          {state.protect_profile_from_cloud ? "Protected" : "Off"}
        </span>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-5">
        <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-content/85">
          <input
            type="checkbox"
            data-privacy-toggle-profile
            checked={state.protect_profile_from_cloud}
            disabled={saving}
            onChange={(e) => void updateToggle({ protect_profile_from_cloud: e.target.checked })}
            className="size-3.5 accent-accent"
          />
          <span>Protect profile fields (name, location, DOB)</span>
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-content/85">
          <input
            type="checkbox"
            data-privacy-toggle-contacts
            checked={state.protect_contacts_from_cloud}
            disabled={saving}
            onChange={(e) => void updateToggle({ protect_contacts_from_cloud: e.target.checked })}
            className="size-3.5 accent-accent"
          />
          <span>Protect contact names, emails &amp; phones</span>
        </label>
      </div>

      {loaded && state.active_tokens.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-[11px] text-content/50">Active local tokens:</span>
          {state.active_tokens.map((tok) => (
            <span
              key={tok}
              className="rounded-md bg-content/[0.06] px-2 py-0.5 font-mono text-[11px] text-content/75"
            >
              {tok}
            </span>
          ))}
        </div>
      ) : null}
    </section>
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
