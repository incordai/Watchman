// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { HARNESSES } from "../../sessions/model/session";
import type { TerminalAgentChoice } from "../../workspace/model/layout";

/*
 * SETTINGS › SERVICES, THE SOFTWARE WATCHMAN WORKS WITH (the owner, 2026-11-20): Claude Code, Codex, GitHub Copilot, Git,
 * Blender, each installed or not with its version, and a button that installs a missing one in a Watchman terminal with
 * the project's own install command. What is installed, where, and the command for this system come from the app
 * (`src-tauri/src/software.rs`, which reuses the harness resolvers); the commands are that file's table, from each project's
 * documentation, never text built here.
 */

export type SoftwareStatus = {
  id: string;
  name: string;
  /** What Watchman uses it for, in plain words. */
  purpose: string;
  installed: boolean;
  /** What it printed for `--version`. */
  version: string | null;
  path: string | null;
  /** Said in words when it is installed but did not answer. */
  note: string | null;
  /** The command the Install button runs in a terminal on this system; null where the project gives none. */
  installCommand: string | null;
  /** The project's page for installing it. */
  installPage: string;
};

/**
 * Whether a program is an AI PROVIDER: one of the agent programs Watchman runs sessions with (`HARNESSES`: Claude Code, Codex,
 * GitHub Copilot, …), shown on the right of the Services page; anything else (Git, Blender) is plain software, on the left.
 */
export function isAiProvider(item: Pick<SoftwareStatus, "id">): boolean {
  return (HARNESSES as readonly string[]).includes(item.id);
}

/** Every piece of software and whether it is here. */
export function fetchSoftware(): Promise<SoftwareStatus[]> {
  return invoke<SoftwareStatus[]>("software_status");
}

/** What the Install button does: a terminal that runs the command, or the project's page when it gives no command. */
export type InstallAction = { kind: "terminal"; agent: TerminalAgentChoice; command: string } | { kind: "page"; url: string };

/** The id of the terminal tab that installs `software` (`software.rs` INSTALL_PREFIX). */
export const installTerminalId = (id: string) => `install-${id}`;

export function installAction(software: Pick<SoftwareStatus, "id" | "name" | "installCommand" | "installPage">): InstallAction {
  if (software.installCommand) {
    return {
      kind: "terminal",
      agent: { id: installTerminalId(software.id), label: `Install ${software.name}` },
      command: software.installCommand,
    };
  }
  return { kind: "page", url: software.installPage };
}

/** The button's words: what it will do, plainly. */
export function installLabel(action: InstallAction): string {
  return action.kind === "terminal" ? "Install" : "Open download page";
}

/** What a small folder's front says: the version when it is here ("v2.1.330"), else whether it is. Short, for a small front. */
export function softwareShort(software: Pick<SoftwareStatus, "installed" | "version">): string {
  if (!software.installed) return "Not installed";
  const version = software.version?.trim().replace(/^v/i, "");
  return version ? `v${version}` : "Installed";
}

/** One line for a row: whether it is here and its version, in plain words. */
export function softwareWords(software: Pick<SoftwareStatus, "installed" | "version" | "note">): string {
  if (!software.installed) return "Not installed";
  if (software.version) return `Installed · version ${software.version}`;
  return software.note ? `Installed · ${software.note}` : "Installed";
}
