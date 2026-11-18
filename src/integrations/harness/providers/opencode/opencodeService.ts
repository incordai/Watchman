// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { execChild } from "../../core/child";

/**
 * OpenCode 2.x runs its server as a background service instead of the
 * per-session `opencode serve` child 1.x uses. These helpers ask the CLI for
 * that service's local URL and password (`service status|start`,
 * `service get password`); src-tauri/src/harness.rs exec_args_allowed lets
 * those args through for the opencode binary only. Callers: opencode.ts
 * ensureLive, opencodeCatalog.ts, opencodeText.ts startLive (v2 only).
 */
export type OpenCodeV2Service = {
  url: string;
  password: string;
};

export function parseOpenCodeServiceUrl(output: string): string | null {
  for (const line of output.split("\n")) {
    const match = line
      .trim()
      .match(/^(https?:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?$/i);
    if (match?.[1]) return match[1];
  }
  return null;
}

export async function resolveOpenCodeV2ServiceUrl(
  path: string,
  cwd: string,
): Promise<string> {
  const status = await execChild(
    path,
    ["service", "status"],
    cwd,
    "opencode",
  ).catch(() => "");
  const existing = parseOpenCodeServiceUrl(status);
  if (existing) return existing;

  const started = await execChild(path, ["service", "start"], cwd, "opencode").catch(
    (error: unknown) => {
      throw new Error(
        `Could not start the OpenCode background service: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    },
  );
  const fromStart = parseOpenCodeServiceUrl(started);
  if (fromStart) return fromStart;

  const refreshed = await execChild(path, ["service", "status"], cwd, "opencode");
  const url = parseOpenCodeServiceUrl(refreshed);
  if (url) return url;
  throw new Error("OpenCode background service did not report a local URL.");
}

export async function resolveOpenCodeV2Service(
  path: string,
  cwd: string,
): Promise<OpenCodeV2Service> {
  const url = await resolveOpenCodeV2ServiceUrl(path, cwd);
  const password = (
    await execChild(path, ["service", "get", "password"], cwd, "opencode")
  ).trim();
  if (!password) {
    throw new Error("OpenCode background service did not report a password.");
  }
  return { url, password };
}
