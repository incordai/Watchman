// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { ProjectSecret } from "../../agent-app/model/agentTools";

/*
 * Settings › Secrets: a project's secrets as the owner keeps them (`src-tauri/src/project_secrets.rs`). The owner sets and
 * removes a value; nothing here reads one back, and no agent route can (the owner, 2026-11-23: agents use a secret, never
 * see it). Rendered by `ui/ProjectSecretsPage.tsx`.
 */

/** A project's secrets by name, kind and where each is read; never a value. */
export const projectSecrets = (cwd: string) => invoke<ProjectSecret[]>("project_secrets_list", { cwd });

/** Sets a secret's value in the system's credential store; a new name is added to the project's list. */
export const setProjectSecret = (cwd: string, name: string, value: string) => invoke<void>("project_secret_set", { cwd, name, value });

/** Removes a secret: its value from the credential store and its name from the project's list. */
export const removeProjectSecret = (cwd: string, name: string) => invoke<void>("project_secret_delete", { cwd, name });

/** What a secret's row says about it: its kind and where the code reads it. */
export function secretDescription(secret: ProjectSecret): string {
  const kind = secret.kind.replace(/_/g, " ");
  return secret.file ? `${kind}, read in ${secret.file}:${secret.line}. Kept in your system's credential store.` : `${kind}. Kept in your system's credential store.`;
}
