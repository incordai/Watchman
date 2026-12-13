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

/** One discovered `.env*` file in a project (names only, never values). */
export type EnvFileSummary = {
  file: string;
  env: string;
  keys: string[];
  production: boolean;
};

/** Result of scanning a project's `.env*` files (names only, never values). */
export type EnvScanResult = {
  files: EnvFileSummary[];
  production_files: string[];
};

/** Result of importing `.env*` files into the project's Vault (names only, never values). */
export type EnvImportResult = {
  files: string[];
  production_files: string[];
  imported: string[];
  already_in_vault: string[];
  stripped_files: string[];
};

/** A project's secrets by name, kind, where each is read, and `has_value`; never a value. */
export const projectSecrets = (cwd: string) => invoke<ProjectSecret[]>("project_secrets_list", { cwd });

/** Scans a project's top-level `.env*` files and returns file/key names only (never values). */
export const scanProjectEnvFiles = (cwd: string) =>
  invoke<EnvScanResult>("project_secrets_scan_env", { cwd });

/** Imports `.env*` values into the OS credential store + `.incord/secrets.json` without exposing values. */
export const importProjectEnvFiles = (
  cwd: string,
  opts?: { stripFiles?: boolean; includeProduction?: boolean },
) =>
  invoke<EnvImportResult>("project_secrets_import_env", {
    cwd,
    stripFiles: opts?.stripFiles ?? false,
    includeProduction: opts?.includeProduction ?? false,
  });

/** Sets a secret's value in the system's credential store for `env` (`default` if omitted); a new name is added to the project's list. */
export const setProjectSecret = (cwd: string, name: string, value: string, env?: string) =>
  invoke<void>("project_secret_set", { cwd, name, value, ...(env ? { env } : {}) });

/** Removes a secret for `env` (`default` if omitted): its value from the credential store and its name from the project's list. */
export const removeProjectSecret = (cwd: string, name: string, env?: string) =>
  invoke<void>("project_secret_delete", { cwd, name, ...(env ? { env } : {}) });

/** Non-secret Server/SSH connection metadata for one environment (`default`, `development`, `staging`, `production`). */
export type ProjectServerConfig = {
  env?: string;
  label: string;
  host: string;
  user: string;
  port: number;
  auth: "password" | "ssh_key" | string;
  remote_path: string;
  has_credential?: boolean;
};

/** Non-secret per-project links, key commands, and Server/SSH configs (`.incord/project-profile.json`). */
export type ProjectProfile = {
  github_url: string;
  live_url: string;
  staging_url: string;
  dev_url: string;
  build_cmd: string;
  test_cmd: string;
  deploy_cmd: string;
  servers: ProjectServerConfig[];
};

/** Reads the project's links, key commands, and Server/SSH hosts (never any secret credential values). */
export const projectProfile = (cwd: string) =>
  invoke<ProjectProfile>("project_profile_get", { cwd });

/** Saves the project's GitHub URL, site URLs, and key commands. */
export const saveProjectProfileLinks = (
  cwd: string,
  links: Omit<ProjectProfile, "servers">,
) =>
  invoke<void>("project_profile_save_links", {
    cwd,
    githubUrl: links.github_url,
    liveUrl: links.live_url,
    stagingUrl: links.staging_url,
    devUrl: links.dev_url,
    buildCmd: links.build_cmd,
    testCmd: links.test_cmd,
    deployCmd: links.deploy_cmd,
  });

/** Saves one environment's Server/SSH config and optional write-only Vault password or SSH key. */
export const saveProjectServer = (
  cwd: string,
  server: {
    env?: string;
    label: string;
    host: string;
    user: string;
    port: number;
    auth: "password" | "ssh_key";
    remote_path: string;
    credential?: string;
  },
) =>
  invoke<void>("project_server_save", {
    cwd,
    env: server.env,
    label: server.label,
    host: server.host,
    user: server.user,
    port: server.port,
    auth: server.auth,
    remotePath: server.remote_path,
    credential: server.credential,
  });

/** Removes one environment's Server/SSH config and its Vault password/SSH key. */
export const removeProjectServer = (cwd: string, env?: string) =>
  invoke<void>("project_server_delete", { cwd, ...(env ? { env } : {}) });

/** What a secret's row says about it: its kind, where the code reads it, and whether a value is saved. */
export function secretDescription(secret: ProjectSecret): string {
  const kind = secret.kind.replace(/_/g, " ");
  const where = secret.file ? `${kind}, read in ${secret.file}:${secret.line}.` : `${kind}.`;
  if (secret.has_value === false) {
    return `${where} Requested by an agent — no value saved yet.`;
  }
  return `${where} Kept in your system's credential store.`;
}
