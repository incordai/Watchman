// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState } from "react";
import { loadRecents } from "../../projects/model/recents";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { DANGER_BUTTON, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import type { ProjectSecret } from "../../agent-app/model/agentTools";
import { projectSecrets, removeProjectSecret, secretDescription, setProjectSecret } from "../model/projectSecrets";
import { Group, Row } from "./settingsControls";

/**
 * Settings › Secrets: each project's secrets (passwords, API keys, tokens), one group per project. The owner adds a secret,
 * replaces its value or removes it; a value is typed in and never shown again (the owner, 2026-11-23: agents use a secret,
 * never see it, and the owner keeps it here). Agents move hard-coded ones here with `secret.hide`. Rendered by
 * `SettingsView.tsx`.
 */
export function ProjectSecretsPage() {
  const projects = useMemo(() => loadRecents(), []);
  if (projects.length === 0) {
    return <p className="text-[13px] text-content/65">Open a project first. Its secrets will be listed here.</p>;
  }
  return (
    <div className="flex max-w-xl flex-col gap-3">
      {projects.map((project) => (
        <ProjectSecretsGroup key={project.path} folder={project.path} />
      ))}
    </div>
  );
}

const ERROR_KEY = "settings:project-secrets";

/** One project's secrets: a row each, and a row to add one. */
function ProjectSecretsGroup({ folder }: { folder: string }) {
  const [secrets, setSecrets] = useState<ProjectSecret[] | null>(null);
  const [editing, setEditing] = useState<{ name: string; value: string; adding: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSecrets(await projectSecrets(folder));
      clearError(ERROR_KEY);
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't read the project's secrets", { say: "The project's secrets could not be read. Try again in a moment.", details: reasonText(reason) });
    }
  }, [folder]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!editing?.name.trim() || !editing.value) return;
    setBusy(true);
    try {
      await setProjectSecret(folder, editing.name.trim(), editing.value);
      setEditing(null);
      await load();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't save the secret", { say: "The secret was not saved. Try again in a moment.", details: reasonText(reason) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (name: string) => {
    try {
      await removeProjectSecret(folder, name);
      await load();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't remove the secret", { say: "The secret was not removed. Try again in a moment.", details: reasonText(reason) });
    }
  };

  const editor = (adding: boolean) =>
    editing ? (
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {adding ? (
          <input
            autoFocus
            spellCheck={false}
            aria-label="Secret name"
            value={editing.name}
            onChange={(event) => setEditing({ ...editing, name: event.target.value })}
            placeholder="NAME"
            className={`${INPUT} w-32`}
          />
        ) : null}
        <input
          autoFocus={!adding}
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label={`${editing.name || "Secret"} value`}
          value={editing.value}
          onChange={(event) => setEditing({ ...editing, value: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Escape") setEditing(null);
          }}
          placeholder="Paste the value"
          className={`${INPUT} w-48`}
        />
        <button type="submit" className={PRIMARY_BUTTON} disabled={busy || !editing.name.trim() || !editing.value}>
          {busy ? "Saving…" : "Save"}
        </button>
        <button type="button" className={SECONDARY_BUTTON} onClick={() => setEditing(null)}>
          Cancel
        </button>
      </form>
    ) : null;

  return (
    <Group title={folder.split(/[\\/]/).filter(Boolean).pop() ?? folder} description={`Secrets of ${folder}. Commands Watchman starts in this project get each one as an environment variable; agents never see a value.`}>
      {secrets === null ? <Row label="Reading…" /> : null}
      {secrets?.map((secret) => (
        <Row key={secret.name} label={secret.name} description={secretDescription(secret)}>
          {editing && !editing.adding && editing.name === secret.name ? (
            editor(false)
          ) : (
            <>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => setEditing({ name: secret.name, value: "", adding: false })}>
                Replace
              </button>
              <button type="button" className={DANGER_BUTTON} onClick={() => void remove(secret.name)}>
                Remove
              </button>
            </>
          )}
        </Row>
      ))}
      <Row label="Add a secret" description="A name the code reads it by (API_KEY), and its value.">
        {editing?.adding ? (
          editor(true)
        ) : (
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setEditing({ name: "", value: "", adding: true })}>
            Add
          </button>
        )}
      </Row>
    </Group>
  );
}
